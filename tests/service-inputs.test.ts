import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { ApiError, Exchanger, InputError, Upload, serializeOrder, serializePayout } from '../src/index.js'
import { listen, meta, token, secret } from './support/http.js'

const key = 'operation-test-01'
const order = { route_id: 7, amount: '10.00' }
const payout = { currency_id: 4, wallet: 'synthetic-wallet', amount: '12.340' }
const fileIntent = '70df4c90-2e0c-4f51-bf22-675fb00c6210'
const webhookId = '6db79c16-dffc-453f-88db-5ab341ac0110'
const card = { card_number: 'masked', file_intent: fileIntent, order: 15 }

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
                    error: { code: 'validation_failed', details: null },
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
        () => client.subscriptions.update(webhookId, getter({ name: 'Test' }, 'name')),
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
    await assert.rejects(client.verification.requirements({ order: 15 }), ApiError)
    await assert.rejects(client.verification.submitCard(card), ApiError)
    await assert.rejects(client.verification.submit('id', { card }), ApiError)
    assert.equal(requests[0]?.url, '/api/v3/private/verifications/requirements?order=15')
    assert.equal(requests[1]?.body, JSON.stringify({ ...card, order: '15' }))
    assert.equal(requests[2]?.body, JSON.stringify({ card: { ...card, order: '15' } }))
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
        { route_id: Number.MAX_SAFE_INTEGER + 1 },
        { from_currency_id: 7, to: ' ' },
        { from_currency_id: -4, to: 'XTS' },
        { route_id: 7, direction_id: 8 },
    ]) {
        const input = { ...selector, amount: '10' }
        await assert.rejects(client.catalog.resolve(selector), InputError)
        await assert.rejects(client.catalog.capabilities(selector), InputError)
        await assert.rejects(client.exchange.quote(input), InputError)
        await assert.rejects(client.exchange.simulate(input), InputError)
        await assert.rejects(client.exchange.preflight(input), InputError)
        await assert.rejects(client.exchange.submit(input, key), InputError)
    }
    const lookup = { route_id: 7, from_code: 'USD', outcome_payment_system: 8 }
    await assert.rejects(client.catalog.resolve(lookup), InputError)
    await assert.rejects(client.catalog.capabilities(lookup), InputError)
    assert.equal(requests.length, 0)
    const input = { from: '007', to_currency_id: 8, amount: '10.00' }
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

