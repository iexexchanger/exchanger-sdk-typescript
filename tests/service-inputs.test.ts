import assert from 'node:assert/strict'
import test from 'node:test'
import {
    AccountService,
    ExchangeService,
    OrdersService,
    PartnerService,
    VerificationService,
    WebhooksService,
} from '../src/api/index.js'
import type { PublicApiResponse, RequestWriteOptions } from '../src/api/index.js'
import type { ReviewCreateInput } from '../src/api/account/types.js'
import type { RequestOptions } from '../src/api/contracts/protocol.js'
import type { OrderVerificationSubmitInput } from '../src/api/verification/models.js'
import type { VerificationQuery } from '../src/api/verification/models.js'
import type { HttpMethod, RequestExecutor } from '../src/internal/transport.js'
import { canonicalQuery, encodeJson } from '../src/internal/encoding.js'
import type { Upload } from '../src/upload.js'

const reachedExecutor = new Error('The request reached the executor.')
const executedGetter = new Error('A caller getter was executed.')

/** Records service dispatch without opening a socket or accepting an unsafe input. */
class ProbeExecutor implements RequestExecutor {
    calls = 0
    lastOptions: RequestOptions | undefined

    request<T>(
        _method: HttpMethod,
        _path: string,
        _signed: boolean,
        options?: RequestOptions,
    ): Promise<PublicApiResponse<T>> {
        this.calls++
        this.lastOptions = options
        return Promise.reject(reachedExecutor)
    }

    upload<T>(_path: string, _file: Upload, _options?: RequestWriteOptions): Promise<PublicApiResponse<T>> {
        this.calls++
        return Promise.reject(reachedExecutor)
    }
}

/** Places a visible sentinel in a caller-owned field that a service might read. */
function withThrowingGetter<T extends object>(value: T, field: keyof T): T {
    Object.defineProperty(value, field, {
        configurable: true,
        enumerable: true,
        get() {
            throw executedGetter
        },
    })
    return value
}

/** Confirms a service rejects a caller hook before its getter or executor runs. */
async function expectRejectedBeforeDispatch(
    invoke: (executor: ProbeExecutor) => Promise<unknown>,
): Promise<void> {
    const executor = new ProbeExecutor()
    await assert.rejects(
        async () => invoke(executor),
        (error: unknown) => {
            assert.notEqual(error, executedGetter)
            assert.notEqual(error, reachedExecutor)
            assert.match(String(error), /accessor|prox(?:y|ies)/iu)
            return true
        },
    )
    assert.equal(executor.calls, 0)
}

