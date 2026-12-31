import assert from 'node:assert/strict'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { Exchanger, ProtocolError, InputError, TransportError } from '../src/index.js'
import type { CursorPagination, PagePagination, Pagination } from '../src/index.js'
import { expectedSignature, listen, meta, secret, token } from './support/http.js'

/**
 * Constructs an empty page with valid position metadata. The absence of rows
 * deliberately tests that only the API's continuation controls drive traversal.
 */
function numbered(page: number, last = page): PagePagination {
    return {
        mode: 'page',
        per_page: 1,
        current_page: page,
        last_page: last,
        total: last,
        from: null,
        to: null,
        has_more: page < last,
    }
}

/**
 * Simulates a server-issued cursor. Opaque characters in the examples exercise
 * the query encoder rather than relying on URL-safe fixture values.
 */
function cursor(current: string | null, next: string | null): CursorPagination {
    return {
        mode: 'cursor',
        cursor: current,
        next_cursor: next,
        has_more: next !== null,
        sort: ['-id'],
        per_page: 1,
    }
}

/**
 * Dispatches a real signed request for each page and records the exact URL.
 * The fixture selects nested result collections just as the webhook API does.
 */
async function preparePages(
    t: TestContext,
    pages: readonly (Pagination | undefined)[],
    sort?: readonly string[],
) {
    const calls: string[] = []
    const origin = await listen(t, (request, response) => {
        const url = request.url ?? ''
        const [path = '', query = ''] = url.split('?')
        assert.equal(
            request.headers['x-api-signature'],
            expectedSignature('GET', path, query, new Uint8Array(), request.headers),
        )
        const pagination = pages[calls.length]
        calls.push(url)
        const result = path.endsWith('/events')
            ? { events: [] }
            : path.endsWith('/deliveries')
              ? { deliveries: [] }
              : []
        response.end(
            JSON.stringify({
                state: 0,
                message: 'OK',
                result,
                meta: { ...meta, pagination, sort, request_id: String(calls.length) },
            }),
        )
    })
    const client = new Exchanger({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })
    return { client, calls }
}

test('numbered traversal stays lazy, signs filters, returns metadata and respects the page budget', async (t) => {
    const { client, calls } = await preparePages(t, [numbered(2, 5), numbered(3, 5)])
    const pages = client.history.pages(
        { page: 2, per_page: 1, filter: { public_id: 'space & café' } },
        { maxPages: 2 },
    )
    assert.equal(calls.length, 0)
    const requestIds: string[] = []
    for await (const response of pages) {
        assert.equal(response.status, 200)
        requestIds.push(response.meta.request_id)
    }
    assert.deepEqual(requestIds, ['1', '2'])
    assert.deepEqual(calls, [
        '/api/v3/private/orders?filter%5Bpublic_id%5D=space%20%26%20caf%C3%A9&page=2&per_page=1',
        '/api/v3/private/orders?filter%5Bpublic_id%5D=space%20%26%20caf%C3%A9&page=3&per_page=1',
    ])
})

test('cursor traversal preserves order, follows opaque values and stops at a terminal page', async (t) => {
    const { client, calls } = await preparePages(t, [cursor(null, 'next+/='), cursor('next+/=', null)])
    const pages = client.notifications.deliveryPages(
        { pagination: 'cursor', sort: '-id', per_page: 1 },
        { maxPages: 8 },
    )
    for await (const response of pages) {
        assert.deepEqual(response.data.deliveries, [])
    }
    assert.deepEqual(calls, [
        '/api/v3/private/webhooks/deliveries?pagination=cursor&per_page=1&sort=-id',
        '/api/v3/private/webhooks/deliveries?cursor=next%2B%2F%3D&pagination=cursor&per_page=1&sort=-id',
    ])
})

test('breaking a page loop or cancelling the next request prevents further dispatch', async (t) => {
    const { client, calls } = await preparePages(t, [numbered(1, 3), numbered(1, 3)])
    for await (const page of client.catalog.routePages({}, { maxPages: 3 })) {
        assert.equal(page.meta.request_id, '1')
        break
    }
    const controller = new AbortController()
    const pages = client.payouts.pages({}, { maxPages: 3, signal: controller.signal })
    await pages.next()
    controller.abort()
    await assert.rejects(pages.next(), TransportError)
    assert.equal(calls.length, 2)
})

test('every list wrapper selects the expected resource and validates the page before yielding', async (t) => {
    const { client, calls } = await preparePages(
        t,
        Array.from({ length: 5 }, () => numbered(1)),
    )
    const budget = { maxPages: 3 }
    await client.account.reviewPages({}, budget).next()
    await client.catalog.paymentSystemPages({}, budget).next()
    await client.partners.referralPages({}, budget).next()
    await client.partners.exchangePages({}, budget).next()
    await client.notifications.eventPages({}, budget).next()
    assert.deepEqual(calls, [
        '/api/v3/private/reviews',
        '/api/v3/private/exchange/payment-systems',
        '/api/v3/private/partner/referrals',
        '/api/v3/private/partner/exchanges',
        '/api/v3/private/webhooks/events',
    ])
})

