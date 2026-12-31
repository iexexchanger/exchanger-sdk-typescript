import { InputError } from '../errors.js'
import { Resource, identifier, type CallOptions } from '../internal/resource.js'
import { nonblank, nullable, positive, shape, where } from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import {
    pageQuery,
    pages,
    dateFilters,
    type DateFilter,
    type ListQuery,
    type PageOptions,
} from '../internal/pages.js'
import { JsonBody } from '../internal/values.js'
import * as model from '../models/partners.js'
import type { Reply } from '../protocol.js'

/**
 * Filter referred client accounts and their registration interval.
 * Choose an identifier for an exact lookup or name and email criteria for discovery.
 */
export interface ReferralFilter extends DateFilter {
    readonly id?: number
    readonly client_id?: number
    readonly client_email?: string
    readonly client_name?: string
}

/**
 * Filter referral accruals by order, status or exact bonus range.
 * Supply bonus bounds as decimal strings and preserve their currency context.
 */
export interface PartnerExchangeFilter extends DateFilter {
    readonly id?: number
    readonly order_id?: number
    readonly client_id?: number
    readonly status?: string
    readonly order_public_id?: string
    readonly order_tracking_id?: string
    readonly client_email?: string
    readonly bonus_min?: string
    readonly bonus_max?: string
}

/**
 * Narrow the withdrawal history using exact amount bounds and destination details.
 * Date filters apply to the selected page and must travel with any resumed cursor.
 */
export interface PayoutFilter extends DateFilter {
    readonly id?: number
    readonly public_id?: string
    readonly wallet?: string
    readonly status?: 'pending' | 'paid' | 'rejected'
    readonly currency?: string
    readonly amount_min?: string
    readonly amount_max?: string
}

/**
 * Withdrawal destination and optional positive debit in the partner balance currency.
 * Use the balance precision for the amount and the selected method's wallet format.
 * Omit amount only to withdraw the entire available balance.
 */
export interface PayoutInput {
    readonly currency_id: number
    readonly wallet: string
    readonly amount?: string
}

const payoutAmount = where(
    nonblank,
    (value) => /^\d{1,30}(?:\.\d{1,18})?$/u.test(value) && /[1-9]/u.test(value),
)
const destination = {
    currency_id: positive,
    // The API counts Unicode characters, while String.length measures UTF-16 code units.
    wallet: where(nonblank, (value) => /^.{2,191}$/su.test(value)),
}
const payoutInput = shape(destination, { amount: payoutAmount })
const savedPayout = shape(destination, { amount: nullable(payoutAmount) })

/**
 * A misspelled amount would leave the server with a full-balance request.
 * Reject unknown keys, including case variants. A persisted explicit null carries
 * the documented full-balance meaning. New typed requests use omission instead.
 * Return the checked currency ID to bind the receipt without parsing saved JSON again.
 */
function validatePayout(value: Record<string, unknown>, saved: boolean): number {
    const valid = saved ? savedPayout : payoutInput
    if (
        !valid(value) ||
        Object.keys(value).some((key) => !['currency_id', 'wallet', 'amount'].includes(key))
    ) {
        throw new InputError('Invalid payout destination or decimal amount.')
    }
    return value.currency_id
}

/**
 * Prepare one structured withdrawal for private storage, preview or submission.
 * Apply the same destination and exact-decimal checks before any of these actions.
 */
function payoutBody(input: PayoutInput): JsonBody {
    return JsonBody.encode(input, (fields) => validatePayout(fields, false))
}

/**
 * Checks the destination and encodes one withdrawal for storage before submission.
 *
 * Omitting the amount requests the full available balance. Store the text with the original
 * key so payouts.request can recover an uncertain debit without changing the JSON.
 *
 * @param input - Payout currency, wallet and optional positive decimal amount.
 * @returns The JSON string for this withdrawal without making a network request.
 * @throws InputError if the destination or specified amount is invalid.
 */
export function serializePayout(input: PayoutInput): string {
    return payoutBody(input).source
}

/**
 * `client.partners` connects referral activity, exchange bonuses and the partner balance.
 * Compare ledger totals and reversals with the detailed rows before reconciling earnings or
 * requesting a withdrawal.
 *
 * Preserve reported currencies when grouping amounts. Keep the client details available in
 * referral and exchange rows out of shared analytics exports.
 */
export class Partners extends Resource {
    /**
     * Reads the partner's program terms, referral link, balance and activity summary.
     *
     * Use the referral code supplied by the installation and handle an absent program or link.
     * The current percentages describe this account's terms. Historical bonus amounts belong
     * to their individual exchange records.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The partner's program, referral link and account summary.
     * @throws ApiError - The authenticated account needs access to its partner profile.
     * @see `client.partners.exchanges`
     */
    profile(options?: CallOptions): Promise<Reply<model.PartnerProfile>> {
        return this.call(operations.partnersProfile, model.isPartnerProfile, options)
    }

