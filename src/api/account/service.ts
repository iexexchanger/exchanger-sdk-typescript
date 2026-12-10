import type {
    ListParams,
    PublicApiResponse,
    RequestControlOptions,
    RequestWriteOptions,
} from '../contracts/protocol.js'
import type { RequestExecutor } from '../../internal/transport.js'
import { snapshotServiceObject } from '../input.js'
import type { ApiScope, ApiTokenSummary } from '../platform/types.js'
import type { ClientProfile, Review, ReviewCreateInput, ReviewResult } from './types.js'

/** Distinguishes JSON objects from null and lists without rejecting additive fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Database identifiers and counters must remain exact JavaScript integers. */
function isSafeInteger(value: unknown, minimum = 0): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

/** Checks a nullable text field without interpreting its contents. */
function isNullableString(value: unknown): value is string | null {
    return value === null || typeof value === 'string'
}

/** Optional token timestamps retain explicit null when the server supplies it. */
function isOptionalNullableString(value: unknown): value is string | null | undefined {
    return value === undefined || isNullableString(value)
}

/** Account amounts remain decimal strings rather than rounded JSON numbers. */
function isDecimal(value: unknown): value is string {
    return typeof value === 'string' && /^-?[0-9]+(?:\.[0-9]+)?$/u.test(value)
}

/** Scope descriptions carry all members required by their referenced schema. */
function isApiScope(value: unknown): value is ApiScope {
    return (
        isRecord(value) &&
        typeof value.scope === 'string' &&
        typeof value.group === 'string' &&
        typeof value.title === 'string' &&
        typeof value.description === 'string' &&
        (value.risk === 'low' ||
            value.risk === 'standard' ||
            value.risk === 'medium' ||
            value.risk === 'high') &&
        typeof value.grantable === 'boolean' &&
        Array.isArray(value.endpoints) &&
        value.endpoints.every((endpoint: unknown) => typeof endpoint === 'string')
    )
}

/** Validate optional token projections whenever the server includes them. */
function isApiTokenSummary(value: unknown): value is ApiTokenSummary {
    if (!isRecord(value)) {
        return false
    }
    const security = value.security
    return (
        (value.id === undefined || isSafeInteger(value.id, 1)) &&
        (value.name === undefined || typeof value.name === 'string') &&
        (value.scopes === undefined ||
            (Array.isArray(value.scopes) &&
                value.scopes.every((scope: unknown) => typeof scope === 'string'))) &&
        (value.scope_details === undefined ||
            (Array.isArray(value.scope_details) && value.scope_details.every(isApiScope))) &&
        (security === undefined ||
            (isRecord(security) &&
                (security.hmac_required === undefined || typeof security.hmac_required === 'boolean') &&
                (security.hmac_verified === undefined || typeof security.hmac_verified === 'boolean') &&
                (security.signature_algorithm === undefined ||
                    security.signature_algorithm === 'hmac-sha256-v2'))) &&
        isOptionalNullableString(value.last_used_at) &&
        isOptionalNullableString(value.expires_at)
    )
}

/** Confirms the stable profile fields that applications commonly use. */
function hasClientProfileShape(value: unknown): boolean {
    if (!isRecord(value) || !isRecord(value.orders)) {
        return false
    }

    const orders = value.orders
    const balance = value.balance
    const token = value.api_token
    return (
        isSafeInteger(value.id, 1) &&
        typeof value.name === 'string' &&
        typeof value.email === 'string' &&
        isNullableString(value.phone) &&
        isNullableString(value.locale) &&
        typeof value.is_email_verified === 'boolean' &&
        typeof value.is_account_verified === 'boolean' &&
        isNullableString(value.created_at) &&
        isNullableString(value.last_activity_at) &&
        (balance === null ||
            (isRecord(balance) &&
                isDecimal(balance.available) &&
                isDecimal(balance.hold) &&
                typeof balance.currency === 'string')) &&
        isSafeInteger(orders.total) &&
        isSafeInteger(orders.completed) &&
        isSafeInteger(orders.rejected) &&
        isSafeInteger(orders.active) &&
        isNullableString(orders.last_order_at) &&
        (token === null || isApiTokenSummary(token))
    )
}

