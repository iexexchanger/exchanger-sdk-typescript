import { inspect, types } from 'node:util'
import { InputError, ProtocolError } from '../errors.js'
import { record } from './guards.js'

const maxJsonBytes = 1_048_576
const maxDepth = 64
const maxEntries = 100_000

/**
 * Snapshot a nonempty byte view within its budget, using the intrinsic byte
 * length even when a Buffer has custom properties. The destination owns only
 * the visible bytes and never shares a pool with unrelated application data.
 * Return null if the view is invalid or grew beyond the reservation.
 */
export function snapshotBytes(input: unknown, limit: number): Uint8Array | null {
    if (!types.isUint8Array(input)) {
        return null
    }
    const length: unknown = Reflect.get(Uint8Array.prototype, 'byteLength', input)
    if (typeof length !== 'number' || length === 0 || length > limit) {
        return null
    }
    const bytes = new Uint8Array(length)
    try {
        // TypedArray.set copies the visible range without invoking valueOf or
        // iterator hooks. A growable shared view can exceed the capacity here.
        bytes.set(input)
    } catch (error) {
        if (error instanceof RangeError) {
            return null
        }
        throw error
    }
    return bytes
}

/**
 * Validate a small, flat set of client or per-call options before reading any
 * controls. A signal or a credential pair is validated by its own consumer.
 * Reject accessor properties, custom prototypes and proxies without calling them.
 */
export function checkOptions(value: unknown): void {
    if (types.isProxy(value) || !record(value)) {
        throw new InputError('Options must be plain data without proxies or accessors.')
    }
    const prototype: unknown = Object.getPrototypeOf(value)
    const names = Reflect.ownKeys(value)
    if ((prototype !== null && prototype !== Object.prototype) || names.length > 32) {
        throw new InputError('Options must be a small plain object.')
    }
    for (const name of names) {
        const descriptor = Object.getOwnPropertyDescriptor(value, name)
        if (!descriptor || !('value' in descriptor)) {
            throw new InputError('Options must not contain accessors.')
        }
    }
}

/**
 * Read plain data using descriptors, without calling getters, proxy traps,
 * iterators, coercion methods or serializers supplied by the caller.
 * Sparse arrays preserve their original positions.
 */
export function* fields(value: object, limit: number): Generator<[string, unknown]> {
    if (types.isProxy(value)) {
        throw new InputError('Proxies are unsupported in requests.')
    }
    const prototype: unknown = Object.getPrototypeOf(value)
    const array = Array.isArray(value)
    if (array ? prototype !== Array.prototype : prototype !== Object.prototype && prototype !== null) {
        throw new InputError('Request data must contain only plain objects and arrays.')
    }
    if (array && value.length > limit) {
        throw new InputError('The input collection is too large.')
    }
    const names = Reflect.ownKeys(value)
    const loggingHook = Object.getOwnPropertyDescriptor(value, 'toJSON')?.value === redact
    const inspectionHook = Object.getOwnPropertyDescriptor(value, inspect.custom)?.value === redact
    if (names.length > limit + (array ? 1 : 0) + (loggingHook ? 1 : 0) + (inspectionHook ? 1 : 0)) {
        throw new InputError('The input collection is too large.')
    }
    for (const name of names) {
        const descriptor = Object.getOwnPropertyDescriptor(value, name)
        if (!descriptor || !('value' in descriptor)) {
            throw new InputError('Request data must not contain accessors.')
        }
        if (array && name === 'length') {
            continue
        }
        if (!descriptor.enumerable) {
            // A decoded object may carry a private, non-enumerable logging hook.
            if ((name === 'toJSON' || name === inspect.custom) && descriptor.value === redact) {
                continue
            }
            throw new InputError('Request data must contain enumerable properties.')
        }
        if (typeof name !== 'string') {
            throw new InputError('Request data must use string property names.')
        }
        if (array) {
            if (!/^(0|[1-9]\d*)$/u.test(name) || Number(name) >= value.length) {
                throw new InputError('Arrays may contain only indexed entries.')
            }
            continue
        }
        yield [name, descriptor.value]
    }
    if (array) {
        for (let index = 0; index < value.length; index++) {
            const item = Object.getOwnPropertyDescriptor(value, index)
            yield [String(index), item?.value]
        }
    }
}

/**
 * Replace private response values in routine JSON and Node diagnostic output.
 * The SDK always serializes actual data using descriptors when making a call.
 */
