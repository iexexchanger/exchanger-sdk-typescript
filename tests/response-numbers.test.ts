import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ProtocolError } from '../src/errors.js'
import { decodeResponse } from '../src/internal/response.js'

const meta =
    '{"request_id":"number-fixture","correlation_id":"number-fixture","timestamp":"2026-12-10T00:00:00Z"}'

/**
 * Decode a synthetic envelope without losing the original JSON number spelling.
 * Insert the literal directly so JSON.stringify cannot round it before the parser sees it.
 */
function decodeNumber(source: string): number {
    const body = `{"state":0,"message":"OK","result":{"value":${source}},"meta":${meta}}`
    return decodeResponse(200, new Headers(), Buffer.from(body), (value) => {
        assert(
            value !== null &&
                typeof value === 'object' &&
                'value' in value &&
                typeof value.value === 'number',
        )
        return value.value
    }).data
}

test('rejects JSON numbers that would become a different integer after parsing', () => {
    for (const source of ['9007199254740990.5', '9007199254740992', '1e999', '1e-999']) {
        assert.throws(() => decodeNumber(source), ProtocolError, source)
    }
})

test('preserves valid fractional numbers and exact integer spellings', () => {
    for (const source of ['0.1', '2.0', '20e-1', '1e2', '-0.0']) {
        assert.equal(decodeNumber(source), Number(source), source)
    }
})

test('malformed envelopes and excess structural complexity never reach a result decoder', () => {
    const prefix = '{"state":0,"message":"ok","meta":' + meta + ',"result":'
    const malformed = [
        prefix + '{"customer":"\\ud800"}}',
        prefix + '{"id":1,"id":2}}',
        prefix + '{"id":0.9999999999999999999999999999999}}',
        prefix + '['.repeat(64) + '0' + ']'.repeat(64) + '}',
        prefix + '[' + '0,'.repeat(100_000) + '0]}',
        prefix + '{}} trailing bytes',
        prefix + '1e999}',
        '{"state":0,"message":"ok","meta":' + meta + '}',
        '{"state":0,"message":"ok","meta":{},"result":{}}',
        '{"state":0,"message":"ok","meta":' + meta.replace('12-10', '02-30') + ',"result":{}}',
        '{"state":1,"message":"private","code":403,"error":{"code":"denied"},"meta":' + meta + '}',
    ]
    for (const input of malformed) {
        assert.throws(
            () => decodeResponse(200, new Headers(), Buffer.from(input), () => assert.fail()),
            ProtocolError,
        )
    }
    const invalidUtf8 = Buffer.concat([Buffer.from(prefix + '"'), Buffer.from([0xff]), Buffer.from('"}')])
    assert.throws(() => decodeResponse(200, new Headers(), invalidUtf8, () => assert.fail()), ProtocolError)
})
