import assert from 'node:assert/strict'
import test from 'node:test'
import { isOrder, isOrderActionsResult, isOrderPaymentStatus } from '../src/api/orders/guards.js'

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
