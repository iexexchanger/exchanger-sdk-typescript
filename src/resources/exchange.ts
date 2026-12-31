import { InputError } from '../errors.js'
import { Resource, identifier, type CallOptions } from '../internal/resource.js'
import {
    record,
    positive,
    nonblank,
    flag,
    list,
    shape,
    oneOf,
    where,
    dictionary,
    nullable,
} from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import { pageQuery, pages, type ListQuery, type PageOptions } from '../internal/pages.js'
import { encodeJson, JsonBody } from '../internal/values.js'
import * as model from '../models/exchange.js'
import { orderResult, type Order } from '../models/orders.js'
import type { Reply } from '../protocol.js'

/**
 * Select one direction directly, or resolve it from both currency identifiers.
 * The resolver rejects ambiguous combinations before issuing a signed request.
 */
export type RouteSelector =
    | { route_id: number }
    | { direction_id: number }
    | (({ from: string } | { from_currency_id: number }) & ({ to: string } | { to_currency_id: number }))

/**
 * Pricing also accepts payment system identifiers and explicit currency codes on either side.
 * Combine exactly one source with one destination, retaining all significant code digits.
 */
type PricingRoute =
    | { route_id: number }
    | { direction_id: number }
    | ((
          | { from: string }
          | { from_currency_id: number }
          | { from_code: string }
          | { income_payment_system: number }
      ) &
          (
              | { to: string }
              | { to_currency_id: number }
              | { to_code: string }
              | { outcome_payment_system: number }
          ))

/**
 * Positive decimal amount in the source currency and optional pricing choices.
 * Use the exact agreement keys and fee identifiers advertised for this route.
 */
export type QuoteInput = PricingRoute & {
    readonly amount: string
    readonly city_id?: number
    readonly type_rate?: 0 | 1 | '0' | '1' | 'fixed' | 'floating'
    readonly selected_fees?: readonly { readonly id: number; readonly scope?: 'common' | 'individual' }[]
    readonly checkbox_agreements?: Readonly<Record<string, boolean>>
    readonly card_verification_required?: boolean
    readonly promo_code?: string
}

/**
 * An office ID, private courier address, or an agreement without additional data.
 * Select a method advertised for the direction-city row returned by the operation contract.
 */
export type Handover =
    | { method: 'office'; office_id: number }
    | { method: 'courier'; address: string }
    | { method: 'agreement' }

/**
 * Values keyed by the field codes from one group. File fields receive an array of tokens.
 * Preserve selection codes as strings and keep answers in their original group.
 */
export type FieldValues = Readonly<Record<string, string | number | boolean | null | readonly string[]>>

/**
 * Distribute the receive amount across destinations where the route permits it.
 * Keep each amount and the optional total in decimal text. The server checks
 * the available budget, destination rules and precision for this currency.
 */
export type SplitTransfer =
    | { readonly enabled: false }
    | {
          readonly enabled?: boolean
          readonly fields: readonly { readonly label: string; readonly amount: string }[]
          readonly total?: string | null
      }

/**
 * An order can be preflighted and then submitted with identical terms and form values.
 * A changed amount or route requires a fresh quote and matching snapshot.
 */
export type OrderInput = QuoteInput & {
    readonly country?: string
    readonly handover?: Handover
    readonly outcome_amount?: string
    readonly income_account?: string
    readonly outcome_account?: string
    readonly fields_in?: FieldValues
    readonly fields_out?: FieldValues
    readonly direction_fields?: FieldValues
    readonly user_fields?: FieldValues
    readonly extra_out?: SplitTransfer
    readonly device_type?: string
    readonly snapshot?: model.RouteSnapshot
}

/**
 * Filter available directions by identifier or either currency.
 * These criteria restrict discovery only and do not select a route for pricing.
 */
export interface RouteFilter {
    readonly id?: number
    readonly from_currency_id?: number
    readonly to_currency_id?: number
    readonly from?: string
    readonly to?: string
}

/**
 * Filter the payment system catalog by direction, provider, code or network.
 * Use the side filter to distinguish systems that support giving, receiving or both.
 */
export interface PaymentSystemFilter {
    readonly id?: number
    readonly payment_id?: number
    readonly code_currency_id?: number
    readonly side?: 'give' | 'receive' | 'both'
    readonly from_currency_id?: number
    readonly to_currency_id?: number
    readonly currency_code?: string
    readonly letter_code?: string
    readonly short_code?: string
    readonly network?: string
}

