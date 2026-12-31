import { InputError } from '../errors.js'
import { Resource, checked, identifier, type CallOptions } from '../internal/resource.js'
import {
    record,
    positive,
    nonblank,
    boundedText,
    text,
    flag,
    list,
    requestShape,
    oneOf,
    where,
    dictionary,
    nullable,
} from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import { pageQuery, pages, type ListQuery, type PageOptions } from '../internal/pages.js'
import { JsonBody } from '../internal/values.js'
import * as model from '../models/exchange.js'
import { orderResult, type Order } from '../models/orders.js'
import type { Reply } from '../protocol.js'

/**
 * Identify the currency the customer gives. Preserve a code as text even
 * when it looks numeric, since the numeric ID belongs to a separate field.
 */
type SourceCurrency =
    | { readonly from: string; readonly from_currency_id?: never }
    | { readonly from?: never; readonly from_currency_id: number }

/**
 * Select the currency the customer receives independently of the source.
 * A destination ID and a destination code cannot both describe the same request.
 */
type DestinationCurrency =
    | { readonly to: string; readonly to_currency_id?: never }
    | { readonly to?: never; readonly to_currency_id: number }

/**
 * Identify a route once for contract, form and pricing requests. Supply either
 * its ID or both sides of an exchange. Each side accepts one code or one ID,
 * so the sending and receiving sides can use different kinds of identifiers.
 */
export type RouteSelector =
    | {
          readonly route_id: number
          readonly from?: never
          readonly from_currency_id?: never
          readonly to?: never
          readonly to_currency_id?: never
      }
    | ({ readonly route_id?: never } & SourceCurrency & DestinationCurrency)

/**
 * Positive decimal amount in the source currency and optional pricing choices.
 * Use the exact agreement keys and fee identifiers advertised for this route.
 * Select `fixed` or `floating` when the route offers a choice. A null
 * `type_rate` leaves rate selection to the installation and remains
 * distinct from an omitted key when saving the request for replay.
 */
export type QuoteInput = RouteSelector & {
    readonly amount: string
    readonly city_id?: number | null
    readonly type_rate?: model.RateMode | null
    readonly selected_fees?: readonly { readonly id: number; readonly scope?: 'common' | 'individual' }[]
    readonly checkbox_agreements?: Readonly<Record<string, boolean>>
    readonly card_verification_required?: boolean | null
    readonly promo_code?: string | null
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
    readonly country?: string | null
    readonly handover?: Handover | null
    readonly outcome_amount?: string | null
    readonly income_account?: string | null
    readonly outcome_account?: string | null
    readonly fields_in?: FieldValues | null
    readonly fields_out?: FieldValues | null
    readonly direction_fields?: FieldValues | null
    readonly user_fields?: FieldValues | null
    readonly extra_out?: SplitTransfer | null
    readonly device_type?: string | null
    readonly snapshot?: model.RouteSnapshot | null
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
    requestShape(
        {},
        {
            enabled: flag,
            fields: list(requestShape({ label: nonblank, amount: inputAmount })),
            total: nullable(inputAmount),
        },
    ),
    (value) =>
        value.enabled === false ||
        (value.fields !== undefined && value.fields.length > 0 && value.fields.length <= 200),
)
const fee = requestShape({ id: positive }, { scope: oneOf('common', 'individual') })
const currencyCode = boundedText(64)
const account = nullable(boundedText(255, text))
const routeFields = {
    route_id: positive,
    from_currency_id: positive,
    from: currencyCode,
    to_currency_id: positive,
    to: currencyCode,
}

/**
 * Require a route ID alone or one currency identifier on each side.
 * Check the combination only after validating each individual field.
 */
function selector(input: Record<string, unknown>): void {
    const from = Number(Object.hasOwn(input, 'from_currency_id')) + Number(Object.hasOwn(input, 'from'))
    const to = Number(Object.hasOwn(input, 'to_currency_id')) + Number(Object.hasOwn(input, 'to'))
    const expected = Object.hasOwn(input, 'route_id') ? 0 : 1
    if (from !== expected || to !== expected) {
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
            // Unicode mode counts code points without allocating an array of the full address.
            return (
                keys === 2 &&
                typeof value.address === 'string' &&
                /^.{1,1000}$/su.test(value.address) &&
                nonblank(value.address)
            )
        case 'agreement':
            return keys === 1
        default:
            return false
    }
}

