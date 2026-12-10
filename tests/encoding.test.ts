import * as assert from 'node:assert/strict'
import { test } from 'node:test'

import { canonicalQuery, encodeJson, pathSegment } from '../src/internal/encoding.js'

test('canonicalQuery matches indexed PHP brackets and bytewise pair ordering', () => {
    assert.equal(
        canonicalQuery({
            per_page: 10,
            filter: { status_id: [7, 4], currency: 'USDT' },
        }),
        'filter%5Bcurrency%5D=USDT&filter%5Bstatus_id%5D%5B0%5D=7&filter%5Bstatus_id%5D%5B1%5D=4&per_page=10',
    )

    const statuses: Array<string | undefined> = []
    statuses[2] = 'completed'
    statuses[9] = 'paid'
    assert.equal(
        canonicalQuery({
            cursor: 'next+/= value',
            filter: { status: statuses, name: 'Салют!', verified: false },
            exclude: null,
            sort: ['-id', 'created_at'],
        }),
        'cursor=next%2B%2F%3D%20value&filter%5Bname%5D=%D0%A1%D0%B0%D0%BB%D1%8E%D1%82%21' +
            '&filter%5Bstatus%5D%5B2%5D=completed&filter%5Bstatus%5D%5B9%5D=paid&filter%5Bverified%5D=0' +
            '&sort%5B0%5D=-id&sort%5B1%5D=created_at',
    )
})

test('canonicalQuery uses RFC 3986 escapes and preserves scalar meaning', () => {
    assert.equal(
        canonicalQuery({
            filter: {
                email: "o'connor+test@example.test",
                tracking_id: 'Оплата !()*~',
                empty: '',
                optional: null,
                omitted: undefined,
                flag_true: true,
                flag_false: false,
                'city name': '+',
            },
        }),
        'filter%5Bcity%20name%5D=%2B&filter%5Bemail%5D=o%27connor%2Btest%40example.test' +
            '&filter%5Bempty%5D=&filter%5Bflag_false%5D=0&filter%5Bflag_true%5D=1' +
            '&filter%5Btracking_id%5D=%D0%9E%D0%BF%D0%BB%D0%B0%D1%82%D0%B0%20%21%28%29%2A~',
    )
    assert.equal(canonicalQuery({ rate: 1e-7, negative_zero: -0 }), 'negative_zero=-0&rate=0.0000001')
    assert.equal(canonicalQuery({ empty: [], missing: null }), '')
})

test('canonicalQuery accepts its exact pair and encoded-byte boundaries', () => {
    const values = Array.from({ length: 1_024 }, (_, index) => String(index))
    assert.equal(canonicalQuery({ ids: values }).split('&').length, 1_024)
    assert.throws(() => canonicalQuery({ ids: [...values, 'extra'] }), RangeError)

    const exact = 'x'.repeat(65_536 - 'q='.length)
    assert.equal(canonicalQuery({ q: exact }).length, 65_536)
    assert.throws(() => canonicalQuery({ q: exact + 'x' }), RangeError)
    assert.throws(() => canonicalQuery({ q: ' '.repeat(22_000) }), RangeError)
    const wide = Object.fromEntries(Array.from({ length: 1_025 }, (_, index) => [String(index), null]))
    assert.throws(() => canonicalQuery(wide), RangeError)
})

test('canonicalQuery bounds sparse traversal before making long nested names', () => {
    const parent = 'p'.repeat(16 * 1_024)
    const omitted = Object.fromEntries(Array.from({ length: 1_024 }, (_, index) => [String(index), null]))
    assert.throws(() => canonicalQuery({ [parent]: omitted }), RangeError)
})

test('canonicalQuery rejects ambiguous keys and unsupported values without running user code', () => {
    for (const input of [
        { 'filter.name': 'x' },
        { 'filter[name]': 'x' },
        { '': 'x' },
        { q: Number.NaN },
        { q: Infinity },
        { q: Number.MAX_SAFE_INTEGER + 1 },
        { q: 1n },
        { q: new Date() },
        { q: '\ud800' },
    ]) {
        assert.throws(() => canonicalQuery(input))
    }

    let getterCalls = 0
    const accessor = Object.defineProperty({}, 'secret', {
        enumerable: true,
        get() {
            getterCalls++
            return 'untrusted'
        },
    })
    assert.throws(() => canonicalQuery(accessor), TypeError)
    assert.equal(getterCalls, 0)

    let serializerCalls = 0
    const custom = {
        toJSON() {
            serializerCalls++
            return { q: 'untrusted' }
        },
    }
    assert.throws(() => canonicalQuery(custom), TypeError)
    assert.equal(serializerCalls, 0)

    let proxyTraps = 0
    const proxy = new Proxy(
        {},
        {
            ownKeys() {
                proxyTraps++
                return []
            },
        },
    )
    assert.throws(() => canonicalQuery(proxy), TypeError)
    assert.equal(proxyTraps, 0)

    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    assert.throws(() => canonicalQuery(cycle), TypeError)
})

