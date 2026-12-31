import { Exchanger, ProtocolError } from '../src/index.js'
import { listen, respond, secret, token } from './support/http.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import { isOrder, isOrderActionsResult } from '../src/models/orders.js'
import { isOrderPaymentStatus, instructionResult, preparationResult } from '../src/models/orders.js'

const state = {
    id: 1,
    key: 'pending_payment',
    name: 'Pending payment',
    is_final: false,
    is_payment_flow: true,
    is_problem: false,
}

const timing = {
    duration_seconds: 900,
    started_at: null,
    expires_at: null,
    remaining_seconds: null,
    active: false,
    overdue: false,
    action: 'none',
    changes_status_on_expiry: false,
    processed_at: null,
    source: 'default',
    version: 0,
    is_snapshot: false,
    server_time: '2026-12-10T12:00:00Z',
}

const requestTiming = {
    mode: 'automatic',
    is_planned: true,
    requires_operator_plan: false,
    timer_start: 'created',
    wait_minutes: 5,
    wait_total_seconds: 300,
    wait_started_at: null,
    wait_expires_at: null,
    wait_remaining_seconds: null,
    wait_overdue: false,
    payment_minutes: 15,
    payment_total_seconds: 900,
    payment_started_at: null,
    payment_expires_at: null,
    payment_remaining_seconds: null,
    payment_active: false,
    payment_overdue: false,
    payment_deadline_action: 'none',
    payment_status_changes_on_expiry: false,
    payment_deadline_processed_at: null,
    payment_deadline_version: 0,
    server_time: '2026-12-10T12:00:00Z',
}

const order = {
    id: 12,
    public_id: 'public-12',
    tracking_id: 'track-12',
    cash_handover: null,
    status: state,
    amounts: {
        give: '10.00',
        receive: '9.00',
        rate: null,
        give_with_commission: null,
        receive_with_commission: null,
    },
    currencies: { from: { id: 1, decimal: 8 }, to: null },
    direction: { id: 2, name: 'Route' },
    customer: { email: null, phone: null, from_requisite: null, to_requisite: null },
    payment: {
        merchant_provider: null,
        merchant_status: null,
        payment_address: null,
        is_wallet_issued: false,
        timing,
        request_timing: null,
    },
    flags: {
        is_archive: false,
        is_frozen: false,
        is_new_user: true,
        is_auto_check_payment: false,
    },
    timestamps: {
        created_at: null,
        updated_at: null,
        started_at: null,
        completed_at: null,
        archived_at: null,
    },
}

test('find reads the full order and summary polls the current state using the same public ID', async (t) => {
    const summary = {
        order: { public_id: order.public_id, tracking_id: order.tracking_id },
        status: state,
        updated_at: '2026-12-10T12:00:00Z',
    }
    const paths: string[] = []
    const origin = await listen(t, (request, response) => {
        paths.push(request.url ?? '')
        respond(response, paths.length === 1 ? order : summary)
    })
    const client = new Exchanger({ origin, credentials: { token, secret }, allowInsecureLoopback: true })
    const full = await client.orders.find(order.public_id)
    assert.equal(full.data.amounts.receive, '9.00')
    assert.equal(full.data.status.key, 'pending_payment')

    const current = await client.orders.summary(full.data.public_id)
    assert.equal(current.data.order.public_id, full.data.public_id)
    assert.equal(current.data.status.key, full.data.status.key)
    assert.equal(current.data.updated_at, summary.updated_at)
    assert.equal('customer' in current.data.order, false)
    assert.deepEqual(paths, [
        '/api/v3/private/exchange/orders/public-12',
        '/api/v3/private/exchange/orders/public-12/status-summary',
    ])
    assert.equal('status' in client.orders, false)
    assert.equal('get' in client.history, false)
})

test('a complete order accepts nullable sections and both payment timing forms', () => {
    assert.equal(isOrder(order), true)
    assert.equal(isOrder({ ...order, payment: { ...order.payment, request_timing: requestTiming } }), true)
    assert.equal(
        isOrder({
            ...order,
            cash_handover: {
                version: 1,
                method: 'courier',
                direction_city_id: 1,
                city_id: 2,
                office_id: null,
                office_name: null,
                address: 'Private customer address',
            },
        }),
        true,
    )
})

