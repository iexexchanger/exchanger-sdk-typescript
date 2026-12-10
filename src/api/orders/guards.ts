import { isExchangeOrderPreflight } from '../exchange/guards.js'
import type { CurrencySummary } from '../exchange/models.js'
import type { OrderPreflightResult } from '../exchange/models.js'
import type {
    Order,
    OrderActionsResult,
    OrderCashHandover,
    OrderPayment,
    OrderPaymentTiming,
    OrderRequestPaymentTiming,
    OrderPaymentStatus,
    OrderResult,
    OrderState,
    OrderStatus,
    OrderStatusesResult,
    OrderStatusSummary,
    PaymentInstructionsResult,
    ReceiptPage,
    ReceiptResult,
} from './models.js'

/** Narrows one JSON object without trusting its declared TypeScript shape. */
function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Checks integer IDs without allowing JavaScript precision loss. */
function isPositiveId(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Checks a nonempty stable identifier. An empty tracking ID remains valid separately. */
function isNonemptyString(value: unknown): value is string {
    return typeof value === 'string' && value.length > 0
}

/** The API represents money as decimal strings, never binary floating point. */
function isDecimal(value: unknown): value is string {
    return typeof value === 'string' && /^-?\d+(?:\.\d+)?$/u.test(value)
}

/** Checks nullable wire strings without coercing missing fields. */
function isNullableString(value: unknown): value is string | null {
    return value === null || typeof value === 'string'
}

/** Checks optional nullable wire strings without accepting a malformed present value. */
function isOptionalNullableString(value: Record<string, unknown>, key: string): boolean {
    return value[key] === undefined || isNullableString(value[key])
}

/** Checks representable integral wire numbers, including zero and negative values. */
function isSafeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value)
}

/** Checks nullable integer values without allowing precision loss. */
function isNullableInteger(value: unknown): value is number | null {
    return value === null || isSafeInteger(value)
}

/** Checks a published currency summary, including optional display fields when present. */
function isCurrencySummary(value: unknown): value is CurrencySummary {
    return (
        isObject(value) &&
        isPositiveId(value.id) &&
        isSafeInteger(value.decimal) &&
        value.decimal >= 0 &&
        ['payment', 'code', 'designation', 'small_code', 'network', 'network_out'].every((key) =>
            isOptionalNullableString(value, key),
        )
    )
}

/** Checks the versioned historical terms before exposing a possible customer address. */
function isCashHandover(value: unknown): value is OrderCashHandover {
    return (
        isObject(value) &&
        value.version === 1 &&
        (value.method === 'office' || value.method === 'courier' || value.method === 'agreement') &&
        isPositiveId(value.direction_city_id) &&
        isPositiveId(value.city_id) &&
        isNullableInteger(value.office_id) &&
        isNullableString(value.office_name) &&
        isNullableString(value.address)
    )
}

/** Checks every required field of the server clock and active payment window. */
function isPaymentTiming(value: unknown): value is OrderPaymentTiming {
    return (
        isObject(value) &&
        isSafeInteger(value.duration_seconds) &&
        isNullableString(value.started_at) &&
        isNullableString(value.expires_at) &&
        isNullableInteger(value.remaining_seconds) &&
        typeof value.active === 'boolean' &&
        typeof value.overdue === 'boolean' &&
        typeof value.action === 'string' &&
        typeof value.changes_status_on_expiry === 'boolean' &&
        isNullableString(value.processed_at) &&
        typeof value.source === 'string' &&
        isSafeInteger(value.version) &&
        typeof value.is_snapshot === 'boolean' &&
        typeof value.server_time === 'string'
    )
}

/** Checks the optional operator and payment windows as one complete published object. */
function isRequestPaymentTiming(value: unknown): value is OrderRequestPaymentTiming {
    return (
        isObject(value) &&
        typeof value.mode === 'string' &&
        typeof value.is_planned === 'boolean' &&
        typeof value.requires_operator_plan === 'boolean' &&
        typeof value.timer_start === 'string' &&
        isSafeInteger(value.wait_minutes) &&
        isSafeInteger(value.wait_total_seconds) &&
        isNullableString(value.wait_started_at) &&
        isNullableString(value.wait_expires_at) &&
        isNullableInteger(value.wait_remaining_seconds) &&
        typeof value.wait_overdue === 'boolean' &&
        isSafeInteger(value.payment_minutes) &&
        isSafeInteger(value.payment_total_seconds) &&
        isNullableString(value.payment_started_at) &&
        isNullableString(value.payment_expires_at) &&
        isNullableInteger(value.payment_remaining_seconds) &&
        typeof value.payment_active === 'boolean' &&
        typeof value.payment_overdue === 'boolean' &&
        typeof value.payment_deadline_action === 'string' &&
        typeof value.payment_status_changes_on_expiry === 'boolean' &&
        isNullableString(value.payment_deadline_processed_at) &&
        isSafeInteger(value.payment_deadline_version) &&
        typeof value.server_time === 'string'
    )
}

