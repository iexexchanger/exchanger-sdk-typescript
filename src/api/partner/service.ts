import type {
    ListParams,
    PublicApiResponse,
    RequestControlOptions,
    RequestOptions,
    RequestWriteOptions,
} from '../contracts/protocol.js'
import type { RequestExecutor } from '../../internal/transport.js'
import { pathSegment } from '../../internal/encoding.js'
import { snapshotServiceObject } from '../input.js'
import {
    isPartnerExchanges,
    isPartnerPayoutCreate,
    isPartnerPayoutDetail,
    isPartnerPayoutMethods,
    isPartnerPayoutPreview,
    isPartnerPayouts,
    isPartnerProfile,
    isPartnerReferrals,
    isPartnerStatistics,
} from './guards.js'
import type {
    PartnerExchange,
    PartnerPayout,
    PartnerPayoutCreateInput,
    PartnerPayoutCreateResult,
    PartnerPayoutDetailResult,
    PartnerPayoutMethods,
    PartnerPayoutPreviewResult,
    PartnerProfile,
    PartnerReferral,
    PartnerStatistics,
} from './types.js'

const idempotencyKeyPattern = /^[A-Za-z0-9._:-]{8,191}$/u
const payoutAmountPattern = /^[0-9]{1,30}(?:\.[0-9]{1,18})?$/u

/** Builds the documented payout body without copying unknown caller properties. */
function payoutBody(input: PartnerPayoutCreateInput): PartnerPayoutCreateInput {
    const data = snapshotServiceObject(input)
    if (!Number.isSafeInteger(data.currency_id) || data.currency_id < 1) {
        throw new RangeError('A payout currency ID must be a positive safe integer.')
    }
    if (typeof data.wallet !== 'string') {
        throw new TypeError('A payout destination wallet must be a string.')
    }
    if (
        data.amount !== undefined &&
        data.amount !== null &&
        (typeof data.amount !== 'string' || !payoutAmountPattern.test(data.amount))
    ) {
        throw new TypeError('A payout amount must be an unsigned decimal string in the API format.')
    }

    const body: PartnerPayoutCreateInput = { currency_id: data.currency_id, wallet: data.wallet }
    if (data.amount !== undefined && data.amount !== null) {
        body.amount = data.amount
    }
    return body
}

/** Drops internal body and raw-JSON overrides before attaching a structured payout body. */
function optionsWithBody(options: RequestOptions, body: PartnerPayoutCreateInput): RequestOptions {
    const {
        body: _unusedBody,
        rawJson: _unusedRawJson,
        query: _unusedQuery,
        ...controls
    } = snapshotServiceObject(options)
    return { ...controls, body }
}

/** Reads partner reporting and submits durable payout requests. */
export class PartnerService {
    #executor: RequestExecutor

    /** Binds partner operations to the client's shared HTTP executor. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Reads the partner identity, referral link, program, balance, and statistics. */
    profile(options?: RequestControlOptions): Promise<PublicApiResponse<PartnerProfile>> {
        return this.#executor.request<PartnerProfile>(
            'GET',
            '/private/partner',
            true,
            options,
            isPartnerProfile,
        )
    }

    /** Reads the current balance and four groups of referral-program metrics. */
    statistics(options?: RequestControlOptions): Promise<PublicApiResponse<PartnerStatistics>> {
        return this.#executor.request<PartnerStatistics>(
            'GET',
            '/private/partner/statistics',
            true,
            options,
            isPartnerStatistics,
        )
    }

    /** Lists referred clients and their visible order activity. */
    referrals(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<PartnerReferral[]>> {
        return this.#executor.request<PartnerReferral[]>(
            'GET',
            '/private/partner/referrals',
            true,
            { ...snapshotServiceObject(options), query },
            isPartnerReferrals,
        )
    }

    /** Lists bonus accruals and reversals with exact decimal amounts. */
    exchanges(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<PartnerExchange[]>> {
        return this.#executor.request<PartnerExchange[]>(
            'GET',
            '/private/partner/exchanges',
            true,
            { ...snapshotServiceObject(options), query },
            isPartnerExchanges,
        )
    }

    /** Reads available payout currencies, wallet rules, and current balance. */
    payoutMethods(options?: RequestControlOptions): Promise<PublicApiResponse<PartnerPayoutMethods>> {
        return this.#executor.request<PartnerPayoutMethods>(
            'GET',
            '/private/partner/payout-methods',
            true,
            options,
            isPartnerPayoutMethods,
        )
    }

    /** Lists owned payout requests, including their exact stored amounts. */
    payouts(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<PartnerPayout[]>> {
        return this.#executor.request<PartnerPayout[]>(
            'GET',
            '/private/partner/payouts',
            true,
            { ...snapshotServiceObject(options), query },
            isPartnerPayouts,
        )
    }

    /** Reads one owned payout and whether it still requires confirmation. */
    payout(
        payoutId: number,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<PartnerPayoutDetailResult>> {
        if (!Number.isSafeInteger(payoutId) || payoutId < 1) {
            throw new RangeError('A payout ID must be a positive safe integer.')
        }
        return this.#executor.request<PartnerPayoutDetailResult>(
            'GET',
            `/private/partner/payouts/${pathSegment(payoutId)}`,
            true,
            options,
            isPartnerPayoutDetail,
        )
    }

    /** Calculates transfer amount and fees without reserving funds or creating a payout. */
    previewPayout(
        input: PartnerPayoutCreateInput,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<PartnerPayoutPreviewResult>> {
        return this.#executor.request<PartnerPayoutPreviewResult>(
            'POST',
            '/private/partner/payouts/preview',
            true,
            optionsWithBody(options, payoutBody(input)),
            isPartnerPayoutPreview,
        )
    }

    /**
     * Creates a payout under a caller-owned idempotency key.
     *
     * Persist the key and the same input before the first send. If a transport
     * failure leaves the outcome uncertain, reuse both to retrieve the original
     * payout rather than creating another debit.
     */
    createPayout(
        input: PartnerPayoutCreateInput,
        idempotencyKey: string,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<PartnerPayoutCreateResult>> {
        if (typeof idempotencyKey !== 'string' || !idempotencyKeyPattern.test(idempotencyKey)) {
            throw new TypeError('A payout requires an idempotency key of 8–191 supported ASCII characters.')
        }

        return this.#executor.request<PartnerPayoutCreateResult>(
            'POST',
            '/private/partner/payouts',
            true,
            { ...optionsWithBody(options, payoutBody(input)), idempotencyKey },
            isPartnerPayoutCreate,
        )
    }
}
