import type { ResponseMeta } from './protocol.js'

/**
 * Base failure for a single operation. Diagnostics created by the SDK contain
 * no request body, credentials, remote error message or untrusted URL.
 */
export class ExchangerError extends Error {
    /**
     * Use a local diagnostic suitable for logging without redaction.
     * The concrete subtype also supplies the error name for structured logs.
     */
    constructor(message: string) {
        super(message)
        this.name = new.target.name
    }
}

/**
 * Local validation failed before a usable request could be dispatched.
 * Correct the arguments or credentials before attempting the operation again.
 */
export class InputError extends ExchangerError {}

/**
 * The response violated a size, format or resource constraint. A failed
 * response check leaves the outcome of a previously sent write uncertain.
 */
export class ProtocolError extends ExchangerError {}

/**
 * A request ended without a complete HTTP exchange. Cancellation and timeouts
 * can occur after a write has reached the server. Recover with the same
 * operation key and the original request bytes.
 */
export class TransportError extends ExchangerError {
    readonly reason: 'network' | 'timeout' | 'aborted'

    /**
     * Discard platform errors and caller abort reasons which can contain secrets.
     * The stable reason distinguishes cancellation, a deadline and other network failures.
     */
    constructor(reason: 'network' | 'timeout' | 'aborted') {
        super(
            {
                network: 'The HTTP exchange failed.',
                timeout: 'The request deadline expired.',
                aborted: 'The request was cancelled.',
            }[reason],
        )
        this.reason = reason
    }
}

/**
 * Server rejection with a structured error envelope. Use the machine code to
 * select recovery behavior. Remote text, details, metadata, headers and raw JSON
 * are intentionally accessible only through explicit property reads.
 */
export class ApiError extends ExchangerError {
    readonly status: number
    readonly #code: string
    readonly #localized: string
    readonly #details: Readonly<Record<string, unknown>> | readonly [] | null
    readonly #meta: ResponseMeta
    readonly #headers: Headers
    readonly #raw: string

    /**
     * Retain a validated API rejection separately from the safe error message.
     * The parser verifies that the HTTP status agrees with the envelope before construction.
     * @internal
     */
    constructor(
        status: number,
        code: string,
        localizedMessage: string,
        details: Readonly<Record<string, unknown>> | readonly [] | null,
        meta: ResponseMeta,
        headers: Headers,
        raw: string,
    ) {
        super('The API rejected the request.')
        this.status = status
        this.#code = code
        this.#localized = localizedMessage
        this.#details = details
        this.#meta = meta
        this.#headers = headers
        this.#raw = raw
    }

    /**
     * The server's machine-readable error identifier.
     * Use this stable value to decide whether to correct input or wait for a quota reset.
     */
    get code(): string {
        return this.#code
    }

    /**
     * Human-readable server explanation, which may include private inputs.
     * Read it explicitly for a trusted recipient and avoid logging it by default.
     */
    get localizedMessage(): string {
        return this.#localized
    }

    /**
     * Structured rejection context such as field errors or quota information.
     * Servers can represent an empty context with either null or an empty array.
     */
    get details(): Readonly<Record<string, unknown>> | readonly [] | null {
        return this.#details
    }

    /**
     * Trace identifiers for correlating the failed attempt with server logs.
     * The request ID refers to this response, even when a write is retried.
     */
    get meta(): ResponseMeta {
        return this.#meta
    }

    /**
     * A copy of server headers, including any retry timing advice.
     * Changing the returned collection does not alter subsequent reads.
     */
    get headers(): Headers {
        return new Headers(this.#headers)
    }

    /**
     * Exact response text for private diagnostic handling.
     * Access bypasses redaction and includes the localized message and full error context.
     */
    get raw(): string {
        return this.#raw
    }
}
