import type {
    PartnerClientIdentity,
    PartnerExchange,
    PartnerPayout,
    PartnerPayoutCreateResult,
    PartnerPayoutDetailResult,
    PartnerPayoutMethods,
    PartnerPayoutPreviewResult,
    PartnerProfile,
    PartnerReferral,
    PartnerStatistics,
} from './types.js'

/** Narrows decoded JSON objects without accepting arrays as named result maps. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** IDs must retain their complete integer value after JSON parsing. */
function isPositiveId(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Counters and precision values may be zero, but cannot be fractional or negative. */
function isNonnegativeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Preserves exact decimal text and rejects rounded JSON numbers. */
function isDecimal(value: unknown): value is string {
    return typeof value === 'string' && /^-?[0-9]+(?:\.[0-9]+)?$/u.test(value)
}

/** Optional historical display fields are either strings or explicit nulls. */
function isNullableString(value: unknown): value is string | null {
    return value === null || typeof value === 'string'
}

/** Optional diagnostics are validated when present, without requiring older records to include them. */
function isOptionalNullableString(value: unknown): value is string | null | undefined {
    return value === undefined || isNullableString(value)
}

/** Percentages are JSON numbers; NaN and infinity cannot be usable values. */
function isFiniteNumber(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
}

/** Checks an exact balance before it is exposed as a typed amount. */
function isBalance(value: unknown): boolean {
    return (
        isRecord(value) &&
        isDecimal(value.available) &&
        isDecimal(value.hold) &&
        typeof value.currency === 'string'
    )
}

/** Checks referral counts, including the current activity window. */
function isReferralStatistics(value: unknown): boolean {
    return (
        isRecord(value) &&
        isNonnegativeInteger(value.total) &&
        isNonnegativeInteger(value.with_bonus_orders) &&
        isNonnegativeInteger(value.active_last_30_days)
    )
}

/** Checks exact bonus amounts and currency breakdowns. */
function isExchangeStatistics(value: unknown): boolean {
    return (
        isRecord(value) &&
        isNonnegativeInteger(value.bonus_orders) &&
        isNonnegativeInteger(value.bonus_orders_in_currency) &&
        isNullableString(value.currency) &&
        isDecimal(value.total_bonus) &&
        isDecimal(value.avg_bonus) &&
        Array.isArray(value.by_currency) &&
        value.by_currency.every(
            (entry: unknown) =>
                isRecord(entry) &&
                isNullableString(entry.currency) &&
                isDecimal(entry.bonus_sum) &&
                isNonnegativeInteger(entry.confirmed_accruals),
        ) &&
        isNullableString(value.first_bonus_at) &&
        isNullableString(value.last_bonus_at)
    )
}

/** Checks payout totals and each exact currency subtotal. */
function isPayoutStatistics(value: unknown): boolean {
    return (
        isRecord(value) &&
        isNonnegativeInteger(value.total) &&
        isNonnegativeInteger(value.paid) &&
        isNonnegativeInteger(value.pending) &&
        isNonnegativeInteger(value.rejected) &&
        isDecimal(value.paid_amount) &&
        isDecimal(value.pending_amount) &&
        isNullableString(value.paid_currency) &&
        isNullableString(value.pending_currency) &&
        Array.isArray(value.by_currency) &&
        value.by_currency.every(
            (entry: unknown) =>
                isRecord(entry) &&
                isNullableString(entry.currency) &&
                isDecimal(entry.paid_amount) &&
                isDecimal(entry.pending_amount),
        )
    )
}

/** Checks accrual and withdrawal totals without converting decimal strings. */
function isLedgerStatistics(value: unknown): boolean {
    return (
        isRecord(value) &&
        isDecimal(value.referral_total_earned) &&
        isDecimal(value.referral_total_withdrawn) &&
        isDecimal(value.total_earned) &&
        isDecimal(value.total_withdrawn)
    )
}

/** Checks every required member of the four published statistics groups. */
function isStatisticsSummary(value: unknown): boolean {
    return (
        isRecord(value) &&
        isReferralStatistics(value.referrals) &&
        isExchangeStatistics(value.exchanges) &&
        isPayoutStatistics(value.payouts) &&
        isLedgerStatistics(value.ledger)
    )
}

/** Checks the balance and complete statistics object shared by two endpoints. */
function hasStatisticsCore(value: unknown): value is PartnerStatistics {
    return isRecord(value) && isBalance(value.balance) && isStatisticsSummary(value.statistics)
}

/** A disclosed client has a durable identifier, name, and email. */
function isClientIdentity(value: unknown): value is PartnerClientIdentity & Record<string, unknown> {
    return (
        isRecord(value) &&
        isPositiveId(value.id) &&
        typeof value.name === 'string' &&
        typeof value.email === 'string'
    )
}

/** Rejects a profile without a durable partner identity or exact balance. */
export function isPartnerProfile(value: unknown): value is PartnerProfile {
    return (
        isRecord(value) &&
        isClientIdentity(value.partner) &&
        isNonnegativeInteger(value.partner.method) &&
        isFiniteNumber(value.partner.personal_percent) &&
        isFiniteNumber(value.partner.max_percent) &&
        isRecord(value.referral_link) &&
        (value.referral_link.id === null || isPositiveId(value.referral_link.id)) &&
        isNullableString(value.referral_link.code) &&
        isNullableString(value.referral_link.url) &&
        isNullableString(value.referral_link.created_at) &&
        (value.program === null ||
            (isRecord(value.program) &&
                isPositiveId(value.program.id) &&
                isNullableString(value.program.name) &&
                isNullableString(value.program.title) &&
                isNullableString(value.program.description) &&
                isFiniteNumber(value.program.percent) &&
                isDecimal(value.program.minimum_accrual))) &&
        hasStatisticsCore(value)
    )
}

/** Rejects malformed aggregate money values before reporting typed statistics. */
export function isPartnerStatistics(value: unknown): value is PartnerStatistics {
    return hasStatisticsCore(value)
}

/** Historical referrals may lack their client, but present clients need an ID. */
export function isPartnerReferrals(value: unknown): value is PartnerReferral[] {
    return (
        Array.isArray(value) &&
        value.every(
            (referral: unknown) =>
                isRecord(referral) &&
                isPositiveId(referral.id) &&
                (referral.client === null ||
                    (isClientIdentity(referral.client) && isNullableString(referral.client.created_at))) &&
                isRecord(referral.orders) &&
                isNonnegativeInteger(referral.orders.total) &&
                isNonnegativeInteger(referral.orders.completed) &&
                isNullableString(referral.orders.last_completed_at) &&
                isNullableString(referral.created_at),
        )
    )
}

/** Preserves exact bonus amounts while allowing hidden historical references. */
export function isPartnerExchanges(value: unknown): value is PartnerExchange[] {
    return (
        Array.isArray(value) &&
        value.every(
            (exchange: unknown) =>
                isRecord(exchange) &&
                isPositiveId(exchange.id) &&
                typeof exchange.status === 'string' &&
                exchange.status.length > 0 &&
                typeof exchange.is_reversal === 'boolean' &&
                (exchange.reversal_of_id === null || isPositiveId(exchange.reversal_of_id)) &&
                isRecord(exchange.bonus) &&
                isDecimal(exchange.bonus.amount) &&
                isNullableString(exchange.bonus.currency) &&
                isDecimal(exchange.bonus.percent) &&
                (exchange.order === null ||
                    (isRecord(exchange.order) &&
                        isPositiveId(exchange.order.id) &&
                        typeof exchange.order.public_id === 'string' &&
                        exchange.order.public_id.length > 0 &&
                        isPositiveId(exchange.order.status_id) &&
                        isDecimal(exchange.order.amount_in) &&
                        isDecimal(exchange.order.amount_out) &&
                        isNullableString(exchange.order.rate))) &&
                (exchange.client === null || isClientIdentity(exchange.client)) &&
                isNullableString(exchange.available_at) &&
                isNullableString(exchange.confirmed_at) &&
                isNullableString(exchange.reversed_at) &&
                isNullableString(exchange.created_at),
        )
    )
}

/** A payout's exact amounts are required even when old currency metadata is absent. */
function isPayout(value: unknown, requireBaseCurrency: boolean): value is PartnerPayout {
    return (
        isRecord(value) &&
        isPositiveId(value.id) &&
        (value.status === 'pending' || value.status === 'paid' || value.status === 'rejected') &&
        isRecord(value.amount) &&
        isDecimal(value.amount.requested) &&
        isDecimal(value.amount.base) &&
        typeof value.amount.base_currency === 'string' &&
        (!requireBaseCurrency || value.amount.base_currency.length > 0) &&
        (value.currency === null ||
            (isRecord(value.currency) &&
                isPositiveId(value.currency.id) &&
                isOptionalNullableString(value.currency.payment) &&
                isOptionalNullableString(value.currency.code) &&
                isOptionalNullableString(value.currency.designation))) &&
        isNullableString(value.wallet) &&
        isNullableString(value.created_at) &&
        isOptionalNullableString(value.reason) &&
        isOptionalNullableString(value.updated_at) &&
        isOptionalNullableString(value.verified_at) &&
        isOptionalNullableString(value.rejected_at)
    )
}

/** Lists are never interchangeable with a single payout result object. */
export function isPartnerPayouts(value: unknown): value is PartnerPayout[] {
    return Array.isArray(value) && value.every((payout: unknown) => isPayout(payout, false))
}

/** Validates available balance, payout methods, fees, and confirmation policy. */
export function isPartnerPayoutMethods(value: unknown): value is PartnerPayoutMethods {
    if (!isRecord(value) || !isRecord(value.balance) || !Array.isArray(value.methods)) {
        return false
    }

    return (
        isDecimal(value.balance.available) &&
        typeof value.balance.currency === 'string' &&
        isDecimal(value.balance.minimum_payout) &&
        typeof value.balance.can_request === 'boolean' &&
        isNonnegativeInteger(value.balance.precision) &&
        typeof value.confirmation_required === 'boolean' &&
        value.methods.every(
            (method: unknown) =>
                isRecord(method) &&
                isPositiveId(method.currency_id) &&
                typeof method.payment === 'string' &&
                typeof method.code === 'string' &&
                typeof method.designation === 'string' &&
                isNonnegativeInteger(method.precision) &&
                isRecord(method.fees) &&
                isDecimal(method.fees.percent) &&
                isDecimal(method.fees.fixed) &&
                isRecord(method.wallet) &&
                typeof method.wallet.mask === 'string' &&
                isNonnegativeInteger(method.wallet.min_length) &&
                isNonnegativeInteger(method.wallet.max_length),
        )
    )
}

/** The preview is usable only with exact amounts, fees, currency, and policy. */
export function isPartnerPayoutPreview(value: unknown): value is PartnerPayoutPreviewResult {
    if (!isRecord(value) || !isRecord(value.preview)) {
        return false
    }

    const preview = value.preview
    return (
        isRecord(preview.amount) &&
        isDecimal(preview.amount.requested) &&
        isDecimal(preview.amount.base) &&
        typeof preview.amount.base_currency === 'string' &&
        preview.amount.base_currency.length > 0 &&
        isRecord(preview.currency) &&
        isPositiveId(preview.currency.id) &&
        typeof preview.currency.code === 'string' &&
        preview.currency.code.length > 0 &&
        isNullableString(preview.currency.payment) &&
        isNullableString(preview.currency.designation) &&
        isRecord(preview.fees) &&
        isDecimal(preview.fees.percent) &&
        isDecimal(preview.fees.fixed) &&
        isNonnegativeInteger(preview.precision) &&
        typeof preview.confirmation_required === 'boolean' &&
        typeof preview.calculated_at === 'string' &&
        preview.calculated_at.length > 0
    )
}

/** A detail response must include the server's confirmation decision. */
export function isPartnerPayoutDetail(value: unknown): value is PartnerPayoutDetailResult {
    return (
        isRecord(value) && isPayout(value.payout, false) && typeof value.confirmation_required === 'boolean'
    )
}

/** A creation receipt must also state whether the durable request was replayed. */
export function isPartnerPayoutCreate(value: unknown): value is PartnerPayoutCreateResult {
    return (
        isRecord(value) &&
        isPayout(value.payout, true) &&
        typeof value.confirmation_required === 'boolean' &&
        typeof value.replayed === 'boolean'
    )
}
