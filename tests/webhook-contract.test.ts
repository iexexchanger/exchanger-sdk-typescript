import assert from 'node:assert/strict'
import test from 'node:test'
import { inspect } from 'node:util'
import { WebhooksService } from '../src/api/webhooks/service.js'
import type { PublicApiResponse, RequestWriteOptions } from '../src/api/index.js'
import type { RequestOptions } from '../src/api/contracts/protocol.js'
import { ProtocolError } from '../src/errors.js'
import { decodeResponse } from '../src/internal/response.js'
import type { HttpMethod, RequestExecutor } from '../src/internal/transport.js'
import type { Upload } from '../src/upload.js'

const meta = {
    request_id: 'synthetic-webhook-request',
    correlation_id: 'synthetic-webhook-correlation',
    timestamp: '2026-12-10T11:00:00Z',
}

const callbackUrl = 'https://receiver.example/hook?token=synthetic-callback-credential'
const signingSecret = 'synthetic-one-time-signing-secret'

/** Sends a synthetic API envelope through the real decoder and service result guard. */
class FixtureExecutor implements RequestExecutor {
    private readonly result: unknown

    constructor(result: unknown) {
        this.result = result
    }

    request<T>(
        _method: HttpMethod,
        _path: string,
        _signed: boolean,
        _options?: RequestOptions,
        validate?: (value: unknown) => boolean,
    ): Promise<PublicApiResponse<T>> {
        const bytes = Buffer.from(JSON.stringify({ state: 0, message: 'OK', result: this.result, meta }))
        return Promise.resolve(decodeResponse<T>(200, new Headers(), bytes, 100_000, validate))
    }

    upload<T>(
        _path: string,
        _file: Upload,
        _options?: RequestWriteOptions,
        _validate?: (value: unknown) => boolean,
    ): Promise<PublicApiResponse<T>> {
        return Promise.reject(new Error('Webhook operations do not upload files.'))
    }
}

function serviceFor(result: unknown): WebhooksService {
    return new WebhooksService(new FixtureExecutor(result))
}

function endpoint(): Record<string, unknown> {
    return {
        id: 'synthetic-endpoint',
        name: 'Fixture',
        url: callbackUrl,
        events: ['api.test'],
        status: 'active',
        signing_algorithm: 'hmac-sha256-v2',
    }
}

function delivery(): Record<string, unknown> {
    return {
        id: 'synthetic-delivery',
        status: 'queued',
        attempt: 0,
        endpoint: null,
        event: null,
        payload_version: 'v2',
        signature_version: 'v2',
        retry_blocked_reason: null,
    }
}

test('endpoint accepts omitted optional metadata and keeps callback credentials out of diagnostics', async () => {
    const subscription = (await serviceFor({ endpoint: endpoint() }).get('synthetic-endpoint')).result
        .endpoint
    assert.equal(subscription.payload_version, undefined)
    assert.equal(subscription.failure_count, undefined)
    assert.equal(subscription.url, callbackUrl)
    assert(!inspect(subscription).includes('synthetic-callback-credential'))
    assert(!JSON.stringify(subscription).includes('synthetic-callback-credential'))

    const created = (
        await serviceFor({ endpoint: { ...endpoint(), secret: signingSecret } }).create({
            name: 'Fixture',
            url: callbackUrl,
            events: ['api.test'],
        })
    ).result.endpoint
    assert.equal(created.secret, signingSecret)
    assert(!inspect(created).includes(signingSecret))
    assert(!JSON.stringify(created).includes(signingSecret))
})

test('delivery accepts omitted optional diagnostics in detail, page, and embedded event', async () => {
    const queued = (await serviceFor({ delivery: delivery() }).getDelivery('synthetic-delivery')).result
        .delivery
    assert.equal(queued.request, undefined)
    assert.equal(queued.response, undefined)
    assert.equal(queued.attempts, undefined)
    assert.equal(queued.error, undefined)

    const listed = (await serviceFor({ deliveries: [delivery()] }).listDeliveries()).result.deliveries
    assert.equal(listed.length, 1)
    assert.equal(listed[0]?.event, null)

    const event = {
        id: 'synthetic-event',
        type: 'api.test',
        status: 'queued',
        payload: { payload_version: 'v2' },
        deliveries_count: 1,
        deliveries: [delivery()],
    }
    const embedded = (await serviceFor({ event }).getEvent('synthetic-event')).result.event.deliveries
    assert.equal(embedded?.[0]?.request, undefined)

    const retired = {
        ...delivery(),
        payload_version: null,
        signature_version: null,
        retry_blocked_reason: 'protocol_retired',
    }
    const retiredResult = (await serviceFor({ delivery: retired }).getDelivery('synthetic-delivery')).result
        .delivery
    assert.equal(retiredResult.retry_blocked_reason, 'protocol_retired')
})

test('delivery diagnostics validate nested shape and protect request and endpoint URLs', async () => {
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
    const received = (await serviceFor(response).getDelivery('synthetic-delivery')).result.delivery
    assert.equal(received.endpoint?.url, callbackUrl)
    assert.equal(received.request?.url, callbackUrl)
    assert.equal(received.response?.body, null)
    assert.equal(received.attempts?.[0]?.error_code, 'timeout')
    assert(!inspect(received).includes('synthetic-callback-credential'))
    assert(!JSON.stringify(received).includes('synthetic-callback-credential'))
})

test('delivery rejects absent or malformed required fields and malformed optional diagnostics', async () => {
    const invalid: ReadonlyArray<Readonly<[string, unknown]>> = [
        ['endpoint missing', { ...delivery(), endpoint: undefined }],
        ['event missing', { ...delivery(), event: undefined }],
        ['event malformed', { ...delivery(), event: 'synthetic-event' }],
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

    for (const [reason, value] of invalid) {
        await assert.rejects(
            serviceFor({ delivery: value }).getDelivery('synthetic-delivery'),
            ProtocolError,
            reason,
        )
    }
})

test('endpoint rejects malformed optional metadata when supplied', async () => {
    for (const malformed of [
        { ...endpoint(), payload_version: null },
        { ...endpoint(), payload_version: 'v1' },
        { ...endpoint(), failure_count: null },
        { ...endpoint(), failure_count: '1' },
    ]) {
        await assert.rejects(serviceFor({ endpoint: malformed }).get('synthetic-endpoint'), ProtocolError)
    }
})