test('invalid limits, mismatched page positions and cyclic or missing cursors stop traversal', async (t) => {
    const { client, calls } = await preparePages(t, [
        undefined,
        numbered(3),
        cursor(null, 'x'),
        { ...cursor(null, null), has_more: true },
        cursor('a', 'b'),
        cursor('b', 'a'),
    ])
    for (const maxPages of [0, -1, 1.25, Number.MAX_SAFE_INTEGER + 1]) {
        await assert.rejects(client.history.pages({}, { maxPages }).next(), InputError)
    }
    assert.equal(calls.length, 0)
    for (let index = 0; index < 3; index++) {
        await assert.rejects(client.history.pages({}, { maxPages: 10 }).next(), ProtocolError)
    }
    await assert.rejects(
        client.history.pages({ pagination: 'cursor' }, { maxPages: 10 }).next(),
        ProtocolError,
    )
    const pages = client.history.pages({ cursor: 'a' }, { maxPages: 10 })
    await pages.next()
    await assert.rejects(pages.next(), ProtocolError)
    assert.equal(calls.length, 6)
})

test('a resumed page must echo its cursor and report a supported page size', async (t) => {
    const { client, calls } = await preparePages(t, [
        cursor(null, null),
        { ...cursor('resume', null), per_page: 101 },
    ])
    for (let attempt = 0; attempt < 2; attempt++) {
        const page = client.history.pages({ cursor: 'resume' }, { maxPages: 4 })
        await assert.rejects(page.next(), ProtocolError)
    }
    assert.equal(calls.length, 2)
})

test('a cursor must agree with the sort direction in response metadata', async (t) => {
    const { client, calls } = await preparePages(t, [cursor(null, 'next')], ['id'])
    const pages = client.history.pages({ pagination: 'cursor' }, { maxPages: 2 })
    await assert.rejects(pages.next(), ProtocolError)
    assert.equal(calls.length, 1)
})

test('size changes and inconsistent cursor order stop traversal before yielding private rows', async (t) => {
    const { client, calls } = await preparePages(t, [
        numbered(1),
        numbered(1, 2),
        { ...numbered(2), per_page: 2 },
        cursor(null, null),
        { ...cursor(null, null), sort: ['id'] },
        { ...cursor('saved', 'next'), sort: ['id'] },
        cursor('next', null),
        { ...cursor(null, null), sort: [] },
        { ...cursor(null, null), sort: ['id', '-id'] },
    ])
    const budget = { maxPages: 3 }
    await assert.rejects(client.history.pages({ per_page: 2 }, budget).next(), ProtocolError)
    const numberedPages = client.history.pages({}, budget)
    await numberedPages.next()
    await assert.rejects(numberedPages.next(), ProtocolError)
    await assert.rejects(
        client.history.pages({ pagination: 'cursor', sort: 'id' }, budget).next(),
        ProtocolError,
    )
    await assert.rejects(client.history.pages({ pagination: 'cursor' }, budget).next(), ProtocolError)
    const resumed = client.history.pages({ cursor: 'saved' }, budget)
    await resumed.next()
    await assert.rejects(resumed.next(), ProtocolError)
    for (let attempt = 0; attempt < 2; attempt++) {
        await assert.rejects(client.history.pages({ pagination: 'cursor' }, budget).next(), ProtocolError)
    }
    assert.equal(calls.length, 9)
})

test('a caller reusing its settings cannot detach cancellation from an active traversal', async (t) => {
    const { client, calls } = await preparePages(t, [numbered(1, 2), numbered(2)])
    const active = new AbortController()
    const settings = { maxPages: 2, signal: active.signal }
    const pages = client.history.pages({}, settings)
    await pages.next()
    settings.signal = new AbortController().signal
    active.abort()
    await assert.rejects(pages.next(), { name: 'TransportError', reason: 'aborted' })
    assert.equal(calls.length, 1)
})

test('multi-status order filters retain their indexed keys and values across pages', async (t) => {
    const { client, calls } = await preparePages(t, [numbered(1, 2), numbered(2)])
    const status = ['paid', 'completed']
    const pages = client.history.pages({ filter: { status } }, { maxPages: 2 })
    await pages.next()
    status[0] = 'active'
    await pages.next()
    const first =
        '/api/v3/private/orders?filter%5Bstatus%5D%5B0%5D=paid&filter%5Bstatus%5D%5B1%5D=completed'
    assert.deepEqual(calls, [first, first + '&page=2'])
})
