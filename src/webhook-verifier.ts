import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { integer, nullable, oneOf, shape, text } from './internal/guards.js'
import { dateTime, parseJson, snapshotBytes } from './internal/values.js'

/**
 * Default byte budget for the compact notification, including whitespace.
 * Apply the same limit while collecting the body from an inbound HTTP stream.
 */
export const DEFAULT_WEBHOOK_MAX_BODY_BYTES = 1_048_576

/**
 * Default aggregate header budget, including separators and line endings.
 * Use this value to configure an upstream HTTP parser before verification.
 */
export const DEFAULT_WEBHOOK_MAX_HEADER_BYTES = 8_192

/**
 * Default number of accepted header occurrences, including unrelated headers.
 * Reject excess fields at the HTTP boundary instead of silently truncating them.
 */
export const DEFAULT_WEBHOOK_MAX_HEADER_FIELDS = 64

/**
 * Original HTTP headers. In Node prefer IncomingMessage.headersDistinct so
 * separate occurrences of a signed header remain distinguishable.
 */
export type WebhookHeaders = Headers | Readonly<Record<string, string | readonly string[] | undefined>>

/**
 * Configure one verification attempt using the endpoint's own signing secret.
 * The default clock window is 300 seconds in either direction. Override the
 * time only with a trusted Unix timestamp, in whole seconds.
 */
export interface WebhookReceiverOptions {
    readonly secret: string
    readonly nowSeconds?: number
    readonly toleranceSeconds?: number
    readonly maxBodyBytes?: number
    readonly maxHeaderBytes?: number
    readonly maxHeaderFields?: number
    readonly maxEventTypeBytes?: number
}

/**
 * Compact delivery authenticated against the original payload bytes.
 * Deduplicate by event ID before processing a business action. Retrieve
 * current resource details through the API if the event requires them.
 */
export interface WebhookNotification {
    readonly id: string
    readonly type: string
    readonly created_at: string
    readonly request_id: string
    readonly correlation_id: string
    readonly payload_version: 'v2'
    readonly test?: true
    readonly sample_of?: string
    readonly data: {
        readonly resource: {
            readonly type: string | null
            readonly id: string | null
        }
        readonly from_status?: number
        readonly to_status?: number
    }
}

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu
const positiveDecimal = /^[1-9][0-9]{0,15}$/u
const notification = shape(
    {
        id: text,
        type: text,
        created_at: dateTime,
        request_id: text,
        correlation_id: text,
        payload_version: oneOf('v2'),
        data: shape(
            {
                resource: shape({ type: nullable(text), id: nullable(text) }),
            },
            {
                from_status: integer,
                to_status: integer,
            },
        ),
    },
    {
        test: oneOf(true),
        sample_of: text,
    },
)

/**
 * Iterate individual occurrences up to the caller's budget. Headers entries
 * may already be comma-joined, which is never valid for a signed field.
 */
function* headerEntries(input: WebhookHeaders): Generator<[string, string]> {
    if (input instanceof Headers) {
        yield* input.entries()
        return
    }
    for (const name in input) {
        if (!Object.hasOwn(input, name)) {
            continue
        }
        const values = input[name]
        if (values === undefined) {
            continue
        }
        if (typeof values === 'string') {
            yield [name, values]
        } else {
            for (const item of values) {
                yield [name, item]
            }
        }
    }
}

/**
 * Read the signed namespace case-insensitively and refuse multiple occurrences.
 * Account for every header line, including fields outside this namespace.
 */
function collectHeaders(input: WebhookHeaders, count: number, bytes: number): Map<string, string> | null {
    const headers = new Map<string, string>()
    for (const [name, value] of headerEntries(input)) {
        if (--count < 0 || typeof value !== 'string' || name.length + value.length > bytes) {
            return null
        }
        bytes -= Buffer.byteLength(name) + Buffer.byteLength(value) + 4
        if (bytes < 0 || !name || /[\r\n\0]/u.test(name + value)) {
            return null
        }
        const lower = name.toLowerCase()
        if (lower.startsWith('x-webhook-')) {
            if (headers.has(lower) || value.includes(',')) {
                return null
            }
            headers.set(lower, value)
        }
    }
    return headers
}

