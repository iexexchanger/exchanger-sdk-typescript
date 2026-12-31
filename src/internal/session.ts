import { createHash, createHmac, randomBytes } from 'node:crypto'
import { types } from 'node:util'
import { InputError, TransportError } from '../errors.js'
import { Upload } from '../protocol.js'
import type { Credentials, ExchangerOptions, Reply, RequestParts } from '../protocol.js'
import { dispatch } from './http.js'
import type { Operation } from './operations.js'
import { decodeResponse } from './response.js'
import { bindPath, canonicalQuery } from './route.js'
import { checkOptions, encodeJson, JsonBody, parseBody } from './values.js'
import { record } from './guards.js'

/**
 * The signed body is the JSON document or the original file. Only multipart
 * requests add bytes beyond this range when written to HTTP.
 */
interface Payload {
    readonly signedBytes: Uint8Array
    readonly chunks: readonly Uint8Array[]
    readonly contentType?: string
}

/**
 * Inspect the original authority before parsing. URL normalization would
 * otherwise accept navigation, credentials, or abbreviated IPv4 notation.
 */
function parseOrigin(origin: string, allowLoopback: boolean): URL {
    if (
        typeof origin !== 'string' ||
        origin.length > 2_048 ||
        !/^https?:\/\/(?:[A-Za-z0-9.-]+|\[[A-Fa-f0-9:.]+\])(?::\d{1,5})?\/?$/u.test(origin)
    ) {
        throw new InputError('Provide a bare API origin without credentials or a path.')
    }
    let parsed: URL
    try {
        parsed = new URL(origin)
    } catch {
        throw new InputError('Invalid API origin.')
    }
    if (
        parsed.protocol === 'http:' &&
        (!allowLoopback || !/^http:\/\/(?:127\.0\.0\.1|\[::1\])(?::\d{1,5})?\/?$/u.test(origin))
    ) {
        throw new InputError('HTTP requires explicitly enabled numeric loopback.')
    }
    if (parsed.port === '0') {
        throw new InputError('The origin requires a valid port.')
    }
    return parsed
}

/**
 * Validate both client defaults and one-off language choices before sending.
 * Omission leaves the installation in control of language selection.
 */
function checkLocale(locale: string): string {
    if (typeof locale !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,63}$/u.test(locale)) {
        throw new InputError('Invalid request locale.')
    }
    return locale
}

/**
 * Preserve the exact caller-owned key. Silent trimming would associate a
 * request with a different operation than the one stored by the application.
 */
function requestHeaders(
    operation: Operation,
    parts: RequestParts,
    defaultLocale: string | undefined,
): Record<string, string> {
    const headers: Record<string, string> = { Accept: 'application/json', 'Accept-Encoding': 'identity' }
    if (operation.keyRequired || parts.key !== undefined) {
        if (typeof parts.key !== 'string' || !/^[A-Za-z0-9._:-]{8,191}$/u.test(parts.key)) {
            throw new InputError('The operation requires a valid idempotency key of 8 to 191 characters.')
        }
        headers['Idempotency-Key'] = parts.key
    }
    const locale = parts.locale === undefined ? defaultLocale : checkLocale(parts.locale)
    if (locale !== undefined) {
        headers['X-Locale'] = locale
    }
    if (parts.correlationId !== undefined) {
        if (
            typeof parts.correlationId !== 'string' ||
            !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/u.test(parts.correlationId)
        ) {
            throw new InputError('Invalid correlation identifier.')
        }
        headers['X-Correlation-Id'] = parts.correlationId
    }
    if (parts.signal !== undefined && !(parts.signal instanceof AbortSignal)) {
        throw new InputError('The signal must be an AbortSignal.')
    }
    return headers
}

/**
 * Produce exactly one file part with a fresh unpredictable boundary. Capture
 * the bytes only once so the digest and payload agree throughout the attempt.
 */
function multipart(file: Upload): Payload {
    const boundary = 'iex-' + randomBytes(24).toString('hex')
    const prefix = [
        '--' + boundary,
        'Content-Disposition: form-data; name="file"; filename="' + file.filename + '"',
        'Content-Type: ' + file.contentType,
        '',
        '',
    ].join('\r\n')
    const bytes = file.bytes
    const suffix = '\r\n--' + boundary + '--\r\n'
    return {
        contentType: 'multipart/form-data; boundary=' + boundary,
        signedBytes: bytes,
        chunks: [Buffer.from(prefix), bytes, Buffer.from(suffix)],
    }
}

/**
 * Enforce the catalog body policy before signing. A serialized JSON request
 * is validated separately and transmitted without reformatting its bytes.
 * Keep uploads unexpanded until credential and cancellation checks have passed.
 */
