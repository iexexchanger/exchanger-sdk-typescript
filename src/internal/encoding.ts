import { types as nodeTypes } from 'node:util'

const MAX_QUERY_PAIRS = 1_024
const MAX_QUERY_BYTES = 64 * 1_024
const MAX_QUERY_DEPTH = 64
const MAX_QUERY_NODES = 65_536
const MAX_QUERY_PATH_WORK_BYTES = 4 * 1_024 * 1_024

const MAX_PATH_INPUT_BYTES = 2 * 1_024
const MAX_PATH_ENCODED_BYTES = 8 * 1_024

const MAX_JSON_DEPTH = 64
const MAX_JSON_NODES = 100_000

type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue }

interface EncodedLength {
    readonly rawBytes: number
    readonly encodedBytes: number
}

/**
 * canonicalQuery returns the exact RFC 3986 query sent over HTTP and covered by
 * the request signature. Nested objects use PHP bracket names, arrays retain
 * their numeric indices, null and undefined entries are omitted, and encoded
 * pairs are sorted bytewise. It accepts plain objects, arrays, and scalar
 * leaves; rejected input never reaches the transport.
 */
export function canonicalQuery(query: unknown): string {
    if (query === null || query === undefined) {
        return ''
    }

    const pairs: string[] = []
    const path: string[] = []
    const active = new WeakSet<object>()
    let visitedNodes = 0
    let pathWorkBytes = 0
    let encodedBytes = 0

    /** visit bounds every supplied node, including values omitted from the wire. */
    function visit(value: unknown, depth: number, rawPathBytes: number): void {
        if (depth > MAX_QUERY_DEPTH || visitedNodes >= MAX_QUERY_NODES) {
            throw new RangeError('The API query exceeds its complexity limit.')
        }
        visitedNodes++

        if (value === null || value === undefined) {
            return
        }

        if (typeof value === 'object') {
            assertPlainContainer(value, 'query')
            if (active.has(value)) {
                throw new TypeError('The API query must not contain cycles.')
            }
            active.add(value)
            try {
                if (Array.isArray(value)) {
                    if (value.length > MAX_QUERY_PAIRS) {
                        throw new RangeError('The API query exceeds its pair limit.')
                    }
                    assertNoSymbolProperties(value, 'query')
                    assertArrayIndicesOnly(value, 'query')
                    for (let index = 0; index < value.length; index++) {
                        const descriptor = Object.getOwnPropertyDescriptor(value, String(index))
                        if (descriptor !== undefined && !('value' in descriptor)) {
                            throw new TypeError('The API query must not contain accessors.')
                        }
                        const child: unknown = descriptor?.value
                        visitChild(String(index), child, depth, rawPathBytes)
                    }
                } else {
                    assertNoSymbolProperties(value, 'query')
                    let entries = 0
                    for (const key in value) {
                        if (!Object.hasOwn(value, key)) {
                            continue
                        }
                        if (entries >= MAX_QUERY_PAIRS) {
                            throw new RangeError('The API query exceeds its pair limit.')
                        }
                        entries++
                        const descriptor = Object.getOwnPropertyDescriptor(value, key)
                        if (descriptor === undefined || !('value' in descriptor)) {
                            throw new TypeError('The API query must not contain accessors.')
                        }
                        const child: unknown = descriptor.value
                        visitChild(key, child, depth, rawPathBytes)
                    }
                }
            } finally {
                active.delete(value)
            }
            return
        }

        if (path.length === 0) {
            throw new TypeError('The API query must be an object or array.')
        }
        const wireValue = queryScalar(value)
        addPair(wireValue)
    }

    /** visitChild charges the complete path before retaining a new segment. */
    function visitChild(segment: string, value: unknown, depth: number, parentRawBytes: number): void {
        validateQueryKey(segment, path.length === 0)
        const measured = measureRFC3986(segment, MAX_QUERY_BYTES)
        const rawPathBytes = parentRawBytes + measured.rawBytes + (path.length === 0 ? 0 : 2)
        if (rawPathBytes > MAX_QUERY_BYTES) {
            throw new RangeError('The API query exceeds its encoded size limit.')
        }
        if (rawPathBytes > MAX_QUERY_PATH_WORK_BYTES - pathWorkBytes) {
            throw new RangeError('The API query exceeds its traversal limit.')
        }
        pathWorkBytes += rawPathBytes
        path.push(segment)
        try {
            visit(value, depth + 1, rawPathBytes)
        } finally {
            path.pop()
        }
    }

    /** addPair measures the encoded pair before allocating its wire representation. */
    function addPair(value: string): void {
        if (pairs.length >= MAX_QUERY_PAIRS) {
            throw new RangeError('The API query exceeds its pair limit.')
        }

        let nameBytes = 0
        for (const [index, segment] of path.entries()) {
            const measured = measureRFC3986(segment, MAX_QUERY_BYTES - nameBytes)
            nameBytes += measured.encodedBytes + (index === 0 ? 0 : 6)
            if (nameBytes > MAX_QUERY_BYTES) {
                throw new RangeError('The API query exceeds its encoded size limit.')
            }
        }
        const valueBytes = measureRFC3986(value, MAX_QUERY_BYTES - nameBytes - 1).encodedBytes
        const separatorBytes = pairs.length === 0 ? 0 : 1
        const pairBytes = nameBytes + 1 + valueBytes + separatorBytes
        if (pairBytes > MAX_QUERY_BYTES - encodedBytes) {
            throw new RangeError('The API query exceeds its encoded size limit.')
        }

        let encodedName = encodeRFC3986(path[0] ?? '')
        for (let index = 1; index < path.length; index++) {
            encodedName += `%5B${encodeRFC3986(path[index] ?? '')}%5D`
        }
        const pair = `${encodedName}=${encodeRFC3986(value)}`
        if (Buffer.byteLength(pair, 'ascii') + separatorBytes !== pairBytes) {
            throw new RangeError('The API query encoding exceeded its measured size.')
        }
        encodedBytes += pairBytes
        pairs.push(pair)
    }

    assertPlainContainer(query, 'query')
    visit(query, 0, 0)
    pairs.sort()
    return pairs.join('&')
}