const pricingFields = {
    ...routeFields,
    city_id: nullable(positive),
    type_rate: nullable(model.isRateMode),
    selected_fees: where(list(fee), (items) => items.length <= 128),
    checkbox_agreements: dictionary(flag),
    card_verification_required: nullable(flag),
    promo_code: nullable(boundedText(64, text)),
}
const orderFields = {
    ...pricingFields,
    country: nullable(where(text, (value) => /^[A-Za-z]{2}$/u.test(value))),
    handover: nullable(validHandover),
    outcome_amount: nullable(inputAmount),
    income_account: account,
    outcome_account: account,
    fields_in: nullable(record),
    fields_out: nullable(record),
    direction_fields: nullable(record),
    user_fields: nullable(record),
    extra_out: nullable(splitTransfer),
    device_type: nullable(boundedText(32, text)),
    snapshot: nullable(model.snapshot),
}

const quoteRequest = requestShape({ amount: inputAmount }, pricingFields)
const orderRequest = requestShape({ amount: inputAmount }, orderFields)
const routeRequest = requestShape({}, routeFields)

/**
 * Check each identifier and the combination of both currency sides before
 * signing a catalog lookup. Copy the validated fields so later edits to a
 * form cannot change an in-flight query or its expected route ID.
 */
function routeQuery(input: RouteSelector): RouteSelector {
    checked(input, routeRequest, 'Invalid route selector.')
    selector(input)
    return { ...input }
}

/**
 * Apply one order contract to structured and saved requests. Unknown keys
 * remain valid inside form maps and signed snapshots. The original saved
 * document is retained byte for byte after validation.
 */
function validatePricing(input: Record<string, unknown>, kind: 'quote' | 'order'): void {
    const check = kind === 'quote' ? quoteRequest : orderRequest
    if (!check(input)) {
        throw new InputError('Invalid or unsupported pricing field.')
    }
    selector(input)
    const route = input.route_id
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
function selectedRoute(input: RouteSelector): number | undefined {
    if ('route_id' in input) {
        return input.route_id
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
            query: pageQuery(query, [
                'id',
                'payment_id',
                'code_currency_id',
                'side',
                'from_currency_id',
                'to_currency_id',
                'currency_code',
                'letter_code',
                'short_code',
                'network',
            ]),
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
        return this.call(operations.catalogRoutes, list(model.route), options, {
            query: pageQuery(query, ['id', 'from_currency_id', 'to_currency_id', 'from', 'to']),
        })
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
     * A pair follows the customer's direction of exchange. Use the signed snapshot with
     * the resolved route and refresh the terms after a change to either currency.
     *
     * @param query - A route ID or a complete source and destination currency selector.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The resolved operation contract, including `data.route` and its signed `data.snapshot`.
     * @throws InputError - A selector must identify one route or both sides of a pair.
     * @throws ApiError - The selected currencies must resolve to an available direction.
     * @see `client.catalog.capabilities`
     */
    async resolve(query: RouteSelector, options?: CallOptions): Promise<Reply<model.OperationContract>> {
        const parameters = routeQuery(query)
        const route = selectedRoute(parameters)
        const result = where(
            model.operationContract,
            (data) => route === undefined || data.route.id === route,
        )
        return this.call(operations.catalogResolve, result, options, { query: parameters })
    }

    /**
     * Reads actions, field definitions and upload rules by route ID or ordered currency pair.
     *
     * Evaluate conditional requirements using answers from the same field group. Fields can
     * share keys across groups. Refresh the matrix when the form revision changes and run
     * preflight again before submission.
     *
     * @param query - A route ID, or a source and destination identified by currency code or ID.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The resolved route ID and available field groups in `data.capabilities`.
     * @throws InputError - The selector is incomplete or identifies the route in more than one way.
     * @throws ApiError - The token must be able to read route capabilities or the route catalog.
     * @see `client.catalog.resolve`
     * @see `client.exchange.preflight`
     */
    async capabilities(
        query: RouteSelector,
        options?: CallOptions,
    ): Promise<Reply<{ capabilities: model.RouteCapabilities }>> {
        const parameters = routeQuery(query)
        const route = selectedRoute(parameters)
        const result = where(
            model.isRouteCapabilitiesResult,
            (data) => route === undefined || data.capabilities.route_id === route,
        )
        return this.call(operations.catalogCapabilities, result, options, { query: parameters })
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
     * until creation. Inspect the eligibility decision and validation issues. Keep the reviewed
     * inputs with the returned snapshot and repeat the check after edits. No order is created.
     *
     * @param input - Order draft with the unchanged snapshot from the matching quote.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The decision in `data.preflight.allowed` and details of any missing or invalid fields.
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
                ? JsonBody.restore(input, (fields) => validatePricing(fields, 'order'))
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
