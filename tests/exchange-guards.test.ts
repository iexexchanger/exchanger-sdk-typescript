import { Exchanger, ProtocolError } from '../src/index.js'
import { listen, respond, secret, token } from './support/http.js'
import { isFieldRequired } from '../src/index.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isOrderPreflight } from '../src/models/exchange.js'
import { isExchangeRouteDetail, isRouteCapabilitiesResult } from '../src/models/exchange.js'

/**
 * The smallest route snapshot that satisfies the published stable fields.
 */
function snapshot() {
    return {
        version: 'route-snapshot-v1',
        route_id: 17,
        hash: 'a'.repeat(64),
        expiry_signature: 'b'.repeat(64),
        generated_at: '2026-12-10T10:00:00Z',
        expires_at: '2026-12-10T10:05:00Z',
    }
}

/**
 * A complete current verification policy shared by route and preflight results.
 */
function requirements() {
    const current = { key: 'not_submitted', label: 'Not submitted', is_final_approved: false }
    return {
        identity: { required: false, current, create_endpoint: '/api/v3/private/verifications/identity' },
        card: { required: false, current, create_endpoint: '/api/v3/private/verifications/cards' },
    }
}

/**
 * The required core of the route operation contract returned by the exchange.
 */
function operationContract() {
    return {
        version: 'operation-contract-v1',
        route: { id: 17, status: 1, is_enabled: true },
        operation: {},
        snapshot: snapshot(),
        contract: {},
    }
}

/**
 * A route capability result with both documented selector-fee descriptions.
 */
function capabilities() {
    return {
        capabilities: {
            version: 'route-capabilities-v1',
            route_id: 17,
            status: {},
            actions: {},
            amounts: {},
            rate: { selector_fees: { title: null, text: 'Choose a fee', mode: 'single', options: [] } },
            fields: [],
            endpoints: {},
            snapshot: snapshot(),
            operation_contract: operationContract(),
            requirements: requirements(),
        },
    }
}

/**
 * A preflight result whose nested policy and operation contract are usable.
 */
function preflight() {
    const route = { id: 17, status: 1, is_enabled: true }
    return {
        allowed: true,
        can_create_order: true,
        missing_fields: [],
        validation_errors: {},
        validation_issues: [],
        checks: { local: 'passed', external: 'deferred' },
        quote: {
            route,
            selector_fees: { mode: 'single', options: [] },
            amounts: { give: '10', receive: '12.5' },
            components: [],
            rate: { display: '1.25', value: '1.25' },
            promo: { applied: false, base_receive_amount: '12.5' },
            task_payload: {},
        },
        operation_contract: operationContract(),
        requirements: requirements(),
        snapshot: snapshot(),
    }
}

test('capability selector descriptions are required even when their values are null', () => {
    const valid = capabilities()
    assert.equal(isRouteCapabilitiesResult(valid), true)

    const withoutTitle = capabilities()
    const missing = withoutTitle.capabilities.rate.selector_fees
    Reflect.deleteProperty(missing, 'title')
    assert.equal(isRouteCapabilitiesResult(withoutTitle), false)

    const wrongText = capabilities()
    const malformed = wrongText.capabilities.rate.selector_fees
    Object.assign(malformed, { text: 42 })
    assert.equal(isRouteCapabilitiesResult(wrongText), false)

    const optionalPolicy = capabilities()
    Reflect.deleteProperty(optionalPolicy.capabilities, 'operation_contract')
    Reflect.deleteProperty(optionalPolicy.capabilities, 'requirements')
    assert.equal(isRouteCapabilitiesResult(optionalPolicy), true)

    const invalidPolicy = capabilities()
    Object.assign(invalidPolicy.capabilities, { requirements: {} })
    assert.equal(isRouteCapabilitiesResult(invalidPolicy), false)
})

test('preflight validates nested operation and verification contracts', () => {
    const valid = preflight()
    assert.equal(isOrderPreflight(valid), true)

    const withoutOperation = preflight()
    Object.assign(withoutOperation, { operation_contract: {} })
    assert.equal(isOrderPreflight(withoutOperation), false)

    const withoutRequirements = preflight()
    Object.assign(withoutRequirements, { requirements: {} })
    assert.equal(isOrderPreflight(withoutRequirements), false)

    const otherRoute = preflight()
    Object.assign(otherRoute.operation_contract, { route: { id: 18, status: 1, is_enabled: true } })
    assert.equal(isOrderPreflight(otherRoute), false)
})

test('route details validate an attached operation contract without requiring it', () => {
    const valid = { route: operationContract().route, operation: {}, contract: {} }
    assert.equal(isExchangeRouteDetail(valid), true)
    assert.equal(isExchangeRouteDetail({ ...valid, operation_contract: {} }), false)
    assert.equal(isExchangeRouteDetail({ ...valid, operation_contract: operationContract() }), true)
})