/**
 * pathSegment encodes one opaque identifier without letting it become a URL
 * navigation segment. A slash remains part of the identifier as %2F; callers
 * must keep the returned bytes intact when constructing the request URL.
 */
export function pathSegment(value: string | number): string {
    if (typeof value !== 'string' && (typeof value !== 'number' || !Number.isSafeInteger(value))) {
        throw new TypeError('The API path identifier must be a safe integer or string.')
    }
    const identifier = String(value)
    if (identifier === '' || identifier === '.' || identifier === '..') {
        throw new TypeError('The API path identifier must not be empty or a navigation segment.')
    }
    if (identifier.length > MAX_PATH_INPUT_BYTES) {
        throw new RangeError('The API path identifier exceeds its size limit.')
    }
    const measured = measureRFC3986(identifier, MAX_PATH_ENCODED_BYTES)
    if (measured.rawBytes > MAX_PATH_INPUT_BYTES) {
        throw new RangeError('The API path identifier exceeds its size limit.')
    }
    return encodeRFC3986(identifier)
}

/**
 * encodeJson produces bounded UTF-8 JSON for signed request bodies. It accepts
 * only plain objects, arrays, and JSON scalars, copies them without invoking
 * caller getters or toJSON methods, and checks both preflight and final bytes.
 * Undefined object properties are omitted and undefined array slots become
 * null, matching ordinary JSON serialization.
 */
