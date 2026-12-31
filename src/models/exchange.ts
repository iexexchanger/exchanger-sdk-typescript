import { types } from 'node:util'
import {
    array,
    shape,
    flag,
    text,
    positive,
    nullable,
    record,
    integer,
    count,
    list,
    oneOf,
    decimal,
    where,
    either,
    emptyList,
    dictionary,
    type Guard,
    type Model,
} from '../internal/guards.js'
import { requirements } from './verification.js'

const map = either(record, emptyList)
const optionalText = nullable(text)
const optionalDecimal = nullable(decimal)

/**
 * Rate names used in checkout requests, catalog defaults and quote selections.
 * Exact matching keeps numeric or localized labels out of the signed request.
 */
export const isRateMode = oneOf('fixed', 'floating')

/**
 * The machine name of a pricing mode. Pass the customer's choice unchanged
 * to the quote and to every subsequent check of the same draft.
 */
export type RateMode = Model<typeof isRateMode>

/**
 * A route without a choice returns an empty object. When prices can be compared,
 * both named alternatives are present and use the same entry format.
 */
type RateModes<T> = Readonly<Record<RateMode, T>> | Readonly<Partial<Record<RateMode, never>>>

/**
 * Check the entire mode map before exposing either alternative to a form.
 * Catalog entries describe fees and visibility. Quote entries carry prices.
 * An array, a partial pair or an additional mode cannot represent either map.
 */
function rateModes<T>(entry: Guard<T>): Guard<RateModes<T>> {
    const pair = shape({ fixed: entry, floating: entry })
    return (value): value is RateModes<T> => {
        if (!record(value)) {
            return false
        }
        const size = Object.keys(value).length
        return size === 0 || (size === 2 && pair(value))
    }
}

const routeRateOptions = {
    selectable: flag,
    default: isRateMode,
    modes: rateModes(shape({ fee: optionalText, is_displayed: flag })),
}

/**
 * Match the choice advertised by a route to its actual pricing options.
 * Capabilities may omit either projection. Check their agreement whenever
 * both appear, while allowing a complete empty map for a single rate.
 */
function consistentRateOptions(rate: {
    readonly selectable?: boolean
    readonly modes?: RateModes<unknown>
}): boolean {
    return (
        rate.selectable === undefined ||
        rate.modes === undefined ||
        rate.selectable === Object.hasOwn(rate.modes, 'fixed')
    )
}

