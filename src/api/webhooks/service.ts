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
import type {
    WebhookCreateInput,
    WebhookDeleteResult,
    WebhookDeliveriesResult,
    WebhookDelivery,
    WebhookDeliveryResult,
    WebhookEndpoint,
    WebhookEndpointResult,
    WebhookEvent,
    WebhookEventResult,
    WebhookEventsResult,
    WebhookListResult,
    WebhookTestInput,
    WebhookTestResult,
    WebhookUpdateInput,
} from './models.js'

const basePath = '/private/webhooks'
const maxPageItems = 100

/** Narrows a decoded JSON value to an object without invoking its properties. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** Checks stable endpoint fields before a service exposes a subscription. */
function isEndpoint(value: unknown, requireSecret = false): value is WebhookEndpoint {
    if (!isRecord(value)) {
        return false
    }

    const events = value.events
    const secret = value.secret
    return (
        typeof value.id === 'string' &&
        typeof value.name === 'string' &&
        typeof value.url === 'string' &&
        Array.isArray(events) &&
        events.every((event: unknown) => typeof event === 'string') &&
        (value.status === 'active' || value.status === 'paused' || value.status === 'disabled') &&
        value.signing_algorithm === 'hmac-sha256-v2' &&
        (value.payload_version === undefined || value.payload_version === 'v2') &&
        (value.failure_count === undefined || Number.isSafeInteger(value.failure_count)) &&
        (secret === undefined || typeof secret === 'string') &&
        (!requireSecret || (typeof secret === 'string' && secret.length > 0))
    )
}

/** Checks a single endpoint wrapper, requiring the one-time secret when promised. */
function isEndpointResult(value: unknown, requireSecret = false): value is WebhookEndpointResult {
    return isRecord(value) && isEndpoint(value.endpoint, requireSecret)
}

/** Checks the endpoint catalog and its published event names. */
function isListResult(value: unknown): value is WebhookListResult {
    if (
        !isRecord(value) ||
        !Array.isArray(value.endpoints) ||
        !Array.isArray(value.events) ||
        !isRecord(value.limits)
    ) {
        return false
    }

    return (
        value.endpoints.every((endpoint: unknown) => isEndpoint(endpoint)) &&
        value.events.every(
            (event: unknown) =>
                isRecord(event) && typeof event.event === 'string' && typeof event.title === 'string',
        ) &&
        Object.values(value.limits).every(
            (limit: unknown) => typeof limit === 'number' && Number.isFinite(limit),
        )
    )
}

/** Checks the stable fields needed to identify a stored webhook event. */
function isEvent(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.id === 'string' &&
        typeof value.type === 'string' &&
        typeof value.status === 'string' &&
        isRecord(value.payload) &&
        Number.isSafeInteger(value.deliveries_count) &&
        (value.deliveries === undefined ||
            (Array.isArray(value.deliveries) && value.deliveries.every(isDelivery)))
    )
}

/** Checks the required diagnostic fields of one HTTP response, without exposing its body. */
function isDeliveryResponse(value: unknown): boolean {
    return (
        isRecord(value) &&
        (value.status === null || Number.isSafeInteger(value.status)) &&
        value.body === null &&
        (value.duration_ms === null || Number.isSafeInteger(value.duration_ms))
    )
}

/** Checks the required fields of one recorded HTTP attempt. */
function isDeliveryAttempt(value: unknown): boolean {
    return (
        isRecord(value) &&
        Number.isSafeInteger(value.attempt) &&
        typeof value.status === 'string' &&
        (value.response_status === null || Number.isSafeInteger(value.response_status)) &&
        (value.error_code === null || typeof value.error_code === 'string') &&
        (value.duration_ms === null || Number.isSafeInteger(value.duration_ms)) &&
        typeof value.started_at === 'string' &&
        (value.finished_at === null || typeof value.finished_at === 'string') &&
        (value.next_retry_at === null || typeof value.next_retry_at === 'string')
    )
}