/**
 * Parse only authenticated bytes, then bind the event identity to the headers.
 * The compact resource and transition objects do not permit extra fields.
 */
function decodeNotification(bytes: Uint8Array, id: string, type: string): WebhookNotification | null {
    const source = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    const value = parseJson(source)
    if (!notification(value) || value.id !== id || value.type !== type) {
        return null
    }
    if (
        Object.keys(value.data.resource).length !== 2 ||
        Object.keys(value.data).some((key) => !['resource', 'from_status', 'to_status'].includes(key))
    ) {
        return null
    }
    return value
}

/**
 * Verify one v2 delivery without constructing an API client. Pass the raw,
 * unparsed HTTP body. A malformed payload, invalid configuration, failed MAC
 * or expired timestamp returns null. The receiver still owns replay storage.
 */
export function verifyWebhook(
    body: Uint8Array,
    headers: WebhookHeaders,
    options: WebhookReceiverOptions,
): WebhookNotification | null {
    try {
        const {
            secret,
            nowSeconds = Math.floor(Date.now() / 1000),
            toleranceSeconds = 300,
            maxBodyBytes = DEFAULT_WEBHOOK_MAX_BODY_BYTES,
            maxHeaderFields = DEFAULT_WEBHOOK_MAX_HEADER_FIELDS,
            maxHeaderBytes = DEFAULT_WEBHOOK_MAX_HEADER_BYTES,
            maxEventTypeBytes = 128,
        } = options
        if (
            typeof secret !== 'string' ||
            !secret.trim() ||
            !secret.isWellFormed() ||
            !Number.isSafeInteger(nowSeconds) ||
            nowSeconds < 0 ||
            !Number.isSafeInteger(toleranceSeconds) ||
            toleranceSeconds < 0 ||
            ![maxBodyBytes, maxHeaderFields, maxHeaderBytes, maxEventTypeBytes].every(
                (bound) => Number.isSafeInteger(bound) && bound > 0,
            )
        ) {
            return null
        }
        const fields = collectHeaders(headers, maxHeaderFields, maxHeaderBytes)
        if (fields?.get('x-webhook-signature-version') !== 'v2') {
            return null
        }
        const id = fields.get('x-webhook-event-id') ?? ''
        const type = fields.get('x-webhook-event-type') ?? ''
        const timestamp = fields.get('x-webhook-timestamp') ?? ''
        const attempt = fields.get('x-webhook-attempt') ?? ''
        const nonce = fields.get('x-webhook-nonce') ?? ''
        const signature = fields.get('x-webhook-signature') ?? ''
        if (
            !uuid.test(id) ||
            !uuid.test(nonce) ||
            !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(type) ||
            Buffer.byteLength(type) > maxEventTypeBytes ||
            !positiveDecimal.test(timestamp) ||
            !Number.isSafeInteger(Number(timestamp)) ||
            !positiveDecimal.test(attempt) ||
            !Number.isSafeInteger(Number(attempt)) ||
            Math.abs(nowSeconds - Number(timestamp)) > toleranceSeconds ||
            !/^sha256=[0-9a-f]{64}$/u.test(signature)
        ) {
            return null
        }
        // Take one copy to keep the authenticated and decoded byte ranges
        // identical, even when the original view uses shared memory.
        const bytes = snapshotBytes(body, maxBodyBytes)
        if (!bytes) {
            return null
        }
        const digest = createHash('sha256').update(bytes).digest('hex')
        const message = ['webhook-v2', id, type, timestamp, attempt, nonce, digest].join('\n')
        const expected = createHmac('sha256', secret).update(message).digest()
        const received = Buffer.from(signature.slice('sha256='.length), 'hex')
        if (!timingSafeEqual(received, expected)) {
            return null
        }
        return decodeNotification(bytes, id, type)
    } catch {
        return null
    }
}
