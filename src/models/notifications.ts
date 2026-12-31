import {
    shape,
    text,
    nonblank,
    positive,
    nullable,
    record,
    integer,
    count,
    list,
    oneOf,
    type Model,
} from '../internal/guards.js'

const endpoint = shape(
    {
        id: nonblank,
        name: text,
        url: nonblank,
        events: list(text),
        status: oneOf('active', 'paused', 'disabled'),
        signing_algorithm: oneOf('hmac-sha256-v2'),
    },
    {
        payload_version: oneOf('v2'),
        secret: nonblank,
        secret_fingerprint: nullable(text),
        failure_count: count,
        last_delivery_at: nullable(text),
        last_success_at: nullable(text),
        last_failure_at: nullable(text),
        created_at: nullable(text),
        updated_at: nullable(text),
    },
)
export const subscription = shape({ endpoint })
export const subscriptions = shape({
    endpoints: list(endpoint),
    events: list(shape({ event: text, title: text })),
    limits: record,
})
export const removed = shape({ id: text, deleted: oneOf(true) })
const attempt = shape({
    attempt: positive,
    status: text,
    response_status: nullable(integer),
    error_code: nullable(text),
    duration_ms: nullable(count),
    started_at: text,
    finished_at: nullable(text),
    next_retry_at: nullable(text),
})
const delivery = shape(
    {
        id: nonblank,
        status: oneOf('queued', 'sending', 'succeeded', 'failed'),
        attempt: count,
        endpoint: nullable(shape({}, { id: text, url: text, name: text })),
        event: nullable(shape({}, { id: text, type: text })),
        payload_version: oneOf('v2', null),
        signature_version: oneOf('v2', null),
        retry_blocked_reason: oneOf('protocol_retired', null),
    },
    {
        request: shape({}, { url: text, method: text }),
        response: shape({ status: nullable(integer), body: oneOf(null), duration_ms: nullable(count) }),
        attempts: list(attempt),
        error: shape({}, { code: nullable(text), message: nullable(text) }),
        next_retry_at: nullable(text),
        delivered_at: nullable(text),
    },
)
const event = shape(
    {
        id: nonblank,
        type: text,
        status: text,
        payload: shape({ payload_version: oneOf('v2') }),
        deliveries_count: count,
    },
    {
        resource: record,
        request_id: nullable(text),
        correlation_id: nullable(text),
        idempotency_key: nullable(text),
        deliveries: list(delivery),
        created_at: nullable(text),
    },
)
export const deliveryResult = shape({ delivery })
export const deliveries = shape({ deliveries: list(delivery) })
export const eventResult = shape({ event })
export const events = shape({ events: list(event) })
export const testResult = shape({
    event: shape(
        { id: nonblank, type: oneOf('api.test'), status: text },
        { request_id: text, correlation_id: text },
    ),
    deliveries: list(
        shape({
            id: nonblank,
            status: text,
            endpoint_id: text,
            payload_version: oneOf('v2'),
            signature_version: oneOf('v2'),
            retry_blocked_reason: oneOf(null),
        }),
    ),
})

/**
 * Registered destination. Copy a newly returned secret directly to secure storage.
 * A normal lookup can omit that secret even when the destination is active.
 */
export type Subscription = Model<typeof endpoint>

/**
 * Registered destinations, supported event names and installation limits.
 * Use the catalog presented by this installation when choosing event subscriptions.
 */
export type SubscriptionList = Model<typeof subscriptions>

/**
 * Confirmation that the specified destination was deleted.
 * The literal deletion flag distinguishes this acknowledgement from a paused subscription.
 */
export type RemovedSubscription = Model<typeof removed>

/**
 * Outgoing event as recorded in the API, potentially including delivery details.
 * One event may produce several independent deliveries to different receivers.
 */
export type NotificationEvent = Model<typeof event>

/**
 * Delivery state, protocol availability and optional attempt diagnostics.
 * A retired delivery can have null protocol versions and an explicit retry restriction.
 */
export type Delivery = Model<typeof delivery>

/**
 * Test event and the deliveries scheduled for its recipients.
 * Queueing is asynchronous. Each delivery ID can be used to poll for completion.
 */
export type SubscriptionTest = Model<typeof testResult>