export const currency = shape(
    { id: positive },
    {
        payment: optionalText,
        code: optionalText,
        designation: optionalText,
        small_code: optionalText,
        network: optionalText,
        network_out: optionalText,
        decimal: count,
    },
)
const connection = list(shape({ route_id: positive, currency_id: positive }))
export const paymentSystem = shape(
    { id: positive, type: oneOf('payment_system'), name: text },
    {
        payment: shape({ id: positive, name: text }, { logo: optionalText, logo_url: optionalText }),
        currency: shape({ id: positive, code: text }, { sign: optionalText }),
        codes: shape(
            {},
            {
                letter: optionalText,
                short: optionalText,
                network_in: optionalText,
                network_out: optionalText,
            },
        ),
        precision: shape({ amount_decimal: count }),
        capabilities: shape(
            { can_give: flag, can_receive: flag },
            { income_enabled: integer, outcome_enabled: integer },
        ),
        routes: shape({ give_to: connection, receive_from: connection }),
        form: map,
        notices: map,
        network: nullable(map),
        filters: shape({ ids: list(integer) }),
        sorting: map,
    },
)
export const route = shape(
    { id: positive, status: integer, is_enabled: flag },
    {
        name: optionalText,
        from: currency,
        to: currency,
        limits: shape(
            {},
            {
                min_give: optionalDecimal,
                max_give: optionalDecimal,
                min_receive: optionalDecimal,
                max_receive: optionalDecimal,
            },
        ),
        rate: where(shape({ ...routeRateOptions, course: optionalText }), consistentRateOptions),
        features: map,
        sorting: map,
        timestamps: map,
    },
)
const digest = where(text, (value) => /^[a-f0-9]{64}$/u.test(value))
export const snapshot = shape(
    {
        version: text,
        route_id: positive,
        hash: digest,
        expiry_signature: digest,
        generated_at: text,
        expires_at: text,
    },
    { form_revision: digest, fingerprint: map },
)
const choice = shape({ value: text, label: text })
const field = shape(
    { key: text, type: text, required: flag },
    {
        required_when: shape({ field: text, value: text }),
        show_label: flag,
        label: text,
        placeholder: text,
        description: text,
        example: text,
        content_type: text,
        validation: shape(
            {},
            {
                min_length: positive,
                max_length: positive,
                error_message: text,
                remove_spaces: flag,
                has_validator_combination: flag,
                show_card_brand: flag,
                qr_wallet_schemes: list(text),
            },
        ),
        display_scan_qr: flag,
        mask: text,
        mask_placeholder: text,
        wallet_validator_type: text,
        options: list(choice),
        file: shape(
            {},
            {
                allowed_types: list(text),
                allowed_extensions: list(text),
                accept: text,
                max_file_size_mb: nullable(integer),
                max_files: nullable(integer),
            },
        ),
        upload: shape(
            {},
            {
                endpoint: text,
                direction_id: positive,
                field_id: positive,
                scope: oneOf('currency', 'direction', 'user'),
                group: oneOf('in', 'out', 'direction', 'user'),
            },
        ),
    },
)
const fields = shape(
    {},
    {
        direction_fields: list(field),
        fields_in: list(field),
        fields_out: list(field),
        user_fields: list(field),
        checkbox_agreements: list(record),
    },
)
const fee = { id: positive, scope: oneOf('common', 'individual') }
const selector = {
    mode: oneOf('single', 'multi'),
    options: list(shape({ ...fee, name: text, description: text })),
}
const office = shape({ id: positive, name: text, address: text })
const handover = shape(
    { enabled: flag, methods: list(oneOf('office', 'courier', 'agreement')), offices: list(office) },
    { courier_description: text },
)
const city = either(emptyList, dictionary(shape({}, { information: optionalText, handover })))
const operation = shape({}, { attributes: shape({}, { city_detail: city }) })
const files = {
    order_field_upload_endpoint: optionalText,
    receipts_endpoint: optionalText,
    receipts_allowed: flag,
}
const contract = shape(
    {},
    {
        dynamic_fields: fields,
        rate: shape({ selector_fees: shape(selector) }, { description: optionalText }),
        files: shape(
            {},
            { ...files, create_upload_intent_endpoint: text, commit_upload_intent_endpoint: text },
        ),
        quote_endpoint: text,
        preflight_endpoint: text,
        order_endpoint: text,
        amount_side: oneOf('give'),
        currency_fields: list(text),
    },
)
export const operationContract = where(
    shape({ version: text, route, operation, snapshot, contract }),
    (value) => value.route.id === value.snapshot.route_id,
)
const capabilityField = shape(
    { key: text, required: flag, type: text, source: text },
    {
        alternatives: list(text),
        allowed: list(either(text, integer)),
        schema: either(record, array),
    },
)
// Keys depend on the installation. Every advertised action still carries
// the same route availability, endpoint and permission contract.
const routeAction = shape(
    { available: flag, method: text, endpoint: text, scope: text },
    { authorized: nullable(flag), required_scopes_any: list(text) },
)
const capabilities = where(
    shape(
        {
            version: text,
            route_id: positive,
            status: record,
            actions: dictionary(routeAction),
            amounts: record,
            rate: where(
                shape(
                    { selector_fees: shape({ ...selector, title: optionalText, text: optionalText }) },
                    { ...routeRateOptions, description: optionalText },
                ),
                consistentRateOptions,
            ),
            fields: list(capabilityField),
            endpoints: shape({}, { status_summary: text, payment_status: text }),
            snapshot,
        },
        {
            operation_contract: operationContract,
            requirements,
            dynamic_fields: fields,
            files: shape(
                {},
                {
                    ...files,
                    supported_purposes: list(oneOf('identity_verification', 'card_verification')),
                    upload_intent_endpoint: text,
                },
            ),
        },
    ),
    (value) =>
        value.route_id === value.snapshot.route_id &&
        (!value.operation_contract || value.operation_contract.route.id === value.route_id),
)
export const isRouteCapabilitiesResult = shape({ capabilities })
const quotedModes = rateModes(shape({ value: text, display: text }))
const quote = shape(
    {
        route,
        selector_fees: shape(selector),
        amounts: shape({ give: decimal, receive: decimal }),
        components: list(record),
        rate: shape(
            { modes: quotedModes },
            { display: text, value: decimal, source: oneOf('calculation'), selected: nullable(isRateMode) },
        ),
        promo: shape({ applied: flag, base_receive_amount: decimal }),
    },
    {
        base_rate: shape(
            { modes: quotedModes },
            {
                display: optionalText,
                value: optionalDecimal,
                available: flag,
                source: oneOf('direction'),
                selected: nullable(isRateMode),
                note: text,
            },
        ),
        adjustments: shape(
            {},
            {
                city_id: nullable(integer),
                selected_fees: list(shape(fee)),
                checkbox_fees: array,
                card_verification_required: flag,
            },
        ),
    },
)
export const quoteResult = where(
    shape({ quote, snapshot }),
    (value) => value.quote.route.id === value.snapshot.route_id,
)
const issue = shape(
    { field: optionalText, code: text, message: text },
    { severity: oneOf('error', 'warning', 'info'), meta: either(record, array) },
)
export const isOrderPreflight = where(
    shape({
        allowed: flag,
        missing_fields: list(shape({}, { field: text, type: text, message: text })),
        validation_errors: either(dictionary(list(text)), emptyList),
        validation_issues: list(issue),
        checks: shape({ local: oneOf('passed', 'failed', 'not_run'), external: oneOf('deferred') }),
        quote,
        operation_contract: operationContract,
        requirements,
        snapshot,
    }),
    (value) =>
        value.quote.route.id === value.snapshot.route_id &&
        value.operation_contract.route.id === value.snapshot.route_id,
)
export const preflightResult = shape({ preflight: isOrderPreflight })
export const simulationResult = shape({
    simulation: shape({
        id: text,
        will_create_order: oneOf(false),
        created_task_id: oneOf(null),
        preflight: isOrderPreflight,
        event_id: text,
    }),
})

