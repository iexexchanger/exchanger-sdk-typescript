import type {
    CurrencySummary,
    ExchangeOrderPreflight,
    ExchangeQuote,
    ExchangeRoute,
    ExchangeRouteDetail,
    OperationContract,
    OrderFieldUpload,
    PaymentSystem,
    QuoteResult,
    RouteCapabilities,
    RouteSnapshot,
} from './models.js'
import { hasRequirements } from '../verification/guards.js'

/** Narrows a decoded JSON object without trusting its declared TypeScript shape. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Checks IDs before they can silently lose precision in a JavaScript number. */
function isPositiveId(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Money is represented by decimal strings so the SDK never rounds it. */
function isDecimal(value: unknown): value is string {
    return typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)
}

/** Applies a named-property predicate without interpreting extensible values. */
function valuesMatch(value: Record<string, unknown>, predicate: (item: unknown) => boolean): boolean {
    return Object.values(value).every(predicate)
}

/** Checks the source or destination currency when a route includes it. */
function isCurrencySummary(value: unknown): value is CurrencySummary {
    return (
        isRecord(value) &&
        isPositiveId(value.id) &&
        typeof value.decimal === 'number' &&
        Number.isInteger(value.decimal) &&
        value.decimal >= 0
    )
}

/** Checks the published fee selector without interpreting future option fields. */
function isSelectorFees(value: unknown): boolean {
    return (
        isRecord(value) &&
        (value.mode === 'single' || value.mode === 'multi') &&
        Array.isArray(value.options) &&
        value.options.every(
            (option: unknown) =>
                isRecord(option) &&
                isPositiveId(option.id) &&
                (option.scope === 'common' || option.scope === 'individual') &&
                typeof option.name === 'string' &&
                typeof option.description === 'string',
        )
    )
}

/** Capability descriptions are required even when the installation has no text. */
function isCapabilitySelectorFees(value: unknown): boolean {
    return (
        isRecord(value) &&
        isSelectorFees(value) &&
        (value.title === null || typeof value.title === 'string') &&
        (value.text === null || typeof value.text === 'string')
    )
}

/** Validates only stable route fields; installation-specific fields remain extensible. */
export function isExchangeRoute(value: unknown): value is ExchangeRoute {
    return (
        isRecord(value) &&
        isPositiveId(value.id) &&
        typeof value.status === 'number' &&
        Number.isInteger(value.status) &&
        typeof value.is_enabled === 'boolean' &&
        (value.from === undefined || value.from === null || isCurrencySummary(value.from)) &&
        (value.to === undefined || value.to === null || isCurrencySummary(value.to))
    )
}

/** Rejects malformed catalog lists before returning a typed payment system. */
export function isPaymentSystem(value: unknown): value is PaymentSystem {
    return (
        isRecord(value) &&
        isPositiveId(value.id) &&
        value.type === 'payment_system' &&
        typeof value.name === 'string' &&
        isRecord(value.payment) &&
        isPositiveId(value.payment.id) &&
        typeof value.payment.name === 'string' &&
        isRecord(value.currency) &&
        isPositiveId(value.currency.id) &&
        typeof value.currency.code === 'string'
    )
}

/** Checks an expiring snapshot and its route binding. */
export function isRouteSnapshot(value: unknown, routeId?: number): value is RouteSnapshot {
    return (
        isRecord(value) &&
        typeof value.version === 'string' &&
        value.version.length > 0 &&
        isPositiveId(value.route_id) &&
        (routeId === undefined || value.route_id === routeId) &&
        typeof value.hash === 'string' &&
        value.hash.length > 0 &&
        typeof value.expiry_signature === 'string' &&
        value.expiry_signature.length > 0 &&
        typeof value.generated_at === 'string' &&
        typeof value.expires_at === 'string'
    )
}

/** Checks the operation's required core and binds both route references to one direction. */
function isOperationContract(value: unknown, routeId: number): value is OperationContract {
    return (
        isRecord(value) &&
        typeof value.version === 'string' &&
        value.version.length > 0 &&
        isExchangeRoute(value.route) &&
        value.route.id === routeId &&
        isRecord(value.operation) &&
        isRouteSnapshot(value.snapshot, routeId) &&
        isRecord(value.contract)
    )
}

/** Verifies that route detail contains callable endpoints and its direction. */
export function isExchangeRouteDetail(value: unknown): value is ExchangeRouteDetail {
    return (
        isRecord(value) &&
        isExchangeRoute(value.route) &&
        isRecord(value.operation) &&
        isRecord(value.contract) &&
        (value.snapshot === undefined || isRouteSnapshot(value.snapshot, value.route.id)) &&
        (value.operation_contract === undefined ||
            isOperationContract(value.operation_contract, value.route.id))
    )
}

