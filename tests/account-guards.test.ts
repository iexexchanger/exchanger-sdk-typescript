import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { test } from 'node:test'
import type { TestContext } from 'node:test'

import { Exchanger, ProtocolError } from '../src/index.js'
import type { ApiTokenSummary } from '../src/index.js'

type TokenScopeDetailsAreOptional = undefined extends ApiTokenSummary['scope_details'] ? true : false
const tokenScopeDetailsAreOptional: TokenScopeDetailsAreOptional = true

const meta = {
    request_id: 'account-guard-test',
    correlation_id: 'account-guard-test',
    timestamp: '2026-12-10T00:00:00Z',
}

const profile = {
    id: 7,
    name: 'Synthetic Exchanger',
    email: 'synthetic@example.test',
    phone: null,
    locale: null,
    is_email_verified: true,
    is_account_verified: false,
    created_at: null,
    last_activity_at: null,
    balance: null,
    orders: { total: 0, completed: 0, rejected: 0, active: 0, last_order_at: null },
    api_token: {
        id: 9,
        name: 'synthetic',
        scopes: [],
        security: { hmac_required: true, hmac_verified: true },
    },
}

/**
 * Serve one supplied result through the complete client response decoder.
 */
async function accountClient(t: TestContext, result: unknown): Promise<Exchanger> {
    const server = createServer((_request, response) => {
        response.setHeader('Content-Type', 'application/json')
        response.end(JSON.stringify({ state: 0, message: 'OK', result, meta }))
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(
        () =>
            new Promise<void>((resolve, reject) => {
                server.close((error) => (error === undefined ? resolve() : reject(error)))
                server.closeAllConnections()
            }),
    )
    const address = server.address()
    assert(address !== null && typeof address !== 'string')
    return new Exchanger({
        origin: `http://127.0.0.1:${address.port}`,
        allowInsecureLoopback: true,
        credentials: { token: 'synthetic-bearer-token', secret: 'synthetic-hmac-secret' },
    })
}

test('accepts a token summary with omitted optional schema fields', async (t) => {
    assert.equal(tokenScopeDetailsAreOptional, true)
    const client = await accountClient(t, profile)
    const token = (await client.account.profile()).data.api_token
    assert(token !== null)
    assert.equal(token.scope_details, undefined)
    assert.equal(token.security?.signature_algorithm, undefined)
    assert.equal(token.last_used_at, undefined)
    assert.equal(token.expires_at, undefined)
})

test('rejects malformed present token metadata before exposing a typed profile', async (t) => {
    const malformed = {
        ...profile,
        api_token: {
            ...profile.api_token,
            scope_details: [null],
        },
    }
    const client = await accountClient(t, malformed)
    await assert.rejects(client.account.profile(), ProtocolError)
})

test('rejects malformed present signature policy fields', async (t) => {
    const malformed = {
        ...profile,
        api_token: {
            ...profile.api_token,
            security: { ...profile.api_token.security, signature_algorithm: 'hmac-sha1' },
        },
    }
    const client = await accountClient(t, malformed)
    await assert.rejects(client.account.profile(), ProtocolError)
})

test('rejects nondecimal account balances and owner-visible review amounts', async (t) => {
    const malformedProfile = {
        ...profile,
        balance: { available: 'not-a-decimal', hold: '0', currency: 'XTS' },
    }
    const profileApi = await accountClient(t, malformedProfile)
    await assert.rejects(profileApi.account.profile(), ProtocolError)

    const malformedReview = {
        id: 5,
        status: { id: 1, name: 'published', is_published: true },
        name: 'Synthetic Exchanger',
        text: 'Synthetic review',
        rating: 5,
        order: {
            id: 7,
            public_id: null,
            tracking_id: null,
            amounts: { give: 'NaN', receive: '1.00' },
        },
        timestamps: { created_at: null, updated_at: null },
    }
    const reviewApi = await accountClient(t, [malformedReview])
    await assert.rejects(reviewApi.account.reviews(), ProtocolError)
})