test('dynamic field choices preserve exact codes in capabilities and contracts', () => {
    const field = {
        key: 'bank',
        type: 'select',
        required: false,
        required_when: { field: 'region', value: '001' },
        options: [{ value: '002', label: 'Branch 2' }],
    }
    const current = capabilities()
    const revision = 'c'.repeat(64)
    Object.assign(current.capabilities.snapshot, { form_revision: revision, extra_key: 'preserved' })
    Object.assign(current.capabilities, { dynamic_fields: { fields_in: [field] } })
    Object.assign(current.capabilities.operation_contract.contract, {
        dynamic_fields: { direction_fields: [field] },
    })
    assert(isRouteCapabilitiesResult(current))
    assert.equal(field.required_when.value, '001')
    assert.equal(field.options[0]?.value, '002')
    assert.equal(Reflect.get(current.capabilities.snapshot, 'form_revision'), revision)
    assert.equal(Reflect.get(current.capabilities.snapshot, 'extra_key'), 'preserved')

    for (const patch of [
        { required_when: { field: 'region', value: 1 } },
        { required_when: { value: '001' } },
        { options: [{ value: 1, label: 'Branch 1' }] },
        { options: [{ value: '001' }] },
        { options: [{ value: '001', label: null }] },
    ]) {
        const fields = { user_fields: [{ ...field, ...patch }] }
        const direct = capabilities()
        Object.assign(direct.capabilities, { dynamic_fields: fields })
        assert(!isRouteCapabilitiesResult(direct))
        const nested = preflight()
        Object.assign(nested.operation_contract.contract, { dynamic_fields: fields })
        assert(!isOrderPreflight(nested))
    }
})

test('an optional form revision is a 64-character lowercase hexadecimal string', () => {
    for (const malformed of [null, 0, '', 'a'.repeat(63), 'A'.repeat(64), 'g'.repeat(64)]) {
        const invalid = capabilities()
        Object.assign(invalid.capabilities.snapshot, { form_revision: malformed })
        assert(!isRouteCapabilitiesResult(invalid))
    }
})

test('conditional requirements use exact answers from a single group without invoking getters', () => {
    const field = {
        key: 'branch',
        type: 'select',
        required: false,
        required_when: { field: 'region', value: '001' },
    }
    assert.equal(isFieldRequired(field, { region: '001' }), true)
    assert.equal(isFieldRequired(field, { region: '1' }), false)
    assert.equal(isFieldRequired(field, { region: 1 }), false)
    assert.equal(isFieldRequired(field, { fields_out: { region: '001' } }), false)
    assert.equal(isFieldRequired({ ...field, required: true }, {}), true)
    assert.equal(isFieldRequired(field, Object.create({ region: '001' })), false)
    const withAccessor = {
        get region() {
            throw new Error('A display helper must never invoke this accessor.')
        },
    }
    assert.equal(isFieldRequired(field, withAccessor), false)
})

test('capability field schemas preserve nonempty arrays published for grouped fields', () => {
    const value = capabilities()
    Object.assign(value.capabilities, {
        fields: [
            {
                key: 'fields_in',
                type: 'array',
                source: 'direction',
                required: true,
                schema: [{ key: 'account', type: 'input' }],
            },
        ],
    })
    assert.ok(isRouteCapabilitiesResult(value))
})

test('field requirement evaluation never executes getters or proxy traps on the definitions', () => {
    const handler = {
        get() {
            throw new Error('Unexpected proxy access')
        },
    }
    const field = {
        key: 'branch',
        type: 'select',
        required: false,
        required_when: { field: 'region', value: '001' },
    }
    const accessor = {
        ...field,
        get required(): boolean {
            throw new Error('Unexpected getter')
        },
    }
    assert.equal(isFieldRequired(new Proxy(field, handler), { region: '001' }), false)
    assert.equal(isFieldRequired(accessor, { region: '001' }), false)
    assert.equal(
        isFieldRequired(
            { ...field, required_when: new Proxy(field.required_when, handler) },
            { region: '001' },
        ),
        false,
    )
})

test('route actions validate authorization, supported scopes and operation availability', () => {
    const sample = capabilities()
    const quote = {
        available: true,
        method: 'POST',
        endpoint: '/quote',
        scope: 'quote',
        authorized: null,
        required_scopes_any: ['quote'],
    }
    Object.assign(sample.capabilities.actions, { quote })
    assert.ok(isRouteCapabilitiesResult(sample))
    Object.assign(quote, { available: 1 })
    assert.ok(!isRouteCapabilitiesResult(sample))
})

test('route reads and pricing reject valid responses for another requested direction', async (t) => {
    const review = preflight()
    const offer = { quote: review.quote, snapshot: review.snapshot }
    const details = operationContract()
    const simulation = {
        simulation: {
            id: 'simulation',
            will_create_order: false,
            created_task_id: null,
            preflight: review,
            event_id: 'event',
        },
    }
    const replies = [
        details,
        details,
        capabilities(),
        offer,
        { preflight: review },
        simulation,
        offer,
        offer,
    ]
    const origin = await listen(t, (_request, response) => respond(response, replies.shift()))
    const { exchange, catalog } = new Exchanger({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })
    await assert.rejects(catalog.resolve({ direction_id: 18 }), ProtocolError)
    await assert.rejects(catalog.details(18), ProtocolError)
    await assert.rejects(catalog.capabilities(18), ProtocolError)
    await assert.rejects(exchange.quote({ route_id: 18, amount: '10' }), ProtocolError)
    await assert.rejects(exchange.preflight({ direction_id: 18, amount: '10' }), ProtocolError)
    await assert.rejects(exchange.simulate({ route_id: 18, amount: '10' }), ProtocolError)
    const original = { route_id: 17, amount: '10' }
    const pending = exchange.quote(original)
    original.route_id = 18
    assert.equal((await pending).data.snapshot.route_id, 17)
    assert.equal(
        (await exchange.quote({ from: 'USD', to: 'EUR', amount: '10' })).data.snapshot.route_id,
        17,
    )
    assert.equal(replies.length, 0)
})

test('a route lookup rejects another active catalog item', async (t) => {
    const origin = await listen(t, (_request, response) => respond(response, operationContract().route))
    const client = new Exchanger({ origin, allowInsecureLoopback: true, credentials: { token, secret } })
    await assert.rejects(client.catalog.route(18), ProtocolError)
})
