import { types } from 'node:util'
import { InputError } from '../errors.js'
import { record } from './guards.js'
import { fields, supportedNumber } from './values.js'

const maxQueryBytes = 65_536
const maxQueryFields = 1_024

/**
 * Match the server's rawurlencode for query pairs and opaque path values.
 * Additional punctuation left by encodeURIComponent must also be escaped.
 */
function escapeComponent(text: string): string {
    if (!text.isWellFormed()) {
        throw new InputError('A URL parameter contains invalid Unicode.')
    }
    return encodeURIComponent(text).replace(
        /[!'()*]/gu,
        (char) => '%' + char.charCodeAt(0).toString(16).toUpperCase(),
    )
}

/**
 * Encode one path binding, leaving its slashes inside the same path segment.
 * A literal percent sign is data; the caller must supply the unescaped value.
 */
export function pathSegment(value: unknown): string {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) {
        return String(value)
    }
    if (
        typeof value !== 'string' ||
        Buffer.byteLength(value) > 2_048 ||
        !value.trim() ||
        value === '.' ||
        value === '..' ||
        /[\u0000-\u001f\u007f]/u.test(value)
    ) {
        throw new InputError('Invalid or missing API path identifier.')
    }
    return escapeComponent(value)
}

/**
 * Bind every path variable of a catalog operation to one opaque value.
 * Reject extra variables as well, so a binding mistake cannot go unnoticed.
 */
export function bindPath(template: string, path: Readonly<Record<string, string | number>> = {}): string {
    const pending = new Set(Object.keys(path))
    const suffix = template.replace(/\{(\w+)\}/gu, (_match: string, name: string) => {
        if (!pending.delete(name)) {
            throw new InputError('Missing API path parameter.')
        }
        return pathSegment(path[name])
    })
    if (pending.size !== 0) {
        throw new InputError('Unexpected API path parameter.')
    }
    return '/api/v3' + suffix
}

/**
 * Avoid scientific notation for small fractions and preserve a negative zero.
 * The safe-integer check rules out every positive exponent emitted by Number.
 */
function queryScalar(value: unknown): string {
    if (typeof value === 'boolean') {
        return value ? '1' : '0'
    }
    if (typeof value === 'string' && value.length <= maxQueryBytes) {
        return value
    }
    if (typeof value !== 'number' || !supportedNumber(value)) {
        throw new InputError('Invalid or oversized query value.')
    }
    if (Object.is(value, -0)) {
        return '-0'
    }
    const decimal = String(Math.abs(value))
    const [digits, exponent] = decimal.split('e-')
    if (digits !== undefined && exponent !== undefined) {
        const prefix = value < 0 ? '-0.' : '0.'
        return prefix + '0'.repeat(Number(exponent) - 1) + digits.replace('.', '')
    }
    return String(value)
}

/**
 * Create the exact RFC 3986 query used by both the signer and HTTP client.
 * Indexed brackets preserve array order. Sorting occurs after encoding, so
 * JavaScript string order coincides with byte order on the resulting ASCII.
 */
export function canonicalQuery(query: unknown): string {
    if (query === undefined) {
        return ''
    }
    if (types.isProxy(query) || !record(query)) {
        throw new InputError('Query parameters must be a plain object.')
    }
    const pairs: string[] = []
    const parents = new Set<object>()
    let available = maxQueryBytes
    let traversalBytes = maxQueryBytes * 4
    let entries = maxQueryFields * 2

    /**
     * Bound skipped entries and accumulated key lengths as well as emitted
     * pairs, including when nulls or sparse values omit every output field.
     */
    function flatten(group: object, prefix: string): void {
        if (parents.has(group) || parents.size >= 32) {
            throw new InputError('The query contains a cycle or excessive nesting.')
        }
        parents.add(group)
        for (const [name, value] of fields(group, maxQueryFields)) {
            if (
                --entries < 0 ||
                !name ||
                name.length > maxQueryBytes ||
                /[\x00-\x1f\x7f\[\]]/u.test(name) ||
                (!prefix && /[ .]/u.test(name))
            ) {
                throw new InputError('Ambiguous or oversized query parameter name.')
            }
            const key = prefix ? prefix + '%5B' + escapeComponent(name) + '%5D' : escapeComponent(name)
            traversalBytes -= key.length
            if (traversalBytes < 0 || key.length > maxQueryBytes) {
                throw new InputError('The query exceeds the key length budget.')
            }
            if (value === null || value === undefined) {
                continue
            }
            if (typeof value === 'object') {
                flatten(value, key)
                continue
            }
            const pair = key + '=' + escapeComponent(queryScalar(value))
            available -= pair.length + (pairs.length === 0 ? 0 : 1)
            if (available < 0 || pairs.length === maxQueryFields) {
                throw new InputError('The encoded query is too large.')
            }
            pairs.push(pair)
        }
        parents.delete(group)
    }

    flatten(query, '')
    return pairs.sort().join('&')
}