const inputAmount = where(nonblank, (value) => /^\d+(?:\.\d+)?$/u.test(value) && /[1-9]/u.test(value))
const splitTransfer = where(
    shape(
        {},
        {
            enabled: flag,
            fields: list(shape({ label: nonblank, amount: inputAmount })),
            total: nullable(inputAmount),
        },
    ),
    (value) =>
        value.enabled === false ||
        (value.fields !== undefined && value.fields.length > 0 && value.fields.length <= 200),
)
const fee = shape({ id: positive }, { scope: oneOf('common', 'individual') })
const direct = { route_id: positive, direction_id: positive }
const source = { from_currency_id: positive, from: nonblank }
const destination = { to_currency_id: positive, to: nonblank }
const pricingSource = { ...source, from_code: nonblank, income_payment_system: positive }
const pricingDestination = { ...destination, to_code: nonblank, outcome_payment_system: positive }

/**
 * Require either one direct selector or one identifier on each side.
 * Ambiguous inputs would otherwise use server-specific selector precedence.
 */
function selector(input: unknown, pricing: boolean): void {
    const left = pricing ? pricingSource : source
    const right = pricing ? pricingDestination : destination
    const rules = { ...direct, ...left, ...right }
    if (
        !record(input) ||
        !shape({}, rules)(input) ||
        (!pricing && Object.keys(input).some((name) => !Object.hasOwn(rules, name)))
    ) {
        throw new InputError('Invalid route selector.')
    }
    /**
     * Count each selector family separately so mixed currency and payment-system pairs remain valid.
     * Explicitly supplied keys participate even if a caller bypasses the TypeScript input types.
     */
    function present(value: object, keys: object): number {
        return Object.keys(keys).filter((name) => Object.hasOwn(value, name)).length
    }
    const single = present(input, direct)
    const from = present(input, left)
    const to = present(input, right)
    if (!(single === 1 && from === 0 && to === 0) && !(single === 0 && from === 1 && to === 1)) {
        throw new InputError('Incomplete or ambiguous route selector.')
    }
}

/**
 * Reject extra handover fields to avoid submitting a private address for an office visit.
 * Only the selected method's own fields may appear in this object.
 */
function validHandover(value: unknown): value is Handover {
    if (!record(value)) {
        return false
    }
    const keys = Object.keys(value).length
    switch (value.method) {
        case 'office':
            return keys === 2 && positive(value.office_id)
        case 'courier':
            return keys === 2 && nonblank(value.address) && value.address.length <= 1000
        case 'agreement':
            return keys === 1
        default:
            return false
    }
}

const pricingFields = {
    ...direct,
    ...pricingSource,
    ...pricingDestination,
    amount: inputAmount,
    city_id: positive,
    type_rate: oneOf(0, 1, '0', '1', 'fixed', 'floating'),
    selected_fees: list(fee),
    checkbox_agreements: dictionary(flag),
    card_verification_required: flag,
    promo_code: nonblank,
}
const orderFields = {
    ...pricingFields,
    country: where(nonblank, (value) => /^[A-Za-z]{2}$/u.test(value)),
    handover: validHandover,
    outcome_amount: inputAmount,
    income_account: nonblank,
    outcome_account: nonblank,
    fields_in: record,
    fields_out: record,
    direction_fields: record,
    user_fields: record,
    extra_out: splitTransfer,
    device_type: nonblank,
    snapshot: model.snapshot,
}

/**
 * Validate pricing terms after safe encoding or parsing. A stored document may
 * include installation extensions. Retain those bytes while checking known terms,
 * including the selected route and its signed snapshot, before a retry.
 */
function validatePricing(input: Record<string, unknown>, kind: 'quote' | 'order' | 'saved'): void {
    selector(input, true)
    if (!inputAmount(input.amount)) {
        throw new InputError('A positive decimal string is required.')
    }
    const rules = kind === 'quote' ? pricingFields : orderFields
    if (
        (kind !== 'saved' && Object.keys(input).some((name) => !Object.hasOwn(rules, name))) ||
        !shape({}, rules)(input)
    ) {
        throw new InputError('Invalid or unsupported pricing field.')
    }
    const route = input.route_id ?? input.direction_id
    if (route !== undefined && record(input.snapshot) && route !== input.snapshot.route_id) {
        throw new InputError('Snapshot does not match the selected route.')
    }
}

/**
 * Build a bounded price or order document once. The encoder rejects accessors
 * before selector validation and preserves the same bytes for the signer.
 */
function pricing(input: QuoteInput | OrderInput, kind: 'quote' | 'order'): JsonBody {
    return JsonBody.encode(input, (fields) => validatePricing(fields, kind))
}