test('pathSegment preserves opaque slashes and rejects navigation or oversized IDs', () => {
    assert.equal(pathSegment("a/b%'é"), 'a%2Fb%25%27%C3%A9')
    assert.equal(pathSegment('%2e%2e'), '%252e%252e')
    assert.equal(pathSegment(42), '42')
    assert.equal(pathSegment('a'.repeat(2_048)), 'a'.repeat(2_048))
    assert.equal(pathSegment('%'.repeat(2_048)), '%25'.repeat(2_048))

    for (const invalid of [
        '',
        '.',
        '..',
        'a'.repeat(2_049),
        1.5,
        Number.NaN,
        Number.MAX_SAFE_INTEGER + 1,
    ]) {
        assert.throws(() => pathSegment(invalid))
    }
    assert.throws(() => pathSegment('\ud800'), TypeError)
})

test('encodeJson preserves ordinary request data and applies the exact UTF-8 byte limit', () => {
    const nested = Object.freeze(['x', undefined, 'é'])
    const input = Object.freeze({ id: 42, amount: '12.340000000000000001', nested, omitted: undefined })
    const expected = '{"id":42,"amount":"12.340000000000000001","nested":["x",null,"é"]}'
    assert.equal(encodeJson(input, Buffer.byteLength(expected, 'utf8')), expected)
    assert.throws(() => encodeJson(input, Buffer.byteLength(expected, 'utf8') - 1), RangeError)
    assert.deepEqual(input.nested, ['x', undefined, 'é'])
    assert.equal(encodeJson({ a: 'b' }, 9), '{"a":"b"}')
    assert.throws(() => encodeJson({ a: 'b' }, 8), RangeError)
    assert.equal(encodeJson(-0, 1), '0')
})

test('encodeJson measures control escapes and Unicode at the exact byte boundary', () => {
    for (const value of ['"', '\\', '\0', '\n', 'é', '\u2028', '😀']) {
        const expected = JSON.stringify(value)
        const encodedBytes = Buffer.byteLength(expected, 'utf8')
        assert.equal(encodeJson(value, encodedBytes), expected)
        assert.throws(() => encodeJson(value, encodedBytes - 1), RangeError)
    }
})

test('encodeJson never invokes accessors, toJSON, or proxy traps', () => {
    let getterCalls = 0
    const accessor = Object.defineProperty({}, 'secret', {
        enumerable: true,
        get() {
            getterCalls++
            return 'untrusted'
        },
    })
    assert.throws(() => encodeJson(accessor, 4_096), TypeError)
    assert.equal(getterCalls, 0)

    let serializerCalls = 0
    const custom = {
        toJSON() {
            serializerCalls++
            return 'untrusted'
        },
    }
    assert.throws(() => encodeJson(custom, 4_096), TypeError)
    assert.equal(serializerCalls, 0)

    let proxyTraps = 0
    const proxy = new Proxy(
        {},
        {
            ownKeys() {
                proxyTraps++
                return []
            },
        },
    )
    assert.throws(() => encodeJson(proxy, 4_096), TypeError)
    assert.equal(proxyTraps, 0)
})

test('encodeJson rejects cycles, oversized collections, deep values, and non-JSON scalars', () => {
    const cycle: Record<string, unknown> = {}
    cycle.self = cycle
    assert.throws(() => encodeJson(cycle, 4_096), TypeError)
    assert.throws(() => encodeJson(Array(100_001).fill(0), 4_194_304), RangeError)

    let lateGetterCalls = 0
    const broad = Array(1_000).fill(0)
    Object.defineProperty(broad, '999', {
        enumerable: true,
        get() {
            lateGetterCalls++
            return 1
        },
    })
    assert.throws(() => encodeJson(broad, 64), RangeError)
    assert.equal(lateGetterCalls, 0)

    let deep: unknown = 0
    for (let depth = 0; depth < 65; depth++) {
        deep = [deep]
    }
    assert.throws(() => encodeJson(deep, 4_194_304), RangeError)

    for (const input of [
        undefined,
        Number.NaN,
        Infinity,
        Number.MAX_SAFE_INTEGER + 1,
        1n,
        new Date(),
        new Map(),
        '\ud800',
    ]) {
        assert.throws(() => encodeJson(input, 4_096))
    }
    assert.throws(() => encodeJson({ q: 'x' }, 0), RangeError)
})

test('encodeJson retains literal object keys without prototype mutation', () => {
    const input: Record<string, unknown> = Object.create(null)
    input.__proto__ = 'literal'
    assert.equal(encodeJson(input, 32), '{"__proto__":"literal"}')
})
