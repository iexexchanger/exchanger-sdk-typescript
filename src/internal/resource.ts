import { InputError, ProtocolError } from '../errors.js'
import type { Reply, RequestParts } from '../protocol.js'
import type { Operation } from './operations.js'
import type { Session } from './session.js'
import { checkOptions, encodeJson } from './values.js'
import { nonblank, positive, type Guard } from './guards.js'

/**
 * Controls one network attempt. A cancelled write can still have reached the server.
 * Use the same correlation ID to link attempts, with a separate key to protect writes.
 */
export interface CallOptions {
    readonly signal?: AbortSignal
    readonly locale?: string
    readonly correlationId?: string
}

/**
 * Optional replay protection for writes where the API permits an omitted key.
 * Persist the key together with the original request before retrying.
 */
export interface WriteOptions extends CallOptions {
    readonly key?: string
}

/**
 * Order tracking IDs, public IDs and numeric identifiers supported by the endpoint.
 * Numeric references must be positive safe integers. String references retain their exact spelling.
 */
export type Reference = string | number

/**
 * Screens JSON inputs before applying a resource rule, without invoking caller hooks.
 * Reject invalid shapes with a fixed message that never includes personal field values.
 */
export function checked<T>(input: T, guard: Guard<unknown>, description: string): T {
    encodeJson(input)
    if (!guard(input)) {
        throw new InputError(description)
    }
    return input
}

/**
 * Checks numeric path IDs before they are converted to strings.
 * Return the original integer or raise InputError before creating an ambiguous path.
 */
export function identifier(value: number): number {
    if (!positive(value)) {
        throw new InputError('A positive safe integer ID is required.')
    }
    return value
}

/**
 * Normalizes references in string-valued fields, preserving opaque textual identifiers.
 * Unsafe numeric IDs raise InputError instead of producing a potentially rounded reference.
 */
export function reference(value: Reference): string {
    if (typeof value === 'number') {
        return String(identifier(value))
    }
    if (!nonblank(value)) {
        throw new InputError('A nonempty reference is required.')
    }
    return value
}

/**
 * Shares the transport across resources while keeping wire options internal.
 * Every operation uses the same envelope decoder and its own result guard.
 */
export abstract class Resource {
    readonly #session: Session

    /**
     * Binds this resource to the same origin and credentials as the other client resources.
     * The stored session is private, so inspecting a resource does not display its credentials.
     */
    constructor(session: Session) {
        this.#session = session
    }

    /**
     * Sends the exact bound operation and refuses to expose an invalid typed result.
     * Only the approved call controls are forwarded. Invalid results raise ProtocolError.
     */
    protected async call<T>(
        operation: Operation,
        guard: Guard<T>,
        options: CallOptions = {},
        parts: RequestParts = {},
        allowKey = false,
    ): Promise<Reply<T>> {
        checkOptions(options)
        const { locale, signal, correlationId } = options
        const key = allowKey && 'key' in options ? options.key : undefined
        if (key !== undefined && typeof key !== 'string') {
            throw new InputError('Invalid idempotency key.')
        }
        return this.#session.send(
            operation,
            {
                ...parts,
                ...(locale === undefined ? {} : { locale }),
                ...(signal === undefined ? {} : { signal }),
                ...(correlationId === undefined ? {} : { correlationId }),
                ...(key === undefined ? {} : { key }),
            },
            (value) => {
                if (!guard(value)) {
                    // Catalog templates contain no customer values or expanded path parameters.
                    throw new ProtocolError(`Unexpected result for ${operation.method} ${operation.path}.`)
                }
                return value
            },
        )
    }

    /**
     * Allows an optional replay key only for operations explicitly marked as mutations.
     * The explicit key for a durable operation is passed separately and cannot be overridden here.
     */
    protected write<T>(
        operation: Operation,
        guard: Guard<T>,
        options: WriteOptions = {},
        parts: RequestParts = {},
    ): Promise<Reply<T>> {
        return this.call(operation, guard, options, parts, true)
    }
}