/** Checks payment identifiers and both nested timing contracts. */
function isPayment(value: unknown): value is OrderPayment {
    return (
        isObject(value) &&
        isNullableString(value.merchant_provider) &&
        isNullableString(value.merchant_status) &&
        isNullableString(value.payment_address) &&
        typeof value.is_wallet_issued === 'boolean' &&
        isPaymentTiming(value.timing) &&
        (value.request_timing === null || isRequestPaymentTiming(value.request_timing))
    )
}

/** Checks the stable fields needed to understand an order state. */
export function isOrderState(value: unknown): value is OrderState {
    return (
        isObject(value) &&
        isPositiveId(value.id) &&
        isNonemptyString(value.key) &&
        typeof value.name === 'string' &&
        typeof value.is_final === 'boolean' &&
        typeof value.is_payment_flow === 'boolean' &&
        typeof value.is_problem === 'boolean' &&
        (value.reason === undefined || value.reason === null || typeof value.reason === 'string')
    )
}

/** Prevents a malformed dictionary from appearing as usable localized status data. */
export function isOrderStatusesResult(value: unknown): value is OrderStatusesResult {
    return (
        isObject(value) &&
        Array.isArray(value.statuses) &&
        value.statuses.every((status: unknown) => {
            if (!isObject(status)) {
                return false
            }

            const color = status.color
            const cssClass = status.class
            const allowsOperatorActions = status.allows_operator_actions
            const sorting = status.sorting
            return (
                isOrderState(status) &&
                (color === null || typeof color === 'string') &&
                (cssClass === null || typeof cssClass === 'string') &&
                typeof allowsOperatorActions === 'boolean' &&
                typeof sorting === 'number' &&
                Number.isSafeInteger(sorting)
            )
        })
    )
}

/** Validates every published order section while leaving additional installation fields extensible. */
export function isOrder(value: unknown): value is Order {
    if (
        !isObject(value) ||
        !isObject(value.amounts) ||
        !isObject(value.currencies) ||
        !isObject(value.direction) ||
        !isObject(value.customer) ||
        !isObject(value.flags) ||
        !isObject(value.timestamps)
    ) {
        return false
    }

    const amounts = value.amounts
    const currencies = value.currencies
    const direction = value.direction
    const customer = value.customer
    const flags = value.flags
    const timestamps = value.timestamps
    return (
        isPositiveId(value.id) &&
        isNonemptyString(value.public_id) &&
        (value.tracking_id === null || typeof value.tracking_id === 'string') &&
        isOrderState(value.status) &&
        (value.cash_handover === null || isCashHandover(value.cash_handover)) &&
        isDecimal(amounts.give) &&
        isDecimal(amounts.receive) &&
        (amounts.rate === null || typeof amounts.rate === 'string') &&
        (amounts.give_with_commission === null || isDecimal(amounts.give_with_commission)) &&
        (amounts.receive_with_commission === null || isDecimal(amounts.receive_with_commission)) &&
        (currencies.from === null || isCurrencySummary(currencies.from)) &&
        (currencies.to === null || isCurrencySummary(currencies.to)) &&
        isNullableInteger(direction.id) &&
        isNullableString(direction.name) &&
        isNullableString(customer.email) &&
        isNullableString(customer.phone) &&
        isNullableString(customer.from_requisite) &&
        isNullableString(customer.to_requisite) &&
        isPayment(value.payment) &&
        typeof flags.is_archive === 'boolean' &&
        typeof flags.is_frozen === 'boolean' &&
        typeof flags.is_new_user === 'boolean' &&
        typeof flags.is_auto_check_payment === 'boolean' &&
        isNullableString(timestamps.created_at) &&
        isNullableString(timestamps.updated_at) &&
        isNullableString(timestamps.started_at) &&
        isNullableString(timestamps.completed_at) &&
        isNullableString(timestamps.archived_at)
    )
}

