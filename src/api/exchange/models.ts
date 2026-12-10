import type { ApiIssue } from '../contracts/protocol.js'
import type { VerificationRequirements } from '../verification/models.js'

/** The public identity and display attributes of a currency in a route. */
export type CurrencySummary = {
    id: number
    payment?: string | null
    code?: string | null
    designation?: string | null
    small_code?: string | null
    network?: string | null
    network_out?: string | null
    decimal: number
}

/** A published payment system with its supported directions and presentation data. */
export type PaymentSystem = {
    id: number
    type: 'payment_system'
    name: string
    payment: {
        id: number
        name: string
        logo?: string | null
        logo_url?: string | null
    }
    currency: {
        id: number
        code: string
        sign?: string | null
    }
    codes?: {
        letter?: string | null
        short?: string | null
        network_in?: string | null
        network_out?: string | null
    }
    precision?: { amount_decimal: number }
    capabilities?: {
        can_give: boolean
        can_receive: boolean
        income_enabled: number
        outcome_enabled: number
    }
    routes?: {
        give_to: Array<{ route_id: number; currency_id: number }>
        receive_from: Array<{ route_id: number; currency_id: number }>
    }
    form?: Record<string, unknown>
    notices?: Record<string, unknown>
    network?: Record<string, unknown> | null
    filters?: { ids: number[] }
    sorting?: Record<string, number>
}

/** A published exchange direction, including optional catalog display fields. */
export type ExchangeRoute = {
    id: number
    status: number
    is_enabled: boolean
    name?: string | null
    from?: CurrencySummary | null
    to?: CurrencySummary | null
    limits?: Record<string, string | null>
    rate?: {
        type?: 'fixed' | 'selectable'
        course?: string | null
        is_type_rate?: boolean
        default_type_rate?: 0 | 1
        modes?: Record<string, unknown> | []
    }
    features?: Record<string, unknown>
    sorting?: Record<string, number>
    timestamps?: Record<string, string | null>
}

/** Transfer methods and active offices for one route city. */
export type CityHandoverConfiguration = {
    enabled: boolean
    methods: CityHandoverSelection['method'][]
    offices: Array<{ id: number; name: string; address: string }>
    courier_description?: string
}

/** Extensible operation settings published for an exchange route. */
export type ExchangeOperationDetails = Record<string, unknown> & {
    attributes?: Record<string, unknown> & {
        city_detail?:
            Record<string, { information?: string | null; handover?: CityHandoverConfiguration }> | []
    }
}

/** Route details and the endpoints that implement the published operation. */
export type ExchangeRouteDetail = {
    route: ExchangeRoute
    operation: ExchangeOperationDetails
    snapshot?: RouteSnapshot
    operation_contract?: OperationContract
    contract: {
        quote_endpoint?: string
        preflight_endpoint?: string
        order_endpoint?: string
        amount_side?: 'give'
        currency_fields?: string[]
    }
}

/** A signed, expiring view of route configuration used during order creation. */
export type RouteSnapshot = {
    version: string
    route_id: number
    hash: string
    expiry_signature: string
    generated_at: string
    expires_at: string
    fingerprint?: Record<string, unknown>
}

/** Published route operation rules and the snapshot against which they were computed. */
export type OperationContract = {
    version: string
    route: ExchangeRoute
    operation: ExchangeOperationDetails
    snapshot: RouteSnapshot
    contract: Record<string, unknown> & {
        dynamic_fields?: ExchangeDynamicFields
        rate?: Record<string, unknown> & { selector_fees: ExchangeSelectorFees }
        files?: {
            create_upload_intent_endpoint: string
            commit_upload_intent_endpoint: string
            order_field_upload_endpoint?: string
            receipts_endpoint?: string
            receipts_allowed?: boolean
        }
    }
}

/** The requisites, direction, or user section to which an uploaded file belongs. */
export type ExchangeDynamicFieldGroup = 'in' | 'out' | 'direction' | 'user'

