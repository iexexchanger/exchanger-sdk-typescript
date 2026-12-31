import {
    shape,
    flag,
    text,
    positive,
    nullable,
    integer,
    count,
    list,
    oneOf,
    decimal,
    numeric,
    where,
    nonblank,
    type Model,
} from '../internal/guards.js'

const date = nullable(text)
const client = { id: positive, name: text, email: text }
const balance = shape({ available: decimal, hold: decimal, currency: text })
const earnings = shape({ currency: nullable(text), bonus_sum: decimal, confirmed_accruals: count })
const transfers = shape({ currency: nullable(text), paid_amount: decimal, pending_amount: decimal })
const statistics = shape({
    referrals: shape({ total: count, with_bonus_orders: count, active_last_30_days: count }),
    exchanges: shape({
        bonus_orders: count,
        bonus_orders_in_currency: count,
        currency: nullable(text),
        total_bonus: decimal,
        avg_bonus: decimal,
        by_currency: list(earnings),
        first_bonus_at: date,
        last_bonus_at: date,
    }),
    payouts: shape({
        total: count,
        paid: count,
        pending: count,
        rejected: count,
        paid_amount: decimal,
        pending_amount: decimal,
        paid_currency: nullable(text),
        pending_currency: nullable(text),
        by_currency: list(transfers),
    }),
    ledger: shape({
        referral_total_earned: decimal,
        referral_total_withdrawn: decimal,
        total_earned: decimal,
        total_withdrawn: decimal,
    }),
})
export const isPartnerStatistics = shape({ balance, statistics })
export const isPartnerProfile = shape({
    balance,
    statistics,
    partner: shape({ ...client, method: integer, personal_percent: numeric, max_percent: numeric }),
    referral_link: shape({
        id: nullable(positive),
        code: nullable(text),
        url: nullable(text),
        created_at: date,
    }),
    program: nullable(
        shape({
            id: positive,
            name: nullable(text),
            title: nullable(text),
            description: nullable(text),
            percent: numeric,
            minimum_accrual: decimal,
        }),
    ),
})
export const isPartnerReferrals = list(
    shape({
        id: positive,
        client: nullable(shape({ ...client, created_at: date })),
        orders: shape({ total: count, completed: count, last_completed_at: date }),
        created_at: date,
    }),
)
export const isPartnerExchanges = list(
    shape({
        id: positive,
        status: text,
        is_reversal: flag,
        reversal_of_id: nullable(positive),
        bonus: shape({ amount: decimal, currency: nullable(text), percent: decimal }),
        order: nullable(
            shape({
                id: positive,
                public_id: text,
                status_id: integer,
                amount_in: decimal,
                amount_out: decimal,
                rate: nullable(text),
            }),
        ),
        client: nullable(shape(client)),
        available_at: date,
        confirmed_at: date,
        reversed_at: date,
        created_at: date,
    }),
)
const fees = shape({ percent: decimal, fixed: decimal })
const method = shape({
    currency_id: positive,
    payment: text,
    code: text,
    designation: text,
    precision: count,
    fees,
    wallet: shape({ mask: text, min_length: count, max_length: count }),
})
export const isPartnerPayoutMethods = shape({
    balance: shape({
        available: decimal,
        currency: text,
        minimum_payout: decimal,
        can_request: flag,
        precision: count,
    }),
    confirmation_required: flag,
    methods: list(method),
})
const amounts = { requested: decimal, base: decimal, base_currency: text }
const names = { payment: nullable(text), designation: nullable(text) }
export const isPartnerPayoutPreview = shape({
    preview: shape({
        amount: shape({ ...amounts, base_currency: nonblank }),
        currency: shape({ id: positive, code: text, ...names }),
        fees,
        precision: count,
        confirmation_required: flag,
        calculated_at: text,
    }),
})
const payout = shape(
    {
        id: positive,
        status: oneOf('pending', 'paid', 'rejected'),
        amount: shape(amounts),
        currency: nullable(shape({ id: positive }, { code: nullable(text), ...names })),
        wallet: nullable(text),
        created_at: date,
    },
    { reason: nullable(text), verified_at: date, updated_at: date, rejected_at: date },
)
export const isPartnerPayouts = list(payout)
export const isPartnerPayoutDetail = shape({ payout, confirmation_required: flag })
export const isPartnerPayoutCreate = where(
    shape({ payout, confirmation_required: flag, replayed: flag }),
    (value) => nonblank(value.payout.amount.base_currency),
)

/**
 * Authenticated partner account, referral program and aggregated balances.
 * A missing program or referral link code is valid for an account without that configuration.
 */
export type PartnerProfile = Model<typeof isPartnerProfile>

/**
 * Partner balances and statistics separated by their accounting currencies.
 * Aggregate the per-currency entries separately to avoid summing incompatible units.
 */
export type PartnerStatistics = Model<typeof isPartnerStatistics>

/**
 * Referral and order totals, including records with a removed client.
 * The client is nullable while aggregate order counts remain available for reporting.
 */
export type Referral = Model<typeof isPartnerReferrals>[number]

/**
 * Partner accrual or reversal linked to a referred exchange.
 * The reversal reference distinguishes corrections from new earnings.
 */
export type PartnerExchange = Model<typeof isPartnerExchanges>[number]

/**
 * Available withdrawal methods, wallet constraints and minimum payout.
 * Use the selected method's currency ID and precision when obtaining a preview.
 */
export type PayoutMethods = Model<typeof isPartnerPayoutMethods>

/**
 * Estimated transfer and fees, without reserving funds.
 * The base amount is reported in the account currency along with the requested amount.
 */
export type PayoutPreview = Model<typeof isPartnerPayoutPreview>['preview']

/**
 * Historical payout. Its recorded base currency may be empty.
 * Some currency metadata can be absent when the original payout method has changed.
 */
export type Payout = Model<typeof payout>

/**
 * Withdrawal record and any requirement for a separate confirmation.
 * Look up this record by payout ID after the request has been accepted.
 */
export type PayoutDetail = Model<typeof isPartnerPayoutDetail>

/**
 * Accepted payout including the server's idempotency replay indication.
 * A replay confirms the original request and must not be booked as another withdrawal.
 */
export type PayoutResult = Model<typeof isPartnerPayoutCreate>