/** Checks every order in a collection before exposing it as a typed list. */
export function isOrderList(value: unknown): value is readonly Order[] {
    return Array.isArray(value) && value.every(isOrder)
}

/** Checks the order wrapper used by writes and cancellation actions. */
export function isOrderResult(value: unknown): value is OrderResult {
    return isObject(value) && isOrder(value.order)
}

/** Checks the complete order and state returned by status polling. */
export function isOrderStatus(value: unknown): value is OrderStatus {
    return isObject(value) && isOrderState(value.status) && isOrder(value.order)
}

/** Checks compact polling data without requiring sensitive order fields. */
export function isOrderStatusSummary(value: unknown): value is OrderStatusSummary {
    return (
        isObject(value) &&
        isObject(value.order) &&
        isNonemptyString(value.order.public_id) &&
        (value.order.tracking_id === null || typeof value.order.tracking_id === 'string') &&
        isOrderState(value.status) &&
        (value.updated_at === null || typeof value.updated_at === 'string')
    )
}

/** Checks the preflight decision using the shared exchange contract guard. */
export function isOrderPreflightResult(value: unknown): value is OrderPreflightResult {
    return isObject(value) && isExchangeOrderPreflight(value.preflight)
}

/** Checks the decision fields that callers can read from order requirements. */
function isVerificationStatus(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.key === 'string' &&
        typeof value.label === 'string' &&
        typeof value.is_final_approved === 'boolean' &&
        (value.id === undefined || isNullableInteger(value.id)) &&
        (value.verification_id === undefined || isSafeInteger(value.verification_id)) &&
        (value.verification_uuid === undefined || typeof value.verification_uuid === 'string')
    )
}

/** Checks optional card-photo limits before exposing them as numeric fields. */
function isAdditionalPhotos(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.enabled === 'boolean' &&
        isSafeInteger(value.max_count) &&
        isSafeInteger(value.max_file_size_mb) &&
        Array.isArray(value.accepted_mime_types) &&
        value.accepted_mime_types.every((mime: unknown) => typeof mime === 'string')
    )
}

/** Checks the complete typed identity and card policy embedded in an action map. */
function isVerificationRequirements(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.identity) || !isObject(value.card)) {
        return false
    }

    const identity = value.identity
    const card = value.card
    return (
        (value.route_id === undefined || isNullableInteger(value.route_id)) &&
        (value.order === undefined || value.order === null || isObject(value.order)) &&
        (value.files === undefined || value.files === null || isObject(value.files)) &&
        typeof identity.required === 'boolean' &&
        isOptionalNullableString(identity, 'mode') &&
        isOptionalNullableString(identity, 'description') &&
        isVerificationStatus(identity.current) &&
        typeof identity.create_endpoint === 'string' &&
        (identity.blocks_payment === undefined || typeof identity.blocks_payment === 'boolean') &&
        (identity.can_submit === undefined || typeof identity.can_submit === 'boolean') &&
        (identity.flow === undefined || typeof identity.flow === 'string') &&
        typeof card.required === 'boolean' &&
        (card.mode === undefined || isNullableInteger(card.mode)) &&
        isOptionalNullableString(card, 'description') &&
        (card.settings === undefined || card.settings === null || isObject(card.settings)) &&
        (card.additional_photos === undefined || isAdditionalPhotos(card.additional_photos)) &&
        isVerificationStatus(card.current) &&
        typeof card.create_endpoint === 'string' &&
        (card.blocks_payment === undefined || typeof card.blocks_payment === 'boolean') &&
        (card.can_submit === undefined || typeof card.can_submit === 'boolean')
    )
}

/** Checks the action map and transitions that drive a caller's next request. */
export function isOrderActionsResult(value: unknown): value is OrderActionsResult {
    if (!isObject(value) || !isObject(value.actions)) {
        return false
    }

    const actions = value.actions
    return (
        isObject(actions.status) &&
        isObject(actions.allowed_actions) &&
        Object.values(actions.allowed_actions).every(
            (action: unknown) =>
                isObject(action) &&
                typeof action.allowed === 'boolean' &&
                (action.authorized === undefined ||
                    action.authorized === null ||
                    typeof action.authorized === 'boolean') &&
                (action.reason === undefined || isNullableString(action.reason)) &&
                (action.method === undefined || typeof action.method === 'string') &&
                (action.endpoint === undefined || typeof action.endpoint === 'string') &&
                (action.payload === undefined || action.payload === null || isObject(action.payload)),
        ) &&
        Array.isArray(actions.transitions) &&
        actions.transitions.every(
            (transition: unknown) =>
                isObject(transition) && isPositiveId(transition.id) && isNonemptyString(transition.key),
        ) &&
        isVerificationRequirements(actions.requirements)
    )
}

