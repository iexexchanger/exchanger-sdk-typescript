import type { CurrencySummary } from '../exchange/models.js'
import type { VerificationRequirements } from '../verification/models.js'

/** An opaque database, public, or tracking identifier accepted by order routes. */
export type OrderReference = string | number

/** The stable key, localized name, and workflow flags of an order state. */
export type OrderState = Readonly<{
    id: number
    key: string
    name: string
    reason?: string | null
    is_final: boolean
    is_payment_flow: boolean
    is_problem: boolean
}>

/** A published state with the installation's display and sorting attributes. */
export type OrderStatusDictionaryItem = OrderState &
    Readonly<{
        color: string | null
        class: string | null
        allows_operator_actions: boolean
        sorting: number
    }>

/** The result of either public or authenticated status-dictionary operation. */
export type OrderStatusesResult = Readonly<{ statuses: readonly OrderStatusDictionaryItem[] }>

/** Public identifiers for correlating an order without its customer details. */
export type OrderIdentity = Readonly<{ public_id: string; tracking_id: string | null }>

/** Exact decimal strings for the exchanged amounts and displayed rate. */
export type OrderAmounts = Readonly<{
    give: string
    receive: string
    rate: string | null
    give_with_commission: string | null
    receive_with_commission: string | null
}>

/** Terms selected when a direction uses physical cash handover. */
export type OrderCashHandover = Readonly<{
    version: 1
    method: 'office' | 'courier' | 'agreement'
    direction_city_id: number
    city_id: number
    office_id: number | null
    office_name: string | null
    /** A courier address is customer data and should be displayed only where needed. */
    address: string | null
}>

/** Current payment window and its expiry policy, measured by server time. */
export type OrderPaymentTiming = Readonly<{
    duration_seconds: number
    started_at: string | null
    expires_at: string | null
    remaining_seconds: number | null
    active: boolean
    overdue: boolean
    action: string
    changes_status_on_expiry: boolean
    processed_at: string | null
    source: string
    version: number
    is_snapshot: boolean
    server_time: string
}>

/** Operator wait and payment windows for an order whose requisites require preparation. */
export type OrderRequestPaymentTiming = Readonly<{
    mode: string
    is_planned: boolean
    requires_operator_plan: boolean
    timer_start: string
    wait_minutes: number
    wait_total_seconds: number
    wait_started_at: string | null
    wait_expires_at: string | null
    wait_remaining_seconds: number | null
    wait_overdue: boolean
    payment_minutes: number
    payment_total_seconds: number
    payment_started_at: string | null
    payment_expires_at: string | null
    payment_remaining_seconds: number | null
    payment_active: boolean
    payment_overdue: boolean
    payment_deadline_action: string
    payment_status_changes_on_expiry: boolean
    payment_deadline_processed_at: string | null
    payment_deadline_version: number
    server_time: string
}>

/** Payment setup retained on an order; addresses and statuses can be customer data. */
export type OrderPayment = Readonly<{
    merchant_provider: string | null
    merchant_status: string | null
    payment_address: string | null
    is_wallet_issued: boolean
    timing: OrderPaymentTiming
    request_timing: OrderRequestPaymentTiming | null
}>

/** An owned order with the complete published sections and extensible installation fields. */
export type Order = Readonly<Record<string, unknown>> &
    Readonly<{
        id: number
        public_id: string
        tracking_id: string | null
        status: OrderState
        cash_handover: OrderCashHandover | null
        amounts: OrderAmounts
        currencies: Readonly<{ from: CurrencySummary | null; to: CurrencySummary | null }>
        direction: Readonly<{ id: number | null; name: string | null }>
        customer: Readonly<{
            email: string | null
            phone: string | null
            from_requisite: string | null
            to_requisite: string | null
        }>
        payment: OrderPayment
        flags: Readonly<{
            is_archive: boolean
            is_frozen: boolean
            is_new_user: boolean
            is_auto_check_payment: boolean
        }>
        timestamps: Readonly<{
            created_at: string | null
            updated_at: string | null
            started_at: string | null
            completed_at: string | null
            archived_at: string | null
        }>
    }>