export function redact(): string {
    return '[REDACTED]'
}

/**
 * Accept JSON-compatible numbers only when their integer part is within
 * JavaScript's lossless range. Monetary amounts remain decimal strings.
 */
export function supportedNumber(value: number): boolean {
    return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))
}

/**
 * Serialize JSON in JavaScript key order with a byte budget measured after
 * escaping. No caller-defined serialization code participates in the result.
 * Undefined object fields are omitted and sparse array slots become null.
 */
export function encodeJson(value: unknown, limit = maxJsonBytes): string {
    if (!Number.isSafeInteger(limit) || limit < 1) {
        throw new InputError('The JSON byte limit must be a positive integer.')
    }
    const output: string[] = []
    const ancestors = new Set<object>()
    let available = limit
    let remaining = maxEntries

    /**
     * Charge each encoded fragment before retaining it in the output buffer.
     * Count UTF-8 bytes so multi-byte text consumes the same budget as on HTTP.
     */
    function append(fragment: string): void {
        available -= Buffer.byteLength(fragment)
        if (available < 0) {
            throw new InputError('The request exceeds its JSON byte limit.')
        }
        output.push(fragment)
    }

    /**
     * Check the source length before allocating any escaped string representation.
     * Reject unpaired surrogates before encoding to prevent silent changes to text.
     */
    function quoted(text: string): void {
        if (text.length > available || !text.isWellFormed()) {
            throw new InputError('Invalid or oversized Unicode text in the request.')
        }
        append(JSON.stringify(text))
    }

    /**
     * Track only the active path, allowing values shared between sibling fields.
     * Every visited field consumes the traversal budget, including omitted values.
     */
    function visit(item: unknown): void {
        if (typeof item === 'string') {
            quoted(item)
            return
        }
        if (
            item === null ||
            typeof item === 'boolean' ||
            (typeof item === 'number' && supportedNumber(item))
        ) {
            append(JSON.stringify(item))
            return
        }
        if (
            typeof item !== 'object' ||
            types.isProxy(item) ||
            ancestors.has(item) ||
            ancestors.size >= maxDepth
        ) {
            throw new InputError('The request contains an unsupported value or nested structure.')
        }
        ancestors.add(item)
        const array = Array.isArray(item)
        append(array ? '[' : '{')
        let first = true
        for (const [name, child] of fields(item, remaining)) {
            if (--remaining < 0) {
                throw new InputError('The request has too many JSON entries.')
            }
            if (!array && child === undefined) {
                continue
            }
            if (!first) {
                append(',')
            }
            first = false
            if (!array) {
                quoted(name)
                append(':')
            }
            visit(child === undefined ? null : child)
        }
        append(array ? ']' : '}')
        ancestors.delete(item)
    }

    visit(value)
    return output.join('')
}

/**
 * Distinguish exact mathematical integers from underflow and fractions rounded
 * to integers during binary conversion. The exponent affects the decimal point
 * without requiring unbounded integer powers or large temporary strings.
 */
function safeLiteral(source: string): boolean {
    const number = Number(source)
    if (!supportedNumber(number)) {
        return false
    }
    if (!Number.isInteger(number)) {
        return true
    }
    const [mantissa = '', exponent = '0'] = source.split(/[Ee]/u)
    const digits = mantissa.replace(/[-.]/gu, '')
    const point = mantissa.indexOf('.')
    const scale = point < 0 ? 0 : mantissa.length - point - 1
    let trailing = 0
    for (let index = digits.length - 1; index >= 0 && digits[index] === '0'; index--) {
        trailing++
    }
    return trailing === digits.length || scale - Number(exponent) <= trailing
}

/**
 * Scan tokens without constructing a recursive tree. This bounds structural
 * complexity before JSON.parse and rejects duplicate names and rounded integer
 * spellings while their original source is still available.
 */
