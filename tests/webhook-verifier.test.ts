import * as assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'
import { test } from 'node:test'

import {
    DEFAULT_WEBHOOK_MAX_BODY_BYTES,
    verifyWebhook,
    type WebhookReceiverOptions,
} from '../src/webhook-verifier.js'
import { webhookFixture } from './fixtures/webhook-v2.js'

const options: WebhookReceiverOptions = {
    secret: webhookFixture.secret,
    nowSeconds: webhookFixture.nowSeconds,
}

/**
 * Re-sign a synthetic body so shape validation is exercised after HMAC.
 * Use the recorded delivery identity and replace only the digest and signature.
 */
function signedHeadersForBody(body: Uint8Array): Record<string, string> {
    const headers = { ...webhookFixture.headers }
    const digest = createHash('sha256').update(body).digest('hex')
    const canonical = [
        'webhook-v2',
        headers['X-Webhook-Event-Id'],
        headers['X-Webhook-Event-Type'],
        headers['X-Webhook-Timestamp'],
        headers['X-Webhook-Attempt'],
        headers['X-Webhook-Nonce'],
        digest,
    ].join('\n')
    headers['X-Webhook-Signature'] =
        'sha256=' + createHmac('sha256', webhookFixture.secret).update(canonical).digest('hex')
    return headers
}

/**
 * Verify one changed JSON string against a valid signature for its exact bytes.
 * The fixture clock excludes expiration as a possible cause of rejection.
 */
function verifySignedBody(body: string): ReturnType<typeof verifyWebhook> {
    const bytes = Buffer.from(body, 'utf8')
    return verifyWebhook(bytes, signedHeadersForBody(bytes), options)
}

test('accepts the signed server fixture and returns its compact event', () => {
    const body = Buffer.from(webhookFixture.body, 'utf8')
    const notification = verifyWebhook(body, new Headers(webhookFixture.headers), options)

    assert.ok(notification)
    assert.equal(notification.id, webhookFixture.headers['X-Webhook-Event-Id'])
    assert.equal(notification.type, 'order.status_changed')
    assert.equal(notification.payload_version, 'v2')
    assert.equal(notification.data.resource.id, '01a1ff69-1d03-7c35-aa9e-784a66d64f88')
    assert.equal(notification.data.from_status, 2)
    assert.equal(notification.data.to_status, 3)
})

test('hashes only the bytes in a Uint8Array view', () => {
    const body = Buffer.from(webhookFixture.body, 'utf8')
    const withPadding = Buffer.concat([Buffer.from('prefix'), body, Buffer.from('suffix')])
    const view = withPadding.subarray(6, 6 + body.length)

    const notification = verifyWebhook(view, webhookFixture.headers, options)
    assert.ok(notification)
    assert.equal(notification.id, webhookFixture.headers['X-Webhook-Event-Id'])
})

test('rejects modified bytes, a different secret, and stale or future deliveries', () => {
    const body = Buffer.from(webhookFixture.body, 'utf8')
    assert.equal(
        verifyWebhook(Buffer.concat([body, Buffer.from('\n')]), webhookFixture.headers, options),
        null,
    )
    assert.equal(
        verifyWebhook(body, webhookFixture.headers, { ...options, secret: 'wrong-synthetic-secret' }),
        null,
    )
    assert.equal(
        verifyWebhook(body, webhookFixture.headers, {
            ...options,
            nowSeconds: webhookFixture.nowSeconds + 301,
        }),
        null,
    )
    assert.equal(
        verifyWebhook(body, webhookFixture.headers, {
            ...options,
            nowSeconds: webhookFixture.nowSeconds - 301,
        }),
        null,
    )
})