/**
 * Checks required lifecycle fields and validates optional diagnostics when present.
 * A queued delivery may have no recorded HTTP exchange yet.
 */
function isDelivery(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.id === 'string' &&
        (value.status === 'queued' ||
            value.status === 'sending' ||
            value.status === 'succeeded' ||
            value.status === 'failed') &&
        Number.isSafeInteger(value.attempt) &&
        (value.endpoint === null || isRecord(value.endpoint)) &&
        (value.event === null || isRecord(value.event)) &&
        (value.payload_version === null || value.payload_version === 'v2') &&
        (value.signature_version === null || value.signature_version === 'v2') &&
        (value.retry_blocked_reason === null || value.retry_blocked_reason === 'protocol_retired') &&
        (value.request === undefined || isRecord(value.request)) &&
        (value.response === undefined || isDeliveryResponse(value.response)) &&
        (value.attempts === undefined ||
            (Array.isArray(value.attempts) && value.attempts.every(isDeliveryAttempt))) &&
        (value.error === undefined || isRecord(value.error))
    )
}

/** Rejects pages beyond the server's 100-record contract before callers use them. */
function isEventsResult(value: unknown): value is WebhookEventsResult {
    return (
        isRecord(value) &&
        Array.isArray(value.events) &&
        value.events.length <= maxPageItems &&
        value.events.every(isEvent)
    )
}

/** Rejects pages beyond the server's 100-record contract before callers use them. */
function isDeliveriesResult(value: unknown): value is WebhookDeliveriesResult {
    return (
        isRecord(value) &&
        Array.isArray(value.deliveries) &&
        value.deliveries.length <= maxPageItems &&
        value.deliveries.every(isDelivery)
    )
}

/** Checks one event result without constraining additive event fields. */
function isEventResult(value: unknown): value is WebhookEventResult {
    return isRecord(value) && isEvent(value.event)
}

/** Checks one delivery result without constraining additive diagnostics. */
function isDeliveryResult(value: unknown): value is WebhookDeliveryResult {
    return isRecord(value) && isDelivery(value.delivery)
}

/** Checks the deletion acknowledgement. */
function isDeleteResult(value: unknown): value is WebhookDeleteResult {
    return isRecord(value) && typeof value.deleted === 'boolean' && typeof value.id === 'string'
}

/** Checks a queued test event and its delivery references. */
function isTestResult(value: unknown): value is WebhookTestResult {
    if (!isRecord(value) || !isRecord(value.event) || !Array.isArray(value.deliveries)) {
        return false
    }

    return (
        typeof value.event.id === 'string' &&
        value.event.type === 'api.test' &&
        typeof value.event.status === 'string' &&
        value.deliveries.every((delivery: unknown) => isRecord(delivery) && typeof delivery.id === 'string')
    )
}

/**
 * Clones an endpoint while hiding callback credentials from normal diagnostics.
 *
 * The URL and optional one-time secret remain readable by explicit property
 * access. Non-enumerability prevents `console.log` and JSON serialization of a
 * service response from including either value.
 */
function protectEndpoint(endpoint: WebhookEndpoint): WebhookEndpoint {
    const protectedEndpoint = { ...endpoint }
    Object.defineProperty(protectedEndpoint, 'url', {
        value: endpoint.url,
        enumerable: false,
        writable: false,
        configurable: false,
    })
    if (endpoint.secret !== undefined) {
        Object.defineProperty(protectedEndpoint, 'secret', {
            value: endpoint.secret,
            enumerable: false,
            writable: false,
            configurable: false,
        })
    }
    return protectedEndpoint
}

/** Hides a callback URL inside a published delivery diagnostic section. */
function protectUrlRecord(record: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
    if (typeof record.url !== 'string') {
        return record
    }

    const protectedRecord = { ...record }
    Object.defineProperty(protectedRecord, 'url', {
        value: record.url,
        enumerable: false,
        writable: false,
        configurable: false,
    })
    return protectedRecord
}