/** A dynamic route field and, for files, its published upload policy. */
export type ExchangeDynamicField = {
    key: string
    type: string
    required: boolean
    show_label?: boolean
    label?: string
    placeholder?: string
    description?: string
    example?: string
    content_type?: string
    validation?: {
        min_length?: number
        max_length?: number
        error_message?: string
        remove_spaces?: boolean
        has_validator_combination?: boolean
        show_card_brand?: boolean
        qr_wallet_schemes?: string[]
    }
    display_scan_qr?: boolean
    mask?: string
    mask_placeholder?: string
    wallet_validator_type?: string
    options?: Array<Record<string, unknown>>
    file?: {
        allowed_types?: string[]
        allowed_extensions?: string[]
        accept?: string
        max_file_size_mb?: number | null
        max_files?: number | null
    }
    upload?: {
        endpoint: string
        direction_id: number
        field_id: number
        scope: string
        group: ExchangeDynamicFieldGroup
    }
}

/** Dynamic fields grouped by the part of an order form that consumes them. */
export type ExchangeDynamicFields = {
    direction_fields?: ExchangeDynamicField[]
    fields_in?: ExchangeDynamicField[]
    fields_out?: ExchangeDynamicField[]
    user_fields?: ExchangeDynamicField[]
    checkbox_agreements?: Array<Record<string, unknown>>
}

/** Availability and authorization of a single route operation. */
export type RouteCapabilityAction = {
    available: boolean
    authorized?: boolean | null
    method: string
    endpoint: string
    scope: string
    required_scopes_any?: string[]
}

/** A machine-readable requirement for a route field. */
export type RouteCapabilityField = {
    key: string
    required: boolean
    type: string
    source: string
    aliases?: string[]
    alternatives?: string[]
    allowed?: Array<string | number>
    schema?: Record<string, unknown> | unknown[]
}

/** A route's actions, required fields, upload policy, and verification requirements. */
export type RouteCapabilities = {
    version: 'route-capabilities-v1'
    route_id: number
    status: Record<string, unknown>
    actions: Record<string, RouteCapabilityAction>
    amounts: Record<string, unknown>
    rate: Record<string, unknown> & {
        selector_fees: ExchangeSelectorFees & { title: string | null; text: string | null }
    }
    fields: RouteCapabilityField[]
    dynamic_fields?: ExchangeDynamicFields
    requirements?: VerificationRequirements | null
    files?: {
        supported_purposes: Array<'identity_verification' | 'card_verification'>
        upload_intent_endpoint: string
        order_field_upload_endpoint?: string | null
        receipts_endpoint?: string | null
        receipts_allowed?: boolean
    }
    endpoints: Record<string, string> & { status_summary?: string; payment_status?: string }
    snapshot: RouteSnapshot
    operation_contract?: OperationContract
}

/** A fee choice; the server can resolve its scope when it is omitted. */
export type ExchangeSelectedFeeInput = { id: number; scope?: 'common' | 'individual' }

/** A fee choice after the server resolves its scope. */
export type ExchangeSelectedFee = Required<ExchangeSelectedFeeInput>

/** The available fee selection mode and its published options. */
export type ExchangeSelectorFees = {
    mode: 'single' | 'multi'
    options: Array<ExchangeSelectedFee & { name: string; description: string }>
}

/** The route identifier or currency pair used to resolve route details. */
export type RouteSelector = {
    route_id?: number
    direction_id?: number
    from_currency_id?: number
    to_currency_id?: number
    from?: string
    to?: string
}

/** Inputs to the server's exchange calculation; amounts remain decimal strings on output. */
export type ExchangeQuoteInput = {
    route_id?: number
    direction_id?: number
    income_payment_system?: number
    outcome_payment_system?: number
    from_currency_id?: number
    to_currency_id?: number
    from?: string
    to?: string
    from_code?: string
    to_code?: string
    amount?: string | number
    income_amount?: string | number
    city_id?: number
    type_rate?: 0 | 1 | '0' | '1' | 'fixed' | 'floating'
    /** @deprecated Use selected_fees. */
    selected_fee_type?: string
    selected_fees?: ReadonlyArray<ExchangeSelectedFeeInput> | Record<string, unknown>
    /** @deprecated Use selected_fees. */
    selector_fees?: Record<string, unknown>
    checkbox_agreements?: Record<string, unknown>
    /** @deprecated Ignored by the server; use checkbox_agreements. */
    checkbox_fees?: Record<string, unknown>
    card_verification_required?: boolean
    promo_code?: string
}

