import assert from 'node:assert/strict'
import { test } from 'node:test'

import { ProtocolError } from '../src/errors.js'
import { decodeResponse } from '../src/internal/response.js'

const meta =
    '{"request_id":"number-fixture","correlation_id":"number-fixture","timestamp":"2026-12-10T00:00:00Z"}'

/** Decode a synthetic envelope without losing the original JSON number spelling. */
function decodeNumber(source: string): number {
    const body = `{"state":0,"message":"OK","result":{"value":${source}},"meta":${meta}}`
    const response = decodeResponse<{ value: number }>(
        200,
        new Headers(),
        new TextEncoder().encode(body),
        1_000,
    )
    return response.result.value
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