/** Validates the published review core and owner-only order projection. */
function hasReviewShape(value: unknown): boolean {
    if (!isRecord(value) || !isRecord(value.status) || !isRecord(value.timestamps)) {
        return false
    }

    const order = value.order
    return (
        isSafeInteger(value.id, 1) &&
        isSafeInteger(value.status.id) &&
        (value.status.name === 'published' || value.status.name === 'moderation') &&
        typeof value.status.is_published === 'boolean' &&
        isNullableString(value.name) &&
        isNullableString(value.text) &&
        isSafeInteger(value.rating) &&
        isNullableString(value.timestamps.created_at) &&
        isNullableString(value.timestamps.updated_at) &&
        (order === null ||
            (isRecord(order) &&
                isSafeInteger(order.id, 1) &&
                isNullableString(order.public_id) &&
                isNullableString(order.tracking_id) &&
                isRecord(order.amounts) &&
                isDecimal(order.amounts.give) &&
                isDecimal(order.amounts.receive)))
    )
}

/** The list endpoint returns reviews directly, not an additional wrapper. */
function hasReviewListShape(value: unknown): boolean {
    return Array.isArray(value) && value.every(hasReviewShape)
}

/** The create endpoint wraps the same review projection under `review`. */
function hasReviewResultShape(value: unknown): boolean {
    return isRecord(value) && hasReviewShape(value.review)
}

/** Accesses the authenticated client's profile and published reviews. */
export class AccountService {
    #executor: RequestExecutor

    /** Binds account operations to the client's shared HTTP executor. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Reads profile, balance, order counters, and token metadata permitted by scope. */
    profile(options?: RequestControlOptions): Promise<PublicApiResponse<ClientProfile>> {
        return this.#executor.request<ClientProfile>(
            'GET',
            '/private/client',
            true,
            options,
            hasClientProfileShape,
        )
    }

    /** Reads one page of published reviews with the supplied filters and pagination. */
    reviews(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<Review[]>> {
        return this.#executor.request<Review[]>(
            'GET',
            '/private/reviews',
            true,
            { ...snapshotServiceObject(options), query },
            hasReviewListShape,
        )
    }

    /**
     * Submits a review for one owned order.
     *
     * The server decides moderation and rating policy. The client preserves the
     * caller's text and sends numeric order IDs as decimal strings, as required
     * by the wire contract.
     */
    createReview(
        input: ReviewCreateInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<ReviewResult>> {
        const data = snapshotServiceObject(input)
        const hasOrderId = data.order_id !== undefined && data.order_id !== null
        const hasTrackingId = data.tracking_id !== undefined && data.tracking_id !== null
        if (hasOrderId === hasTrackingId) {
            throw new TypeError('A review requires exactly one order ID or tracking ID.')
        }

        const body: {
            name: string
            text: string
            order_id?: string
            tracking_id?: string
            rating?: number
            rate_speed?: number
        } = {
            name: data.name,
            text: data.text,
        }

        if (hasOrderId) {
            if (typeof data.order_id !== 'string' && typeof data.order_id !== 'number') {
                throw new TypeError('A review order ID must be a string or safe integer.')
            }
            if (typeof data.order_id === 'number' && !Number.isSafeInteger(data.order_id)) {
                throw new RangeError(
                    'A numeric order ID must be a safe integer. Supply larger IDs as strings.',
                )
            }
            body.order_id = String(data.order_id)
        } else {
            body.tracking_id = data.tracking_id
        }

        if (data.rating !== undefined) {
            body.rating = data.rating
        }
        if (data.rate_speed !== undefined) {
            body.rate_speed = data.rate_speed
        }

        return this.#executor.request<ReviewResult>(
            'POST',
            '/private/reviews',
            true,
            { ...snapshotServiceObject(options), body },
            hasReviewResultShape,
        )
    }
}