/** A selectable published rate mode, or the empty legacy JSON array. */
export type ExchangeRateModes =
    | Record<
          string,
          { key?: string; value?: string; display?: string; selected?: boolean; type_rate?: 0 | 1 }
      >
    | []

/** Monetary quote data returned as decimal strings to preserve precision. */
export type ExchangeQuote = {
    route: ExchangeRoute
    selector_fees: ExchangeSelectorFees
    amounts: { give: string; receive: string }
    components: Array<Record<string, unknown>>
    rate: {
        display: string
        value: string
        source?: 'calculation'
        selected?: 'fixed' | 'floating' | null
        modes?: ExchangeRateModes
    }
    base_rate?: {
        display: string | null
        value: string | null
        available?: boolean
        source?: 'direction'
        selected?: 'fixed' | 'floating' | null
        modes?: ExchangeRateModes
        note?: string
    }
    adjustments?: {
        city_id?: number | null
        selected_fee_type?: string | null
        selected_fees?: ExchangeSelectedFee[]
        selector_fees?: unknown[]
        checkbox_fees?: unknown[]
        card_verification_required?: boolean
    }
    promo: { applied: boolean; base_receive_amount: string }
    task_payload: Record<string, unknown>
}

/** A quote and the snapshot needed for an ensuing order or preflight. */
export type QuoteResult = { quote: ExchangeQuote; snapshot: RouteSnapshot }

/** Cash handover selection when the chosen route city enables handover rules. */
export type CityHandoverSelection =
    | { method: 'office'; office_id: number }
    | { method: 'courier'; address: string }
    | { method: 'agreement' }

/** Input shared by order creation, preflight, and sandbox simulation. */
export type ExchangeOrderCreateInput = ExchangeQuoteInput & {
    outcome_amount?: string | number
    receive_amount?: string | number
    /** @deprecated The server uses the API key owner's email. */
    email?: string
    income_account?: string
    outcome_account?: string
    from_requisite?: string
    to_requisite?: string
    fields_in?: Record<string, unknown>
    fields_out?: Record<string, unknown>
    direction_fields?: Record<string, unknown>
    /** File fields carry a list of unexpired, one-time upload tokens. */
    user_fields?: Record<string, unknown>
    extra_out?: Record<string, unknown>
    country?: string | null
    handover?: CityHandoverSelection | null
    device_type?: string
    snapshot?: RouteSnapshot
}

/** The order inputs accepted by preflight and sandbox simulation. */
export type ExchangeOrderPreflightInput = ExchangeOrderCreateInput

/** A preflight decision with field errors, a quote, and required checks. */
export type ExchangeOrderPreflight = {
    allowed: boolean
    can_create_order: boolean
    missing_fields: Array<{ field: string; type: string; message: string }>
    validation_errors: Record<string, string[]>
    validation_issues: ApiIssue[]
    checks: { local: 'passed' | 'failed' | 'not_run'; external: 'deferred' }
    quote: ExchangeQuote
    operation_contract: OperationContract
    requirements: VerificationRequirements
    snapshot: RouteSnapshot
}

/** An order preflight request, exported here for the Orders service. */
export type OrderPreflightInput = ExchangeOrderPreflightInput

/** The result envelope of the order preflight endpoint. */
export type OrderPreflightResult = { preflight: ExchangeOrderPreflight }

/** A sandbox result that never creates a real exchange task. */
export type ExchangeOrderSimulation = {
    id: string
    will_create_order: false
    created_task_id: null
    preflight: ExchangeOrderPreflight
    event_id: string
}

/** A one-time file token bound to one route field and the authenticated integration. */
export type OrderFieldUpload = {
    token: string
    public_id: string
    name: string
    extension: string
    mime_type: string
    size_bytes: number
    expires_at: string
}