/**
 * Capture a directly selected route before dispatch. A caller can reuse its
 * input object while HTTP is pending. Currency pairs defer resolution to the API.
 */
function selectedRoute(input: PricingRoute): number | undefined {
    if ('route_id' in input) {
        return input.route_id
    }
    if ('direction_id' in input) {
        return input.direction_id
    }
    return undefined
}

/**
 * `client.catalog` connects payment systems to concrete exchange routes. Use route details for
 * operation terms and capabilities for the fields, uploads and actions available to the
 * customer.
 *
 * Keep form definitions beside the route ID they describe. Use isFieldRequired with answers
 * from one group at a time, and reload the definitions when the form revision changes.
 */
export class Catalog extends Resource {
    /**
     * Reads one page of active payment systems for the selected side, currency or network.
     *
     * A system describes one side of an exchange. Use its identifiers and supported
     * connections to narrow route discovery. Pagination metadata describes this page even when
     * no systems match.
     *
     * @param query - Payment system filters, sort order and initial page or cursor.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A reply whose `data` is the matching payment system array.
     * @throws ApiError - The installation can reject unsupported side or currency filters.
     * @see `client.catalog.routes`
     */
    async paymentSystems(
        query: ListQuery<PaymentSystemFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.PaymentSystem[]>> {
        return this.call(operations.catalogPaymentSystems, list(model.paymentSystem), options, {
            query: pageQuery(query),
        })
    }

    /**
     * Walks matching payment systems on demand, yielding one response per catalog page.
     *
     * Set a positive page budget and keep the currency and network filters stable when
     * resuming. Breaking the loop prevents another request. A malformed continuation ends the
     * traversal with an error.
     *
     * @param query - Starting position and system filters to carry across the catalog.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns An async generator of payment system replies. Read `page.data` inside `for await`.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.catalog.paymentSystems`
     */
    paymentSystemPages(query: ListQuery<PaymentSystemFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.paymentSystems(next, control))
    }

    /**
     * Lists one page of exchange directions matching the selected source and destination.
     *
     * Inspect each route's enabled flag and use its ID for pricing. Display names may be
     * absent. An empty result means the current filters yielded no routes on this page.
     *
     * @param query - Route identifiers, currency filters, sort order and page selection.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns Matching directions in `data` and any page position in `meta.pagination`.
     * @throws ApiError - The server can reject an invalid route filter or sort.
     * @see `client.catalog.route`
     */
    async routes(
        query: ListQuery<RouteFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.Route[]>> {
        return this.call(operations.catalogRoutes, list(model.route), options, { query: pageQuery(query) })
    }

    /**
     * Streams successive pages of exchange directions for a fixed selection.
     *
     * Only advancing the iterator requests another page, up to the positive page budget. Stop
     * when a matching enabled direction is found. Invalid or repeated positions fail the
     * traversal before more rows are exposed.
     *
     * @param query - Initial route window and currency pair filters.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns A lazy async generator of route pages retaining the requested sort and filters.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.catalog.routes`
     */
    routePages(query: ListQuery<RouteFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.routes(next, control))
    }

    /**
     * Reads the catalog entry for one active route ID.
     *
     * Use the returned currencies, limits and rate information for the route picker. If the
     * installation no longer exposes this ID, refresh the route list before requesting a
     * price.
     *
     * @param route - Positive identifier of the selected direction.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The selected direction in `data`, including its current `is_enabled` flag.
     * @throws ApiError - A disabled direction may disappear from the active catalog.
     * @see `client.catalog.routes`
     */
    async route(route: number, options?: CallOptions): Promise<Reply<model.Route>> {
        const result = where(model.route, (data) => data.id === route)
        return this.call(operations.catalogRoute, result, options, {
            path: { route: identifier(route) },
        })
    }

    /**
     * Looks up operation details using a route ID or a complete source and destination pair.
     *
     * Use a selector when the customer supplied currency codes or identifiers instead of a
     * route number. Read the resolved route ID from the response before requesting its
     * capabilities. An incomplete pair cannot identify a direction.
     *
     * @param query - A route ID or a complete source and destination currency selector.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns Resolved route details with the concrete direction in `data.route`.
     * @throws InputError - A selector must identify one route or both sides of a pair.
     * @throws ApiError - The selected currencies must resolve to an available direction.
     * @see `client.catalog.capabilities`
     */
    async resolve(query: RouteSelector, options?: CallOptions): Promise<Reply<model.RouteDetails>> {
        encodeJson(query)
        selector(query, false)
        const route = selectedRoute(query)
        const result = where(
            model.isExchangeRouteDetail,
            (data) => route === undefined || data.route.id === route,
        )
        return this.call(operations.catalogResolve, result, options, {
            query: { ...query },
        })
    }

