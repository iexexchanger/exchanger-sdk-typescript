import assert from 'node:assert/strict'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { inspect } from 'node:util'
import { Exchanger, ProtocolError } from '../src/index.js'
import { listen, respond, secret, token } from './support/http.js'

const endpointId = '6db79c16-dffc-453f-88db-5ab341ac0110'
const deliveryId = 'dc3e098f-a2e7-4ef5-9195-75e5442df09f'
const eventId = '6c5d30f0-d397-44b5-95a4-c54266f20249'
const callbackUrl = 'https://receiver.example/hook?token=synthetic-callback-credential'
const signingSecret = 'synthetic-one-time-signing-secret'

/**
 * Replay the supplied results through a local HTTP server. Validate the exact
 * number of requests so a missing call or an implicit retry fails the test.
 */
async function fixture(t: TestContext, results: readonly unknown[]): Promise<Exchanger> {
    let index = 0
    const origin = await listen(t, (request, response) => {
        request.resume()
        response.statusCode = request.method === 'POST' ? 201 : 200
        respond(response, results[index++])
    })
    t.after(() => assert.equal(index, results.length))
    return new Exchanger({ origin, allowInsecureLoopback: true, credentials: { token, secret } })
}

/**
 * Build a subscription containing only the fields required by the contract.
 * Negative tests override individual values to isolate each failure.
 */
function endpoint(): Record<string, unknown> {
    return {
        id: endpointId,
        name: 'Fixture',
        url: callbackUrl,
        events: ['api.test'],
        status: 'active',
        signing_algorithm: 'hmac-sha256-v2',
    }
}

/**
 * Represent a queued delivery before a worker has recorded any HTTP details.
 * Nullable links and omitted diagnostics are valid in this state.
 */
function delivery(): Record<string, unknown> {
    return {
        id: deliveryId,
        status: 'queued',
        attempt: 0,
        endpoint: null,
        event: null,
        payload_version: 'v2',
        signature_version: 'v2',
        retry_blocked_reason: null,
    }
}

test('endpoint accepts omitted optional metadata and keeps callback credentials out of diagnostics', async (t) => {
    const client = await fixture(t, [
        { endpoint: endpoint() },
        { endpoint: { ...endpoint(), secret: signingSecret } },
    ])
    const subscription = (await client.subscriptions.get(endpointId)).data.endpoint
    assert.equal(subscription.payload_version, undefined)
    assert.equal(subscription.failure_count, undefined)
    assert.equal(subscription.url, callbackUrl)
    assert(!inspect(subscription).includes('synthetic-callback-credential'))
    assert(!JSON.stringify(subscription).includes('synthetic-callback-credential'))

    const created = (
        await client.subscriptions.subscribe({
            name: 'Fixture',
            url: callbackUrl,
            events: ['api.test'],
        })
    ).data.endpoint
    assert.equal(created.secret, signingSecret)
    assert(!inspect(created).includes(signingSecret))
    assert(!JSON.stringify(created).includes(signingSecret))
})

test('delivery accepts omitted optional diagnostics in detail, page, and embedded event', async (t) => {
    const client = await fixture(t, [{ delivery: delivery() }, { deliveries: [delivery()] }])
    const queued = (await client.notifications.delivery(deliveryId)).data.delivery
    assert.equal(queued.request, undefined)
    assert.equal(queued.response, undefined)
    assert.equal(queued.attempts, undefined)
    assert.equal(queued.error, undefined)

    const listed = (await client.notifications.deliveries()).data.deliveries
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.event, null)

    const event = {
        id: eventId,
        type: 'api.test',
        status: 'queued',
        payload: { payload_version: 'v2' },
        deliveries_count: 1,
        deliveries: [delivery()],
    }
    const eventClient = await fixture(t, [{ event }])
    const embedded = (await eventClient.notifications.event(eventId)).data.event.deliveries
    assert.equal(embedded?.[0]?.request, undefined)

    const retired = {
        ...delivery(),
        payload_version: null,
        signature_version: null,
        retry_blocked_reason: 'protocol_retired',
    }
    const retiredClient = await fixture(t, [{ delivery: retired }])
    const retiredResult = (await retiredClient.notifications.delivery(deliveryId)).data.delivery
    assert.equal(retiredResult.retry_blocked_reason, 'protocol_retired')
})