function preparePayload(operation: Operation, parts: RequestParts): Payload | Upload {
    if (operation.body === 'multipart') {
        if (!(parts.file instanceof Upload) || parts.body !== undefined) {
            throw new InputError('Expected exactly one upload.')
        }
        return parts.file
    }
    if (parts.file !== undefined) {
        throw new InputError('The operation does not accept files.')
    }
    if (operation.body === 'none') {
        if (parts.body !== undefined) {
            throw new InputError('The operation does not accept a body.')
        }
        return { chunks: [], signedBytes: Buffer.alloc(0) }
    }
    let source: string
    if (typeof parts.body === 'string') {
        parseBody(parts.body)
        source = parts.body
    } else if (types.isProxy(parts.body) || !record(parts.body)) {
        throw new InputError('Provide a JSON request object.')
    } else if (parts.body instanceof JsonBody) {
        source = parts.body.source
    } else {
        source = encodeJson(parts.body)
    }
    const bytes = Buffer.from(source)
    return { contentType: 'application/json', signedBytes: bytes, chunks: [bytes] }
}

/**
 * Sign the final URL components, body digest and exact operation key in the
 * server's v2 order. Every invocation generates a new nonce, including retries.
 */
function authenticate(
    credentials: Credentials,
    method: string,
    path: string,
    query: string,
    bytes: Uint8Array,
    headers: Record<string, string>,
): void {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    const digest = createHash('sha256').update(bytes).digest('hex')
    const input = [
        'v2',
        method,
        path,
        query,
        digest,
        timestamp,
        nonce,
        headers['Idempotency-Key'] ?? '',
    ].join('\n')
    const signature = createHmac('sha256', credentials.secret).update(input).digest('hex')
    headers.Authorization = 'Bearer ' + credentials.token
    headers['X-Api-Signature-Version'] = 'v2'
    headers['X-Api-Timestamp'] = timestamp
    headers['X-Api-Nonce'] = nonce
    headers['X-Api-Signature'] = 'sha256=' + signature
}

/**
 * Binds all resource groups to one validated installation. Private fields keep
 * the credential snapshot out of ordinary diagnostics and object enumeration.
 * @internal
 */
export class Session {
    readonly #origin: URL
    readonly #credentials?: Credentials
    readonly #locale?: string
    readonly #timeoutMs: number
    readonly #maxResponseBytes: number

    /**
     * Snapshot credentials and bounds before any request can be dispatched.
     * Invalid origins, incomplete credentials and unsafe limits fail locally with InputError.
     */
    constructor(options: ExchangerOptions) {
        checkOptions(options)
        const {
            origin,
            allowInsecureLoopback = false,
            credentials,
            locale,
            timeoutMs = 30_000,
            maxResponseBytes = 8_388_608,
        } = options
        if (typeof allowInsecureLoopback !== 'boolean') {
            throw new InputError('Loopback permission must be a boolean.')
        }
        this.#origin = parseOrigin(origin, allowInsecureLoopback)
        if (locale !== undefined) {
            this.#locale = checkLocale(locale)
        }
        if (credentials !== undefined) {
            checkOptions(credentials)
            const { token, secret } = credentials
            if (
                typeof token !== 'string' ||
                !/^[\x21-\x7e]{1,8192}$/u.test(token) ||
                typeof secret !== 'string' ||
                !secret.trim() ||
                !secret.isWellFormed() ||
                secret.length > 8192
            ) {
                throw new InputError('A valid bearer token and signature secret are required together.')
            }
            this.#credentials = { token, secret }
        }
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647) {
            throw new InputError('Invalid request deadline.')
        }
        if (
            !Number.isSafeInteger(maxResponseBytes) ||
            maxResponseBytes <= 0 ||
            maxResponseBytes > 268_435_456
        ) {
            throw new InputError('The response byte limit must be between 1 byte and 256 MiB.')
        }
        this.#timeoutMs = timeoutMs
        this.#maxResponseBytes = maxResponseBytes
    }

    /**
     * Bind and send one operation. Callers own retry decisions and persist
     * durable keys with the associated bytes whenever a write may be repeated.
     */
    async send<T>(
        operation: Operation,
        parts: RequestParts,
        decode: (value: unknown) => T,
    ): Promise<Reply<T>> {
        const headers = requestHeaders(operation, parts, this.#locale)
        const path = bindPath(operation.path, parts.path)
        const query = canonicalQuery(parts.query)
        const prepared = preparePayload(operation, parts)
        const credentials = operation.signed ? this.#credentials : undefined
        if (operation.signed && !credentials) {
            throw new InputError('Private operations require API credentials.')
        }
        // Avoid a full file copy and digest on canceled attempts. Dispatch still
        // observes cancellation while the request is in flight.
        if (parts.signal?.aborted) {
            throw new TransportError('aborted')
        }
        const payload = prepared instanceof Upload ? multipart(prepared) : prepared
        if (payload.contentType !== undefined) {
            headers['Content-Type'] = payload.contentType
            headers['Content-Length'] = String(
                payload.chunks.reduce((total, chunk) => total + chunk.byteLength, 0),
            )
        }
        if (credentials) {
            authenticate(credentials, operation.method, path, query, payload.signedBytes, headers)
        }
        const response = await dispatch({
            origin: this.#origin,
            method: operation.method,
            path: query ? path + '?' + query : path,
            headers,
            chunks: payload.chunks,
            timeoutMs: this.#timeoutMs,
            maxResponseBytes: this.#maxResponseBytes,
            signal: parts.signal,
        })
        return decodeResponse(response.status, response.headers, response.bytes, decode)
    }
}
