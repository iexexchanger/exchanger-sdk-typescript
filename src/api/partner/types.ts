/** Exact decimal amounts in the partner's base balance. */
export interface PartnerBalance {
    available: string
    hold: string
    currency: string
}

/** The client identity disclosed to the partner by the API. */
export interface PartnerClientIdentity {
    id: number
    name: string
    email: string
}

/** The partner identity and its current commission settings. */
export interface PartnerIdentity extends PartnerClientIdentity {
    method: number
    personal_percent: number
    max_percent: number
}

/** The referral link assigned to the partner; it can be absent before setup. */
export interface PartnerReferralLink {
    id: number | null
    code: string | null
    url: string | null
    created_at: string | null
}

/** Referral program terms, with the minimum accrual preserved as a decimal string. */
export interface PartnerProgram {
    id: number
    name: string | null
    title: string | null
    description: string | null
    percent: number
    minimum_accrual: string
}

/** Referral counts for the active partner account. */
export interface PartnerReferralStatistics {
    total: number
    with_bonus_orders: number
    active_last_30_days: number
}

/** Bonus totals for one currency in an exchange statistics report. */
export interface PartnerBonusCurrencySummary {
    currency: string | null
    bonus_sum: string
    confirmed_accruals: number
}

/** Exchange accrual totals, including historical reversals. */
export interface PartnerExchangeStatistics {
    bonus_orders: number
    bonus_orders_in_currency: number
    currency: string | null
    total_bonus: string
    avg_bonus: string
    by_currency: PartnerBonusCurrencySummary[]
    first_bonus_at: string | null
    last_bonus_at: string | null
}

/** Payout totals for one currency in the statistics report. */
export interface PartnerPayoutCurrencySummary {
    currency: string | null
    paid_amount: string
    pending_amount: string
}

/** Counts and exact decimal amounts for partner payout requests. */
export interface PartnerPayoutStatistics {
    total: number
    paid: number
    pending: number
    rejected: number
    paid_amount: string
    pending_amount: string
    paid_currency: string | null
    pending_currency: string | null
    by_currency: PartnerPayoutCurrencySummary[]
}

/** Accrual and withdrawal totals from the partner ledger. */
export interface PartnerLedgerStatistics {
    referral_total_earned: string
    referral_total_withdrawn: string
    total_earned: string
    total_withdrawn: string
}

/** The four metric groups returned by partner statistics. */
export interface PartnerStatisticsSummary {
    referrals: PartnerReferralStatistics
    exchanges: PartnerExchangeStatistics
    payouts: PartnerPayoutStatistics
    ledger: PartnerLedgerStatistics
}

/** The partner balance and its aggregated metrics. */
export interface PartnerStatistics {
    balance: PartnerBalance
    statistics: PartnerStatisticsSummary
}

/** Full partner profile, including referral link and current program. */
export interface PartnerProfile extends PartnerStatistics {
    partner: PartnerIdentity
    referral_link: PartnerReferralLink
    program: PartnerProgram | null
}

/** Order activity attributed to one referred client. */
export interface PartnerReferralOrders {
    total: number
    completed: number
    last_completed_at: string | null
}

/** A client disclosed in the partner's referral list. */
export interface PartnerReferralClient extends PartnerClientIdentity {
    created_at: string | null
}

/** A referral and the visible client and order counters linked to it. */
export interface PartnerReferral {
    id: number
    client: PartnerReferralClient | null
    orders: PartnerReferralOrders
    created_at: string | null
}

/** Exact bonus amount and percentage for one exchange accrual. */
export interface PartnerBonus {
    amount: string
    currency: string | null
    percent: string
}

/** Historical order fields that can be absent from an older accrual. */
export interface PartnerExchangeOrder {
    id: number
    public_id: string
    status_id: number
    amount_in: string
    amount_out: string
    rate: string | null
}

/** A partner bonus accrual or reversal and its lifecycle dates. */
export interface PartnerExchange {
    id: number
    status: string
    is_reversal: boolean
    reversal_of_id: number | null
    bonus: PartnerBonus
    order: PartnerExchangeOrder | null
    client: PartnerClientIdentity | null
    available_at: string | null
    confirmed_at: string | null
    reversed_at: string | null
    created_at: string | null
}

/** Summary returned with a filtered exchange accrual page. */
export interface PartnerExchangeListSummary {
    total: number
    bonus_sum: string
    currency: string | null
    confirmed_accruals: number
    by_currency: PartnerBonusCurrencySummary[]
}

/** Summary returned with a filtered payout page. */
export interface PartnerPayoutListSummary {
    total: number
    paid: number
    pending: number
    rejected: number
}

/** Current balance and policy for creating a partner payout. */
export interface PartnerPayoutBalance {
    available: string
    currency: string
    minimum_payout: string
    can_request: boolean
    precision: number
}

/** Wallet format accepted by one payout method. */
export interface PayoutWalletRules {
    mask: string
    min_length: number
    max_length: number
}

/** Decimal payout fees advertised for a payout currency. */
export interface PayoutFees {
    percent: string
    fixed: string
}

/** A payout currency and its destination-wallet rules. */
export interface PartnerPayoutMethod {
    currency_id: number
    payment: string
    code: string
    designation: string
    wallet: PayoutWalletRules
    fees: PayoutFees
    precision: number
}

/** Available payout methods and the current balance and confirmation policy. */
export interface PartnerPayoutMethods {
    balance: PartnerPayoutBalance
    confirmation_required: boolean
    methods: PartnerPayoutMethod[]
}

/** Exact transfer and debit amounts for one payout. */
export interface PartnerPayoutAmount {
    requested: string
    base: string
    base_currency: string
}

/** Currency details stored with a payout, when still available. */
export interface PartnerPayoutCurrency {
    id: number
    payment?: string | null
    code?: string | null
    designation?: string | null
}

/** Currency selected for a preview before a payout is persisted. */
export interface PartnerPayoutPreviewCurrency extends PartnerPayoutCurrency {
    code: string
    payment: string | null
    designation: string | null
}

/** A payout request and its stored exact amounts and lifecycle timestamps. */
export interface PartnerPayout {
    id: number
    status: 'pending' | 'paid' | 'rejected'
    amount: PartnerPayoutAmount
    currency: PartnerPayoutCurrency | null
    wallet: string | null
    reason?: string | null
    created_at: string | null
    updated_at?: string | null
    verified_at?: string | null
    rejected_at?: string | null
}

/**
 * A payout destination and optional exact debit amount in the base currency.
 * Omit or set `amount` to null to request the entire available balance.
 */
export interface PartnerPayoutCreateInput {
    currency_id: number
    wallet: string
    amount?: string | null
}

/** A non-reserving payout calculation using current fees and exchange terms. */
export interface PartnerPayoutPreview {
    amount: PartnerPayoutAmount
    currency: PartnerPayoutPreviewCurrency
    fees: PayoutFees
    precision: number
    confirmation_required: boolean
    calculated_at: string
}

/** The exact result wrapper for a payout preview. */
export interface PartnerPayoutPreviewResult {
    preview: PartnerPayoutPreview
}

/** The exact result wrapper for a payout detail read. */
export interface PartnerPayoutDetailResult {
    payout: PartnerPayout
    confirmation_required: boolean
}

/** The exact result wrapper for a newly created or durably replayed payout. */
export interface PartnerPayoutCreateResult extends PartnerPayoutDetailResult {
    replayed: boolean
}
