import { InputError } from './errors.js'
import { snapshotBytes } from './internal/values.js'

/**
 * A private API identity. The signature secret is used as supplied and must
 * belong to the same account token. Do not use a webhook signing secret here.
 */
export interface Credentials {
    readonly token: string
    readonly secret: string
}

/**
 * Configuration for one API origin. Supply the bare HTTPS origin, without
 * an API prefix. Plain HTTP is limited to explicitly enabled numeric loopback.
 * The default deadline is 30 seconds and the default response limit is 8 MiB.
 */
export interface ExchangerOptions {
    readonly origin: string
    readonly credentials?: Credentials
    /**
     * Preferred language for API messages. An individual call can override
     * this setting, and omitting both lets the installation choose its default.
     */
    readonly locale?: string
    readonly allowInsecureLoopback?: boolean
    readonly timeoutMs?: number
    readonly maxResponseBytes?: number
}

/**
 * A numbered position as reported by the server. Empty pages may have null
 * endpoints even when following the next page would produce results.
 */
export interface PagePagination {
    readonly mode: 'page'
    readonly current_page: number
    readonly per_page: number
    readonly total: number
    readonly last_page: number
    readonly from: number | null
    readonly to: number | null
    readonly has_more: boolean
}

/**
 * A cursor position and its opaque continuation. Return the next value
 * verbatim and keep the same filters and sort order when continuing.
 */
export interface CursorPagination {
    readonly mode: 'cursor'
    readonly cursor: string | null
    readonly per_page: number
    readonly next_cursor: string | null
    readonly has_more: boolean
    readonly sort: readonly ('id' | '-id')[]
}

/**
 * Server pagination formats distinguished by the mode field. Both carry
 * an explicit continuation flag, independent of the returned collection.
 */
export type Pagination = PagePagination | CursorPagination

/**
 * Protocol tracing fields with any operation-specific metadata preserved.
 * Inspect the optional pagination field before following a list continuation.
 */
export interface ResponseMeta {
    readonly request_id: string
    readonly correlation_id: string
    readonly timestamp: string
    readonly pagination?: Pagination
    readonly filters?: Readonly<Record<string, unknown>> | readonly []
    readonly sort?: readonly string[]
    readonly [extension: string]: unknown
}

/**
 * Parameter binding built by an operation. Strings in the body slot represent
 * previously persisted JSON. Files go into a dedicated multipart binding.
 * @internal
 */
export interface RequestParts {
    readonly path?: Readonly<Record<string, string | number>>
    readonly query?: Readonly<Record<string, unknown>>
    readonly body?: unknown
    readonly key?: string
    readonly file?: Upload
    readonly signal?: AbortSignal
    readonly locale?: string
    readonly correlationId?: string
}

/**
 * Captures a single file before the first attempt. A retry with this instance
 * uses the same bytes even if the caller has since reused its source buffer.
 * The SDK limits uploads to 16 MiB and a server may impose a smaller limit.
 */
export class Upload {
    readonly #name: string
    readonly #bytes: Uint8Array
    readonly #type: string

    /**
     * Copy the visible byte range and validate the part headers before any I/O.
     * Use a basename without path separators, quotes or control characters.
     * @throws InputError if the file cannot be represented by this protocol.
     */
    constructor(filename: string, bytes: Uint8Array, contentType = 'application/octet-stream') {
        if (
            typeof filename !== 'string' ||
            !filename.trim() ||
            !filename.isWellFormed() ||
            Buffer.byteLength(filename) > 255 ||
            /[\x00-\x1f\x7f"\\/]/u.test(filename) ||
            filename === '.' ||
            filename === '..'
        ) {
            throw new InputError('An upload requires a valid basename.')
        }
        if (
            typeof contentType !== 'string' ||
            contentType.length > 255 ||
            !/^[a-z0-9][a-z0-9.+_-]*\/[a-z0-9][a-z0-9.+_-]*$/iu.test(contentType)
        ) {
            throw new InputError('An upload requires a valid media type.')
        }
        const snapshot = snapshotBytes(bytes, 16 * 1024 * 1024)
        if (!snapshot) {
            throw new InputError('An upload must contain between one byte and 16 MiB.')
        }
        this.#name = filename
        this.#type = contentType
        this.#bytes = snapshot
    }

    /**
     * Number of original bytes, excluding the multipart framing.
     * The digest covers exactly this range, even for a view into a larger buffer.
     */
    get size(): number {
        return this.#bytes.length
    }

    /**
     * Return a defensive copy so external consumers cannot change a future retry.
     * Each read allocates a new buffer containing only the original file bytes.
     */
    get bytes(): Uint8Array {
        return this.#bytes.slice()
    }

    /**
     * The validated filename used in Content-Disposition.
     * Keep it private when the caller derives names from customer information.
     */
    get filename(): string {
        return this.#name
    }

    /**
     * The media type sent on the file part, without multipart parameters.
     * The outer request has a separate media type and a fresh boundary on every attempt.
     */
    get contentType(): string {
        return this.#type
    }
}

/**
 * Decoded success with the original response retained for explicit inspection.
 * Treat the payload, headers and raw text as confidential. Routine logging of
 * the wrapper omits them, including when an operation returns a new secret.
 */
export class Reply<T> {
    readonly #data: T
    readonly #meta: ResponseMeta
    readonly #status: number
    readonly #headers: Headers
    readonly #message: string
    readonly #raw: string

    /**
     * Combine an already decoded operation result with its response envelope.
     * Keep metadata, messages and HTTP headers from the same attempt as the supplied raw text.
     * @internal
     */
    constructor(
        data: T,
        meta: ResponseMeta,
        status: number,
        headers: Headers,
        message: string,
        raw: string,
    ) {
        this.#data = data
        this.#meta = meta
        this.#status = status
        this.#headers = headers
        this.#message = message
        this.#raw = raw
    }

    /**
     * Access the operation's validated result, including extension fields.
     * Use the raw envelope when persisting a response, since private fields are hidden from diagnostics.
     */
    get data(): T {
        return this.#data
    }

    /**
     * Read response tracing information and pagination when present.
     * The metadata belongs to this attempt, including when the response reports a replay.
     */
    get meta(): ResponseMeta {
        return this.#meta
    }

    /**
     * The actual successful HTTP status for this attempt.
     * A rejected operation instead exposes its status on the thrown ApiError.
     */
    get status(): number {
        return this.#status
    }

    /**
     * Each read returns an independent copy of the server headers.
     * Editing that copy leaves the original replay indicator intact.
     */
    get headers(): Headers {
        return new Headers(this.#headers)
    }

    /**
     * True only when the server identified an idempotent replay.
     * A missing acknowledgement cannot prove that no earlier write succeeded.
     */
    get replayed(): boolean {
        return this.#headers.get('idempotency-replayed')?.toLowerCase() === 'true'
    }

    /**
     * Localized message for this response, potentially containing private data.
     * Its wording can vary by locale. Use typed result fields for control flow.
     */
    get message(): string {
        return this.#message
    }

    /**
     * Exact UTF-8 envelope, including whitespace and original decimal spellings.
     * This string bypasses redaction and may include credentials or payment URLs.
     */
    get raw(): string {
        return this.#raw
    }
}