    /**
     * Retrieves the operation contract and route details for a known direction ID.
     *
     * Use the published pricing choices and form definitions when constructing a draft.
     * Preserve any returned snapshot with the direction it describes. Refresh stale terms
     * before asking the customer to confirm them.
     *
     * @param route - Positive identifier of the selected direction.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The route definition, operation settings and contract in the same reply.
     * @throws ApiError - The requested route must still expose an active operation contract.
     * @see `client.exchange.quote`
     */
    async details(route: number, options?: CallOptions): Promise<Reply<model.RouteDetails>> {
        const result = where(model.isExchangeRouteDetail, (data) => data.route.id === route)
        return this.call(operations.catalogDetails, result, options, {
            path: { route: identifier(route) },
        })
    }

    /**
     * Reads the available actions, field definitions and upload rules for a route ID.
     *
     * Evaluate conditional requirements using answers from the same field group. Fields can
     * share keys across groups. Refresh the matrix when the form revision changes and run
     * preflight again before submission.
     *
     * @param route - Positive identifier of the selected direction.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The route matrix in `data.capabilities`, including available dynamic field groups.
     * @throws ApiError - The token must be able to read route capabilities or the route catalog.
     * @see `client.exchange.preflight`
     */
    async capabilities(
        route: number,
        options?: CallOptions,
    ): Promise<Reply<{ capabilities: model.RouteCapabilities }>> {
        const result = where(
            model.isRouteCapabilitiesResult,
            (data) => data.capabilities.route_id === route,
        )
        return this.call(operations.catalogCapabilities, result, options, {
            path: { route: identifier(route) },
        })
    }

    /**
     * Reads route details by the numeric IDs of the give and receive currencies.
     *
     * The order of the identifiers determines the direction. Use the route and contract
     * returned for this pair rather than applying the reverse direction's rates or limits. A
     * missing pair requires a new catalog selection.
     *
     * @param from - ID of the currency the customer gives.
     * @param to - ID of the currency the customer receives.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The contract and operation details for the resolved direction.
     * @throws InputError - Both ordered currency IDs must be positive safe integers.
     * @throws ApiError - The selected currency IDs must form an active pair in the requested direction.
     * @see `client.catalog.resolve`
     */
    async pairDetails(from: number, to: number, options?: CallOptions): Promise<Reply<model.RouteDetails>> {
        return this.call(operations.catalogPairDetails, model.isExchangeRouteDetail, options, {
            path: { from: identifier(from), to: identifier(to) },
        })
    }

    /**
     * Resolves the operation matrix for an ordered pair of currency IDs.
     *
     * Use the returned route ID and field groups together when preparing a form. Check file
     * restrictions and available actions again if the customer changes either side.
     * Unsupported pairs can fail even when both currencies are listed.
     *
     * @param from - ID of the currency the customer gives.
     * @param to - ID of the currency the customer receives.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The selected pair's form and action matrix under `data.capabilities`.
     * @throws ApiError - The server can reject a pair for which it has no applicable operation matrix.
     * @see `client.catalog.pairDetails`
     */
    async pairCapabilities(
        from: number,
        to: number,
        options?: CallOptions,
    ): Promise<Reply<{ capabilities: model.RouteCapabilities }>> {
        return this.call(operations.catalogPairCapabilities, model.isRouteCapabilitiesResult, options, {
            path: { from: identifier(from), to: identifier(to) },
        })
    }
}

/**
 * `client.exchange` prices and checks order drafts before creating an exchange. Carry exact
 * decimal inputs and the corresponding signed snapshot from one stage to the next. Only
 * submission creates an order.
 *
 * Use serializeOrder to save the approved draft before the first write. A cancelled request
 * can leave the result unknown even when the promise rejects.
 */
export class Exchange extends Resource {
    /**
     * Calculates the give and receive amounts for one route and a positive decimal amount.
     *
     * Keep the rate, amounts and snapshot from the same result. A quote creates no order and
     * reserves no funds. When the route, price options or amount change, obtain a new quote
     * before preflight to avoid using a stale snapshot.
     *
     * @param input - The route, decimal give amount and any pricing choices for this calculation.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The calculation in `data.quote` and the matching `data.snapshot` to reuse unchanged.
     * @throws InputError - Pricing requires a valid route selector and a positive plain decimal string.
     * @throws ApiError - The route can reject an amount outside its limits or an unavailable fee choice.
     * @see `client.exchange.preflight`
     */
    async quote(
        input: QuoteInput,
        options?: CallOptions,
    ): Promise<Reply<{ quote: model.Quote; snapshot: model.RouteSnapshot }>> {
        const body = pricing(input, 'quote')
        const route = selectedRoute(input)
        const result = where(
            model.quoteResult,
            (data) => route === undefined || data.snapshot.route_id === route,
        )
        return this.call(operations.exchangeQuote, result, options, { body })
    }

