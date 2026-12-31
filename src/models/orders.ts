import {
    shape,
    dictionary,
    emptyList,
    either,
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
    type Model,
} from '../internal/guards.js'
import { dateTime } from '../internal/values.js'
import { requirements } from './verification.js'
import { currency } from './exchange.js'

const stateFields = {
    id: integer,
    key: text,
    name: text,
    is_final: flag,
    is_payment_flow: flag,
    is_problem: flag,
}
const state = shape(stateFields, { reason: nullable(text) })
const entry = shape({
    ...stateFields,
    color: nullable(text),
    class: nullable(text),
    allows_operator_actions: flag,
    sorting: integer,
})
export const statuses = shape({ statuses: list(entry) })
const timing = shape({
    duration_seconds: integer,
    started_at: nullable(text),
    expires_at: nullable(text),
    remaining_seconds: nullable(integer),
    active: flag,
    overdue: flag,
    action: text,
    changes_status_on_expiry: flag,
    processed_at: nullable(text),
    source: text,
    version: integer,
    is_snapshot: flag,
    server_time: text,
})
const requestTiming = shape({
    mode: text,
    is_planned: flag,
    requires_operator_plan: flag,
    timer_start: text,
    wait_minutes: integer,
    wait_total_seconds: integer,
    wait_started_at: nullable(text),
    wait_expires_at: nullable(text),
    wait_remaining_seconds: nullable(integer),
    wait_overdue: flag,
    payment_minutes: integer,
    payment_total_seconds: integer,
    payment_started_at: nullable(text),
    payment_expires_at: nullable(text),
    payment_remaining_seconds: nullable(integer),
    payment_active: flag,
    payment_overdue: flag,
    payment_deadline_action: text,
    payment_status_changes_on_expiry: flag,
    payment_deadline_processed_at: nullable(text),
    payment_deadline_version: integer,
    server_time: text,
})
const handover = shape({
    version: oneOf(1),
    method: oneOf('office', 'courier', 'agreement'),
    direction_city_id: positive,
    city_id: positive,
    office_id: nullable(positive),
    office_name: nullable(text),
    address: nullable(text),
})
const identity = { public_id: text, tracking_id: nullable(text) }
export const isOrder = shape({
    id: positive,
    ...identity,
    cash_handover: nullable(handover),
    status: state,
    amounts: shape({
        give: decimal,
        receive: decimal,
        rate: nullable(text),
        give_with_commission: nullable(decimal),
        receive_with_commission: nullable(decimal),
    }),
    currencies: shape({ from: nullable(currency), to: nullable(currency) }),
    direction: shape({ id: nullable(integer), name: nullable(text) }),
    customer: shape({
        email: nullable(text),
        phone: nullable(text),
        from_requisite: nullable(text),
        to_requisite: nullable(text),
    }),
    payment: shape({
        merchant_provider: nullable(text),
        merchant_status: nullable(text),
        payment_address: nullable(text),
        is_wallet_issued: flag,
        timing,
        request_timing: nullable(requestTiming),
    }),
    flags: shape({ is_archive: flag, is_frozen: flag, is_new_user: flag, is_auto_check_payment: flag }),
    timestamps: shape({
        created_at: nullable(text),
        updated_at: nullable(text),
        started_at: nullable(text),
        completed_at: nullable(text),
        archived_at: nullable(text),
    }),
})
export const orderResult = shape({ order: isOrder })
export const statusResult = shape({ order: isOrder, status: state })
export const orderSummary = shape({ order: shape(identity), status: state, updated_at: nullable(text) })
// The current state can allow an action even when this credential lacks its scope.
// Keep the two flags separate so a UI can explain why the action is unavailable.
const orderAction = shape(
    { allowed: flag },
    {
        authorized: flag,
        reason: oneOf('expired', 'unavailable', 'verification_required', null),
        method: text,
        endpoint: text,
        payload: either(record, emptyList),
    },
)
export const isOrderActionsResult = shape({
    actions: shape({
        status: record,
        allowed_actions: dictionary(orderAction),
        transitions: list(shape({}, { id: integer, key: text })),
        requirements,
    }),
})
const paymentProgress = shape({
    order: shape(identity),
    payment: shape({
        checking: flag,
        provider_confirmed: flag,
        provider_confirmed_at: nullable(dateTime),
        current_status: nullable(shape({ key: text, value: integer, updated_at: nullable(text) })),
        timeline: list(
            shape({
                key: text,
                status_value: nullable(integer),
                state: oneOf('todo', 'active', 'done', 'warning', 'error'),
                occurred_at: nullable(text),
            }),
        ),
        timeline_truncated: flag,
    }),
})
// The provider event records both confirmation and its timestamp. A customer
// declaration or an active check alone cannot establish that event.
export const isOrderPaymentStatus = where(
    paymentProgress,
    ({ payment }) => payment.provider_confirmed === (payment.provider_confirmed_at !== null),
)
const receipt = shape({
    id: positive,
    mime_type: nullable(text),
    size_bytes: nullable(count),
    created_at: nullable(text),
})
export const receiptList = shape({ receipts: list(receipt), next_after_id: nullable(positive) })
export const receiptResult = shape({ receipt })
const details = shape({
    account: text,
    memo: nullable(text),
    bank: nullable(text),
    fields: list(shape({ key: text, name: text, value: text, comment: nullable(text) })),
})
const instructionFields = {
    tracking_id: text,
    status: oneOf(
        'ready',
        'expired',
        'unavailable',
        'verification_required',
        'awaiting_operator',
        'pending',
        'not_prepared',
    ),
    mode: oneOf('none', 'checkout', 'requisites'),
    payment_expires_at: nullable(text),
    amount: decimal,
    currency: nullable(text),
    network: nullable(text),
}
// Keep the mode and payload together so checking mode narrows details in TypeScript.
// A pending payment can have a mode before checkout or account details are available.
const instructions = either(
    shape({ ...instructionFields, mode: oneOf('none'), details: oneOf(null) }),
    either(
        shape({
            ...instructionFields,
            mode: oneOf('checkout'),
            details: nullable(shape({ checkout_url: text })),
        }),
        shape({ ...instructionFields, mode: oneOf('requisites'), details: nullable(details) }),
    ),
)
export const instructionResult = shape({ payment_instructions: instructions })
export const preparationResult = shape({
    payment_instructions: shape({ ...instructionFields, details: oneOf(null) }),
})

