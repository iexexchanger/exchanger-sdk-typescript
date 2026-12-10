import type { ApiMeta, ApiPagination, PublicApiResponse } from '../api/contracts/protocol.js'
import { ApiError, ProtocolError } from '../errors.js'
import { isExactSafeIntegerSource } from './numbers.js'

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Checks JSON depth and structural tokens before allocating the decoded object graph. */
export function jsonStructureWithinLimits(text: string, maxTokens: number): boolean {
    let quoted = false
    let escaped = false
    let depth = 0
    let tokens = 0

    for (let index = 0; index < text.length; index += 1) {
        const char = text[index]
        if (quoted) {
            if (escaped) {
                escaped = false
            } else if (char === '\\') {
                escaped = true
            } else if (char === '"') {
                quoted = false
            }
            continue
        }

        if (char === '"') {
            quoted = true
        } else if (char === '{' || char === '[') {
            ++depth
            ++tokens
        } else if (char === '}' || char === ']') {
            --depth
        } else if (char === ':' || char === ',') {
            ++tokens
        }
        if (depth < 0 || depth > 64 || tokens > maxTokens) {
            return false
        }
    }
    return depth === 0 && !quoted
}

/** Bounds decoded arrays without repeating the number validation done by the reviver. */
function checkArraySizes(value: unknown, status: number): void {
    if (Array.isArray(value)) {
        if (value.length > 10_000) {
            throw new ProtocolError('The API response contains an oversized JSON array.', status)
        }
        for (const item of value) {
            checkArraySizes(item, status)
        }
    } else if (isRecord(value)) {
        for (const key in value) {
            if (Object.hasOwn(value, key)) {
                checkArraySizes(value[key], status)
            }
        }
    }
}

function isInteger(value: unknown, minimum = 0): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum
}

function isPagination(value: unknown): value is ApiPagination {
    if (!isRecord(value) || !isInteger(value['per_page'], 1) || typeof value['has_more'] !== 'boolean') {
        return false
    }
    if (value['mode'] === 'cursor') {
        return (
            (value['cursor'] === null || typeof value['cursor'] === 'string') &&
            (value['next_cursor'] === null || typeof value['next_cursor'] === 'string') &&
            Array.isArray(value['sort']) &&
            value['sort'].every((field: unknown) => field === 'id' || field === '-id')
        )
    }
    return (
        value['mode'] === 'page' &&
        isInteger(value['current_page'], 1) &&
        isInteger(value['total']) &&
        isInteger(value['last_page'], 1) &&
        (value['from'] === null || isInteger(value['from'])) &&
        (value['to'] === null || isInteger(value['to']))
    )
}

function isMeta(value: unknown): value is ApiMeta {
    return (
        isRecord(value) &&
        typeof value['request_id'] === 'string' &&
        typeof value['correlation_id'] === 'string' &&
        typeof value['timestamp'] === 'string' &&
        (value['pagination'] === undefined || isPagination(value['pagination'])) &&
        (value['summary'] === undefined || isRecord(value['summary'])) &&
        (value['filters'] === undefined ||
            isRecord(value['filters']) ||
            (Array.isArray(value['filters']) && value['filters'].length === 0)) &&
        (value['sort'] === undefined ||
            (Array.isArray(value['sort']) &&
                value['sort'].every((entry: unknown) => typeof entry === 'string')))
    )
}

/** Decodes a bounded JSON envelope and translates remote rejections into safe diagnostics. */
export function decodeResponse<T>(
    status: number,
    headers: Headers,
    bytes: Uint8Array,
    maxTokens: number,
    validate?: (value: unknown) => boolean,
    pageField?: 'events' | 'deliveries' | 'receipts',
): PublicApiResponse<T> {
    let text: string
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    } catch {
        throw new ProtocolError('The API response is not UTF-8.', status)
    }

    if (!jsonStructureWithinLimits(text, maxTokens)) {
        throw new ProtocolError(
            'The API response exceeds the JSON structure limit or is incomplete.',
            status,
        )
    }
    let envelope: unknown
    let impreciseNumber = false
    try {
        envelope = JSON.parse(text, (_key: string, value: unknown, context?: { source?: string }) => {
            if (
                typeof value === 'number' &&
                (!Number.isFinite(value) ||
                    (Number.isInteger(value) &&
                        (!Number.isSafeInteger(value) || !isExactSafeIntegerSource(context?.source ?? ''))))
            ) {
                impreciseNumber = true
            }
            return value
        })
    } catch {
        throw new ProtocolError('The API response is not valid JSON.', status)
    }
    if (impreciseNumber) {
        throw new ProtocolError('The API response contains a number outside the supported range.', status)
    }
    checkArraySizes(envelope, status)

    if (!isRecord(envelope) || typeof envelope['message'] !== 'string' || !isMeta(envelope['meta'])) {
        throw new ProtocolError('The API response is missing envelope metadata or a message.', status)
    }

    const message = envelope['message']
    if (status >= 400 && envelope['state'] === 1 && envelope['code'] === status) {
        const error = envelope['error']
        if (isRecord(error) && typeof error['code'] === 'string' && error['code'] !== '') {
            throw new ApiError(status, error['code'], message, error['details'], headers)
        }
    }

    if (status < 200 || status >= 300 || envelope['state'] !== 0 || !Object.hasOwn(envelope, 'result')) {
        throw new ProtocolError('The API response state does not match the HTTP status.', status)
    }

    const result = envelope['result']
    const meta = envelope['meta']
    const page =
        Array.isArray(result) && (pageField !== undefined || meta.pagination !== undefined)
            ? result
            : pageField !== undefined && isRecord(result)
              ? result[pageField]
              : undefined
    if (Array.isArray(page) && page.length > 100) {
        throw new ProtocolError('The API response page exceeds the supported item count.', status)
    }
    if (validate !== undefined && !validate(result)) {
        throw new ProtocolError('The API operation result has an invalid shape.', status)
    }

    // The service binds T to this endpoint's published schema. Its validator handles
    // fields that must be checked before use; additive fields remain available.
    return { state: 0, message, meta, result: result as T, http: { status, headers } }
}
