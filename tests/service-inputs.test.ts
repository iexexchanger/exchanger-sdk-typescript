import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, Exchanger, InputError, Upload, serializeOrder, serializePayout } from '../src/index.js'
import { listen, meta, token, secret } from './support/http.js'

const key = 'operation-test-01'
const order = { route_id: 7, amount: '10.00' }
const payout = { currency_id: 4, wallet: 'synthetic-wallet', amount: '12.340' }
const card = { card_number: 'masked', file_intent: 'file-1', order: 15 }

/**
 * A real API error marks dispatch. Tests expecting a local validation failure
 * also assert that the loopback listener received no bytes.
 */
async function fixture(t: TestContext) {
    const requests: Array<{
        url?: string | undefined
        body: string
        key?: string | string[] | undefined
        nonce?: string | string[] | undefined
    }> = []
    const origin = await listen(t, (request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
            requests.push({
                url: request.url,
                body: Buffer.concat(chunks).toString('utf8'),
                key: request.headers['idempotency-key'],
                nonce: request.headers['x-api-nonce'],
            })
            response.writeHead(422, { 'Content-Type': 'application/json' })
            response.end(
                JSON.stringify({
                    state: 1,
                    code: 422,
                    message: 'Fixture',
                    error: { code: 'validation_failed' },
                    meta,
                }),
            )
        })
    })
    return {
        client: new Exchanger({ origin, allowInsecureLoopback: true, credentials: { token, secret } }),
        requests,
    }
}

/**
 * A thrown error from this getter would distinguish unsafe access from InputError.
 */
function getter<T extends object>(input: T, field: keyof T): T {
    Object.defineProperty(input, field, {
        get() {
            throw new Error('Caller getter executed.')
        },
        enumerable: true,
    })
    return input
}

test('request bodies, filters and options reject accessors before reading values', async (t) => {
    const { client, requests } = await fixture(t)
    const calls = [
        () => client.verification.requirements(getter({ order: 'id' }, 'order')),
        () => client.verification.submitCard(getter({ ...card }, 'order')),
        () => client.verification.submit('id', getter({ card }, 'card')),
        () => client.account.review(getter({ name: 'Ada', text: 'Good', tracking_id: 'id' }, 'name')),
        () => client.orders.confirm('id', getter({ type: 'paid' as const }, 'type')),
        () => client.payments.receipts('id', getter({ after_id: 1 }, 'after_id')),
        () => client.payouts.preview(getter({ ...payout }, 'wallet')),
        () =>
            client.subscriptions.subscribe(
                getter({ name: 'Test', url: 'https://receiver.example', events: ['api.test'] }, 'url'),
            ),
        () => client.subscriptions.update('id', getter({ name: 'Test' }, 'name')),
        () => client.history.list({}, getter({ locale: 'en' }, 'locale')),
        () => client.exchange.quote(order, getter({ locale: 'en' }, 'locale')),
        () => client.payouts.preview(payout, getter({ locale: 'en' }, 'locale')),
        () => client.subscriptions.list(getter({ locale: 'en' }, 'locale')),
    ]
    for (const invoke of calls) await assert.rejects(invoke(), InputError)
    assert.equal(requests.length, 0)
})

test('nested proxies, custom coercion and serializers never run during normalization', async (t) => {
    const { client, requests } = await fixture(t)
    let calls = 0
    const proxy = new Proxy(card, {
        ownKeys() {
            calls++
            throw new Error('unexpected proxy')
        },
    })
    const hook = {
        toJSON() {
            calls++
            return 'invalid'
        },
        toString() {
            calls++
            return 'invalid'
        },
    }
    const query = { order: 15 }
    Object.defineProperty(query, 'order', { value: hook })
    const review = { name: 'Ada', text: 'Good', order_id: 15 }
    Object.defineProperty(review, 'order_id', { value: hook })
    await assert.rejects(client.verification.requirements(proxy), InputError)
    await assert.rejects(client.verification.submit('id', { card: proxy }), InputError)
    await assert.rejects(client.verification.requirements(query), InputError)
    await assert.rejects(client.account.review(review), InputError)
    await assert.rejects(client.verification.submitCard({ ...card, ...hook }), InputError)
    assert.equal(calls, 0)
    assert.equal(requests.length, 0)
})