test('structured and saved requests reject unknown fields and obsolete aliases before dispatch', async (t) => {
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
        { extension: { optional: '007' } },
    ]) {
        const input = { ...order, ...extra }
        await assert.rejects(client.exchange.submit(input, key), InputError)
        await assert.rejects(client.exchange.submit(JSON.stringify(input), key), InputError)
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

test('nullable pricing and order fields retain their exact saved representation', async (t) => {
    const { client, requests } = await fixture(t)
    const quote = {
        ...order,
        type_rate: null,
        city_id: null,
        card_verification_required: null,
        promo_code: null,
    }
    const draft = {
        ...quote,
        country: null,
        handover: null,
        outcome_amount: null,
        income_account: null,
        outcome_account: null,
        fields_in: null,
        fields_out: null,
        direction_fields: null,
        user_fields: null,
        extra_out: null,
        device_type: null,
        snapshot: null,
    }
    const saved = ' ' + JSON.stringify(draft) + '\n'
    await assert.rejects(client.exchange.submit(saved, key), ApiError)
    assert.equal(requests.at(-1)?.body, saved)
    await assert.rejects(client.exchange.quote(quote), ApiError)
    assert.equal(requests.at(-1)?.body, JSON.stringify(quote))
    assert.equal(serializeOrder(draft), JSON.stringify(draft))
})

test('catalog and pricing enforce code point limits before signing a draft or replay', async (t) => {
    const { client, requests } = await fixture(t)
    const code = '🪙'.repeat(64)
    for (const pair of [
        { from: code + 'A', to: 'EUR' },
        { from: 'USD', to: code + 'A' },
    ]) {
        await assert.rejects(client.catalog.resolve(pair), InputError)
        await assert.rejects(client.catalog.capabilities(pair), InputError)
        await assert.rejects(client.exchange.quote({ ...pair, amount: '1' }), InputError)
        await assert.rejects(
            client.exchange.submit(JSON.stringify({ ...pair, amount: '1' }), key),
            InputError,
        )
    }
    for (const extra of [
        { promo_code: code + 'A' },
        { income_account: 'A'.repeat(256) },
        { outcome_account: 'A'.repeat(256) },
        { device_type: 'A'.repeat(33) },
    ]) {
        const input = { ...order, ...extra }
        assert.throws(() => serializeOrder(input), InputError)
        await assert.rejects(client.exchange.submit(JSON.stringify(input), key), InputError)
    }
    assert.equal(requests.length, 0)
    const exact = {
        from: code,
        to: 'EUR',
        amount: '1',
        promo_code: code,
        income_account: '🪙'.repeat(255),
        outcome_account: 'A'.repeat(255),
        device_type: '🪙'.repeat(32),
    }
    assert.equal(serializeOrder(exact), JSON.stringify(exact))
})

test('pricing accepts 128 selected fees and rejects larger drafts and saved orders before dispatch', async (t) => {
    const { client, requests } = await fixture(t)
    const { exchange } = client
    const selected_fees = Array.from({ length: 128 }, (_, index) => ({ id: index + 1 }))
    const oversized = { ...order, selected_fees: [...selected_fees, { id: 129 }] }
    assert.throws(() => serializeOrder(oversized), InputError)
    await assert.rejects(exchange.quote(oversized), InputError)
    await assert.rejects(exchange.simulate(oversized), InputError)
    await assert.rejects(exchange.preflight(oversized), InputError)
    await assert.rejects(exchange.submit(oversized, key), InputError)
    await assert.rejects(exchange.submit(JSON.stringify(oversized), key), InputError)
    assert.equal(requests.length, 0)
    const exact = { ...order, selected_fees }
    const saved = ' ' + JSON.stringify(exact) + '\n'
    assert.equal(serializeOrder(exact), JSON.stringify(exact))
    await assert.rejects(exchange.quote(exact), ApiError)
    await assert.rejects(exchange.submit(exact, key), ApiError)
    await assert.rejects(exchange.submit(saved, key), ApiError)
    assert.deepEqual(
        requests.map(({ body }) => body),
        [JSON.stringify(exact), JSON.stringify(exact), saved],
    )
})

test('numeric and malformed rate selections never reach pricing, order serialization or replay', async (t) => {
    const { client, requests } = await fixture(t)
    const { exchange } = client
    for (const type_rate of [0, 1, '0', '1', 'Fixed', 'floating ']) {
        const input = { ...order, type_rate }
        assert.throws(() => Reflect.apply(serializeOrder, undefined, [input]), InputError)
        await assert.rejects(Reflect.apply(exchange.quote, exchange, [input]), InputError)
        await assert.rejects(Reflect.apply(exchange.preflight, exchange, [input]), InputError)
        await assert.rejects(Reflect.apply(exchange.simulate, exchange, [input]), InputError)
        await assert.rejects(Reflect.apply(exchange.submit, exchange, [input, key]), InputError)
        await assert.rejects(exchange.submit(JSON.stringify(input), key), InputError)
    }
    assert.equal(requests.length, 0)
})

test('a named rate choice stays the same through pricing, preflight and serialization', async (t) => {
    const { client, requests } = await fixture(t)
    for (const type_rate of ['fixed', 'floating'] as const) {
        const input = { ...order, type_rate }
        const body = JSON.stringify(input)
        assert.equal(serializeOrder(input), body)
        await assert.rejects(client.exchange.quote(input), ApiError)
        assert.equal(requests.at(-1)?.body, body)
        await assert.rejects(client.exchange.preflight(input), ApiError)
        assert.equal(requests.at(-1)?.body, body)
    }
})

test('saved order requests preserve named rate modes and open form fields byte for byte', async (t) => {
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
    for (const saved of [
        ' { "route_id": 7, "amount": "10.00", "fields_in": {"email":"007"}, "type_rate":"fixed" }\n',
        '{"from_currency_id":7,"to":"USD","amount":"10.00","type_rate":"floating"}',
        '{"from":"007","to_currency_id":8,"amount":"10.00","type_rate":"fixed"}',
    ]) {
        await assert.rejects(client.exchange.submit(saved, key), ApiError)
        assert.equal(requests.at(-1)?.body, saved)
    }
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
        { order: 15, route_id: 7 },
        { order: 15, income_payment_system: 1 },
        { order: 15, income_payment_system: 1, outcome_payment_system: 2 },
        { route_id: 7, outcome_payment_system: 2 },
        { route_id: 7, income_payment_system: 1, outcome_payment_system: 2 },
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
    await assert.rejects(client.catalog.capabilities(selector), InputError)
    await assert.rejects(
        client.verification.submitCard({ ...card, additional_file_intents: intents }),
        InputError,
    )
    await assert.rejects(client.history.pages({}, controls).next(), InputError)
    assert.equal(calls, 0)
    assert.equal(requests.length, 0)
})

test('upload slots require UUIDs while identity checks use opaque public references', async (t) => {
    const { client, requests } = await fixture(t)
    const photo = new Upload('photo.jpg', Uint8Array.of(1), 'image/jpeg')
    for (const id of ['007', 7, ' 007 ', '']) {
        await assert.rejects(
            async () => Reflect.apply(client.verification.identity, client.verification, [id]),
            InputError,
        )
        await assert.rejects(
            async () => Reflect.apply(client.verification.identityActions, client.verification, [id]),
            InputError,
        )
    }
    for (const id of ['007', 7, 'synthetic-file', fileIntent + ' ']) {
        await assert.rejects(async () => Reflect.apply(client.files.status, client.files, [id]), InputError)
        await assert.rejects(
            async () => Reflect.apply(client.files.commit, client.files, [id, photo]),
            InputError,
        )
    }
    assert.equal(requests.length, 0)
    await assert.rejects(client.verification.identity('A1b2'.repeat(10)), ApiError)
    await assert.rejects(client.verification.identityActions('opaque-public-id'), ApiError)
    await assert.rejects(client.verification.card('12345'), ApiError)
    await assert.rejects(client.verification.cardActions(12345), ApiError)
})

test('all verification paths require UUIDs for primary, additional and grouped file references', async (t) => {
    const { client, requests } = await fixture(t)
    const { verification } = client
    for (const value of ['101', 'synthetic', fileIntent.slice(1), fileIntent + ' ']) {
        const identity = { fields: {}, file_intents_by_field: { document: [value] } }
        await assert.rejects(verification.submitIdentity(identity), InputError)
        await assert.rejects(verification.submit('order', { identity }), InputError)
        for (const invalid of [
            { ...card, file_intent: value },
            { ...card, additional_file_intents: [value] },
        ]) {
            await assert.rejects(verification.submitCard(invalid), InputError)
            await assert.rejects(verification.submit('order', { card: invalid }), InputError)
        }
    }
    assert.equal(requests.length, 0)
    const identity = {
        fields: { full_name: 'Synthetic' },
        file_intents_by_field: { document: [fileIntent] },
    }
    await assert.rejects(verification.submitIdentity(identity), ApiError)
    assert.equal(requests[0]?.body, JSON.stringify(identity))
    const evidence = { ...card, additional_file_intents: ['a7b3bee9-8a12-4c04-a41a-d021e71acdd9'] }
    await assert.rejects(verification.submitCard(evidence), ApiError)
})

test('identity evidence can consist of documents alone, but empty sections never reach HTTP', async (t) => {
    const { client, requests } = await fixture(t)
    const { verification } = client
    for (const identity of [{ fields: {} }, { fields: {}, file_intents_by_field: {} }]) {
        await assert.rejects(verification.submitIdentity(identity), InputError)
        await assert.rejects(verification.submit('order', { identity }), InputError)
    }
    assert.equal(requests.length, 0)
    const identity = { file_intents_by_field: { document: [fileIntent] } }
    await assert.rejects(verification.submitIdentity(identity), ApiError)
    await assert.rejects(verification.submit('order', { identity }), ApiError)
    assert.equal(requests[0]?.body, JSON.stringify(identity))
    assert.equal(requests[1]?.body, JSON.stringify({ identity }))
})

test('verification submissions and upload allocations reject undeclared fields at every fixed level', async (t) => {
    const { client, requests } = await fixture(t)
    const identity = { fields: { full_name: 'Synthetic' } }
    const invalid = { ...identity, file_intents: [fileIntent] }
    const wrongCard = { ...card, files: [fileIntent] }
    const combined = { identity, card, full_name: 'ignored' }
    const query = { order: 'id', direction_id: 7 }
    const slot = { purpose: 'identity_verification' as const, filename: 'ignored' }
    await assert.rejects(client.verification.submit('order', combined), InputError)
    await assert.rejects(client.verification.submit('order', { identity: invalid }), InputError)
    await assert.rejects(client.verification.submit('order', { card: wrongCard }), InputError)
    await assert.rejects(client.verification.submitIdentity(invalid), InputError)
    await assert.rejects(client.verification.submitCard(wrongCard), InputError)
    await assert.rejects(client.verification.requirements(query), InputError)
    await assert.rejects(client.files.begin(slot), InputError)
    assert.equal(requests.length, 0)
})

test('closed request objects reject unknown keys while event payloads retain custom data', async (t) => {
    const { client, requests } = await fixture(t)
    const review = { name: 'Test', text: 'Review', tracking_id: 'id', email: 'ignored' }
    const position = { limit: 1, page: 2 }
    const destination = { name: 'Test', url: 'https://example.test/hook', events: ['api.test'] }
    const extra = { ...destination, signature_version: 'v1' }
    const event = { event_type: 'api.test', sample: 'ignored' }
    await assert.rejects(client.account.review(review), InputError)
    await assert.rejects(client.payments.receipts('id', position), InputError)
    await assert.rejects(client.subscriptions.subscribe(extra), InputError)
    await assert.rejects(client.subscriptions.update(webhookId, extra), InputError)
    await assert.rejects(client.subscriptions.test(event), InputError)
    assert.equal(requests.length, 0)
    const sample = { payload: { custom: { sample: '007' } } }
    await assert.rejects(client.subscriptions.test(sample), ApiError)
    assert.equal(requests[0]?.body, JSON.stringify(sample))
})

test('webhook creation and updates require an HTTPS destination', async (t) => {
    const { client, requests } = await fixture(t)
    const input = { name: 'Test', url: 'http://example.test/hook', events: ['api.test'] }
    await assert.rejects(client.subscriptions.subscribe(input), InputError)
    await assert.rejects(client.subscriptions.update(webhookId, { url: input.url }), InputError)
    assert.equal(requests.length, 0)
})

test('list methods reject unsupported controls and filters from another resource', async (t) => {
    const { client, requests } = await fixture(t)
    const query = { per_page: 1, offset: 1 }
    const wrong = { filter: { id: 3, recipient: 'ignored' } }
    const event = { filter: { status: 'failed' as const, owner: 'ignored' } }
    const review = { filter: { rating: 5, client_id: 7 } }
    await assert.rejects(client.history.list(query), InputError)
    await assert.rejects(client.history.list(wrong), InputError)
    await assert.rejects(client.catalog.paymentSystems(wrong), InputError)
    await assert.rejects(client.catalog.routes(wrong), InputError)
    await assert.rejects(client.partners.referrals(wrong), InputError)
    await assert.rejects(client.partners.exchanges(wrong), InputError)
    await assert.rejects(client.payouts.list(wrong), InputError)
    await assert.rejects(client.account.reviews(review), InputError)
    await assert.rejects(client.notifications.events(event), InputError)
    await assert.rejects(client.notifications.deliveries(event), InputError)
    assert.equal(requests.length, 0)
})

test('catalog lookups, pricing and saved orders reject route aliases', async (t) => {
    const { client, requests } = await fixture(t)
    for (const method of ['resolve', 'capabilities'] as const) {
        await assert.rejects(Reflect.apply(client.catalog[method], client.catalog, [7]), InputError)
    }
    for (const selector of [
        { route_id: 7, from: 'USD', to: 'EUR' },
        { direction_id: 7 },
        { from_code: 'USD', to_code: 'EUR' },
        { income_payment_system: 12, outcome_payment_system: 13 },
        { from: 'USD', outcome_payment_system: 13 },
        { income_payment_system: 12, to_currency_id: 13 },
    ]) {
        const input = { ...selector, amount: '1' }
        await assert.rejects(client.exchange.submit(JSON.stringify(input), key), InputError)
        for (const method of ['resolve', 'capabilities'] as const) {
            await assert.rejects(
                async () => Reflect.apply(client.catalog[method], client.catalog, [selector]),
                InputError,
            )
        }
        for (const method of ['quote', 'preflight', 'simulate'] as const) {
            await assert.rejects(
                async () => Reflect.apply(client.exchange[method], client.exchange, [input]),
                InputError,
            )
        }
        await assert.rejects(
            async () => Reflect.apply(client.exchange.submit, client.exchange, [input, key]),
            InputError,
        )
    }
    assert.equal(requests.length, 0)
})

test('pricing rejects unexpected fee and transfer keys without filtering dynamic fields', async (t) => {
    const { client, requests } = await fixture(t)
    for (const extra of [
        { selected_fees: [{ id: 1, selected_fee_type: 'extra' }] },
        { extra_out: { enabled: false as const, targets: [] } },
        { extra_out: { fields: [{ label: 'one', amount: '1', wallet: 'extra' }] } },
    ]) {
        const input = { ...order, ...extra }
        await assert.rejects(client.exchange.submit(input, key), InputError)
        await assert.rejects(client.exchange.submit(JSON.stringify(input), key), InputError)
    }
    assert.equal(requests.length, 0)
})

test('standalone and order card checks preserve nullable references and bound their text fields', async (t) => {
    const { client, requests } = await fixture(t)
    const { verification } = client
    for (const tooLong of [
        { order: 'A'.repeat(129) },
        { name: 'A'.repeat(256) },
        { card_number: 'A'.repeat(256) },
    ]) {
        const input = { ...card, ...tooLong }
        await assert.rejects(verification.submitCard(input), InputError)
        await assert.rejects(verification.submit('order', { card: input }), InputError)
    }
    assert.equal(requests.length, 0)
    for (const input of [
        { ...card, order: null, currency_id: 10, name: null },
        { ...card, order: 'reference', currency_id: null },
        { ...card, order: 'A'.repeat(128), name: '🪙'.repeat(255), card_number: 'X'.repeat(255) },
    ]) {
        await assert.rejects(verification.submitCard(input), ApiError)
        assert.equal(requests.at(-1)?.body, JSON.stringify(input))
        await assert.rejects(verification.submit('order', { card: input }), ApiError)
        assert.equal(requests.at(-1)?.body, JSON.stringify({ card: input }))
    }
})

test('card submission uses only order and checks all photo UUIDs together regardless of case', async (t) => {
    const { client, requests } = await fixture(t)
    const photos = Array.from({ length: 6 }, (_, index) => fileIntent.slice(0, -1) + (index + 1))
    const second = 'b098e693-c442-417f-b550-1be1b9378872'
    for (const extra of [
        { order_id: 15 },
        { additional_file_intents: [fileIntent.toUpperCase()] },
        { additional_file_intents: [second, second.toUpperCase()] },
        { additional_file_intents: photos },
    ]) {
        const input = { ...card, ...extra }
        await assert.rejects(client.verification.submitCard(input), InputError)
        await assert.rejects(client.verification.submit('order', { card: input }), InputError)
    }
    assert.equal(requests.length, 0)
    await assert.rejects(
        client.verification.submitCard({ ...card, additional_file_intents: photos.slice(0, 5) }),
        ApiError,
    )
})

test('each identity field accepts at most ten distinct upload UUIDs', async (t) => {
    const { client, requests } = await fixture(t)
    const documents = Array.from({ length: 11 }, (_, index) => fileIntent.slice(0, -1) + index.toString(16))
    for (const group of [documents, [fileIntent, fileIntent.toUpperCase()]]) {
        const identity = { fields: {}, file_intents_by_field: { document: group } }
        await assert.rejects(client.verification.submitIdentity(identity), InputError)
        await assert.rejects(client.verification.submit('order', { identity }), InputError)
    }
    assert.equal(requests.length, 0)
    await assert.rejects(
        client.verification.submitIdentity({
            fields: {},
            file_intents_by_field: { document: documents.slice(0, 10) },
        }),
        ApiError,
    )
})

test('identity submissions use at most thirty document fields without reusing an upload', async (t) => {
    const { client, requests } = await fixture(t)
    const fields = Array.from(
        { length: 31 },
        (_, index) =>
            ['proof_' + index, [fileIntent.slice(0, -2) + index.toString(16).padStart(2, '0')]] as const,
    )
    for (const groups of [
        Object.fromEntries(fields),
        { front: [fileIntent], back: [fileIntent.toUpperCase()] },
    ]) {
        const identity = { fields: {}, file_intents_by_field: groups }
        await assert.rejects(client.verification.submitIdentity(identity), InputError)
        await assert.rejects(client.verification.submit('order', { identity }), InputError)
    }
    assert.equal(requests.length, 0)
    const accepted = { fields: {}, file_intents_by_field: Object.fromEntries(fields.slice(0, 30)) }
    await assert.rejects(client.verification.submitIdentity(accepted), ApiError)
})

test('an explicit null rate selector reaches pricing and replay without changing the saved bytes', async (t) => {
    const { client, requests } = await fixture(t)
    const saved = ' { "route_id": 7, "type_rate" : null, "amount":"10.00" }\n'
    await assert.rejects(client.exchange.submit(saved, key), ApiError)
    assert.equal(requests[0]?.body, saved)
    const input = { ...order, type_rate: null }
    assert.equal(serializeOrder(input), JSON.stringify(input))
    await assert.rejects(client.exchange.quote(input), ApiError)
    assert.equal(requests[1]?.body, JSON.stringify(input))
})

test('courier addresses are bounded by Unicode code points in typed and saved orders', async (t) => {
    const { client, requests } = await fixture(t)
    const address = '🏠'.repeat(1000)
    const handover = { method: 'courier' as const, address }
    const input = { ...order, handover }
    const saved = JSON.stringify(input)
    assert.equal(serializeOrder(input), saved)
    await assert.rejects(client.exchange.submit(saved, key), ApiError)
    assert.equal(requests[0]?.body, saved)
    const oversized = { ...order, handover: { ...handover, address: address + 'a' } }
    assert.throws(() => serializeOrder(oversized), InputError)
    await assert.rejects(client.exchange.submit(JSON.stringify(oversized), key), InputError)
    assert.equal(requests.length, 1)
})

test('explicit null handover and outcome amount remain part of the exact order document', async (t) => {
    const { client, requests } = await fixture(t)
    const saved = ' { "route_id": 7, "handover": null, "outcome_amount": null, "amount": "10.00" }\n'
    await assert.rejects(client.exchange.submit(saved, key), ApiError)
    assert.equal(requests[0]?.body, saved)
    const input = { ...order, handover: null, outcome_amount: null }
    assert.equal(serializeOrder(input), JSON.stringify(input))
    await assert.rejects(client.exchange.preflight(input), ApiError)
    assert.equal(requests[1]?.body, JSON.stringify(input))
})

test('standalone card checks require an order or a currency while checkout supplies its own context', async (t) => {
    const { client, requests } = await fixture(t)
    const { verification } = client
    const photo = { card_number: 'masked', file_intent: fileIntent }
    const empty = { ...photo, order: null, currency_id: null }
    for (const input of [photo, empty, { ...photo, order: null }, { ...photo, currency_id: null }]) {
        await assert.rejects(
            async () => Reflect.apply(verification.submitCard, verification, [input]),
            InputError,
        )
    }
    assert.equal(requests.length, 0)
    for (const input of [photo, empty]) {
        await assert.rejects(verification.submit('checkout', { card: input }), ApiError)
        assert.equal(requests.at(-1)?.body, JSON.stringify({ card: input }))
    }
    for (const input of [
        { ...photo, currency_id: 1 },
        { ...photo, currency_id: 1, order: 'checkout' },
    ]) {
        await assert.rejects(verification.submitCard(input), ApiError)
        assert.equal(requests.at(-1)?.body, JSON.stringify(input))
    }
})

test('order-bound uploads require a nonblank reference before dispatch for either purpose', async (t) => {
    const { client, requests } = await fixture(t)
    for (const purpose of ['identity_verification', 'card_verification'] as const) {
        for (const resource_type of ['order', '  order\t']) {
            const input = { purpose, resource_type }
            await assert.rejects(client.files.begin(input), InputError)
            for (const resource_id of [null, '', ' \t ']) {
                await assert.rejects(client.files.begin({ ...input, resource_id }), InputError)
            }
        }
    }
    assert.equal(requests.length, 0)
    const purpose = 'card_verification' as const
    for (const input of [
        { purpose, resource_type: ' order ', resource_id: ' 007 ' },
        { purpose, resource_type: 'Order' },
        { purpose, resource_type: 'profile', resource_id: null },
    ]) {
        await assert.rejects(client.files.begin(input), ApiError)
        assert.equal(requests.at(-1)?.body, JSON.stringify(input))
    }
})

test('upload reservations enforce request bounds without narrowing nullable bindings', async (t) => {
    const { client, requests } = await fixture(t)
    const purpose = 'identity_verification' as const
    const limit = {
        purpose,
        resource_type: '🪙'.repeat(64),
        resource_id: '🪙'.repeat(128),
        field_key: '🪙'.repeat(128),
        allowed_extensions: ['jpg', 'a'.repeat(16)],
        max_bytes: 1024,
    }
    for (const invalid of [
        { max_bytes: 1023 },
        { resource_type: limit.resource_type + 'x' },
        { resource_id: limit.resource_id + 'x' },
        { field_key: limit.field_key + 'x' },
        { allowed_extensions: ['jpg', 'a'.repeat(17)] },
    ]) {
        await assert.rejects(client.files.begin({ ...limit, ...invalid }), InputError)
    }
    assert.equal(requests.length, 0)
    await assert.rejects(client.files.begin(limit), ApiError)
    assert.equal(requests.at(-1)?.body, JSON.stringify(limit))
    const defaults = {
        purpose,
        resource_type: null,
        resource_id: null,
        field_key: null,
        allowed_extensions: null,
        max_bytes: null,
    }
    await assert.rejects(client.files.begin(defaults), ApiError)
    assert.equal(requests.at(-1)?.body, JSON.stringify(defaults))
})

test('test events target a UUID or explicitly allow all matching subscriptions with null', async (t) => {
    const { client, requests } = await fixture(t)
    for (const endpoint_id of ['', '123', 'invalid', ' ' + webhookId, webhookId + ' ']) {
        await assert.rejects(client.subscriptions.test({ endpoint_id }), InputError)
    }
    assert.equal(requests.length, 0)
    for (const endpoint_id of [null, webhookId.toUpperCase()]) {
        const input = { endpoint_id, payload: { fixture: true } }
        await assert.rejects(client.subscriptions.test(input), ApiError)
        assert.equal(requests.at(-1)?.body, JSON.stringify(input))
    }
})

test('webhook URLs require the exact endpoint, delivery or event UUID before HTTP', async (t) => {
    const { client, requests } = await fixture(t)
    const { subscriptions, notifications } = client
    for (const id of ['123', 'event-name', webhookId.slice(1), webhookId + ' ']) {
        await assert.rejects(subscriptions.get(id), InputError)
        await assert.rejects(subscriptions.update(id, { status: 'paused' }), InputError)
        await assert.rejects(subscriptions.unsubscribe(id), InputError)
        await assert.rejects(subscriptions.rotateSecret(id), InputError)
        await assert.rejects(notifications.event(id), InputError)
        await assert.rejects(notifications.delivery(id), InputError)
        await assert.rejects(notifications.retry(id), InputError)
    }
    assert.equal(requests.length, 0)
    const upper = webhookId.toUpperCase()
    await assert.rejects(subscriptions.get(upper), ApiError)
    assert.equal(requests.at(-1)?.url, '/api/v3/private/webhooks/' + upper)
})

test('delivery filters validate endpoint and event UUIDs on direct and paginated requests', async (t) => {
    const { client, requests } = await fixture(t)
    const { notifications } = client
    for (const filter of [{ endpoint_id: '123' }, { event_id: webhookId + ' ' }]) {
        await assert.rejects(notifications.deliveries({ filter }), InputError)
        await assert.rejects(notifications.deliveryPages({ filter }, { maxPages: 1 }).next(), InputError)
    }
    assert.equal(requests.length, 0)
    const eventId = '6C5D30F0-D397-44B5-95A4-C54266F20249'
    const filter = { endpoint_id: webhookId, event_id: eventId }
    await assert.rejects(notifications.deliveries({ filter }), ApiError)
    const url = new URL(requests.at(-1)?.url ?? '', 'https://example.test')
    assert.equal(url.searchParams.get('filter[endpoint_id]'), webhookId)
    assert.equal(url.searchParams.get('filter[event_id]'), eventId)
})

test('webhook changes require at least one setting and status belongs only to updates', async (t) => {
    const { client, requests } = await fixture(t)
    const { subscriptions } = client
    const endpoint = { name: 'Fixture', url: 'https://receiver.example', events: ['api.test'] }
    const paused = { ...endpoint, status: 'paused' as const }
    await assert.rejects(
        async () => Reflect.apply(subscriptions.subscribe, subscriptions, [paused]),
        InputError,
    )
    await assert.rejects(
        async () => Reflect.apply(subscriptions.update, subscriptions, [webhookId, {}]),
        InputError,
    )
    assert.equal(requests.length, 0)
    await assert.rejects(subscriptions.update(webhookId, { status: 'paused' }), ApiError)
    await assert.rejects(subscriptions.update(webhookId, { payload_version: 'v2' }), ApiError)
    assert.equal(requests.length, 2)
})

test('webhook creation and updates bound event names and lists in Unicode characters', async (t) => {
    const { client, requests } = await fixture(t)
    const { subscriptions } = client
    const endpoint = {
        name: '🪙'.repeat(80),
        url: 'https://receiver.example',
        events: ['e'.repeat(120), ...Array.from({ length: 49 }, (_, index) => 'event.' + index)],
    }
    for (const change of [
        { name: endpoint.name + 'x' },
        { events: ['e'.repeat(121)] },
        { events: [...endpoint.events, 'one.more'] },
    ]) {
        await assert.rejects(subscriptions.subscribe({ ...endpoint, ...change }), InputError)
        await assert.rejects(subscriptions.update(webhookId, change), InputError)
    }
    assert.equal(requests.length, 0)
    await assert.rejects(subscriptions.subscribe(endpoint), ApiError)
    await assert.rejects(subscriptions.update(webhookId, endpoint), ApiError)
    assert.equal(requests.length, 2)
})
