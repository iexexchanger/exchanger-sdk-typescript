import { Buffer } from 'node:buffer'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { isExactSafeIntegerSource } from './internal/numbers.js'

/** Headers from Fetch or a Node HTTP request, including repeated header values. */
export type WebhookHeaders = Headers | Readonly<Record<string, string | readonly string[] | undefined>>

/** Settings for authenticating one endpoint's compact v2 webhook deliveries. */
export type WebhookReceiverOptions = {
    /** The endpoint signing secret returned when the subscription was created or rotated. */
    secret: string
    /** Maximum absolute difference between the delivery timestamp and the receiver clock. */
    toleranceSeconds?: number
    /** Override the receiver clock for deterministic tests or a trusted time source. */
    nowSeconds?: number
    /** Maximum raw body size. Apply the same limit while reading the HTTP request. */
    maxBodyBytes?: number
    /** Maximum number of header fields, counting repeated values separately. */
    maxHeaderFields?: number
    /** Maximum aggregate size of header names, values, and HTTP framing. */
    maxHeaderBytes?: number
    /** Maximum number of bytes in the signed event type. */
    maxEventTypeBytes?: number
}

/** A resource that can be fetched through the authenticated API after delivery. */
export type WebhookResourceReference = {
    type: string | null
    id: string | null
}

/** The closed data projection used by compact v2 notifications. */
export type WebhookNotificationData = {
    resource: WebhookResourceReference
    from_status?: number
    to_status?: number
}

/** An authenticated notification. Persist its ID to deduplicate later deliveries. */
export type VerifiedWebhookNotification = {
    id: string
    type: string
    created_at: string
    request_id: string
    correlation_id: string
    payload_version: 'v2'
    data: WebhookNotificationData
    test?: true
    sample_of?: string
}

export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 1_048_576
export const DEFAULT_WEBHOOK_MAX_HEADER_FIELDS = 256
export const DEFAULT_WEBHOOK_MAX_HEADER_BYTES = 65_536
export const DEFAULT_WEBHOOK_MAX_EVENT_TYPE_BYTES = 128

const MAX_HEADER_NAME_BYTES = 256
const MAX_HEADER_VALUE_BYTES = 8_192