test('numeric verification references become exact wire strings and filters stay canonical', async (t) => {
    const { client, requests } = await fixture(t)
    await assert.rejects(client.verification.requirements({ route_id: 7, order: 15 }), ApiError)
    await assert.rejects(client.verification.submitCard({ ...card, order_id: 16 }), ApiError)
    await assert.rejects(client.verification.submit('id', { card }), ApiError)
    assert.equal(requests[0]?.url, '/api/v3/private/verifications/requirements?order=15&route_id=7')
    assert.equal(
        requests[1]?.body,
        '{"card_number":"masked","file_intent":"file-1","order":"15","order_id":"16"}',
    )
    assert.equal(requests[2]?.body, '{"card":{"card_number":"masked","file_intent":"file-1","order":"15"}}')
})

test('unsupported or ambiguous structured selectors and decimal amounts never reach HTTP', async (t) => {
    const { client, requests } = await fixture(t)
    for (const amount of ['0', '-0.5', '1e2', '1.', '100 ', '0.0000']) {
        const input = { ...order, amount }
        await assert.rejects(client.exchange.quote(input), InputError)
        await assert.rejects(client.exchange.preflight(input), InputError)
        await assert.rejects(client.exchange.submit(input, key), InputError)
        await assert.rejects(client.payouts.request({ ...payout, amount }, key), InputError)
    }
    const missing = { from: 'USD', to: 'XTS' }
    Reflect.deleteProperty(missing, 'to')
    for (const selector of [
        missing,
        { route_id: 0 },
        { direction_id: Number.MAX_SAFE_INTEGER + 1 },
        { from_currency_id: 7, to: ' ' },
        { from_currency_id: -4, to: 'XTS' },
        { route_id: 7, direction_id: 8 },
    ]) {
        const input = { ...selector, amount: '10' }
        await assert.rejects(client.catalog.resolve(selector), InputError)
        await assert.rejects(client.exchange.quote(input), InputError)
        await assert.rejects(client.exchange.simulate(input), InputError)
        await assert.rejects(client.exchange.preflight(input), InputError)
        await assert.rejects(client.exchange.submit(input, key), InputError)
    }
    const lookup = { route_id: 7, from_code: 'USD', outcome_payment_system: 8 }
    await assert.rejects(client.catalog.resolve(lookup), InputError)
    assert.equal(requests.length, 0)
    const input = { from_code: '007', outcome_payment_system: 8, amount: '10.00' }
    await assert.rejects(client.exchange.quote(input), ApiError)
    assert.equal(requests[0]?.body, JSON.stringify(input))
})

test('resource bindings ignore unrelated JavaScript control keys and preserve the explicit write key', async (t) => {
    const { client, requests } = await fixture(t)
    const options = { locale: 'en', query: { page: 99 }, body: { invalid: true }, key: 'incorrect-key' }
    await assert.rejects(client.history.list({ page: 1 }, options), ApiError)
    await assert.rejects(client.exchange.submit(order, key, options), ApiError)
    assert.equal(requests[0]?.url, '/api/v3/private/orders?page=1')
    assert.equal(requests[0]?.key, undefined)
    assert.equal(requests[1]?.key, key)
    assert.equal(requests[1]?.body, JSON.stringify(order))
})

test('durable operations require caller-supplied keys of 8 through 191 ASCII characters', async (t) => {
    const { client, requests } = await fixture(t)
    const file = new Upload('receipt.pdf', Uint8Array.of(1), 'application/pdf')
    for (const invalid of [
        'short',
        'A'.repeat(192),
        ' '.repeat(256) + 'valid-key',
        ' valid-key',
        'valid-key ',
        'valid-key\n',
        'valid-keyé',
    ]) {
        await assert.rejects(client.exchange.submit(order, invalid), InputError)
        await assert.rejects(client.payments.attachReceipt('id', file, invalid), InputError)
        await assert.rejects(client.payouts.request(payout, invalid), InputError)
    }
    assert.equal(requests.length, 0)
    for (const valid of ['A_b.1:-2', 'A'.repeat(191)]) {
        await assert.rejects(client.exchange.submit(order, valid), ApiError)
        assert.equal(requests.at(-1)?.key, valid)
    }
})

test('structured requests reject ignored fields and obsolete aliases before encoding', async (t) => {
    const { client, requests } = await fixture(t)
    for (const extra of [
        { checkbox_fees: {} },
        { email: 'test@example.test' },
        { income_amount: '10' },
        { from_requisite: 'x' },
        { to_requisite: 'y' },
        { receive_amount: '1' },
        { selector_fees: [] },
        { selected_fee_type: 'tier' },
    ]) {
        const input = { ...order, ...extra }
        await assert.rejects(client.exchange.submit(input, key), InputError)
    }
    const identity = { fields: {}, full_name: 'ignored' }
    await assert.rejects(client.verification.submitIdentity(identity), InputError)
    const confirmation = { type: 'paid' as const, income_code: 'ignored' }
    await assert.rejects(client.orders.confirm('id', confirmation), InputError)
    assert.equal(requests.length, 0)
})

