import { Exchanger, ProtocolError } from '../src/index.js'
import { listen, respond, secret, token } from './support/http.js'
import assert from 'node:assert/strict'
import test from 'node:test'
import {
    isPartnerExchanges,
    isPartnerProfile,
    isPartnerReferrals,
    isPartnerStatistics,
} from '../src/models/partners.js'
import {
    isPartnerPayoutCreate,
    isPartnerPayoutDetail,
    isPartnerPayoutMethods,
    isPartnerPayoutPreview,
    isPartnerPayouts,
} from '../src/models/partners.js'

const balance = { available: '0', hold: '0', currency: 'USD' }
const statistics = {
    balance,
    statistics: {
        referrals: { total: 0, with_bonus_orders: 0, active_last_30_days: 0 },
        exchanges: {
            bonus_orders: 0,
            bonus_orders_in_currency: 0,
            currency: null,
            total_bonus: '0',
            avg_bonus: '0',
            by_currency: [{ currency: 'USD', bonus_sum: '0', confirmed_accruals: 0 }],
            first_bonus_at: null,
            last_bonus_at: null,
        },
        payouts: {
            total: 0,
            paid: 0,
            pending: 0,
            rejected: 0,
            paid_amount: '0',
            pending_amount: '0',
            paid_currency: null,
            pending_currency: null,
            by_currency: [{ currency: 'USD', paid_amount: '0', pending_amount: '0' }],
        },
        ledger: {
            referral_total_earned: '0',
            referral_total_withdrawn: '0',
            total_earned: '0',
            total_withdrawn: '0',
        },
    },
}
const profile = {
    ...statistics,
    partner: {
        id: 8,
        name: 'Partner',
        email: 'partner@example.test',
        method: 1,
        personal_percent: 5,
        max_percent: 10,
    },
    referral_link: { id: null, code: null, url: null, created_at: null },
    program: null,
}
const referral = {
    id: 7,
    client: { id: 9, name: 'Synthetic client', email: 'client@example.test', created_at: null },
    orders: { total: 0, completed: 0, last_completed_at: null },
    created_at: null,
}
const exchange = {
    id: 8,
    status: 'confirmed',
    is_reversal: false,
    reversal_of_id: null,
    bonus: { amount: '0', currency: null, percent: '0' },
    order: { id: 11, public_id: 'order-11', status_id: 1, amount_in: '10', amount_out: '9', rate: null },
    client: { id: 9, name: 'Synthetic client', email: 'client@example.test' },
    available_at: null,
    confirmed_at: null,
    reversed_at: null,
    created_at: null,
}
const payout = {
    id: 9,
    status: 'paid',
    amount: { requested: '10.000', base: '10', base_currency: '' },
    currency: null,
    wallet: null,
    created_at: null,
}
const preview = {
    preview: {
        amount: { requested: '10.000', base: '10', base_currency: 'USD' },
        currency: { id: 7, code: 'USDT', payment: null, designation: null },
        fees: { percent: '0', fixed: '0.00' },
        precision: 0,
        confirmation_required: false,
        calculated_at: '2026-12-05T16:13:12Z',
    },
}

test('partner reporting guards retain exact decimal text and distinguish lists from objects', () => {
    assert(isPartnerStatistics(statistics))
    assert(isPartnerProfile(profile))
    assert(
        isPartnerProfile({
            ...profile,
            program: {
                id: 1,
                name: null,
                title: null,
                description: null,
                percent: 5,
                minimum_accrual: '0',
            },
        }),
    )
    assert(!isPartnerStatistics({ ...statistics, balance: { ...balance, available: 0 } }))
    assert(
        !isPartnerStatistics({
            ...statistics,
            statistics: { ...statistics.statistics, referrals: undefined },
        }),
    )
    assert(
        !isPartnerStatistics({
            ...statistics,
            statistics: {
                ...statistics.statistics,
                exchanges: { ...statistics.statistics.exchanges, bonus_orders: undefined },
            },
        }),
    )
    assert(
        !isPartnerStatistics({
            ...statistics,
            statistics: {
                ...statistics.statistics,
                payouts: {
                    ...statistics.statistics.payouts,
                    by_currency: [{ currency: 'USD', paid_amount: 0, pending_amount: '0' }],
                },
            },
        }),
    )
    assert(!isPartnerProfile({ ...profile, partner: { ...profile.partner, email: undefined } }))
    assert(!isPartnerProfile({ ...profile, referral_link: undefined }))
    assert(
        !isPartnerProfile({
            ...profile,
            program: { id: 1, name: null, title: null, description: null, percent: 5, minimum_accrual: 0 },
        }),
    )

    assert(isPartnerReferrals([]))
    assert(isPartnerReferrals([referral]))
    assert(isPartnerReferrals([{ ...referral, client: null }]))
    assert(!isPartnerReferrals({ id: 7 }))
    assert(!isPartnerReferrals([{ ...referral, orders: undefined }]))
    assert(!isPartnerReferrals([{ ...referral, client: { ...referral.client, email: undefined } }]))

    assert(isPartnerExchanges([]))
    assert(isPartnerExchanges([exchange]))
    assert(!isPartnerExchanges([{ ...exchange, is_reversal: undefined }]))
    assert(!isPartnerExchanges([{ ...exchange, bonus: { ...exchange.bonus, amount: 0 } }]))
    assert(!isPartnerExchanges([{ ...exchange, order: { ...exchange.order, amount_out: undefined } }]))
    assert(!isPartnerExchanges([{ ...exchange, client: { id: 9 } }]))
})