    /**
     * Returns the partner balance with referral, exchange, payout and ledger aggregates.
     *
     * Keep available and held funds separate. Use the per-currency breakdown for monetary
     * comparisons, especially when an aggregate has no single currency. These figures can
     * change before a payout request is submitted.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The partner balance in `data.balance` and aggregate figures in `data.statistics`.
     * @throws ApiError - Partner reporting requires a statistics grant separate from ordinary profile
     *     access.
     * @see `client.payouts.methods`
     */
    statistics(options?: CallOptions): Promise<Reply<model.PartnerStatistics>> {
        return this.call(operations.partnersStatistics, model.isPartnerStatistics, options)
    }

    /**
     * Lists a page of referred customers and their order activity.
     *
     * Filter by the referral or client details when reconciling a known registration. A row
     * may remain after client information is unavailable. Use the referral ID to track that
     * row and keep contact details private.
     *
     * @param query - Client, referral and creation-date filters with the desired page position.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns One page of referrals and their order summaries in `data`.
     * @throws ApiError - The server may deny access to the requested referral list.
     * @see `client.partners.referralPages`
     */
    async referrals(
        query: ListQuery<ReferralFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.Referral[]>> {
        return this.call(operations.partnersReferrals, model.isPartnerReferrals, options, {
            query: pageQuery(query, [...dateFilters, 'id', 'client_id', 'client_email', 'client_name']),
        })
    }

    /**
     * Reads successive pages of matching referrals with a caller-defined request budget.
     *
     * Store the referral rows before advancing the import checkpoint. A positive page limit
     * bounds each run. On a failed page, restart from the last committed position and preserve
     * the original customer filters.
     *
     * @param query - Initial referral page and customer selection to retain for the import.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns An async generator whose replies contain the matching referral records.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.partners.referrals`
     */
    referralPages(query: ListQuery<ReferralFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.referrals(next, control))
    }

    /**
     * Reads one page of exchange bonuses and reversals credited to the current partner.
     *
     * Filter by client, order, status or bonus range. Use the reversal reference to reconcile
     * an adjustment with its original entry and retain the currency of each amount when
     * aggregating results.
     *
     * @param query - Bonus amounts as decimal bounds, order or client filters and page selection.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The matching bonus entries and any reversals directly in `data`.
     * @throws ApiError - Invalid bonus ranges can prevent the report from being generated.
     * @see `client.partners.exchangePages`
     */
    async exchanges(
        query: ListQuery<PartnerExchangeFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.PartnerExchange[]>> {
        return this.call(operations.partnersExchanges, model.isPartnerExchanges, options, {
            query: pageQuery(query, [
                ...dateFilters,
                'id',
                'order_id',
                'client_id',
                'status',
                'order_public_id',
                'order_tracking_id',
                'client_email',
                'bonus_min',
                'bonus_max',
            ]),
        })
    }

    /**
     * Traverses partner exchange entries while retaining the selected bonus and order filters.
     *
     * Assign a positive page budget and reconcile by entry ID, since one exchange can be
     * associated with a reversal. Stop on a failed page and keep the last committed
     * continuation for a later run.
     *
     * @param query - Initial position and the fixed criteria for this bonus report.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns A lazy async generator of partner exchange replies with independent page metadata.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.partners.exchanges`
     */
    exchangePages(query: ListQuery<PartnerExchangeFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.exchanges(next, control))
    }
}

/**
 * `client.payouts` previews partner withdrawals, submits payout requests and reads their
 * processing state. An accepted request can debit the available balance while confirmation or
 * transfer remains pending.
 *
 * Use serializePayout to pair the exact request with its durable key. Balance and fee previews
 * may change between review and submission.
 */
export class Payouts extends Resource {
    /**
     * Lists the currencies and withdrawal methods available to this partner, together with the
     * base balance.
     *
     * Check the minimum, request eligibility, wallet restrictions, precision and confirmation
     * policy before asking for an amount. A listed method can still become unavailable by the
     * time the customer confirms.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The balance and confirmation policy alongside `data.methods`.
     * @throws ApiError - The token must be permitted to read partner withdrawal options.
     * @see `client.payouts.preview`
     */
    methods(options?: CallOptions): Promise<Reply<model.PayoutMethods>> {
        return this.call(operations.payoutsMethods, model.isPartnerPayoutMethods, options)
    }