/** The result of an order write or cancellation action. */
export type OrderResult = Readonly<{ order: Order }>

/** The complete order and the state reported by its status endpoint. */
export type OrderStatus = Readonly<{ status: OrderState; order: Order }>

/** Compact polling data that excludes requisites and other customer fields. */
export type OrderStatusSummary = Readonly<{
    order: OrderIdentity
    status: OrderState
    updated_at: string | null
}>

/** An action advertised for the current order state and API scope. */
export type OrderAction = Readonly<{
    allowed: boolean
    authorized?: boolean | null
    reason?: string | null
    method?: string
    endpoint?: string
    payload?: Readonly<Record<string, unknown>> | null
}>

/** Available actions, transitions, and verification requirements for an order. */
export type OrderActions = Readonly<{
    status: Readonly<Record<string, unknown>>
    allowed_actions: Readonly<Record<string, OrderAction>>
    transitions: readonly Readonly<{ id: number; key: string }>[]
    requirements: VerificationRequirements
}>

/** The result wrapper of the order actions endpoint. */
export type OrderActionsResult = Readonly<{ actions: OrderActions }>

/** The owner's payment declaration; it does not establish provider confirmation. */
export type OrderConfirmInput = Readonly<{
    type: 'paid' | 'unpaid'
    /** @deprecated Attach a receipt with `attachReceipt` instead. */
    income_code?: string
}>

/** A named field in payment requisites that may contain account information. */
export type PaymentInstructionField = Readonly<{
    key: string
    name: string
    value: string
    comment: string | null
}>

/** An external checkout URL available after payment preparation. */
export type CheckoutPaymentDetails = Readonly<{ checkout_url: string }>

/** Destination requisites and any named fields needed to make a transfer. */
export type RequisitesPaymentDetails = Readonly<{
    account: string
    memo: string | null
    bank: string | null
    fields: readonly PaymentInstructionField[]
}>

/** Current payment mode and exact amount; details can remain unavailable while preparing. */
export type PaymentInstructions = Readonly<{
    tracking_id: string
    status: string
    mode: string
    payment_expires_at: string | null
    amount: string
    currency: string | null
    network: string | null
    details: CheckoutPaymentDetails | RequisitesPaymentDetails | null
}>

/** The result of reading or preparing the payment instructions. */
export type PaymentInstructionsResult = Readonly<{ payment_instructions: PaymentInstructions }>

/** The provider's latest recorded payment state. */
export type ProviderPaymentStatus = Readonly<{
    key: string
    value: number
    updated_at: string | null
}>

/** A recorded stage in the provider payment timeline. */
export type PaymentTimelineItem = Readonly<{
    key: string
    status_value: number | null
    state: 'todo' | 'active' | 'done' | 'warning' | 'error'
    occurred_at: string | null
}>

/** Payment progress independent of the owner's paid or unpaid declaration. */
export type PaymentProgress = Readonly<{
    checking: boolean
    provider_confirmed: boolean
    provider_confirmed_at: string | null
    current_status: ProviderPaymentStatus | null
    timeline: readonly PaymentTimelineItem[]
    timeline_truncated: boolean
}>

/** Provider confirmation and timeline associated with an order identity. */
export type OrderPaymentStatus = Readonly<{ order: OrderIdentity; payment: PaymentProgress }>

/** Metadata for an attached receipt; the file content is not returned. */
export type Receipt = Readonly<{
    id: number
    mime_type: string | null
    size_bytes: number | null
    created_at: string | null
}>

/** An ID-based receipt page and the cursor to pass to the next call. */
export type ReceiptPage = Readonly<{ receipts: readonly Receipt[]; next_after_id: number | null }>

/** Receipt list controls; `after_id` is the previous page's `next_after_id`. */
export type ReceiptQuery = Readonly<{ after_id?: number; limit?: number }>

/** The result wrapper after one receipt has been attached. */
export type ReceiptResult = Readonly<{ receipt: Receipt }>