/** Validates the fields a payer needs before reading payment instructions. */
export function isPaymentInstructionsResult(value: unknown): value is PaymentInstructionsResult {
    if (!isObject(value) || !isObject(value.payment_instructions)) {
        return false
    }

    const instructions = value.payment_instructions
    if (
        typeof instructions.tracking_id !== 'string' ||
        !isNonemptyString(instructions.status) ||
        !isNonemptyString(instructions.mode) ||
        !isDecimal(instructions.amount) ||
        (instructions.payment_expires_at !== null && typeof instructions.payment_expires_at !== 'string') ||
        (instructions.currency !== null && typeof instructions.currency !== 'string') ||
        (instructions.network !== null && typeof instructions.network !== 'string')
    ) {
        return false
    }

    const details = instructions.details
    if (details === null) {
        return true
    }
    if (!isObject(details)) {
        return false
    }
    if (instructions.mode === 'checkout') {
        return isNonemptyString(details.checkout_url)
    }
    if (instructions.mode === 'requisites') {
        return (
            isNonemptyString(details.account) &&
            isNullableString(details.memo) &&
            isNullableString(details.bank) &&
            Array.isArray(details.fields) &&
            details.fields.every(
                (field: unknown) =>
                    isObject(field) &&
                    typeof field.key === 'string' &&
                    typeof field.name === 'string' &&
                    typeof field.value === 'string' &&
                    (field.comment === null || typeof field.comment === 'string'),
            )
        )
    }
    return false
}

/** Preparation acknowledges state only; transfer details must still be absent. */
export function isPaymentPreparationResult(value: unknown): value is PaymentInstructionsResult {
    return isPaymentInstructionsResult(value) && value.payment_instructions.details === null
}

/** Distinguishes provider confirmation from the owner's payment declaration. */
export function isOrderPaymentStatus(value: unknown): value is OrderPaymentStatus {
    if (!isObject(value) || !isObject(value.order) || !isObject(value.payment)) {
        return false
    }

    const payment = value.payment
    return (
        isNonemptyString(value.order.public_id) &&
        (value.order.tracking_id === null || typeof value.order.tracking_id === 'string') &&
        typeof payment.checking === 'boolean' &&
        typeof payment.provider_confirmed === 'boolean' &&
        (payment.provider_confirmed_at === null || typeof payment.provider_confirmed_at === 'string') &&
        (payment.current_status === null ||
            (isObject(payment.current_status) &&
                isNonemptyString(payment.current_status.key) &&
                typeof payment.current_status.value === 'number' &&
                Number.isSafeInteger(payment.current_status.value) &&
                isNullableString(payment.current_status.updated_at))) &&
        Array.isArray(payment.timeline) &&
        payment.timeline.every(
            (item: unknown) =>
                isObject(item) &&
                isNonemptyString(item.key) &&
                (item.status_value === null ||
                    (typeof item.status_value === 'number' && Number.isSafeInteger(item.status_value))) &&
                (item.state === 'todo' ||
                    item.state === 'active' ||
                    item.state === 'done' ||
                    item.state === 'warning' ||
                    item.state === 'error') &&
                (item.occurred_at === null || typeof item.occurred_at === 'string'),
        ) &&
        typeof payment.timeline_truncated === 'boolean'
    )
}

/** Checks one stored receipt and its nullable file metadata. */
function isReceipt(value: unknown): boolean {
    return (
        isObject(value) &&
        isPositiveId(value.id) &&
        isNullableString(value.mime_type) &&
        isNullableInteger(value.size_bytes) &&
        isNullableString(value.created_at)
    )
}

/** A receipt result must identify a stored attachment. */
export function isReceiptResult(value: unknown): value is ReceiptResult {
    return isObject(value) && isReceipt(value.receipt)
}

/** A missing receipt cursor is invalid; explicit null means pagination has ended. */
export function isReceiptPage(value: unknown): value is ReceiptPage {
    return (
        isObject(value) &&
        Array.isArray(value.receipts) &&
        value.receipts.every(isReceipt) &&
        (value.next_after_id === null || isPositiveId(value.next_after_id))
    )
}