test('an order rejects omitted required sections and malformed nested public fields', () => {
    const invalid: ReadonlyArray<readonly [string, unknown]> = [
        ['missing customer', (({ customer: _customer, ...rest }) => rest)(order)],
        ['customer email', { ...order, customer: { ...order.customer, email: 42 } }],
        [
            'payment timing',
            { ...order, payment: { ...order.payment, timing: { ...timing, duration_seconds: '900' } } },
        ],
        [
            'request timing',
            { ...order, payment: { ...order.payment, request_timing: { mode: 'automatic' } } },
        ],
        ['currency precision', { ...order, currencies: { from: { id: 1, decimal: '8' }, to: null } }],
        ['direction ID', { ...order, direction: { id: '2', name: 'Route' } }],
        [
            'cash address',
            {
                ...order,
                cash_handover: {
                    version: 1,
                    method: 'courier',
                    direction_city_id: 1,
                    city_id: 2,
                    office_id: null,
                    office_name: null,
                    address: 42,
                },
            },
        ],
        ['archive flag', { ...order, flags: { ...order.flags, is_archive: 'false' } }],
        ['creation time', { ...order, timestamps: { ...order.timestamps, created_at: 42 } }],
    ]
    for (const [name, value] of invalid) {
        assert.equal(isOrder(value), false, name)
    }
})

test('order actions reject malformed typed verification requirements', () => {
    const valid = {
        actions: {
            status: {},
            allowed_actions: {},
            transitions: [],
            requirements: {
                identity: {
                    required: true,
                    current: { key: 'pending', label: 'Pending', is_final_approved: false },
                    create_endpoint: '/identity',
                },
                card: {
                    required: false,
                    current: { key: 'not_submitted', label: 'Not submitted', is_final_approved: false },
                    create_endpoint: '/card',
                },
            },
        },
    }
    assert.equal(isOrderActionsResult(valid), true)
    assert.equal(
        isOrderActionsResult({
            actions: {
                ...valid.actions,
                requirements: {
                    ...valid.actions.requirements,
                    identity: { ...valid.actions.requirements.identity, required: 'yes' },
                },
            },
        }),
        false,
    )
})

test('payment timeline state must be an actual published string, not a coercible array', () => {
    const progress = {
        order: { public_id: 'public-12', tracking_id: null },
        payment: {
            checking: false,
            provider_confirmed: false,
            provider_confirmed_at: null,
            current_status: null,
            timeline: [{ key: 'pending', status_value: null, state: 'todo', occurred_at: null }],
            timeline_truncated: false,
        },
    }
    assert.equal(isOrderPaymentStatus(progress), true)
    assert.equal(
        isOrderPaymentStatus({
            ...progress,
            payment: {
                ...progress.payment,
                timeline: [{ ...progress.payment.timeline[0], state: ['done'] }],
            },
        }),
        false,
    )
})

test('orders retain a formatted exchange rate alongside exact decimal amounts', () => {
    const amounts = { ...order.amounts, rate: '1 XTS = 1.25 USD' }
    assert.ok(isOrder({ ...order, amounts }))
    assert.ok(!isOrder({ ...order, amounts: { ...amounts, give: 10 } }))
    assert.ok(!isOrder({ ...order, amounts: { ...amounts, receive: '1e2' } }))
})

test('payment mode narrows details while preparation never returns a checkout URL', () => {
    const common = {
        tracking_id: 'track-12',
        status: 'ready',
        payment_expires_at: null,
        amount: '10.00',
        currency: 'XTS',
        network: null,
    }
    const checkout = {
        ...common,
        mode: 'checkout',
        details: { checkout_url: 'https://checkout.example/fixture' },
    }
    const requisites = {
        ...common,
        mode: 'requisites',
        details: { account: 'fixture', memo: null, bank: null, fields: [] },
    }
    for (const instructions of [checkout, requisites]) {
        assert.ok(instructionResult({ payment_instructions: instructions }))
        assert.ok(!preparationResult({ payment_instructions: instructions }))
        assert.ok(preparationResult({ payment_instructions: { ...instructions, details: null } }))
    }
    assert.ok(!instructionResult({ payment_instructions: { ...checkout, mode: 'none' } }))
    assert.ok(!instructionResult({ payment_instructions: { ...checkout, details: requisites.details } }))
    assert.ok(!instructionResult({ payment_instructions: { ...requisites, details: checkout.details } }))
})