test('serialized requests preserve original spacing, snapshot extensions and keys while signatures renew', async (t) => {
    const { client, requests } = await fixture(t)
    const snapshot = {
        version: 'route-snapshot-v1',
        route_id: 7,
        hash: 'a'.repeat(64),
        expiry_signature: 'b'.repeat(64),
        generated_at: '2026-12-01T00:00:00Z',
        expires_at: '2026-12-01T00:10:00Z',
        extension: { token: '007' },
    }
    const serialized = serializeOrder({ ...order, snapshot })
    assert.equal(serialized, JSON.stringify({ ...order, snapshot }))
    assert.throws(() => serializeOrder({ ...order, snapshot: { ...snapshot, route_id: 9 } }), InputError)
    const savedPayout = serializePayout(payout)
    for (const original of [serialized, '{ "route_id": 7, "amount": "10.00" }', savedPayout]) {
        const submit = () =>
            original === savedPayout
                ? client.payouts.request(original, key)
                : client.exchange.submit(original, key)
        await assert.rejects(submit(), ApiError)
        await assert.rejects(submit(), ApiError)
        assert.equal(requests.at(-1)?.body, original)
        assert.equal(requests.at(-2)?.body, original)
        assert.equal(requests.at(-1)?.key, key)
        assert.notEqual(requests.at(-1)?.nonce, requests.at(-2)?.nonce)
    }
})

test('invalid list positions and conflicting selectors fail before dispatch', async (t) => {
    const { client, requests } = await fixture(t)
    for (const query of [
        { page: 0 },
        { page: 1.5 },
        { per_page: 101 },
        { per_page: 0 },
        { cursor: '' },
        { cursor: 'next', page: 1 },
        { cursor: 'next', sort: 'name' },
        { cursor: 'next', pagination: 'page' as const },
    ]) {
        await assert.rejects(client.history.list(query), InputError)
    }
    assert.equal(requests.length, 0)
    await assert.rejects(client.history.list({ per_page: 100 }), ApiError)
})

test('saved payout requests reject ambiguous amounts before they can request the full balance', async (t) => {
    const { client, requests } = await fixture(t)
    const destination = { wallet: payout.wallet, currency_id: payout.currency_id }
    for (const fields of [
        { amout: '1' },
        { Amount: '1' },
        { amount: 1 },
        { amount: '' },
        { amount: '0' },
        { amount: '1e2' },
        { amount: '0.0000000000000000001' },
        { wallet: '🦊' },
        { wallet: 'x'.repeat(192) },
        { currency_id: 0 },
        { currency_id: '9' },
    ]) {
        await assert.rejects(
            client.payouts.request(JSON.stringify({ ...destination, ...fields }), key),
            InputError,
        )
    }
    for (const wallet of ['a', '🦊', 'x'.repeat(192)]) {
        assert.throws(() => serializePayout({ ...payout, wallet }), InputError)
    }
    assert.equal(requests.length, 0)
    const saved = ' { "wallet": "wallet-id", "currency_id": 4 }\n'
    await assert.rejects(client.payouts.request(saved, key), ApiError)
    assert.equal(requests[0]?.body, saved)
    const explicitFullBalance = JSON.stringify({ ...destination, amount: null })
    await assert.rejects(client.payouts.request(explicitFullBalance, key), ApiError)
    assert.equal(requests[1]?.body, explicitFullBalance)
    const unicode = { ...payout, wallet: '🦊'.repeat(191) }
    assert.equal(serializePayout(unicode), JSON.stringify(unicode))
})

test('saved order requests check known monetary and route fields without rewriting extensions', async (t) => {
    const { client, requests } = await fixture(t)
    for (const fields of [
        { amount: 10 },
        { amount: '0.0' },
        { amount: '1e-3' },
        { amount: null },
        { outcome_amount: 10 },
        { outcome_amount: '-1' },
        { direction_id: 1 },
        { route_id: 0 },
        { route_id: '1' },
        { snapshot: { route_id: 8 } },
        { selected_fees: [null] },
        { checkbox_agreements: { saved: 'false' } },
    ]) {
        await assert.rejects(
            client.exchange.submit(JSON.stringify({ ...order, ...fields }), key),
            InputError,
        )
    }
    await assert.rejects(client.exchange.submit('{"route_id":7}', key), InputError)
    await assert.rejects(client.exchange.submit('{"amount":"10"}', key), InputError)
    assert.equal(requests.length, 0)
    const saved = ' { "route_id": 7, "amount": "10.00", "extension": {"optional":"007"} }\n'
    await assert.rejects(client.exchange.submit(saved, key), ApiError)
    assert.equal(requests[0]?.body, saved)
})