test('delivery diagnostics validate nested shape and protect request and endpoint URLs', async (t) => {
    const response = {
        delivery: {
            ...delivery(),
            endpoint: { url: callbackUrl },
            request: { url: callbackUrl, method: 'POST' },
            response: { status: null, body: null, duration_ms: null },
            attempts: [
                {
                    attempt: 1,
                    status: 'failed',
                    response_status: null,
                    error_code: 'timeout',
                    duration_ms: null,
                    started_at: '2026-12-10T11:00:00Z',
                    finished_at: null,
                    next_retry_at: null,
                },
            ],
            error: { code: 'timeout' },
        },
    }
    const client = await fixture(t, [response])
    const received = (await client.notifications.delivery(deliveryId)).data.delivery
    assert.equal(received.endpoint?.url, callbackUrl)
    assert.equal(received.request?.url, callbackUrl)
    assert.equal(received.response?.body, null)
    assert.equal(received.attempts?.[0]?.error_code, 'timeout')
    assert(!inspect(received).includes('synthetic-callback-credential'))
    assert(!JSON.stringify(received).includes('synthetic-callback-credential'))
})

test('delivery rejects absent or malformed required fields and malformed optional diagnostics', async (t) => {
    const invalid: ReadonlyArray<Readonly<[string, unknown]>> = [
        ['endpoint missing', { ...delivery(), endpoint: undefined }],
        ['event missing', { ...delivery(), event: undefined }],
        ['event malformed', { ...delivery(), event: eventId }],
        ['payload version missing', { ...delivery(), payload_version: undefined }],
        ['payload version unsupported', { ...delivery(), payload_version: 'v1' }],
        ['signature version missing', { ...delivery(), signature_version: undefined }],
        ['signature version unsupported', { ...delivery(), signature_version: 'v1' }],
        ['retry reason missing', { ...delivery(), retry_blocked_reason: undefined }],
        ['retry reason unsupported', { ...delivery(), retry_blocked_reason: 'other' }],
        ['status unsupported', { ...delivery(), status: 'unknown' }],
        ['request malformed', { ...delivery(), request: null }],
        ['response status missing', { ...delivery(), response: { body: null, duration_ms: 1 } }],
        ['response body missing', { ...delivery(), response: { status: 200, duration_ms: 1 } }],
        ['response duration missing', { ...delivery(), response: { status: 200, body: null } }],
        [
            'response body disclosed',
            { ...delivery(), response: { status: 200, body: 'secret', duration_ms: 1 } },
        ],
        ['attempts malformed', { ...delivery(), attempts: [{ attempt: 1 }] }],
        ['error malformed', { ...delivery(), error: 'timeout' }],
    ]

    const client = await fixture(
        t,
        invalid.map(([, value]) => ({ delivery: value })),
    )
    for (const [reason] of invalid) {
        await assert.rejects(client.notifications.delivery(deliveryId), ProtocolError, reason)
    }
})

test('endpoint rejects malformed optional metadata when supplied', async (t) => {
    const invalid = [
        { ...endpoint(), payload_version: null },
        { ...endpoint(), payload_version: 'v1' },
        { ...endpoint(), failure_count: null },
        { ...endpoint(), failure_count: '1' },
    ]
    const client = await fixture(
        t,
        invalid.map((value) => ({ endpoint: value })),
    )
    for (const _value of invalid) {
        await assert.rejects(client.subscriptions.get(endpointId), ProtocolError)
    }
})
