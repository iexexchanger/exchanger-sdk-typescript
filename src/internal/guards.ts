/**
 * Narrows parsed JSON without copying it, so unrecognized server extensions survive validation.
 * A successful check lets the caller use the modeled fields without an unchecked type assertion.
 */
export type Guard<T> = (value: unknown) => value is T

/**
 * Derives the public result directly from the corresponding runtime check.
 * This keeps the declaration aligned when a field becomes optional or changes its wire type.
 */
export type Model<G> = G extends Guard<infer T> ? T : never

/**
 * Each declared field has a dedicated validator. Additional properties remain opaque.
 * The keys in this map come from the SDK contract and never from untrusted response data.
 */
type Fields = Readonly<Record<string, Guard<unknown>>>

/**
 * Missing optional keys and explicitly nullable keys have different wire semantics.
 * Both maps retain readonly fields and allow unknown extensions to be checked by consumers.
 */
type Shape<R extends Fields, O extends Fields> = Readonly<Record<string, unknown>> & {
    readonly [K in keyof R]: Model<R[K]>
} & {
    readonly [K in keyof O]?: Model<O[K]>
}

/**
 * Distinguishes JSON objects from null and array representations.
 * The decoder only calls this predicate after parsing JSON or screening an input object.
 */
export function record(value: unknown): value is Readonly<Record<string, unknown>> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Validates required own keys and every present optional key, retaining additional fields.
 * Intended for parsed JSON or already screened plain request objects.
 */
export function shape<R extends Fields, O extends Fields = Record<never, never>>(
    required: R,
    optional?: O,
): Guard<Shape<R, O>> {
    const mandatory = Object.entries(required)
    const additional = Object.entries(optional ?? {})
    return (value): value is Shape<R, O> =>
        record(value) &&
        mandatory.every(([name, check]) => Object.hasOwn(value, name) && check(value[name])) &&
        additional.every(([name, check]) => !Object.hasOwn(value, name) || check(value[name]))
}

/**
 * Validate every key in a fixed request object before signing. Typed inputs
 * and previously saved JSON documents must follow the same field contract.
 * Dynamic form maps and response extensions use their own open validators.
 */
export function requestShape<R extends Fields, O extends Fields = Record<never, never>>(
    required: R,
    optional?: O,
): Guard<Shape<R, O>> {
    const keys = new Set([...Object.keys(required), ...Object.keys(optional ?? {})])
    return where(shape(required, optional), (value) => Object.keys(value).every((name) => keys.has(name)))
}

/**
 * Checks every element, including nested lists and empty collections.
 * Reject the entire collection when one entry cannot be exposed under the promised item type.
 */
export function list<T>(check: Guard<T>): Guard<readonly T[]> {
    return (value): value is readonly T[] => {
        if (!Array.isArray(value)) {
            return false
        }
        // Array.every skips holes, but JSON would send a null for each one.
        for (let index = 0; index < value.length; index++) {
            if (!Object.hasOwn(value, index) || !check(value[index])) {
                return false
            }
        }
        return true
    }
}

/**
 * Accepts an explicit JSON null while keeping the field itself required.
 * Use the optional field map separately when the server can also omit the key altogether.
 */
export function nullable<T>(check: Guard<T>): Guard<T | null> {
    return (value): value is T | null => value === null || check(value)
}

/**
 * Matches two documented alternatives without coercing one representation into another.
 * Validation stops at the first match, so overlapping shapes should validate all shared fields.
 */
export function either<A, B>(first: Guard<A>, second: Guard<B>): Guard<A | B> {
    return (value): value is A | B => first(value) || second(value)
}

/**
 * Restricts a wire value to the exact literals supported by the operation.
 * Strict equality keeps string codes, numeric flags and boolean markers distinct.
 */
export function oneOf<const T extends readonly (string | number | boolean | null)[]>(
    ...values: T
): Guard<T[number]> {
    return (value): value is T[number] => values.some((item) => item === value)
}

/**
 * Allows a deployment-defined map with individually checked values.
 * This is useful for form errors and city details keyed by identifiers known only at runtime.
 */
export function dictionary<T>(check: Guard<T>): Guard<Readonly<Record<string, T>>> {
    return (value): value is Readonly<Record<string, T>> =>
        record(value) && Object.values(value).every(check)
}

/**
 * Retains the original narrowed type while checking relationships between its fields.
 * The additional predicate receives the already narrowed value, including all required fields.
 */
export function where<T>(check: Guard<T>, predicate: (value: T) => boolean): Guard<T> {
    return (value): value is T => check(value) && predicate(value)
}

/**
 * Accepts the empty array representation returned for some empty maps.
 * Nonempty lists need their own element validator before they can be exposed to callers.
 */
export function emptyList(value: unknown): value is readonly [] {
    return Array.isArray(value) && value.length === 0
}

/**
 * Accepts opaque string values, including empty historical metadata.
 * This check never converts a numeric identifier, array or object to its string representation.
 */
export function text(value: unknown): value is string {
    return typeof value === 'string'
}

/**
 * Check the hexadecimal groups used for upload reservations, webhook events
 * and delivery nonces. Preserve the spelling of signed values and leave UUID
 * version selection to the issuing installation.
 */
export function uuid(value: unknown): value is string {
    return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu.test(value)
}

/**
 * Requires a usable string without rewriting the original value.
 * Whitespace-only input is rejected, while meaningful surrounding characters remain intact.
 */
export function nonblank(value: unknown): value is string {
    return text(value) && value.trim().length > 0
}

/**
 * Count Unicode code points without allocating an array of every character.
 * The limit comes from the static API schema. Pass text for fields that also
 * accept an empty string. Validation never shortens the caller's saved bytes.
 */
export function boundedText(limit: number, check: Guard<string> = nonblank): Guard<string> {
    const pattern = new RegExp('^.{0,' + limit + '}$', 'su')
    return where(check, (value) => pattern.test(value))
}

/**
 * Rejects numeric and textual substitutes for JSON booleans.
 * Use this for action permissions where treating any nonempty string as true is unsafe.
 */
export function flag(value: unknown): value is boolean {
    return typeof value === 'boolean'
}

/**
 * Accepts finite numeric percentages where the wire schema specifies a number.
 * Monetary amounts use a different check that preserves the original decimal spelling.
 */
export function numeric(value: unknown): value is number {
    return typeof value === 'number' && Number.isFinite(value)
}

/**
 * Limits integers to the lossless JavaScript range.
 * Apply additional bounds at the field level when zero or negative values are invalid.
 */
export function integer(value: unknown): value is number {
    return Number.isSafeInteger(value)
}

/**
 * Checks counts and precisions that permit zero.
 * Negative numbers and fractional quantities cannot represent an item count.
 */
export function count(value: unknown): value is number {
    return integer(value) && value >= 0
}

/**
 * Checks positive numeric identifiers before interpolation or arithmetic.
 * Opaque string IDs are handled by the path encoder and retain leading zeros.
 */
export function positive(value: unknown): value is number {
    return integer(value) && value > 0
}

/**
 * Preserves decimal text, including trailing zeros and signed ledger adjustments.
 * Reject exponents and binary numeric values before consumers perform currency arithmetic.
 */
export function decimal(value: unknown): value is string {
    return text(value) && /^-?[0-9]+(?:\.[0-9]+)?$/u.test(value)
}

/**
 * Retain deployment-defined schema arrays without assuming a uniform element type.
 * Callers narrow the individual JSON values against the selected route's form.
 */
export function array(value: unknown): value is readonly unknown[] {
    return Array.isArray(value)
}