test('rejects repeated or malformed signed headers before checking the body', () => {
    const body = Buffer.from(webhookFixture.body, 'utf8')
    const repeatedRecord = {
        ...webhookFixture.headers,
        'x-webhook-nonce': webhookFixture.headers['X-Webhook-Nonce'],
    }
    assert.equal(verifyWebhook(body, repeatedRecord, options), null)

    const repeatedFetchHeaders = new Headers(webhookFixture.headers)
    repeatedFetchHeaders.append('X-Webhook-Nonce', webhookFixture.headers['X-Webhook-Nonce'] ?? '')
    assert.equal(verifyWebhook(body, repeatedFetchHeaders, options), null)

    assert.equal(
        verifyWebhook(
            body,
            {
                ...webhookFixture.headers,
                'X-Webhook-Signature': 'sha256=NOT-A-SIGNATURE',
            },
            options,
        ),
        null,
    )
    assert.equal(
        verifyWebhook(
            body,
            {
                ...webhookFixture.headers,
                'X-Webhook-Attempt': '0',
            },
            options,
        ),
        null,
    )
})

test('rejects signed bodies whose event identity or compact shape is invalid', () => {
    const invalidBodies = [
        webhookFixture.body.replace('"type":"order.status_changed"', '"type":"order.other"'),
        webhookFixture.body.replace('"from_status":2', '"from_status":"2"'),
        webhookFixture.body.replace('"from_status":2', '"from_status":null'),
        webhookFixture.body.replace('"from_status":2', '"from_status":2,"payment":{"amount":"10"}'),
        webhookFixture.body.replace('"type":"order","id":', '"type":"order","private":"x","id":'),
        webhookFixture.body.replace('"payload_version":"v2"', '"payload_version":"v1"'),
        webhookFixture.body.replace('"created_at":"2026-11-21', '"created_at":"2026-02-30'),
        webhookFixture.body.replace(
            '"id":"356b5b2e-ba7b-45c6-9be2-b00e21253723","type":',
            '"id":"11111111-1111-4111-8111-111111111111","type":',
        ),
        webhookFixture.body.replace(
            '"type":"order.status_changed"',
            '"type":"order.status_changed","test":false',
        ),
    ]

    for (const body of invalidBodies) {
        assert.equal(verifySignedBody(body), null, body)
    }
})

test('retains mathematical integer status values without accepting rounded fractions', () => {
    const invalidStatuses = ['2.5', '9007199254740990.5', '9007199254740992', '1e999', '1e-999']
    for (const source of invalidStatuses) {
        const body = webhookFixture.body.replace('"from_status":2', `"from_status":${source}`)
        assert.equal(verifySignedBody(body), null, source)
    }

    for (const source of ['2.0', '20e-1', '-0.0']) {
        const body = webhookFixture.body.replace('"from_status":2', `"from_status":${source}`)
        const notification = verifySignedBody(body)
        assert.ok(notification, source)
        assert.equal(notification.data.from_status, Number(source))
    }
})

test('accepts optional test metadata and nullable resource identifiers', () => {
    const body = webhookFixture.body
        .replace('"type":"order","id":"01a1ff69-1d03-7c35-aa9e-784a66d64f88"', '"type":null,"id":null')
        .replace(
            '"type":"order.status_changed"}',
            '"type":"order.status_changed","test":true,"sample_of":"order.payment_received"}',
        )
    const notification = verifySignedBody(body)

    assert.ok(notification)
    assert.equal(notification.data.resource.id, null)
    assert.equal(notification.test, true)
    assert.equal(notification.sample_of, 'order.payment_received')
})

test('bounds body bytes before HMAC and accepts an explicitly larger limit', () => {
    const originalBytes = Buffer.byteLength(webhookFixture.body, 'utf8')
    const body = webhookFixture.body + ' '.repeat(DEFAULT_WEBHOOK_MAX_BODY_BYTES + 1 - originalBytes)
    const bytes = Buffer.from(body, 'utf8')
    const headers = signedHeadersForBody(bytes)

    assert.equal(verifyWebhook(bytes, headers, options), null)
    assert.ok(verifyWebhook(bytes, headers, { ...options, maxBodyBytes: bytes.length }))
})

