import type { ApiTokenSummary } from '../platform/types.js'

/** Exact decimal balance amounts in the account's currency. */
export interface AccountBalance {
    available: string
    hold: string
    currency: string
}

/** Order counters and the most recent order timestamp for the client. */
export interface AccountOrderStatistics {
    total: number
    completed: number
    rejected: number
    active: number
    last_order_at: string | null
}

/** Profile fields visible through the active token and its scopes. */
export interface ClientProfile {
    id: number
    name: string
    email: string
    phone: string | null
    locale: string | null
    is_email_verified: boolean
    is_account_verified: boolean
    created_at: string | null
    last_activity_at: string | null
    balance: AccountBalance | null
    orders: AccountOrderStatistics
    api_token: ApiTokenSummary | null
}

/** Publication state returned with a review. */
export interface ReviewStatus {
    id: number
    name: 'published' | 'moderation'
    is_published: boolean
}

/** Exact decimal amounts for an owner-visible order linked to a review. */
export interface ReviewOrderAmounts {
    give: string
    receive: string
}

/** Order details disclosed only when the token owner may view the order. */
export interface ReviewOrder {
    id: number
    public_id: string | null
    tracking_id: string | null
    amounts: ReviewOrderAmounts
}

/** The timestamps attached to a submitted review. */
export interface ReviewTimestamps {
    created_at: string | null
    updated_at: string | null
}

/** A published or newly submitted review, with optional owner-only order details. */
export interface Review {
    id: number
    status: ReviewStatus
    name: string | null
    text: string | null
    rating: number
    order: ReviewOrder | null
    timestamps: ReviewTimestamps
}

/** The common review fields sent without changing the caller's text. */
interface ReviewContent {
    name: string
    text: string
    rating?: number
    rate_speed?: number
}

/**
 * A review must identify one owned order by its public ID or tracking ID.
 * Numeric IDs are converted to decimal strings before JSON serialization.
 */
export type ReviewCreateInput = ReviewContent &
    ({ order_id: string | number; tracking_id?: never } | { order_id?: never; tracking_id: string })

/** The exact result wrapper returned when a review is submitted. */
export interface ReviewResult {
    review: Review
}