const signedHeaderNames = new Set([
    'x-webhook-event-id',
    'x-webhook-event-type',
    'x-webhook-timestamp',
    'x-webhook-attempt',
    'x-webhook-nonce',
    'x-webhook-signature-version',
    'x-webhook-signature',
])

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const positiveDecimalPattern = /^[1-9][0-9]{0,15}$/
const signaturePattern = /^sha256=([0-9a-f]{64})$/
const eventTypePattern = /^[!-~]+$/
const dateTimePattern =
    /^(\d{4})-(\d{2})-(\d{2})[Tt](?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:[Zz]|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/

type SignedHeaders = {
    id: string
    eventType: string
    timestamp: string
    timestampSeconds: number
    attempt: string
    nonce: string
    signatureHex: string
}

/**
 * Authenticate an incoming compact v2 delivery against its exact HTTP bytes.
 * Invalid headers, signatures, timestamps, UTF-8, or event data return null.
 * The caller must limit the ingress read and deduplicate verified event IDs.
 */
export function verifyWebhook(
    rawBody: Uint8Array,
    headers: WebhookHeaders,
    options: WebhookReceiverOptions,
): VerifiedWebhookNotification | null {
    const {
        secret,
        toleranceSeconds = 300,
        nowSeconds = Math.floor(Date.now() / 1_000),
        maxBodyBytes = DEFAULT_WEBHOOK_MAX_BODY_BYTES,
        maxHeaderFields = DEFAULT_WEBHOOK_MAX_HEADER_FIELDS,
        maxHeaderBytes = DEFAULT_WEBHOOK_MAX_HEADER_BYTES,
        maxEventTypeBytes = DEFAULT_WEBHOOK_MAX_EVENT_TYPE_BYTES,
    } = options

    if (
        !(rawBody instanceof Uint8Array) ||
        typeof secret !== 'string' ||
        secret.length === 0 ||
        !isNonnegativeSafeInteger(toleranceSeconds) ||
        !isNonnegativeSafeInteger(nowSeconds) ||
        !isPositiveSafeInteger(maxBodyBytes) ||
        !isPositiveSafeInteger(maxHeaderFields) ||
        !isPositiveSafeInteger(maxHeaderBytes) ||
        !isPositiveSafeInteger(maxEventTypeBytes) ||
        maxEventTypeBytes > MAX_HEADER_VALUE_BYTES ||
        rawBody.byteLength > maxBodyBytes
    ) {
        return null
    }

    const signed = collectSignedHeaders(headers, maxHeaderFields, maxHeaderBytes, maxEventTypeBytes)
    if (signed === null || Math.abs(nowSeconds - signed.timestampSeconds) > toleranceSeconds) {
        return null
    }

    // Use one private snapshot for authentication and parsing, including when
    // the caller supplied a view over memory shared with another worker.
    const body = Buffer.from(rawBody)
    const bodyDigest = createHash('sha256').update(body).digest('hex')
    const canonical = [
        'webhook-v2',
        signed.id,
        signed.eventType,
        signed.timestamp,
        signed.attempt,
        signed.nonce,
        bodyDigest,
    ].join('\n')
    const expected = createHmac('sha256', secret).update(canonical, 'utf8').digest()
    const received = Buffer.from(signed.signatureHex, 'hex')
    if (!timingSafeEqual(expected, received)) {
        return null
    }

    let bodyText: string
    try {
        // Preserving a BOM makes it invalid JSON, matching the signed wire contract.
        bodyText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(body)
    } catch {
        return null
    }

    // Node 24's reviver source preserves numeric spelling that JSON.parse would
    // otherwise round before Number.isSafeInteger can inspect a status value.
    const statusSources = new WeakMap<object, Map<string, string>>()
    function captureStatusSource(
        this: unknown,
        key: string,
        value: unknown,
        context?: { source?: string },
    ): unknown {
        if ((key === 'from_status' || key === 'to_status') && typeof this === 'object' && this !== null) {
            const sources = statusSources.get(this) ?? new Map<string, string>()
            sources.set(key, context?.source ?? '')
            statusSources.set(this, sources)
        }
        return value
    }

    let notification: unknown
    try {
        notification = JSON.parse(bodyText, captureStatusSource)
    } catch {
        return null
    }

    return isWebhookNotification(notification, signed.id, signed.eventType, statusSources)
        ? notification
        : null
}

/** Iterate a Node header record without copying all untrusted fields first. */
function* recordEntries(
    record: Readonly<Record<string, string | readonly string[] | undefined>>,
): IterableIterator<[string, string | readonly string[] | undefined]> {
    for (const name in record) {
        if (Object.hasOwn(record, name)) {
            yield [name, record[name]]
        }
    }
}

/** Bound every header before normalizing the seven required delivery fields. */
function collectSignedHeaders(
    headers: WebhookHeaders,
    maxHeaderFields: number,
    maxHeaderBytes: number,
    maxEventTypeBytes: number,
): SignedHeaders | null {
    const values = new Map<string, string>()
    const entries = headers instanceof Headers ? headers.entries() : recordEntries(headers)
    let fieldCount = 0
    let totalBytes = 0

    for (const [name, rawValues] of entries) {
        if (name.length === 0 || name.length > MAX_HEADER_NAME_BYTES) {
            return null
        }
        const nameBytes = Buffer.byteLength(name, 'utf8')
        if (nameBytes > MAX_HEADER_NAME_BYTES) {
            return null
        }

        let candidates: readonly string[]
        if (typeof rawValues === 'string') {
            candidates = [rawValues]
        } else if (Array.isArray(rawValues)) {
            candidates = rawValues
        } else if (rawValues === undefined) {
            candidates = []
        } else {
            return null
        }
        if (candidates.length > maxHeaderFields - fieldCount) {
            return null
        }

        const normalizedName = name.toLowerCase()
        if (candidates.length === 0) {
            fieldCount++
            totalBytes += nameBytes + 4
            if (
                fieldCount > maxHeaderFields ||
                totalBytes > maxHeaderBytes ||
                signedHeaderNames.has(normalizedName)
            ) {
                return null
            }
            continue
        }

        for (const candidate of candidates) {
            if (typeof candidate !== 'string' || candidate.length > MAX_HEADER_VALUE_BYTES) {
                return null
            }
            const valueBytes = Buffer.byteLength(candidate, 'utf8')
            if (valueBytes > MAX_HEADER_VALUE_BYTES) {
                return null
            }
            fieldCount++
            totalBytes += nameBytes + valueBytes + 4
            if (fieldCount > maxHeaderFields || totalBytes > maxHeaderBytes) {
                return null
            }
        }

        if (signedHeaderNames.has(normalizedName)) {
            if (candidates.length !== 1 || values.has(normalizedName)) {
                return null
            }
            const normalizedValue = candidates[0]?.replace(/^[ \t]+|[ \t]+$/g, '') ?? ''
            if (normalizedValue === '') {
                return null
            }
            values.set(normalizedName, normalizedValue)
        }
    }

    const id = values.get('x-webhook-event-id')
    const eventType = values.get('x-webhook-event-type')
    const timestamp = values.get('x-webhook-timestamp')
    const attempt = values.get('x-webhook-attempt')
    const nonce = values.get('x-webhook-nonce')
    const signature = values.get('x-webhook-signature')
    const signatureHex = signaturePattern.exec(signature ?? '')?.[1]
    if (
        values.get('x-webhook-signature-version') !== 'v2' ||
        id === undefined ||
        !uuidPattern.test(id) ||
        eventType === undefined ||
        Buffer.byteLength(eventType, 'utf8') > maxEventTypeBytes ||
        !eventTypePattern.test(eventType) ||
        eventType.includes(',') ||
        timestamp === undefined ||
        !positiveDecimalPattern.test(timestamp) ||
        attempt === undefined ||
        !positiveDecimalPattern.test(attempt) ||
        nonce === undefined ||
        !uuidPattern.test(nonce) ||
        signatureHex === undefined
    ) {
        return null
    }

    const timestampSeconds = Number(timestamp)
    if (!Number.isSafeInteger(timestampSeconds) || !Number.isSafeInteger(Number(attempt))) {
        return null
    }

    return { id, eventType, timestamp, timestampSeconds, attempt, nonce, signatureHex }
}

/** Verify the authenticated event envelope and its closed compact data shape. */
function isWebhookNotification(
    value: unknown,
    id: string,
    eventType: string,
    statusSources: WeakMap<object, Map<string, string>>,
): value is VerifiedWebhookNotification {
    if (
        !isRecord(value) ||
        value.id !== id ||
        value.type !== eventType ||
        typeof value.created_at !== 'string' ||
        !isDateTime(value.created_at) ||
        typeof value.request_id !== 'string' ||
        typeof value.correlation_id !== 'string' ||
        value.payload_version !== 'v2' ||
        (Object.hasOwn(value, 'test') && value.test !== true) ||
        (Object.hasOwn(value, 'sample_of') && typeof value.sample_of !== 'string')
    ) {
        return false
    }

    return isCompactData(value.data, statusSources)
}

/** Distinguish a JSON object from null and arrays during validation. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validate the calendar date and RFC 3339 timezone syntax without normalization. */
function isDateTime(value: string): boolean {
    const parts = dateTimePattern.exec(value)
    if (parts === null || parts[1] === undefined || parts[2] === undefined || parts[3] === undefined) {
        return false
    }

    const year = Number(parts[1])
    const month = Number(parts[2])
    const day = Number(parts[3])
    const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
    const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return year > 0 && day > 0 && day <= (daysInMonth[month - 1] ?? 0)
}

/** Validate the resource reference and exact numeric status values. */
function isCompactData(
    value: unknown,
    statusSources: WeakMap<object, Map<string, string>>,
): value is WebhookNotificationData {
    if (
        !isRecord(value) ||
        Object.keys(value).some((key) => key !== 'resource' && key !== 'from_status' && key !== 'to_status')
    ) {
        return false
    }

    const resource = value.resource
    if (
        !isRecord(resource) ||
        Object.keys(resource).length !== 2 ||
        !Object.hasOwn(resource, 'type') ||
        !Object.hasOwn(resource, 'id') ||
        (resource.type !== null && typeof resource.type !== 'string') ||
        (resource.id !== null && typeof resource.id !== 'string')
    ) {
        return false
    }

    const rawNumbers = statusSources.get(value)
    for (const field of ['from_status', 'to_status']) {
        if (Object.hasOwn(value, field)) {
            const status = value[field]
            const source = rawNumbers?.get(field)
            if (
                typeof status !== 'number' ||
                !Number.isSafeInteger(status) ||
                source === undefined ||
                !isExactSafeIntegerSource(source)
            ) {
                return false
            }
        }
    }
    return true
}

/** Require a nonnegative integer that JavaScript can compare exactly. */
function isNonnegativeSafeInteger(value: number): boolean {
    return Number.isSafeInteger(value) && value >= 0
}

/** Require a positive integer for a resource budget. */
function isPositiveSafeInteger(value: number): boolean {
    return Number.isSafeInteger(value) && value > 0
}
