import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { Exchanger, ApiError, Upload, verifyWebhook } from '../src/index.js'
import { listen, meta, secret, token, expectedSignature } from './support/http.js'
import { webhookFixture } from './fixtures/webhook-v2.js'

/**
 * Contract fields used for independent verification of the actual HTTP request.
 */
interface Endpoint {
    readonly method: string
    readonly path: string
    readonly sample_path: string
    readonly path_parameters: Readonly<Record<string, string | number>>
    readonly signed: boolean
    readonly content_type: string | null
    readonly body_required: boolean
    readonly requires_key: boolean
}

/**
 * Pinned mapping from one operation ID to its public resource method.
 */
interface Binding {
    readonly service: keyof Exchanger
    readonly method: string
}

const fixtures = 'tests/fixtures/contract/'
const bytes = readFileSync(fixtures + 'operations.json')
const operations: Record<string, Endpoint> = JSON.parse(bytes.toString('utf8'))
const coverage: Record<string, Binding> = JSON.parse(readFileSync(fixtures + 'coverage.json', 'utf8'))
const source: { operations_sha256: string; http_operations: number } = JSON.parse(
    readFileSync(fixtures + 'source.json', 'utf8'),
)
const operationKey = 'sdk-contract-operation-01'
const uploadBytes = Uint8Array.of(1, 2, 3, 4)
const file = new Upload('fixture.txt', uploadBytes, 'text/plain')

/**
 * Bind positional path values in template order and provide a valid synthetic
 * payload for each operation that requires structured input or an upload.
 */
function sample(endpoint: Endpoint, binding: Binding): unknown[] {
    const path = [...endpoint.path.matchAll(/\{(\w+)\}/gu)].map((match) => {
        const field = match[1]
        assert.ok(field)
        const value = endpoint.path_parameters[field]
        assert.notEqual(value, undefined)
        return value
    })
    switch (binding.service + '.' + binding.method) {
        case 'account.review':
            return [{ name: 'Fixture', text: 'Synthetic review', tracking_id: 'sdk-test' }]
        case 'catalog.resolve':
        case 'catalog.capabilities':
        case 'verification.requirements':
            return [{ route_id: 101 }]
        case 'exchange.quote':
        case 'exchange.simulate':
        case 'exchange.preflight':
            return [{ route_id: 101, amount: '10.00' }]
        case 'exchange.submit':
            return [{ route_id: 101, amount: '10.00' }, operationKey]
        case 'orders.confirm':
            return [...path, { type: 'paid' }]
        case 'payments.attachReceipt':
            return [...path, file, operationKey]
        case 'payouts.preview':
            return [{ currency_id: 101, wallet: 'synthetic-wallet', amount: '10' }]
        case 'payouts.request':
            return [{ currency_id: 101, wallet: 'synthetic-wallet', amount: '10' }, operationKey]
        case 'files.begin':
            return [{ purpose: 'identity_verification' }]
        case 'files.attachField':
        case 'files.commit':
            return [...path, file]
        case 'verification.submitIdentity':
            return [{ fields: { full_name: 'Synthetic' } }]
        case 'verification.submitCard':
            return [
                {
                    currency_id: 101,
                    card_number: 'synthetic-card',
                    file_intent: '70df4c90-2e0c-4f51-bf22-675fb00c6210',
                },
            ]
        case 'verification.submit':
            return [...path, { identity: { fields: { full_name: 'Synthetic' } } }]
        case 'subscriptions.subscribe':
            return [{ name: 'Fixture', url: 'https://receiver.example/hook', events: ['api.test'] }]
        case 'subscriptions.update':
            return [...path, { name: 'Updated fixture' }]
        default:
            return path
    }
}

test('the root client verifies signed incoming events without using REST credentials', () => {
    const client = new Exchanger({ origin: 'https://exchange.example' })
    assert.equal(client.notifications.verifyWebhook, verifyWebhook)
    const event = client.notifications.verifyWebhook(
        Buffer.from(webhookFixture.body),
        webhookFixture.headers,
        { secret: webhookFixture.secret, nowSeconds: webhookFixture.nowSeconds },
    )
    assert.equal(event?.id, webhookFixture.headers['X-Webhook-Event-Id'])
})

test('every pinned endpoint reaches the right wire operation through the root client', async (t) => {
    assert.equal(createHash('sha256').update(bytes).digest('hex'), source.operations_sha256)
    assert.equal(Object.keys(operations).length, source.http_operations)
    assert.deepEqual(Object.keys(coverage).sort(), Object.keys(operations).sort())
    const captured: Array<{
        method: string | undefined
        url: string | undefined
        headers: import('node:http').IncomingHttpHeaders
        body: Buffer
    }> = []
    const origin = await listen(t, (request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
            captured.push({
                method: request.method,
                url: request.url,
                headers: request.headers,
                body: Buffer.concat(chunks),
            })
            response.writeHead(422, { 'Content-Type': 'application/json' })
            response.end(
                JSON.stringify({
                    state: 1,
                    message: 'Fixture',
                    code: 422,
                    error: { code: 'validation_failed', details: {} },
                    meta,
                }),
            )
        })
    })
    const client = new Exchanger({ origin, credentials: { token, secret }, allowInsecureLoopback: true })
    for (const [id, endpoint] of Object.entries(operations)) {
        const binding = coverage[id]
        assert.ok(binding, id)
        const resource = client[binding.service]
        assert.ok(resource, id)
        const method: unknown = Reflect.get(resource, binding.method)
        assert.ok(typeof method === 'function', id)
        await assert.rejects(
            async () => Reflect.apply(method, resource, sample(endpoint, binding)),
            ApiError,
            id,
        )
        assert.equal(captured.length, 1, id)
        const request = captured.pop()
        assert.ok(request, id)
        const [path, query = ''] = (request.url ?? '').split('?')
        assert.equal(request.method, endpoint.method, id)
        assert.equal(path, '/api/v3' + endpoint.sample_path, id)
        const headers = request.headers
        const multipart = endpoint.content_type === 'multipart/form-data'
        assert.equal(headers.authorization, endpoint.signed ? 'Bearer ' + token : undefined, id)
        assert.equal(headers['idempotency-key'], endpoint.requires_key ? operationKey : undefined, id)
        assert.equal(headers['content-type']?.split(';')[0], endpoint.content_type ?? undefined, id)
        if (multipart) assert.ok(request.body.includes(Buffer.from(uploadBytes)), id)
        if (endpoint.body_required) assert.ok(request.body.length > 0, id)
        if (endpoint.content_type === null) assert.equal(request.body.length, 0, id)
        if (endpoint.signed) {
            assert.equal(
                headers['x-api-signature'],
                expectedSignature(
                    endpoint.method,
                    path,
                    query,
                    multipart ? uploadBytes : request.body,
                    headers,
                ),
                id,
            )
        } else {
            assert.equal(headers['x-api-signature'], undefined, id)
        }
    }
})
