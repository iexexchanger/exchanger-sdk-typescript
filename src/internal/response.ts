import { inspect } from 'node:util'
import { ApiError, ProtocolError } from '../errors.js'
import { Reply } from '../protocol.js'
import type { ResponseMeta } from '../protocol.js'
import {
    count,
    either,
    emptyList,
    flag,
    integer,
    list,
    nonblank,
    nullable,
    oneOf,
    positive,
    record,
    shape,
    text,
} from './guards.js'
import { dateTime, parseJson, redact } from './values.js'

const numberedPage = shape({
    mode: oneOf('page'),
    current_page: positive,
    per_page: positive,
    total: count,
    last_page: positive,
    from: nullable(integer),
    to: nullable(integer),
    has_more: flag,
})

const cursorPage = shape({
    mode: oneOf('cursor'),
    per_page: positive,
    cursor: nullable(nonblank),
    next_cursor: nullable(nonblank),
    has_more: flag,
    sort: list(oneOf('id', '-id')),
})

const metadata = shape(
    {
        request_id: text,
        correlation_id: text,
        timestamp: dateTime,
    },
    {
        pagination: either(numberedPage, cursorPage),
        filters: either(record, emptyList),
        sort: list(text),
    },
)

const envelope = shape({ state: oneOf(0, 1), message: text, meta: metadata })
const rejection = shape({ code: nonblank }, { details: nullable(either(record, emptyList)) })

/**
 * Keep nested customer data out of logs even when consumers extract a single
 * resource. Signed route snapshots must remain serializable for later calls.
 * Reserved JSON fields are never overwritten by logging hooks.
 */
function protect(value: unknown, serializable = false): void {
    if (value === null || typeof value !== 'object' || !Object.isExtensible(value)) {
        return
    }
    const snapshot = serializable || ('hash' in value && 'expiry_signature' in value && 'route_id' in value)
    for (const child of Object.values(value)) {
        protect(child, snapshot)
    }
    Object.defineProperty(value, inspect.custom, { value: redact })
    if (!snapshot && !Object.hasOwn(value, 'toJSON')) {
        Object.defineProperty(value, 'toJSON', { value: redact })
    }
}

/**
 * Validate HTTP status and the common envelope before invoking an operation's
 * decoder. Invalid UTF-8 is a protocol failure. Always retain the exact
 * response text separately from decoded objects and their diagnostic hooks.
 */
export function decodeResponse<T>(
    status: number,
    headers: Headers,
    bytes: Uint8Array,
    decode: (value: unknown) => T,
): Reply<T> {
    let raw: string
    try {
        raw = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    } catch {
        throw new ProtocolError('The API response must contain valid UTF-8.')
    }
    const payload = parseJson(raw)
    if (!record(payload) || !envelope(payload)) {
        throw new ProtocolError('Invalid API response envelope.')
    }
    const meta: ResponseMeta = payload.meta
    protect(meta)
    if (payload.state === 1) {
        if (
            status < 400 ||
            !('code' in payload) ||
            !('error' in payload) ||
            payload.code !== status ||
            !rejection(payload.error)
        ) {
            throw new ProtocolError('Invalid API error envelope.')
        }
        const details = payload.error.details ?? null
        protect(details)
        throw new ApiError(status, payload.error.code, payload.message, details, meta, headers, raw)
    }
    if (status < 200 || status >= 300 || !('result' in payload)) {
        throw new ProtocolError('The API response does not represent a successful operation.')
    }
    const result = decode(payload.result)
    protect(result)
    return new Reply(result, meta, status, headers, payload.message, raw)
}