test('partner payout methods require decimal balances, fees, arrays, and boolean policy', () => {
    const methods = {
        balance: {
            available: '0',
            currency: '',
            minimum_payout: '0',
            can_request: false,
            precision: 0,
        },
        confirmation_required: false,
        methods: [
            {
                currency_id: 7,
                payment: 'Bank',
                code: 'USDT',
                designation: 'Tether',
                precision: 2,
                fees: { percent: '0', fixed: '0.00' },
                wallet: { mask: '*', min_length: 2, max_length: 191 },
            },
        ],
    }
    assert(isPartnerPayoutMethods(methods))
    assert(isPartnerPayoutMethods({ ...methods, methods: [] }))
    assert(!isPartnerPayoutMethods({ ...methods, methods: {} }))
    assert(!isPartnerPayoutMethods({ ...methods, confirmation_required: 0 }))
    assert(
        !isPartnerPayoutMethods({ ...methods, methods: [{ ...methods.methods[0], payment: undefined }] }),
    )
    assert(
        !isPartnerPayoutMethods({ ...methods, methods: [{ ...methods.methods[0], fees: { fixed: 0 } }] }),
    )
    assert(!isPartnerPayoutMethods({ ...methods, balance: { ...methods.balance, available: 0 } }))
})

test('payout preview requires exact amounts, fees, currency, and boolean confirmation policy', () => {
    assert(isPartnerPayoutPreview(preview))
    assert(!isPartnerPayoutPreview({ ...preview, preview: { ...preview.preview, amount: { base: '10' } } }))
    assert(
        !isPartnerPayoutPreview({
            preview: { ...preview.preview, fees: { percent: '0', fixed: 0 } },
        }),
    )
    assert(!isPartnerPayoutPreview({ preview: { ...preview.preview, confirmation_required: 'false' } }))
    assert(!isPartnerPayoutPreview({ preview: { ...preview.preview, currency: { id: 7 } } }))
    assert(!isPartnerPayoutPreview({ preview: { ...preview.preview, currency: { id: 7, code: 'USDT' } } }))
})

test('payout details accept historical empty currency while creation requires replay state', () => {
    assert(isPartnerPayouts([]))
    assert(isPartnerPayouts([payout]))
    assert(isPartnerPayouts([{ ...payout, currency: { id: 7 } }]))
    assert(
        isPartnerPayouts([
            { ...payout, reason: null, updated_at: null, verified_at: null, rejected_at: null },
        ]),
    )
    assert(!isPartnerPayouts({ payout }))
    assert(!isPartnerPayouts([{ ...payout, amount: { ...payout.amount, requested: 10 } }]))
    assert(!isPartnerPayouts([{ ...payout, wallet: undefined }]))
    assert(!isPartnerPayouts([{ ...payout, reason: 0 }]))
    assert(!isPartnerPayouts([{ ...payout, currency: { id: 7, code: 123 } }]))

    assert(isPartnerPayoutDetail({ payout, confirmation_required: false }))
    assert(!isPartnerPayoutDetail({ payout, confirmation_required: 0 }))
    assert(!isPartnerPayoutDetail({ payout: { ...payout, id: 0 }, confirmation_required: false }))

    const currentPayout = { ...payout, amount: { ...payout.amount, base_currency: 'USD' } }
    assert(isPartnerPayoutCreate({ payout: currentPayout, confirmation_required: true, replayed: false }))
    assert(!isPartnerPayoutCreate({ payout: currentPayout, confirmation_required: true }))
    assert(
        !isPartnerPayoutCreate({ payout: currentPayout, confirmation_required: true, replayed: 'false' }),
    )
    assert(!isPartnerPayoutCreate({ payout, confirmation_required: true, replayed: false }))
})

test('payout detail and preview must belong to the requested record and currency', async (t) => {
    const results = [{ payout, confirmation_required: false }, preview, preview]
    const origin = await listen(t, (_request, response) => respond(response, results.shift()))
    const { payouts } = new Exchanger({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })
    await assert.rejects(payouts.get(8), ProtocolError)
    await assert.rejects(payouts.preview({ currency_id: 8, wallet: 'wallet' }), ProtocolError)
    const input = { currency_id: 7, wallet: 'wallet' }
    const pending = payouts.preview(input)
    input.currency_id = 8
    assert.equal((await pending).data.preview.currency.id, 7)
})

for (const representation of ['typed', 'saved']) {
    test(`a ${representation} payout checks the returned currency and accepts a missing historical currency`, async (t) => {
        const currencies = [{ id: 8 }, { id: 7 }, null]
        const received: string[] = []
        const origin = await listen(t, (request, response) => {
            const chunks: Buffer[] = []
            request.on('data', (chunk: Buffer) => chunks.push(chunk))
            request.on('end', () => {
                received.push(Buffer.concat(chunks).toString('utf8'))
                const currency = currencies.shift()
                respond(response, {
                    payout: { ...payout, amount: { ...payout.amount, base_currency: 'USD' }, currency },
                    confirmation_required: false,
                    replayed: currency === null,
                })
            })
        })
        const { payouts } = new Exchanger({
            origin,
            allowInsecureLoopback: true,
            credentials: { token, secret },
        })
        const typed = { currency_id: 7, wallet: 'synthetic', amount: '10.000' }
        const saved = ' { "currency_id": 7, "wallet":"synthetic", "amount":"10.000" }\n'
        const input = representation === 'typed' ? typed : saved
        const expected = representation === 'typed' ? JSON.stringify(typed) : saved
        const key = 'test-payout-' + representation
        await assert.rejects(payouts.request(input, key), ProtocolError)
        const pending = payouts.request(input, key)
        typed.currency_id = 8
        assert.equal((await pending).data.payout.currency?.id, 7)
        typed.currency_id = 7
        assert.equal((await payouts.request(input, key)).data.payout.currency, null)
        assert.deepEqual(received, [expected, expected, expected])
    })
}