    /**
     * Reads one page of partner payout requests filtered by status, currency, amount or date.
     *
     * Keep the requested amount distinct from the debit in the base currency. Check individual
     * payout states before treating an accepted withdrawal as paid. The result may contain
     * private destination details.
     *
     * @param query - Payout filters and the desired page, including decimal amount bounds when needed.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns Matching payout requests in `data`, each with its own processing state.
     * @throws ApiError - Unsupported payout filters can prevent a history lookup.
     * @see `client.payouts.get`
     */
    async list(
        query: ListQuery<PayoutFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.Payout[]>> {
        return this.call(operations.payoutsList, model.isPartnerPayouts, options, {
            query: pageQuery(query, [
                ...dateFilters,
                'id',
                'public_id',
                'wallet',
                'status',
                'currency',
                'amount_min',
                'amount_max',
            ]),
        })
    }

    /**
     * Walks withdrawal history lazily up to a positive page budget.
     *
     * Persist each payout ID and its latest status before checkpointing the page. Breaking
     * iteration prevents further reads. If a response contains an inconsistent position,
     * resume from the last confirmed checkpoint with unchanged filters.
     *
     * @param query - Starting window and payout filters used for every batch.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns An async generator of withdrawal pages that stops when the configured budget is spent.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.payouts.list`
     */
    pages(query: ListQuery<PayoutFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.list(next, control))
    }

    /**
     * Retrieves an owned payout request by ID, including its confirmation policy.
     *
     * Use the status and available processing timestamps to distinguish a pending request from
     * a completed transfer. A lookup failure does not establish that a previous debit failed.
     * Resolve the original request before considering a new one.
     *
     * @param payout - Identifier of the partner payout request being reconciled.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The owned withdrawal in `data.payout` and the current confirmation requirement.
     * @throws ApiError - The payout ID must identify a request owned by this partner.
     * @see `client.payouts.list`
     */
    async get(payout: number, options?: CallOptions): Promise<Reply<model.PayoutDetail>> {
        const result = where(model.isPartnerPayoutDetail, (data) => data.payout.id === payout)
        return this.call(operations.payoutsGet, result, options, {
            path: { payout: identifier(payout) },
        })
    }

    /**
     * Creates a pending withdrawal and debits the requested base amount from the available
     * partner balance once.
     *
     * Omitting the amount requests the entire available balance. Persist the body and key
     * before sending. Reusing both returns the existing request even after the response cache
     * expires. Inspect the confirmation requirement because email approval and transfer
     * processing may still be pending.
     *
     * @param input - The selected destination and amount or the JSON saved with serializePayout.
     * @param key - Unique key retained with this payout until the outcome is reconciled.
     * @param options - Abort signal and trace or locale overrides. Cancellation may leave the outcome
     *     unknown.
     * @returns The payout record, `data.confirmation_required` and the operation's `data.replayed` flag.
     * @throws InputError - The key, destination, amount or field names are invalid.
     * @throws ProtocolError - The receipt identifies a different currency. Reconcile the original
     *     operation before taking further action. Historical receipts may omit currency details.
     * @throws ApiError - An insufficient balance, rejected destination or key conflict can prevent a new
     *     withdrawal.
     * @throws TransportError - The account may already have been debited. Preserve the same key and
     *     payload.
     * @see `client.payouts.get`
     */
    async request(
        input: PayoutInput | string,
        key: string,
        options?: CallOptions,
    ): Promise<Reply<model.PayoutResult>> {
        let currency: number
        let body: JsonBody
        if (typeof input === 'string') {
            body = JsonBody.restore(input, (fields) => {
                currency = validatePayout(fields, true)
            })
        } else {
            body = payoutBody(input)
            currency = input.currency_id
        }
        const result = where(
            model.isPartnerPayoutCreate,
            ({ payout }) => payout.currency === null || payout.currency.id === currency,
        )
        return this.call(operations.payoutsRequest, result, options, { body, key })
    }

    /**
     * Calculates the requested payout, base amount and fees at current conditions.
     *
     * Choose an available currency and wallet. Leaving the amount absent previews the full
     * balance. The result includes precision and confirmation requirements. A preview creates
     * no withdrawal, reserves no funds and does not lock the quoted terms.
     *
     * @param input - Proposed currency, wallet and optional decimal amount to price.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The current fees, base currency and calculation time in `data.preview`.
     * @throws InputError - A supplied amount must be positive decimal text and the wallet must be
     *     nonblank and contain 2 to 191 characters.
     * @throws ApiError - Current balance or destination restrictions can prevent a valid preview.
     * @see `client.payouts.request`
     */
    async preview(
        input: PayoutInput,
        options?: CallOptions,
    ): Promise<Reply<{ preview: model.PayoutPreview }>> {
        const body = payoutBody(input)
        const currency = input.currency_id
        const result = where(model.isPartnerPayoutPreview, (data) => data.preview.currency.id === currency)
        return this.call(operations.payoutsPreview, result, options, { body })
    }
}