test('rejects excessive header fields, bytes, and event types', () => {
    const body = Buffer.from(webhookFixture.body, 'utf8')
    assert.equal(
        verifyWebhook(body, webhookFixture.headers, {
            ...options,
            maxHeaderFields: Object.keys(webhookFixture.headers).length - 1,
        }),
        null,
    )
    assert.equal(
        verifyWebhook(body, webhookFixture.headers, {
            ...options,
            maxHeaderBytes: 100,
        }),
        null,
    )
    assert.equal(
        verifyWebhook(body, webhookFixture.headers, {
            ...options,
            maxEventTypeBytes: 5,
        }),
        null,
    )
    assert.equal(
        verifyWebhook(
            body,
            {
                ...webhookFixture.headers,
                'X-Padding': 'v'.repeat(8_193),
            },
            options,
        ),
        null,
    )
})

test('rejects invalid UTF-8 and invalid verifier settings without leaking input', () => {
    const malformed = Buffer.concat([Buffer.from(webhookFixture.body), Buffer.from([0xff])])
    assert.equal(verifyWebhook(malformed, signedHeadersForBody(malformed), options), null)

    const body = Buffer.from(webhookFixture.body)
    assert.equal(verifyWebhook(body, webhookFixture.headers, { ...options, maxBodyBytes: 0 }), null)
    assert.equal(verifyWebhook(body, webhookFixture.headers, { ...options, toleranceSeconds: -1 }), null)
    assert.equal(verifyWebhook(body, webhookFixture.headers, { ...options, nowSeconds: Number.NaN }), null)
})

test('distinct Node header values reject duplicate occurrences and unsupported signature versions', () => {
    const body = Buffer.from(webhookFixture.body)
    const headers = Object.fromEntries(
        Object.entries(webhookFixture.headers).map(([name, value]) => [name, [value]]),
    )
    assert.ok(verifyWebhook(body, headers, options))
    for (const name of Object.keys(headers).filter((name) => name.startsWith('X-Webhook-'))) {
        const field = webhookFixture.headers[name]
        assert.ok(field)
        assert.equal(verifyWebhook(body, { ...headers, [name]: [field, field] }, options), null)
        const omitted = { ...headers }
        delete omitted[name]
        assert.equal(verifyWebhook(body, omitted, options), null)
    }
    assert.equal(verifyWebhook(body, { ...headers, 'X-Webhook-Signature-Version': ['v1'] }, options), null)
})

test('verification accepts exact clock boundaries and rejects duplicate JSON member names', () => {
    const body = Buffer.from(webhookFixture.body)
    for (const offset of [-300, 300]) {
        assert.ok(
            verifyWebhook(body, webhookFixture.headers, {
                ...options,
                nowSeconds: webhookFixture.nowSeconds + offset,
            }),
        )
    }
    assert.equal(
        verifySignedBody(webhookFixture.body.replace('"from_status":2', '"from_status":3,"from_status":2')),
        null,
    )
})

test('the default webhook budget includes exactly one MiB of authenticated bytes', () => {
    const document = Buffer.from(webhookFixture.body)
    const body = Buffer.alloc(1_048_576, 32)
    document.copy(body)
    assert.ok(verifyWebhook(body, signedHeadersForBody(body), options))
})

test('delivery bytes retain their original range despite caller-defined conversion methods', () => {
    let conversions = 0
    const input = Buffer.from(webhookFixture.body)
    Object.defineProperty(input, 'valueOf', {
        value: () => {
            conversions++
            return Uint8Array.of(0)
        },
    })
    const event = verifyWebhook(input, webhookFixture.headers, options)
    assert.equal(conversions, 0)
    assert.equal(event?.id, webhookFixture.headers['X-Webhook-Event-Id'])
    Object.defineProperty(input, 'byteLength', { value: 1 })
    assert.equal(verifyWebhook(input, webhookFixture.headers, { ...options, maxBodyBytes: 1 }), null)
})