test('order history refuses filters that silently disappear or combine incompatible status selectors', async (t) => {
    const { client, requests } = await fixture(t)
    for (const filter of [
        { status: [] },
        { status: ['paid', ''] },
        { status: [null] },
        { status: ['paid', 'completed'], status_id: 1 },
        { status: 'paid,completed' },
        { status_id: 0 },
        { public_id: '   ' },
        { public_id: null },
        { public_id: {} },
    ]) {
        await assert.rejects(
            async () => Reflect.apply(client.history.list, client.history, [{ filter }]),
            InputError,
        )
    }
    assert.equal(requests.length, 0)
})

test('verification requirements need an order, a route or both payment systems', async (t) => {
    const { client, requests } = await fixture(t)
    const { verification } = client
    for (const query of [
        {},
        { income_payment_system: 1 },
        { outcome_payment_system: 2 },
        { order: '0' },
        { order: ' ' },
        { order: 'x'.repeat(129) },
    ]) {
        await assert.rejects(
            async () => Reflect.apply(verification.requirements, verification, [query]),
            InputError,
        )
    }
    assert.equal(requests.length, 0)
    await assert.rejects(
        verification.requirements({ income_payment_system: 1, outcome_payment_system: 2 }),
        ApiError,
    )
    assert.equal(
        requests[0]?.url,
        '/api/v3/private/verifications/requirements?income_payment_system=1&outcome_payment_system=2',
    )
})

test('sparse typed lists cannot turn into invalid null entries on the wire', async (t) => {
    const { client, requests } = await fixture(t)
    const selected_fees = [{ id: 4 }]
    selected_fees.length = 2
    const events = ['api.test']
    events.length = 2
    await assert.rejects(client.exchange.quote({ ...order, selected_fees }), InputError)
    await assert.rejects(
        client.subscriptions.subscribe({ name: 'Test', url: 'https://receiver.example', events }),
        InputError,
    )
    assert.equal(requests.length, 0)
})

test('a split transfer preserves the nested destination and its exact decimal amount', () => {
    const draft = {
        ...order,
        extra_out: {
            enabled: true,
            fields: [{ label: 'destination', amount: '9.500000000000000001' }],
            total: '9.500000000000000001',
        },
    }
    assert.equal(serializeOrder(draft), JSON.stringify(draft))
})

test('split allocation rows validate exact amounts for both drafts and persisted requests', async (t) => {
    const { client, requests } = await fixture(t)
    const row = { label: 'destination', amount: '1.00' }
    for (const extra_out of [
        { fields: [{ ...row, amount: 1.23 }] },
        { fields: [{ ...row, amount: '0' }] },
        { fields: [{ ...row, label: '   ' }] },
        { fields: [row], total: 1.23 },
        { fields: [row], total: '1e2' },
        { enabled: true, fields: [] },
        { fields: Array.from({ length: 201 }, () => row) },
    ]) {
        const invalid = { ...order, extra_out }
        assert.throws(() => Reflect.apply(serializeOrder, undefined, [invalid]), InputError)
        await assert.rejects(client.exchange.submit(JSON.stringify(invalid), key), InputError)
    }
    assert.equal(requests.length, 0)
})

test('normalization never executes symbol accessors during spreads or list validation', async (t) => {
    const { client, requests } = await fixture(t)
    let calls = 0
    const accessor = {
        enumerable: true,
        get: () => {
            calls++
            throw new Error('Caller code ran during normalization.')
        },
    }
    const selector = Object.defineProperty({ route_id: 7 }, Symbol('metadata'), accessor)
    const intents = Object.defineProperty(['evidence'], Symbol.iterator, accessor)
    const controls = Object.defineProperty({ maxPages: 1 }, Symbol('metadata'), accessor)
    await assert.rejects(client.catalog.resolve(selector), InputError)
    await assert.rejects(
        client.verification.submitCard({ ...card, additional_file_intents: intents }),
        InputError,
    )
    await assert.rejects(client.history.pages({}, controls).next(), InputError)
    assert.equal(calls, 0)
    assert.equal(requests.length, 0)
})