/**
 * Full order visible to its owner, including monetary strings and private payment data.
 * The historical rate may be formatted for display. Use give and receive for exact amounts.
 */
export type Order = Model<typeof isOrder>

/**
 * Current order state including an optional reason for the transition.
 * Use the machine key and state flags for decisions and the name for localized display.
 */
export type OrderState = Model<typeof state>

/**
 * Localized entry in the public or authenticated status dictionary.
 * Presentation attributes and operator permissions can vary across installations.
 */
export type StatusEntry = Model<typeof entry>

/**
 * Lightweight polling response excluding customer and payment details.
 * The public and tracking identifiers let callers reconcile this state with their local order.
 */
export type OrderSummary = Model<typeof orderSummary>

/**
 * Decision for a single order action. Availability depends on the current order state.
 * The optional authorized flag describes this credential's permission for that action.
 */
export type OrderAction = Model<typeof orderAction>

/**
 * Action availability and verification requirements returned for this order.
 * Availability can change after another action, so refresh the record after a rejected request.
 */
export type OrderActions = Model<typeof isOrderActionsResult>['actions']

/**
 * Provider confirmation and the bounded payment timeline.
 * The truncation flag indicates whether earlier timeline entries were omitted by the server.
 */
export type PaymentStatus = Model<typeof isOrderPaymentStatus>

/**
 * Current payment mode and checkout or requisites details when available.
 * Handle unavailable and verification-required states before attempting to read details.
 */
export type PaymentInstructions = Model<typeof instructions>

/**
 * Preparation acknowledges a request without exposing usable payment details.
 * Fetch current instructions in a separate read once preparation completes.
 */
export type PreparedPayment = Model<typeof preparationResult>['payment_instructions']

/**
 * File metadata for an order receipt. The uploaded bytes are never returned.
 * Use its identifier to reconcile a replayed upload with previously recorded metadata.
 */
export type Receipt = Model<typeof receipt>

/**
 * Receipt batch with the next exclusive identifier for polling.
 * Pass a non-null next_after_id as after_id to continue without duplicating the current batch.
 */
export type ReceiptBatch = Model<typeof receiptList>