/**
 * Currency identifiers and display precision for route and order amounts.
 * The decimal count belongs to this currency and may differ between sides of one order.
 */
export type Currency = Model<typeof currency>

/**
 * A selectable payment system and its available route connections.
 * Use the system ID when pricing by payment system, and currency IDs when resolving pairs.
 */
export type PaymentSystem = Model<typeof paymentSystem>

/**
 * Current exchange direction, limits and rate modes.
 * Check `rate.selectable` before displaying a choice and use `rate.default` to
 * initialize it. The fee label can contain a percentage or be null.
 */
export type Route = Model<typeof route>

/**
 * Signed terms returned by the server. Forward the entire snapshot with no edits.
 * Additional fields are retained because they can contribute to the server's terms.
 */
export type RouteSnapshot = Model<typeof snapshot> & Readonly<Record<string, unknown>>

/**
 * An exact option code, including significant leading zeros.
 * Display the human-readable label and submit the original string value unchanged.
 */
export type FieldChoice = Model<typeof choice>

/**
 * One route-defined input including any conditional requirement or upload rule.
 * Resolve conditional fields only against answers in the same form group.
 */
export type DynamicField = Model<typeof field>

/**
 * Grouped input definitions for a single route revision.
 * The same key can have different meanings on the sending and receiving sides.
 */
export type DynamicFields = Model<typeof fields>

/**
 * Versioned route terms returned directly by `client.catalog.resolve`.
 * Read form requirements from `contract` and retain the signed snapshot for this route.
 * Capabilities and preflight may also include these terms under `operation_contract`.
 */
export type OperationContract = Model<typeof operationContract>

/**
 * One advertised action for a route, including the endpoint and required permissions.
 * A null authorization state means the server has not reported a credential decision.
 */
export type RouteAction = Model<typeof routeAction>

/**
 * Current features, field requirements and available endpoints of a route.
 * An optional operation contract must describe the same route as the enclosing capability set.
 */
export type RouteCapabilities = Model<typeof capabilities>

/**
 * Amounts, rate and fee options returned by the pricing engine.
 * Read the available fee choices from `selector_fees` and the applied choices from
 * `adjustments.selected_fees`. Retain the original decimal strings for reconciliation.
 */
export type Quote = Model<typeof quote>

/**
 * Local eligibility checks. External processing is deferred until submission.
 * Check `allowed` and show any missing fields or validation issues before asking for confirmation.
 */
export type Preflight = Model<typeof isOrderPreflight>

/**
 * Sandbox-only evaluation that creates no exchange order.
 * The event identifier can be used to follow related test deliveries.
 */
export type Simulation = Model<typeof simulationResult>['simulation']

/**
 * Read a plain own property without running application code during form rendering.
 * Accessors, inherited values and proxies behave as missing data.
 */
function ownValue(source: unknown, key: string): unknown {
    if (types.isProxy(source) || !record(source)) {
        return undefined
    }
    const descriptor = Object.getOwnPropertyDescriptor(source, key)
    return descriptor && 'value' in descriptor ? descriptor.value : undefined
}

/**
 * Evaluates a conditional requirement against exact, own data properties in the same group.
 * Proxy traps, accessors, inherited answers and numeric coercions are deliberately excluded.
 */
export function isFieldRequired(field: DynamicField, answers: Readonly<Record<string, unknown>>): boolean {
    const required = ownValue(field, 'required')
    if (required !== false) {
        return required === true
    }
    const condition = ownValue(field, 'required_when')
    const key = ownValue(condition, 'field')
    const code = ownValue(condition, 'value')
    return text(key) && text(code) && ownValue(answers, key) === code
}