    /**
     * Runs the sandbox order workflow with the supplied draft and returns the simulation and
     * preflight result.
     *
     * This operation creates no exchange order. Inspect the simulation and event identifiers
     * separately from the eligibility flags. For a selected city with handover enabled, supply
     * the required office or courier details. A token without sandbox access can be rejected
     * even when it can quote the same route.
     *
     * @param input - Sandbox draft with the selected terms, field answers and applicable handover data.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The sandbox result under `data.simulation`, including the event ID and preflight checks.
     * @throws ApiError - Invalid handover selections can produce HTTP 422 before a simulation is returned.
     * @see `client.exchange.preflight`
     */
    async simulate(
        input: OrderInput,
        options?: CallOptions,
    ): Promise<Reply<{ simulation: model.Simulation }>> {
        const body = pricing(input, 'order')
        const route = selectedRoute(input) ?? input.snapshot?.route_id
        const result = where(
            model.simulationResult,
            (data) => route === undefined || data.simulation.preflight.snapshot.route_id === route,
        )
        return this.call(operations.exchangeSimulate, result, options, { body })
    }

    /**
     * Checks a proposed exchange against the current route, account and submitted field
     * values.
     *
     * A successful response can still identify missing fields. External checks are deferred
     * until creation. Inspect both eligibility flags and validation issues. Keep the reviewed
     * inputs with the returned snapshot and repeat the check after edits. No order is created.
     *
     * @param input - Order draft with the unchanged snapshot from the matching quote.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A decision in `data.preflight`. Check `can_create_order` even when the promise resolves.
     * @throws InputError - The supplied snapshot cannot belong to a different route.
     * @throws ApiError - An invalid or expired snapshot can require a new quote.
     * @see `client.exchange.submit`
     */
    async preflight(
        input: OrderInput,
        options?: CallOptions,
    ): Promise<Reply<{ preflight: model.Preflight }>> {
        const body = pricing(input, 'order')
        const route = selectedRoute(input) ?? input.snapshot?.route_id
        const result = where(
            model.preflightResult,
            (data) => route === undefined || data.preflight.snapshot.route_id === route,
        )
        return this.call(operations.exchangePreflight, result, options, { body })
    }

    /**
     * Creates an exchange order from the reviewed draft and returns the resulting order
     * record.
     *
     * Persist the exact JSON and a new operation key before the first attempt. A timeout can
     * occur after creation. Reconcile against order history or resubmit the same bytes and
     * key. Changing the key can create another order.
     *
     * @param input - The approved draft or the exact JSON saved with serializeOrder before the first
     *     attempt.
     * @param key - Durable key assigned to this specific order and its original body.
     * @param options - Abort signal and trace or locale overrides. Cancellation may leave the outcome
     *     unknown.
     * @returns The created or recovered `data.order`. Inspect `reply.replayed` before applying local effects.
     * @throws InputError - The operation key or JSON document is outside the accepted format.
     * @throws ApiError - Creation can still fail external checks or conflict with an earlier use of the
     *     key.
     * @throws TransportError - The order may exist. Reconcile the original key and saved JSON.
     * @see `client.orders.find`
     */
    async submit(
        input: OrderInput | string,
        key: string,
        options?: CallOptions,
    ): Promise<Reply<{ order: Order }>> {
        const body =
            typeof input === 'string'
                ? JsonBody.restore(input, (fields) => validatePricing(fields, 'saved'))
                : pricing(input, 'order')
        return this.call(operations.exchangeSubmit, orderResult, options, { body, key })
    }
}

/**
 * Validates a draft and encodes it once for durable order submission.
 *
 * Keep the returned text with the operation key and pass it unchanged to exchange.submit after
 * an uncertain outcome. This function performs no HTTP request.
 *
 * @param input - Reviewed order terms with exact decimal strings and the matching snapshot.
 * @returns The JSON string to persist privately before the first submission.
 * @throws InputError if pricing fields, route selection or snapshot binding are invalid.
 */
export function serializeOrder(input: OrderInput): string {
    return pricing(input, 'order').source
}
