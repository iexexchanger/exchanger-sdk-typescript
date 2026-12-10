/** The SDK rejected an input before sending the request. */
export class RequestError extends Error {
    /** Stores a safe local validation message that does not include request values. */
    constructor(message: string) {
        super(message)
        this.name = 'RequestError'
    }
}

/** The request could not complete at the HTTP transport boundary. */
export class TransportError extends Error {
    readonly reason: 'aborted' | 'failed'

    /** Distinguishes cancellation from a connection failure without exposing transport input. */
    constructor(reason: 'aborted' | 'failed') {
        super(reason === 'aborted' ? 'The API request was aborted.' : 'The API request could not complete.')
        this.name = 'TransportError'
        this.reason = reason
    }
}

/** The HTTP exchange completed with a response that violates the API contract or configured limits. */
export class ProtocolError extends Error {
    readonly status: number | undefined

    /** Records the HTTP status when a response was received before contract validation failed. */
    constructor(message: string, status?: number) {
        super(message)
        this.name = 'ProtocolError'
        this.status = status
    }
}

/** The API returned a structured rejection. Inspect remote diagnostics explicitly when needed. */
export class ApiError extends Error {
    #code: string
    #localizedMessage: string
    #details: unknown
    #headers: Headers

    /** Keeps remote diagnostics behind explicit getters and uses a safe default error message. */
    constructor(
        status: number,
        code: string,
        localizedMessage: string,
        details: unknown,
        headers: Headers,
    ) {
        super(`The API rejected the request (HTTP ${status}).`)
        this.name = 'ApiError'
        this.status = status
        this.#code = code
        this.#localizedMessage = localizedMessage
        this.#details = details
        this.#headers = headers
    }

    readonly status: number

    /** The server's machine code, which may be introduced by a newer API version. */
    get code(): string {
        return this.#code
    }

    /** The server message in the selected locale. It may contain customer data. */
    get localizedMessage(): string {
        return this.#localizedMessage
    }

    /** Optional server diagnostics and field-level validation errors. */
    get details(): unknown {
        return this.#details
    }

    /** Response headers, including rate-limit and correlation metadata. */
    get headers(): Headers {
        return new Headers(this.#headers)
    }
}
