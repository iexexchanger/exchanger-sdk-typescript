/** Subscription, event, and delivery records managed by the webhook API. */

/** The outbound notification payload version supported by this API contract. */
export type WebhookPayloadVersion = 'v2'

/**
 * A webhook subscription. `secret` is returned only when an endpoint is created
 * or its secret is rotated; persist that one-time value in secure storage.
 * Service results keep `url` and `secret` accessible but non-enumerable so
 * ordinary object and JSON diagnostics do not reveal callback credentials.
 */
export type WebhookEndpoint = {
    readonly id: string
    readonly name: string
    readonly url: string
    readonly events: readonly string[]
    readonly status: 'active' | 'paused' | 'disabled'
    readonly signing_algorithm: 'hmac-sha256-v2'
    readonly payload_version?: WebhookPayloadVersion
    readonly secret_fingerprint?: string | null
    readonly secret?: string
    readonly failure_count?: number
    readonly last_delivery_at?: string | null
    readonly last_success_at?: string | null
    readonly last_failure_at?: string | null
    readonly created_at?: string | null
    readonly updated_at?: string | null
}

/** An event name that a subscription may request. */
export type WebhookEventCatalogItem = {
    readonly event: string
    readonly title: string
}

/** Registration fields for a new outbound webhook destination. */
export type WebhookCreateInput = {
    readonly name: string
    readonly url: string
    readonly events: readonly string[]
    readonly payload_version?: WebhookPayloadVersion
}

/** Fields that may change on an existing destination. */
export type WebhookUpdateInput = Partial<WebhookCreateInput> & {
    readonly status?: 'active' | 'paused' | 'disabled'
}

/** Selects a test destination and optional JSON event data. */
export type WebhookTestInput = {
    readonly endpoint_id?: string
    readonly event_type?: string
    readonly payload?: Readonly<Record<string, unknown>>
}

/** The queued test event and the deliveries scheduled for matching endpoints. */
export type WebhookTestResult = {
    readonly event: Readonly<{
        id: string
        type: 'api.test'
        status: string
        request_id: string
        correlation_id: string
    }>
    readonly deliveries: ReadonlyArray<
        Readonly<{
            id: string
            status: string
            endpoint_id?: string | null
            payload_version: WebhookPayloadVersion
            signature_version: 'v2'
            retry_blocked_reason: string | null
        }>
    >
}

/** One stored outbound event and its optional delivery projections. */
export type WebhookEvent = {
    readonly id: string
    readonly type: string
    readonly resource?: Readonly<Record<string, unknown>>
    readonly status: string
    readonly request_id?: string | null
    readonly correlation_id?: string | null
    readonly idempotency_key?: string | null
    readonly payload: Readonly<Record<string, unknown>>
    readonly deliveries_count: number
    readonly deliveries?: readonly WebhookDelivery[]
    readonly available_at?: string | null
    readonly dispatched_at?: string | null
    readonly completed_at?: string | null
    readonly created_at?: string | null
    readonly updated_at?: string | null
}

/** Sanitized diagnostics for one HTTP delivery attempt. */
export type WebhookDeliveryAttempt = {
    readonly attempt: number
    readonly status: string
    readonly response_status: number | null
    readonly error_code: string | null
    readonly duration_ms: number | null
    readonly started_at: string
    readonly finished_at: string | null
    readonly next_retry_at: string | null
}

/**
 * Delivery lifecycle and optional HTTP diagnostics. Queued deliveries can omit
 * the request, response, error, and attempt history until those records exist.
 */
export type WebhookDelivery = {
    readonly id: string
    readonly status: 'queued' | 'sending' | 'succeeded' | 'failed'
    readonly attempt: number
    readonly payload_version: WebhookPayloadVersion | null
    readonly signature_version: 'v2' | null
    readonly retry_blocked_reason: 'protocol_retired' | null
    readonly endpoint: Readonly<Record<string, unknown>> | null
    readonly event: Readonly<Record<string, unknown>> | null
    readonly request?: Readonly<Record<string, unknown>>
    readonly response?: Readonly<{
        status: number | null
        body: null
        duration_ms: number | null
    }>
    readonly error?: Readonly<Record<string, unknown>>
    readonly attempts?: readonly WebhookDeliveryAttempt[]
    readonly next_retry_at?: string | null
    readonly delivered_at?: string | null
    readonly created_at?: string | null
    readonly updated_at?: string | null
}

/** Subscriptions, supported event names, and installation limits. */
export type WebhookListResult = {
    readonly endpoints: readonly WebhookEndpoint[]
    readonly events: readonly WebhookEventCatalogItem[]
    readonly limits: Readonly<Record<string, number>>
}

/** The subscription returned by a create, update, rotation, or detail request. */
export type WebhookEndpointResult = { readonly endpoint: WebhookEndpoint }
/** The identifier and confirmation returned after removing a subscription. */
export type WebhookDeleteResult = { readonly deleted: boolean; readonly id: string }
/** The collection of stored webhook events returned by an event list request. */
export type WebhookEventsResult = { readonly events: readonly WebhookEvent[] }
/** One stored webhook event returned by an event detail request. */
export type WebhookEventResult = { readonly event: WebhookEvent }
/** The collection of delivery records returned by a delivery list request. */
export type WebhookDeliveriesResult = { readonly deliveries: readonly WebhookDelivery[] }
/** One delivery record returned by a delivery detail request. */
export type WebhookDeliveryResult = { readonly delivery: WebhookDelivery }