/** Preserves delivery data while making callback URLs explicit-access-only. */
function protectDelivery(delivery: WebhookDelivery): WebhookDelivery {
    return {
        ...delivery,
        endpoint: delivery.endpoint === null ? null : protectUrlRecord(delivery.endpoint),
        ...(delivery.request === undefined ? {} : { request: protectUrlRecord(delivery.request) }),
    }
}

/** Applies the same URL protection to deliveries embedded in an event detail. */
function protectEvent(event: WebhookEvent): WebhookEvent {
    return event.deliveries === undefined
        ? event
        : { ...event, deliveries: event.deliveries.map(protectDelivery) }
}

/** Copies an endpoint result so only its protected endpoint reaches the caller. */
function protectEndpointResponse(
    response: PublicApiResponse<WebhookEndpointResult>,
): PublicApiResponse<WebhookEndpointResult> {
    return {
        ...response,
        result: { ...response.result, endpoint: protectEndpoint(response.result.endpoint) },
    }
}

/** Removes internal payload overrides from endpoint-specific request options. */
function controlsOnly(options: RequestOptions): RequestOptions {
    const {
        body: _unusedBody,
        rawJson: _unusedRawJson,
        query: _unusedQuery,
        ...controls
    } = snapshotServiceObject(options)
    return controls
}

/** Manages webhook subscriptions, test events, and delivery history. */
export class WebhooksService {
    #executor: RequestExecutor