test('verification inputs with accessors are rejected before normalization', async () => {
    await expectRejectedBeforeDispatch((executor) =>
        new VerificationService(executor).requirements(
            withThrowingGetter({ route_id: 7, order: 'order-1' }, 'order'),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new VerificationService(executor).createCard(
            withThrowingGetter({ card_number: 'masked', file_intent: 'file-1', order: 4 }, 'order'),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new VerificationService(executor).submitForOrder(
            'order-1',
            withThrowingGetter<OrderVerificationSubmitInput>({ identity: { fields: {} } }, 'card'),
        ),
    )
})

test('resource services reject accessor fields before constructing allowlisted bodies', async () => {
    await expectRejectedBeforeDispatch((executor) =>
        new AccountService(executor).createReview(
            withThrowingGetter({ name: 'Ada', text: 'Good', tracking_id: 'track-1' }, 'name'),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new OrdersService(executor).confirm('order-1', withThrowingGetter({ type: 'paid' }, 'type')),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new OrdersService(executor).receipts('order-1', withThrowingGetter({ after_id: 1 }, 'after_id')),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new PartnerService(executor).previewPayout(
            withThrowingGetter({ currency_id: 7, wallet: 'wallet-1' }, 'wallet'),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new WebhooksService(executor).create(
            withThrowingGetter(
                { name: 'Events', url: 'https://receiver.example/hook', events: ['api.test'] },
                'url',
            ),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new WebhooksService(executor).update('endpoint-1', withThrowingGetter({ name: 'New' }, 'name')),
    )
})

test('service options with accessors are rejected before object spread', async () => {
    await expectRejectedBeforeDispatch((executor) =>
        new OrdersService(executor).list({}, withThrowingGetter({ locale: 'en' }, 'locale')),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new ExchangeService(executor).quote(
            { route_id: 7, amount: '10' },
            withThrowingGetter({ locale: 'en' }, 'locale'),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new PartnerService(executor).previewPayout(
            { currency_id: 7, wallet: 'wallet-1' },
            withThrowingGetter({ locale: 'en' }, 'locale'),
        ),
    )
    await expectRejectedBeforeDispatch((executor) =>
        new WebhooksService(executor).list(withThrowingGetter({ locale: 'en' }, 'locale')),
    )
})

test('service input proxies are rejected without running proxy traps', async () => {
    let trapCalls = 0
    const query = new Proxy(
        { order: 'order-1' },
        {
            ownKeys() {
                trapCalls++
                throw new Error('The proxy trap was executed.')
            },
        },
    )

    await expectRejectedBeforeDispatch((executor) => new VerificationService(executor).requirements(query))
    const card = new Proxy(
        { card_number: 'masked', file_intent: 'file-1' },
        {
            ownKeys() {
                trapCalls++
                throw new Error('The nested proxy trap was executed.')
            },
        },
    )
    await expectRejectedBeforeDispatch((executor) =>
        new VerificationService(executor).submitForOrder('order-1', { card }),
    )
    assert.equal(trapCalls, 0)
})

test('service normalization never invokes caller coercion or JSON hooks', async () => {
    let hookCalls = 0
    const hostileValue = {
        toString() {
            hookCalls++
            throw new Error('A caller coercion hook was executed.')
        },
        toJSON() {
            hookCalls++
            throw new Error('A caller JSON hook was executed.')
        },
    }
    const query: VerificationQuery = { route_id: 7 }
    Object.defineProperty(query, 'order', { enumerable: true, value: hostileValue })
    const executor = new ProbeExecutor()

    await assert.rejects(
        async () => new VerificationService(executor).requirements(query),
        /order reference/u,
    )

    const review: ReviewCreateInput = { name: 'Ada', text: 'Good', order_id: '15' }
    Object.defineProperty(review, 'order_id', { enumerable: true, value: hostileValue })
    await assert.rejects(async () => new AccountService(executor).createReview(review), /order ID/u)
    assert.equal(hookCalls, 0)
    assert.equal(executor.calls, 0)

    const card = {
        card_number: 'masked',
        file_intent: 'file-1',
        toJSON: hostileValue.toJSON,
    }
    await assert.rejects(new VerificationService(executor).createCard(card), reachedExecutor)
    assert.throws(() => encodeJson(executor.lastOptions?.body, 1024), /unsupported value/u)
    assert.equal(hookCalls, 0)
})

test('ordinary verification inputs preserve canonical query and JSON bytes', async () => {
    const executor = new ProbeExecutor()
    const service = new VerificationService(executor)

    await assert.rejects(
        service.requirements({ route_id: 7, order: 15 }, { locale: 'en' }),
        reachedExecutor,
    )
    assert.equal(executor.lastOptions?.locale, 'en')
    assert.equal(canonicalQuery(executor.lastOptions?.query), 'order=15&route_id=7')

    await assert.rejects(
        service.createCard({ card_number: 'masked', file_intent: 'file-1', order: 15, order_id: 16 }),
        reachedExecutor,
    )
    assert.equal(
        encodeJson(executor.lastOptions?.body, 1024),
        '{"card_number":"masked","file_intent":"file-1","order":"15","order_id":"16"}',
    )

    await assert.rejects(
        service.submitForOrder('order-1', {
            card: { card_number: 'masked', file_intent: 'file-1', order: 15 },
        }),
        reachedExecutor,
    )
    assert.equal(
        encodeJson(executor.lastOptions?.body, 1024),
        '{"card":{"card_number":"masked","file_intent":"file-1","order":"15"}}',
    )
})