export function encodeJson(value: unknown, maxBytes: number): string {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) {
        throw new RangeError('The API JSON request size limit must be a positive safe integer.')
    }

    const active = new WeakSet<object>()
    let nodes = 0
    let measuredBytes = 0

    /** charge rejects a body before its measured bytes can exceed the limit. */
    function charge(bytes: number): void {
        if (bytes > maxBytes - measuredBytes) {
            throw new RangeError('The API JSON request exceeds its size limit.')
        }
        measuredBytes += bytes
    }

    /** sanitize copies only ordinary JSON data into containers without hooks. */
    function sanitize(
        current: unknown,
        depth: number,
        location: 'root' | 'object' | 'array',
    ): JsonValue | undefined {
        if (depth > MAX_JSON_DEPTH || nodes >= MAX_JSON_NODES) {
            throw new RangeError('The API JSON request exceeds its complexity limit.')
        }
        nodes++

        if (current === undefined) {
            if (location === 'object') {
                return undefined
            }
            if (location === 'array') {
                charge(4)
                return null
            }
            throw new TypeError('The API JSON request must have a value.')
        }
        if (current === null) {
            charge(4)
            return null
        }
        if (typeof current === 'string') {
            chargeJsonString(current, charge)
            return current
        }
        if (typeof current === 'boolean') {
            charge(current ? 4 : 5)
            return current
        }
        if (typeof current === 'number') {
            if (!Number.isFinite(current)) {
                throw new TypeError('The API JSON request must contain finite numbers.')
            }
            if (Number.isInteger(current) && !Number.isSafeInteger(current)) {
                throw new TypeError('The API JSON request requires decimal strings for large integers.')
            }
            charge(String(current).length)
            return current
        }
        if (typeof current !== 'object') {
            throw new TypeError('The API JSON request contains an unsupported value.')
        }

        assertPlainContainer(current, 'JSON request')
        if (active.has(current)) {
            throw new TypeError('The API JSON request must not contain cycles.')
        }
        active.add(current)
        try {
            if (Array.isArray(current)) {
                if (current.length > MAX_JSON_NODES - nodes) {
                    throw new RangeError('The API JSON request exceeds its complexity limit.')
                }
                assertNoSymbolProperties(current, 'JSON request')
                assertArrayIndicesOnly(current, 'JSON request')
                charge(current.length === 0 ? 2 : current.length + 1)
                const clean = new Array<JsonValue>(current.length)
                Object.setPrototypeOf(clean, null)
                for (let index = 0; index < current.length; index++) {
                    const descriptor = Object.getOwnPropertyDescriptor(current, String(index))
                    if (descriptor !== undefined && !('value' in descriptor)) {
                        throw new TypeError('The API JSON request must not contain accessors.')
                    }
                    const child: unknown = descriptor?.value
                    const sanitized = sanitize(child, depth + 1, 'array')
                    if (sanitized === undefined) {
                        throw new TypeError('The API JSON request contains an unsupported array value.')
                    }
                    clean[index] = sanitized
                }
                return clean
            }

            assertNoSymbolProperties(current, 'JSON request')
            const clean: { [key: string]: JsonValue } = Object.create(null)
            charge(2)
            let emitted = 0
            for (const key in current) {
                if (!Object.hasOwn(current, key)) {
                    continue
                }
                if (nodes >= MAX_JSON_NODES) {
                    throw new RangeError('The API JSON request exceeds its complexity limit.')
                }
                const descriptor = Object.getOwnPropertyDescriptor(current, key)
                if (descriptor === undefined || !('value' in descriptor)) {
                    throw new TypeError('The API JSON request must not contain accessors.')
                }
                const child: unknown = descriptor.value
                if (child === undefined) {
                    sanitize(child, depth + 1, 'object')
                    continue
                }
                if (emitted > 0) {
                    charge(1)
                }
                chargeJsonString(key, charge)
                charge(1)
                const sanitized = sanitize(child, depth + 1, 'object')
                if (sanitized === undefined) {
                    throw new TypeError('The API JSON request contains an unsupported object value.')
                }
                clean[key] = sanitized
                emitted++
            }
            return clean
        } finally {
            active.delete(current)
        }
    }

    const clean = sanitize(value, 0, 'root')
    const encoded = JSON.stringify(clean)
    if (encoded === undefined || Buffer.byteLength(encoded, 'utf8') > maxBytes) {
        throw new RangeError('The API JSON request exceeds its size limit.')
    }
    return encoded
}

/** assertPlainContainer rejects custom prototypes and proxies before traversal. */
function assertPlainContainer(value: object, purpose: string): void {
    if (nodeTypes.isProxy(value)) {
        throw new TypeError(`The API ${purpose} must not contain proxies.`)
    }
    if (Array.isArray(value)) {
        return
    }
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError(`The API ${purpose} accepts only plain objects and arrays.`)
    }
}

/** assertNoSymbolProperties avoids silently omitting non-JSON object members. */
function assertNoSymbolProperties(value: object, purpose: string): void {
    if (Object.getOwnPropertySymbols(value).length > 0) {
        throw new TypeError(`The API ${purpose} does not accept symbol properties.`)
    }
}

/** assertArrayIndicesOnly rejects enumerable properties that arrays cannot encode. */
function assertArrayIndicesOnly(value: unknown[], purpose: string): void {
    for (const key of Object.keys(value)) {
        const index = Number(key)
        if (!Number.isSafeInteger(index) || index < 0 || index >= value.length || String(index) !== key) {
            throw new TypeError(`The API ${purpose} does not accept named array properties.`)
        }
    }
}

/** validateQueryKey keeps PHP query parsing from rewriting parameter names. */
function validateQueryKey(key: string, topLevel: boolean): void {
    if (key.trim() === '' || /[\0\[\]]/u.test(key) || (topLevel && /[. ]/u.test(key))) {
        throw new TypeError('The API query contains an invalid parameter name.')
    }
}