function checkTokens(source: string): void {
    const stack: Array<Set<string> | null> = []
    let remaining = maxEntries
    let index = 0

    /**
     * Skip gaps between JSON tokens without scanning characters inside strings.
     * The native parser performs the final whitespace and syntax checks.
     */
    function skipSpace(): void {
        while (index < source.length && /\s/u.test(source.charAt(index))) {
            index++
        }
    }

    /**
     * Count every object member and array element, matching the structured
     * encoder's total across all parent containers in the same document.
     */
    function countEntry(): void {
        if (--remaining < 0) {
            throw new ProtocolError('The JSON document has too many entries.')
        }
    }

    while (index < source.length) {
        const char = source[index++]
        if (char === '{' || char === '[') {
            stack.push(char === '{' ? new Set() : null)
            if (stack.length > maxDepth) {
                throw new ProtocolError('JSON nesting exceeds the supported depth.')
            }
            if (char === '[') {
                skipSpace()
                if (source[index] !== ']') {
                    // Every subsequent element is charged at the preceding comma.
                    countEntry()
                }
            }
        } else if (char === '}' || char === ']') {
            stack.pop()
        } else if (char === ',' || char === ':') {
            if (char === ':' || stack.at(-1) === null) {
                countEntry()
            }
        } else if (char === '"') {
            const start = index - 1
            while (index < source.length && source[index] !== '"') {
                index += source[index] === '\\' ? 2 : 1
            }
            const token = source.slice(start, ++index)
            const value: unknown = JSON.parse(token)
            if (typeof value !== 'string' || !value.isWellFormed()) {
                throw new ProtocolError('A JSON string contains invalid Unicode.')
            }
            const names = stack.at(-1)
            if (names) {
                skipSpace()
                if (source[index] === ':') {
                    if (names.has(value)) {
                        throw new ProtocolError('JSON object names must be unique.')
                    }
                    names.add(value)
                }
            }
        } else if (char !== undefined && /[-0-9]/u.test(char)) {
            const start = index - 1
            while (index < source.length && /[0-9.+Ee-]/u.test(source.charAt(index))) {
                index++
            }
            if (!safeLiteral(source.slice(start, index))) {
                throw new ProtocolError('The API response contains a number outside the supported range.')
            }
        }
    }
}

/**
 * Decode an already bounded JSON document. Parse failures never propagate
 * platform messages containing excerpts of the original payload.
 */
export function parseJson(source: string): unknown {
    try {
        checkTokens(source)
        return JSON.parse(source)
    } catch (error) {
        if (error instanceof ProtocolError) {
            throw error
        }
        throw new ProtocolError('The API returned invalid JSON.')
    }
}

/**
 * Validate caller-owned JSON for a recoverable write without normalizing it.
 * Use the parsed object for validation and the original string for transmission.
 */
export function parseBody(source: string): Record<string, unknown> {
    if (typeof source !== 'string' || Buffer.byteLength(source) > maxJsonBytes) {
        throw new InputError('A saved JSON request must fit within 1 MiB.')
    }
    let value: unknown
    try {
        value = parseJson(source)
    } catch {
        throw new InputError('A saved request must contain valid, unambiguous JSON.')
    }
    if (!record(value)) {
        throw new InputError('The saved request must contain a JSON object.')
    }
    return value
}

/**
 * JSON already checked at the resource boundary. Keep the original text private
 * so the transport can sign and send it without a second parse or serialization.
 * The resource supplies the business checks for an order or a withdrawal.
 */
export class JsonBody {
    readonly #source: string

    /**
     * Only the two validated construction paths can supply the wire text.
     * Neither the checkout payload nor its private fields appear in diagnostics.
     */
    private constructor(source: string) {
        this.#source = source
    }

    /**
     * Screen the complete object for accessors and unsupported values before
     * allowing the resource to read it. No caller-defined serializer is invoked.
     */
    static encode(input: object, validate: (fields: Record<string, unknown>) => void): JsonBody {
        const source = encodeJson(input)
        if (!record(input)) {
            throw new InputError('Provide a JSON request object.')
        }
        validate(input)
        return new JsonBody(source)
    }

    /**
     * Check the saved document and its known fields, retaining the exact spelling,
     * whitespace and key order that belong to the caller's operation key.
     */
    static restore(source: string, validate: (fields: Record<string, unknown>) => void): JsonBody {
        validate(parseBody(source))
        return new JsonBody(source)
    }

    /**
     * Return the exact document for private durable storage or a signed attempt.
     * This access deliberately bypasses the object's diagnostic redaction.
     */
    get source(): string {
        return this.#source
    }
}

/**
 * Recognize an offset-qualified API timestamp and reject calendar rollover.
 * Date.parse alone accepts values such as February 30 in some runtimes.
 */
export function dateTime(value: unknown): value is string {
    if (
        typeof value !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u.test(
            value,
        ) ||
        !Number.isFinite(Date.parse(value))
    ) {
        return false
    }
    const day = value.slice(0, 10)
    return new Date(day).toISOString().slice(0, 10) === day
}