test('action flags distinguish current availability from permission to perform an action', () => {
    const base = {
        status: {},
        transitions: [],
        requirements: {
            identity: {
                required: false,
                current: { key: 'not_submitted', label: 'Not submitted', is_final_approved: false },
                create_endpoint: '/identity',
            },
            card: {
                required: false,
                current: { key: 'not_submitted', label: 'Not submitted', is_final_approved: false },
                create_endpoint: '/cards',
            },
        },
    }
    const cancel = { allowed: true, authorized: false, method: 'POST', endpoint: '/cancel' }
    assert.ok(isOrderActionsResult({ actions: { ...base, allowed_actions: { cancel } } }))
    assert.ok(
        !isOrderActionsResult({
            actions: { ...base, allowed_actions: { cancel: { ...cancel, allowed: 'true' } } },
        }),
    )
    assert.ok(
        !isOrderActionsResult({
            actions: { ...base, allowed_actions: { cancel: { ...cancel, authorized: 1 } } },
        }),
    )
})

test('receipt continuation must advance from the supplied boundary without skipping the last result', async (t) => {
    const receipt = { id: 10, mime_type: null, size_bytes: null, created_at: null }
    const next = { ...receipt, id: 12 }
    const results = [
        { receipts: [{ ...receipt, id: 9 }], next_after_id: null },
        { receipts: [next, receipt], next_after_id: null },
        { receipts: [receipt, receipt], next_after_id: 10 },
        { receipts: [receipt], next_after_id: 12 },
        { receipts: [], next_after_id: 10 },
        { receipts: [receipt, next], next_after_id: 12 },
        { receipts: [receipt, next], next_after_id: 12 },
    ]
    const origin = await listen(t, (_request, response) => respond(response, results.shift()))
    const { payments } = new Exchanger({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })
    for (let index = 0; index < 5; index++) {
        await assert.rejects(payments.receipts('order', { after_id: 9 }), ProtocolError)
    }
    await assert.rejects(payments.receipts('order', { after_id: 9, limit: 1 }), ProtocolError)
    const query = { after_id: 9, limit: 2 }
    const pending = payments.receipts('order', query)
    query.after_id = 10
    assert.equal((await pending).data.next_after_id, 12)
})

test('payment confirmation requires a matching timestamp and an explicit current status', async (t) => {
    const waiting = {
        checking: false,
        provider_confirmed: false,
        provider_confirmed_at: null,
        current_status: null,
        timeline: [],
        timeline_truncated: false,
    }
    const accepted = {
        ...waiting,
        provider_confirmed: true,
        provider_confirmed_at: '2026-12-01T09:00:00.123456+04:00',
    }
    const invalid = [
        { ...waiting, current_status: undefined },
        { ...waiting, provider_confirmed: true },
        { ...accepted, provider_confirmed: false },
        ...[
            '',
            '2026-12-01T09:00:00',
            '2026-02-29T09:00:00Z',
            '2026-12-01T24:00:00Z',
            '2026-12-01T09:00:00+24:00',
            '2026-12-01T09:00:00+04:60',
        ].map((provider_confirmed_at) => ({ ...accepted, provider_confirmed_at })),
    ]
    const results = [
        waiting,
        accepted,
        { ...accepted, provider_confirmed_at: '2024-02-29T00:00:00Z' },
        ...invalid,
    ]
    const origin = await listen(t, (_request, response) =>
        respond(response, {
            order: { public_id: 'public-12', tracking_id: null },
            payment: results.shift(),
        }),
    )
    const { payments } = new Exchanger({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })
    assert.equal((await payments.status('public-12')).data.payment.provider_confirmed, false)
    assert.equal(
        (await payments.status('public-12')).data.payment.provider_confirmed_at,
        accepted.provider_confirmed_at,
    )
    assert.equal((await payments.status('public-12')).data.payment.provider_confirmed, true)
    for (let index = 0; index < invalid.length; index++) {
        await assert.rejects(payments.status('public-12'), ProtocolError)
    }
})