/** queryScalar formats finite numbers without exponent notation on the wire. */
function queryScalar(value: unknown): string {
    switch (typeof value) {
        case 'string':
            return value
        case 'boolean':
            return value ? '1' : '0'
        case 'number':
            if (!Number.isFinite(value)) {
                throw new TypeError('The API query contains a non-finite number.')
            }
            if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
                throw new TypeError('The API query requires decimal strings for large integers.')
            }
            return decimalNumber(value)
        default:
            throw new TypeError('The API query accepts only scalar values, plain objects, and arrays.')
    }
}

/** decimalNumber expands JavaScript exponent notation for the PHP-style query wire. */
function decimalNumber(value: number): string {
    if (Object.is(value, -0)) {
        return '-0'
    }
    const text = String(value)
    const exponentAt = text.search(/[eE]/u)
    if (exponentAt === -1) {
        return text
    }
    const mantissa = text.slice(0, exponentAt)
    const exponent = Number(text.slice(exponentAt + 1))
    const negative = mantissa.startsWith('-')
    const unsigned = negative ? mantissa.slice(1) : mantissa
    const decimalAt = unsigned.indexOf('.')
    const integerDigits = decimalAt === -1 ? unsigned.length : decimalAt
    const digits = unsigned.replace('.', '')
    const point = integerDigits + exponent
    const expanded =
        point <= 0
            ? `0.${'0'.repeat(-point)}${digits}`
            : point >= digits.length
              ? digits + '0'.repeat(point - digits.length)
              : `${digits.slice(0, point)}.${digits.slice(point)}`
    return negative ? `-${expanded}` : expanded
}

/** measureRFC3986 counts raw and escaped UTF-8 bytes without allocating them. */
function measureRFC3986(value: string, limit: number): EncodedLength {
    let rawBytes = 0
    let encodedBytes = 0
    for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index)
        let width: number
        if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(index + 1)
            if (!(next >= 0xdc00 && next <= 0xdfff)) {
                throw new TypeError('The API input contains invalid UTF-16.')
            }
            width = 4
            index++
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            throw new TypeError('The API input contains invalid UTF-16.')
        } else if (code < 0x80) {
            width = 1
        } else if (code < 0x800) {
            width = 2
        } else {
            width = 3
        }
        rawBytes += width
        encodedBytes += width === 1 && isRFC3986Unreserved(code) ? 1 : 3 * width
        if (rawBytes > limit || encodedBytes > limit) {
            throw new RangeError('The API input exceeds its encoded size limit.')
        }
    }
    return { rawBytes, encodedBytes }
}

/** isRFC3986Unreserved identifies bytes that must remain literal on the wire. */
function isRFC3986Unreserved(code: number): boolean {
    return (
        (code >= 0x30 && code <= 0x39) ||
        (code >= 0x41 && code <= 0x5a) ||
        (code >= 0x61 && code <= 0x7a) ||
        code === 0x2d ||
        code === 0x2e ||
        code === 0x5f ||
        code === 0x7e
    )
}

/** encodeRFC3986 uses uppercase percent escapes, including JavaScript's extra literals. */
function encodeRFC3986(value: string): string {
    return encodeURIComponent(value).replace(
        /[!'()*]/gu,
        (character) => `%${character.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`,
    )
}

/** chargeJsonString measures standard JSON string quotes and escapes in UTF-8. */
function chargeJsonString(value: string, charge: (bytes: number) => void): void {
    charge(2)
    for (let index = 0; index < value.length; index++) {
        const code = value.charCodeAt(index)
        if (
            code === 0x22 ||
            code === 0x5c ||
            code === 0x08 ||
            code === 0x09 ||
            code === 0x0a ||
            code === 0x0c ||
            code === 0x0d
        ) {
            charge(2)
        } else if (code < 0x20) {
            charge(6)
        } else if (code >= 0xd800 && code <= 0xdbff) {
            const next = value.charCodeAt(index + 1)
            if (!(next >= 0xdc00 && next <= 0xdfff)) {
                throw new TypeError('The API JSON request contains invalid UTF-16.')
            }
            charge(4)
            index++
        } else if (code >= 0xdc00 && code <= 0xdfff) {
            throw new TypeError('The API JSON request contains invalid UTF-16.')
        } else if (code < 0x80) {
            charge(1)
        } else if (code < 0x800) {
            charge(2)
        } else {
            charge(3)
        }
    }
}