    /** Binds webhook operations to the client's shared HTTP executor. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Lists subscriptions, available event types, and installation limits. */
    async list(options: RequestControlOptions = {}): Promise<PublicApiResponse<WebhookListResult>> {
        const response = await this.#executor.request<WebhookListResult>(
            'GET',
            basePath,
            true,
            controlsOnly(options),
            isListResult,
        )
        return {
            ...response,
            result: {
                ...response.result,
                endpoints: response.result.endpoints.map(protectEndpoint),
            },
        }
    }

    /** Reads one subscription configuration; a secret appears only in create or rotate receipts. */
    async get(
        endpointId: string,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<WebhookEndpointResult>> {
        const response = await this.#executor.request<WebhookEndpointResult>(
            'GET',
            `${basePath}/${pathSegment(endpointId)}`,
            true,
            controlsOnly(options),
            isEndpointResult,
        )
        return protectEndpointResponse(response)
    }

    /**
     * Creates a subscription and returns its one-time signing secret.
     *
     * Persist an idempotency key and the same input to recover a lost receipt
     * while the installation retains the idempotency record. Read the secret
     * explicitly and store it securely; normal diagnostics omit it.
     */
    async create(
        input: WebhookCreateInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<WebhookEndpointResult>> {
        const data = snapshotServiceObject(input)
        const body: Record<string, unknown> = {
            name: data.name,
            url: data.url,
            events: data.events,
        }
        if (data.payload_version !== undefined) {
            body.payload_version = data.payload_version
        }
        const response = await this.#executor.request<WebhookEndpointResult>(
            'POST',
            basePath,
            true,
            { ...controlsOnly(options), body },
            (value) => isEndpointResult(value, true),
        )
        return protectEndpointResponse(response)
    }

    /** Updates only supplied subscription fields, preserving unspecified values. */
    async update(
        endpointId: string,
        input: WebhookUpdateInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<WebhookEndpointResult>> {
        const data = snapshotServiceObject(input)
        const body: Record<string, unknown> = {}
        if (data.name !== undefined) body.name = data.name
        if (data.url !== undefined) body.url = data.url
        if (data.events !== undefined) body.events = data.events
        if (data.status !== undefined) body.status = data.status
        if (data.payload_version !== undefined) body.payload_version = data.payload_version

        const response = await this.#executor.request<WebhookEndpointResult>(
            'PATCH',
            `${basePath}/${pathSegment(endpointId)}`,
            true,
            { ...controlsOnly(options), body },
            isEndpointResult,
        )
        return protectEndpointResponse(response)
    }

    /** Deletes a subscription while the server retains its delivery history. */
    delete(
        endpointId: string,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<WebhookDeleteResult>> {
        return this.#executor.request<WebhookDeleteResult>(
            'DELETE',
            `${basePath}/${pathSegment(endpointId)}`,
            true,
            controlsOnly(options),
            isDeleteResult,
        )
    }

    /**
     * Rotates the subscription secret and returns its one-time replacement.
     *
     * Reuse a caller-owned idempotency key after an uncertain transport result
     * while the installation still retains the operation receipt.
     */
    async rotateSecret(
        endpointId: string,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<WebhookEndpointResult>> {
        const response = await this.#executor.request<WebhookEndpointResult>(
            'POST',
            `${basePath}/${pathSegment(endpointId)}/rotate-secret`,
            true,
            controlsOnly(options),
            (value) => isEndpointResult(value, true),
        )
        return protectEndpointResponse(response)
    }

    /** Queues an `api.test` event; no matching subscription may yield zero deliveries. */
    test(
        input?: WebhookTestInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<WebhookTestResult>> {
        const controls = controlsOnly(options)
        const requestOptions = input === undefined ? controls : { ...controls, body: input }
        return this.#executor.request<WebhookTestResult>(
            'POST',
            `${basePath}/test`,
            true,
            requestOptions,
            isTestResult,
        )
    }

    /** Lists at most 100 stored events for one page or opaque cursor. */
    async listEvents(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<WebhookEventsResult>> {
        const response = await this.#executor.request<WebhookEventsResult>(
            'GET',
            `${basePath}/events`,
            true,
            { ...controlsOnly(options), query },
            isEventsResult,
        )
        return {
            ...response,
            result: { ...response.result, events: response.result.events.map(protectEvent) },
        }
    }

    /** Reads one stored event with its delivery projections. */
    async getEvent(
        eventId: string,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<WebhookEventResult>> {
        const response = await this.#executor.request<WebhookEventResult>(
            'GET',
            `${basePath}/events/${pathSegment(eventId)}`,
            true,
            controlsOnly(options),
            isEventResult,
        )
        return { ...response, result: { ...response.result, event: protectEvent(response.result.event) } }
    }

    /** Lists at most 100 delivery records for one page or opaque cursor. */
    async listDeliveries(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<WebhookDeliveriesResult>> {
        const response = await this.#executor.request<WebhookDeliveriesResult>(
            'GET',
            `${basePath}/deliveries`,
            true,
            { ...controlsOnly(options), query },
            isDeliveriesResult,
        )
        return {
            ...response,
            result: { ...response.result, deliveries: response.result.deliveries.map(protectDelivery) },
        }
    }

    /** Reads one delivery and its recorded HTTP attempts. */
    async getDelivery(
        deliveryId: string,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<WebhookDeliveryResult>> {
        const response = await this.#executor.request<WebhookDeliveryResult>(
            'GET',
            `${basePath}/deliveries/${pathSegment(deliveryId)}`,
            true,
            controlsOnly(options),
            isDeliveryResult,
        )
        return {
            ...response,
            result: { ...response.result, delivery: protectDelivery(response.result.delivery) },
        }
    }

    /** Schedules an eligible delivery again or returns a protocol-retired rejection. */
    async retryDelivery(
        deliveryId: string,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<WebhookDeliveryResult>> {
        const response = await this.#executor.request<WebhookDeliveryResult>(
            'POST',
            `${basePath}/deliveries/${pathSegment(deliveryId)}/retry`,
            true,
            controlsOnly(options),
            isDeliveryResult,
        )
        return {
            ...response,
            result: { ...response.result, delivery: protectDelivery(response.result.delivery) },
        }
    }
}
