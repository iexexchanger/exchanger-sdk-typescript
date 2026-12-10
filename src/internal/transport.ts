import { createHash, randomBytes } from 'node:crypto'
import { request as httpRequest } from 'node:http'
import type { IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { PublicApiResponse, RequestOptions, RequestWriteOptions } from '../api/contracts/protocol.js'
import { checkLocale, positiveBound } from '../config.js'
import type { TransportConfig } from '../config.js'
import { ProtocolError, RequestError, TransportError } from '../errors.js'
import { Upload } from '../upload.js'
import { canonicalQuery, encodeJson } from './encoding.js'
import { decodeResponse, jsonStructureWithinLimits } from './response.js'
import { sha256, sign } from './signature.js'

/** HTTP verbs implemented by the API v3 request boundary. */
export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
/** Predicate supplied by a resource service before a decoded result becomes typed. */
type DecodeValidator = (value: unknown) => boolean

/** Resource services share this request boundary without access to the credentials. */
export interface RequestExecutor {
    /** Sends one request, optionally signs its exact bytes, and validates the decoded result. */
    request<T>(
        method: HttpMethod,
        path: string,
        signed: boolean,
        options?: RequestOptions,
        validate?: DecodeValidator,
    ): Promise<PublicApiResponse<T>>
    /** Sends one file as multipart while signing the file bytes rather than the framing. */
    upload<T>(
        path: string,
        file: Upload,
        options?: RequestWriteOptions,
        validate?: DecodeValidator,
    ): Promise<PublicApiResponse<T>>
}

/** Prepared request bytes and their signature digest; multipart parts stream on dispatch. */
interface WireBody {
    readonly size: number
    readonly digest: string
    readonly contentType?: string
    readonly bytes?: Buffer
    readonly parts?: () => AsyncGenerator<Uint8Array>
}

/** Bounded HTTP response bytes and headers awaiting envelope validation. */
interface WireResponse {
    readonly status: number
    readonly headers: Headers
    readonly bytes: Buffer
}

const emptyBody: WireBody = { size: 0, digest: sha256(Buffer.alloc(0)) }
const receiptPath = /^\/private\/exchange\/orders\/[^/]+\/receipts$/u
const idempotencyPattern = /^[A-Za-z0-9._:-]{8,191}$/u
const correlationPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u

/** Identifies list responses whose page array is nested under a named result field. */
function wrappedPageField(
    method: HttpMethod,
    path: string,
): 'events' | 'deliveries' | 'receipts' | undefined {
    if (method !== 'GET') return undefined
    if (path === '/private/webhooks/events') return 'events'
    if (path === '/private/webhooks/deliveries') return 'deliveries'
    if (receiptPath.test(path)) return 'receipts'
    return undefined
}

/** Rejects traversal and malformed route segments before adding the fixed API prefix. */
function checkedPath(path: string): string {
    if (
        path.length > 8192 ||
        !/^\/(?:[A-Za-z0-9_~.!$&'()*+,;=:@/-]|%[0-9A-Fa-f]{2})+$/u.test(path) ||
        path.includes('//') ||
        path.split('/').some((segment) => {
            const plainDots = segment.replace(/%2e/giu, '.')
            return plainDots === '.' || plainDots === '..'
        })
    ) {
        throw new RequestError('The API operation path is invalid.')
    }
    return '/api/v3' + path
}

/** Enforces caller-owned keys for durable writes and normalizes an optional key once. */
function getKey(method: HttpMethod, path: string, signed: boolean, input: string | undefined): string {
    if (input !== undefined) {
        if (
            typeof input !== 'string' ||
            input.length > 256 ||
            !signed ||
            method === 'GET' ||
            !idempotencyPattern.test(input.trim())
        ) {
            throw new RequestError('The idempotency key must contain 8–191 supported ASCII characters.')
        }
        return input.trim()
    }
    if (
        method === 'POST' &&
        (path === '/private/exchange/orders' ||
            path === '/private/partner/payouts' ||
            receiptPath.test(path))
    ) {
        throw new RequestError('This operation requires a persisted idempotency key.')
    }
    return ''
}

/** Produces bounded JSON bytes, preserving a saved order body exactly when supplied. */
function requestBody(options: RequestOptions, maxBytes: number): WireBody {
    if (options.body === undefined && options.rawJson === undefined) {
        return emptyBody
    }

    let text: string
    if (options.rawJson !== undefined) {
        const raw = options.rawJson
        if (
            options.body !== undefined ||
            typeof raw !== 'string' ||
            raw.length > maxBytes ||
            Buffer.byteLength(raw) > maxBytes ||
            !raw.isWellFormed() ||
            !jsonStructureWithinLimits(raw, 100_000)
        ) {
            throw new RequestError('The serialized JSON body is invalid or too large.')
        }
        try {
            const parsed: unknown = JSON.parse(raw)
            if (parsed === null || Array.isArray(parsed) || typeof parsed !== 'object') {
                throw new RequestError('A serialized order must be a JSON object.')
            }
        } catch {
            throw new RequestError('A serialized order must be a valid JSON object.')
        }
        text = raw
    } else {
        try {
            text = encodeJson(options.body, maxBytes)
        } catch {
            throw new RequestError('The JSON request body is invalid or exceeds its limits.')
        }
    }

    const bytes = Buffer.from(text)
    return { size: bytes.length, bytes, digest: sha256(bytes), contentType: 'application/json' }
}

/** Hashes the immutable file and prepares a fresh multipart boundary for this attempt. */
async function uploadBody(file: Upload, maxBytes: number, signal: AbortSignal): Promise<WireBody> {
    if (!(file instanceof Upload) || file.size > maxBytes || file.size === 0) {
        throw new RequestError('The upload exceeds the configured file size limit.')
    }

    const hash = createHash('sha256')
    for await (const chunk of file.stream()) {
        if (signal.aborted) {
            throw new TransportError('aborted')
        }
        hash.update(chunk)
    }

    const boundary = `iex-${randomBytes(24).toString('hex')}`
    const prefix = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\n` +
            `Content-Type: ${file.contentType}\r\n\r\n`,
    )
    const suffix = Buffer.from(`\r\n--${boundary}--\r\n`)

    return {
        size: prefix.length + file.size + suffix.length,
        digest: hash.digest('hex'),
        contentType: `multipart/form-data; boundary=${boundary}`,
        async *parts() {
            yield prefix
            yield* file.stream()
            yield suffix
        },
    }
}

/** Reads one response under header and entity limits without following redirects or decoding compression. */
async function readResponse(incoming: IncomingMessage, maxBytes: number): Promise<WireResponse> {
    const status = incoming.statusCode ?? 0
    if (status >= 300 && status < 400) {
        incoming.destroy()
        throw new ProtocolError('The API origin returned a redirect.', status)
    }
    if (incoming.rawHeaders.length > 512) {
        incoming.destroy()
        throw new ProtocolError('The API response has too many header fields.', status)
    }
    const headers = new Headers()
    for (let index = 0; index < incoming.rawHeaders.length; index += 2) {
        const name = incoming.rawHeaders[index]
        const value = incoming.rawHeaders[index + 1]
        if (name !== undefined && value !== undefined) {
            headers.append(name, value)
        }
    }

    const encoding = headers.get('content-encoding')
    if (encoding !== null && encoding.trim().toLowerCase() !== 'identity') {
        incoming.destroy()
        throw new ProtocolError('The API sent an unsupported content encoding.', status)
    }
    const declaredSize = headers.get('content-length')
    if (declaredSize !== null && Number(declaredSize) > maxBytes) {
        incoming.destroy()
        throw new ProtocolError('The API response exceeds the configured byte limit.', status)
    }

    let bytes = Buffer.alloc(0)
    let size = 0
    for await (const chunk of incoming) {
        if (!Buffer.isBuffer(chunk)) {
            throw new ProtocolError('The API response stream did not return bytes.', status)
        }

        const nextSize = size + chunk.length
        if (nextSize > maxBytes) {
            incoming.destroy()
            throw new ProtocolError('The API response exceeds the configured byte limit.', status)
        }
        if (nextSize > bytes.length) {
            // Allocate geometrically to avoid retaining one Buffer per received chunk.
            const capacity = Math.min(maxBytes, Math.max(8192, nextSize, bytes.length * 2))
            const expanded = Buffer.alloc(capacity)
            bytes.copy(expanded, 0, 0, size)
            bytes = expanded
        }
        chunk.copy(bytes, size)
        size = nextSize
    }
    return { status, headers, bytes: bytes.subarray(0, size) }
}

/** Sends one origin-bound request and never follows redirects or retries. */
function dispatch(
    config: TransportConfig,
    method: HttpMethod,
    target: string,
    headers: Record<string, string>,
    body: WireBody,
    signal: AbortSignal,
): Promise<WireResponse> {
    return new Promise((resolve, reject) => {
        const send = config.origin.protocol === 'https:' ? httpsRequest : httpRequest
        let responseStarted = false
        let upload: Promise<void> | undefined
        let pendingUploadError: unknown
        const request = send(
            config.origin,
            { method, path: target, headers, signal, maxHeaderSize: 64 * 1024, agent: false },
            (response) => {
                responseStarted = true
                void (async () => {
                    const result = await readResponse(response, config.maxResponseBytes)
                    if (upload !== undefined) {
                        if (result.status >= 400) {
                            // A rejected upload may be answered before the server reads the file.
                            // Stop sending only after preserving its bounded response body.
                            request.destroy()
                        } else {
                            // A successful response does not prove that our request stream finished.
                            await upload
                        }
                    }
                    resolve(result)
                })().catch((error: unknown) => {
                    request.destroy()
                    reject(error)
                })
            },
        )
        // The parser's byte limit and readResponse's raw field count enforce separate bounds.
        request.maxHeadersCount = 0
        if (body.parts !== undefined) {
            // An early API error can arrive while the upload is still writing. Delay write
            // failures until the response has had a chance to surface its structured error.
            request.on('error', (error: unknown) => {
                if (!responseStarted) pendingUploadError = error
            })
            request.on('close', () => {
                if (!responseStarted) {
                    reject(pendingUploadError ?? new Error('The API connection closed before responding.'))
                }
            })
            upload = pipeline(Readable.from(body.parts()), request, { signal })
            void upload.catch((error: unknown) => {
                if (!responseStarted) pendingUploadError = error
            })
        } else {
            request.on('error', reject)
            request.end(body.bytes)
        }
    })
}

/** Encodes and signs the exact request bytes and enforces a deadline across the complete HTTP exchange. */
export class HttpExecutor implements RequestExecutor {
    #config: TransportConfig

    /** Uses an already validated configuration for signing, transport, and response limits. */
    constructor(config: TransportConfig) {
        this.#config = config
    }

    /** Encodes and dispatches one API request; the caller decides whether a failed write is safe to retry. */
    async request<T>(
        method: HttpMethod,
        path: string,
        signed: boolean,
        options: RequestOptions = {},
        validate?: DecodeValidator,
    ): Promise<PublicApiResponse<T>> {
        if (
            (method === 'GET' || method === 'DELETE') &&
            (options.body !== undefined || options.rawJson !== undefined)
        ) {
            throw new RequestError('This API operation does not accept a request body.')
        }
        if (options.rawJson !== undefined && (method !== 'POST' || path !== '/private/exchange/orders')) {
            throw new RequestError('Serialized JSON is only supported for order creation.')
        }
        const signal = this.#signal(options)
        return this.#execute(
            method,
            path,
            signed,
            options,
            signal,
            () => requestBody(options, this.#config.maxRequestBytes),
            validate,
        )
    }

    /** Reports multipart success only after the file stream and response both complete. */
    async upload<T>(
        path: string,
        file: Upload,
        options: RequestWriteOptions = {},
        validate?: DecodeValidator,
    ): Promise<PublicApiResponse<T>> {
        const signal = this.#signal(options)
        return this.#execute(
            'POST',
            path,
            true,
            options,
            signal,
            () => uploadBody(file, this.#config.maxUploadBytes, signal),
            validate,
        )
    }

    /** Covers the entire operation with the earliest of caller cancellation and the deadline. */
    #signal(options: RequestWriteOptions): AbortSignal {
        const timeout = AbortSignal.timeout(
            positiveBound(options.timeoutMs, this.#config.timeoutMs, 2_147_483_647),
        )
        return options.signal === undefined ? timeout : AbortSignal.any([options.signal, timeout])
    }

    /** Canonicalizes, signs, sends, and validates one operation under a shared cancellation deadline. */
    async #execute<T>(
        method: HttpMethod,
        path: string,
        signed: boolean,
        options: RequestOptions,
        signal: AbortSignal,
        prepare: () => WireBody | Promise<WireBody>,
        validate?: DecodeValidator,
    ): Promise<PublicApiResponse<T>> {
        if (signal.aborted) {
            throw new TransportError('aborted')
        }

        const pathname = checkedPath(path)
        const key = getKey(method, path, signed, options.idempotencyKey)
        const locale = options.locale ?? this.#config.locale
        checkLocale(locale)
        const correlationId = options.correlationId
        if (
            correlationId !== undefined &&
            (correlationId.length > 128 || !correlationPattern.test(correlationId))
        ) {
            throw new RequestError('The correlation identifier is invalid.')
        }
        const credentials = this.#config.credentials
        if (signed && credentials === undefined) {
            throw new RequestError('This operation requires a bearer token and HMAC secret.')
        }

        let query: string
        try {
            query = canonicalQuery(options.query)
        } catch {
            throw new RequestError('The API query is invalid or exceeds its limits.')
        }
        const body = await prepare()
        if (signal.aborted) {
            throw new TransportError('aborted')
        }

        const headers: Record<string, string> = {
            Accept: 'application/json',
            'Accept-Encoding': 'identity',
        }
        if (locale !== undefined) headers['X-Locale'] = locale
        if (correlationId !== undefined) headers['X-Correlation-Id'] = correlationId
        if (key !== '') headers['Idempotency-Key'] = key
        if (body.contentType !== undefined) {
            headers['Content-Type'] = body.contentType
            headers['Content-Length'] = String(body.size)
        }
        if (signed && credentials !== undefined) {
            sign(headers, method, pathname, query, body.digest, credentials, key)
        }

        let response: WireResponse
        try {
            response = await dispatch(
                this.#config,
                method,
                query === '' ? pathname : `${pathname}?${query}`,
                headers,
                body,
                signal,
            )
        } catch (error: unknown) {
            if (error instanceof ProtocolError) throw error
            if (signal.aborted) throw new TransportError('aborted')
            if (
                typeof error === 'object' &&
                error !== null &&
                'code' in error &&
                error.code === 'HPE_HEADER_OVERFLOW'
            ) {
                throw new ProtocolError('The API response headers exceed the configured byte limit.')
            }
            throw new TransportError('failed')
        }
        if (signal.aborted) {
            throw new TransportError('aborted')
        }
        return decodeResponse<T>(
            response.status,
            response.headers,
            response.bytes,
            this.#config.maxResponseTokens,
            validate,
            wrappedPageField(method, path),
        )
    }
}
