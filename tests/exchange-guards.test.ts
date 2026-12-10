import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
    isExchangeOrderPreflight,
    isExchangeRouteDetail,
    isRouteCapabilitiesResult,
} from '../src/api/exchange/guards.js'

/** The smallest route snapshot that satisfies the published stable fields. */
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

/** A complete current verification policy shared by route and preflight results. */
function requirements() {
    const current = { key: 'not_submitted', label: 'Not submitted', is_final_approved: false }
    return {
        identity: { required: false, current, create_endpoint: '/api/v3/private/verifications/identity' },
        card: { required: false, current, create_endpoint: '/api/v3/private/verifications/cards' },
    }
}

/** The required core of the route operation contract returned by JPcoin. */
function operationContract() {
    return {
        version: 'operation-contract-v1',
        route: { id: 17, status: 1, is_enabled: true },
        operation: {},
        snapshot: snapshot(),
        contract: {},
    }
}

/** A route capability result with both documented selector-fee descriptions. */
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

/** A preflight result whose nested policy and operation contract are usable. */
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
    assert.equal(isExchangeOrderPreflight(valid), true)

    const withoutOperation = preflight()
    Object.assign(withoutOperation, { operation_contract: {} })
    assert.equal(isExchangeOrderPreflight(withoutOperation), false)

    const withoutRequirements = preflight()
    Object.assign(withoutRequirements, { requirements: {} })
    assert.equal(isExchangeOrderPreflight(withoutRequirements), false)

    const otherRoute = preflight()
    Object.assign(otherRoute.operation_contract, { route: { id: 18, status: 1, is_enabled: true } })
    assert.equal(isExchangeOrderPreflight(otherRoute), false)
})

test('route details validate an attached operation contract without requiring it', () => {
    const valid = { route: operationContract().route, operation: {}, contract: {} }
    assert.equal(isExchangeRouteDetail(valid), true)
    assert.equal(isExchangeRouteDetail({ ...valid, operation_contract: {} }), false)
    assert.equal(isExchangeRouteDetail({ ...valid, operation_contract: operationContract() }), true)
})