/** Checks the documented route binding and structural capability fields. */
export function isRouteCapabilitiesResult(value: unknown): value is { capabilities: RouteCapabilities } {
    if (!isRecord(value) || !isRecord(value.capabilities)) {
        return false
    }

    const capabilities = value.capabilities
    return (
        capabilities.version === 'route-capabilities-v1' &&
        isPositiveId(capabilities.route_id) &&
        isRecord(capabilities.status) &&
        isRecord(capabilities.actions) &&
        valuesMatch(
            capabilities.actions,
            (action) =>
                isRecord(action) &&
                typeof action.available === 'boolean' &&
                typeof action.method === 'string' &&
                typeof action.endpoint === 'string' &&
                typeof action.scope === 'string',
        ) &&
        isRecord(capabilities.amounts) &&
        isRecord(capabilities.rate) &&
        isCapabilitySelectorFees(capabilities.rate.selector_fees) &&
        Array.isArray(capabilities.fields) &&
        capabilities.fields.every(
            (field: unknown) =>
                isRecord(field) &&
                typeof field.key === 'string' &&
                typeof field.required === 'boolean' &&
                typeof field.type === 'string' &&
                typeof field.source === 'string',
        ) &&
        isRecord(capabilities.endpoints) &&
        valuesMatch(capabilities.endpoints, (endpoint) => typeof endpoint === 'string') &&
        isRouteSnapshot(capabilities.snapshot, capabilities.route_id) &&
        (capabilities.dynamic_fields === undefined || isRecord(capabilities.dynamic_fields)) &&
        (capabilities.files === undefined || isRecord(capabilities.files)) &&
        (capabilities.operation_contract === undefined ||
            isOperationContract(capabilities.operation_contract, capabilities.route_id)) &&
        (capabilities.requirements === undefined ||
            capabilities.requirements === null ||
            hasRequirements({ requirements: capabilities.requirements }))
    )
}

/** Validates the amounts and route on which an order or quote depends. */
export function isExchangeQuote(value: unknown): value is ExchangeQuote {
    return (
        isRecord(value) &&
        isExchangeRoute(value.route) &&
        isRecord(value.amounts) &&
        isDecimal(value.amounts.give) &&
        isDecimal(value.amounts.receive) &&
        isSelectorFees(value.selector_fees) &&
        Array.isArray(value.components) &&
        value.components.every(isRecord) &&
        isRecord(value.rate) &&
        typeof value.rate.display === 'string' &&
        isDecimal(value.rate.value) &&
        isRecord(value.promo) &&
        typeof value.promo.applied === 'boolean' &&
        isDecimal(value.promo.base_receive_amount) &&
        isRecord(value.task_payload)
    )
}

/** Rejects a quote whose snapshot belongs to a different direction. */
export function isQuoteResult(value: unknown): value is QuoteResult {
    return (
        isRecord(value) &&
        isExchangeQuote(value.quote) &&
        isRouteSnapshot(value.snapshot, value.quote.route.id)
    )
}

/** Checks the decision and critical quote/snapshot fields of a preflight result. */
export function isExchangeOrderPreflight(value: unknown): value is ExchangeOrderPreflight {
    return (
        isRecord(value) &&
        typeof value.allowed === 'boolean' &&
        typeof value.can_create_order === 'boolean' &&
        Array.isArray(value.missing_fields) &&
        value.missing_fields.every(
            (field: unknown) =>
                isRecord(field) &&
                typeof field.field === 'string' &&
                typeof field.type === 'string' &&
                typeof field.message === 'string',
        ) &&
        isRecord(value.validation_errors) &&
        valuesMatch(
            value.validation_errors,
            (messages) =>
                Array.isArray(messages) && messages.every((message) => typeof message === 'string'),
        ) &&
        Array.isArray(value.validation_issues) &&
        value.validation_issues.every(
            (issue: unknown) =>
                isRecord(issue) &&
                (issue.field === null || typeof issue.field === 'string') &&
                typeof issue.code === 'string' &&
                typeof issue.message === 'string',
        ) &&
        isRecord(value.checks) &&
        ['passed', 'failed', 'not_run'].includes(String(value.checks.local)) &&
        value.checks.external === 'deferred' &&
        isExchangeQuote(value.quote) &&
        isOperationContract(value.operation_contract, value.quote.route.id) &&
        hasRequirements({ requirements: value.requirements }) &&
        isRouteSnapshot(value.snapshot, value.quote.route.id)
    )
}

/** Sandbox success must explicitly say it created no task. */
export function isSimulationResult(value: unknown): value is {
    simulation: {
        id: string
        will_create_order: false
        created_task_id: null
        preflight: ExchangeOrderPreflight
        event_id: string
    }
} {
    if (!isRecord(value) || !isRecord(value.simulation)) {
        return false
    }

    const simulation = value.simulation
    return (
        typeof simulation.id === 'string' &&
        simulation.id.length > 0 &&
        simulation.will_create_order === false &&
        simulation.created_task_id === null &&
        isExchangeOrderPreflight(simulation.preflight) &&
        typeof simulation.event_id === 'string' &&
        simulation.event_id.length > 0
    )
}

/** A successful upload must provide a usable one-time field token. */
export function isFieldUploadResult(value: unknown): value is { file: OrderFieldUpload } {
    if (!isRecord(value) || !isRecord(value.file)) {
        return false
    }

    const file = value.file
    return (
        typeof file.token === 'string' &&
        file.token.length > 0 &&
        typeof file.public_id === 'string' &&
        file.public_id.length > 0 &&
        typeof file.name === 'string' &&
        typeof file.extension === 'string' &&
        typeof file.mime_type === 'string' &&
        typeof file.size_bytes === 'number' &&
        Number.isSafeInteger(file.size_bytes) &&
        file.size_bytes >= 0 &&
        typeof file.expires_at === 'string'
    )
}
