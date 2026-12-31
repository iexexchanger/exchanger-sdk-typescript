import assert from 'node:assert/strict'
import { expectedSignature, listen, meta, respond, secret, token } from './support/http.js'
import type { IncomingMessage } from 'node:http'
import test from 'node:test'
import { inspect } from 'node:util'
import { ApiError, ProtocolError, InputError, TransportError } from '../src/errors.js'
import { Exchanger } from '../src/index.js'
import { Session } from '../src/internal/session.js'
import { operations } from '../src/internal/operations.js'
import { Upload } from '../src/protocol.js'

/**
 * Assert the transport fixture independently of the domain-specific decoders.
 * The boolean marker confirms that the entire success envelope reached this callback.
 */
function acknowledge(value: unknown): { accepted: boolean } {
    assert(
        value !== null &&
            typeof value === 'object' &&
            'accepted' in value &&
            typeof value.accepted === 'boolean',
    )
    return { accepted: value.accepted }
}

/**
 * Reject an unexpected health check response before exposing its fields.
 * An invalid status exercises the failure path after transport and envelope validation.
 */
function decodePing(value: unknown): unknown {
    if (!value || typeof value !== 'object' || !('status' in value) || value.status !== 'ok') {
        throw new ProtocolError('Invalid ping fixture.')
    }
    return value
}

const ping = { status: 'ok', site_name: 'SDK fixture', time: '2026-12-10T11:00:00Z' }

test('public and private ping use their exact routes and per-request credentials', async (t) => {
    const seen: Array<{ url: string | undefined; headers: IncomingMessage['headers'] }> = []
    const origin = await listen(t, (request, response) => {
        seen.push({ url: request.url, headers: request.headers })
        respond(response, ping)
    })
    const client = new Session({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })

    assert.deepEqual((await client.send(operations.systemCheck, {}, decodePing)).data, ping)
    const options = { locale: 'en', correlationId: 'ping-example' }
    assert.deepEqual((await client.send(operations.systemAuthenticate, options, decodePing)).data, ping)
    await client.send(operations.systemAuthenticate, options, decodePing)

    const [publicRequest, first, second] = seen
    assert(publicRequest && first && second)
    assert.equal(publicRequest.url, '/api/v3/ping')
    assert.equal(publicRequest.headers.authorization, undefined)
    const path = '/api/v3/private/ping'
    const query = ''
    assert.equal(first.url, path)
    assert.equal(first.headers.authorization, `Bearer ${token}`)
    assert.equal(first.headers['x-api-signature-version'], 'v2')
    assert.equal(first.headers['x-locale'], 'en')
    assert.equal(first.headers['x-correlation-id'], 'ping-example')
    assert.match(String(first.headers['x-api-timestamp']), /^\d{10}$/u)
    assert.match(String(first.headers['x-api-nonce']), /^[0-9a-f]{32}$/u)
    assert.notEqual(first.headers['x-api-nonce'], second.headers['x-api-nonce'])
    assert.equal(
        first.headers['x-api-signature'],
        expectedSignature('GET', path, query, new Uint8Array(), first.headers),
    )
    assert(!inspect(client).includes(secret))
    assert(!JSON.stringify(client).includes(token))
})

test('a call can override the connection language without changing later requests', async (t) => {
    const languages: Array<string | string[] | undefined> = []
    const origin = await listen(t, (request, response) => {
        languages.push(request.headers['x-locale'])
        respond(response, ping)
    })
    const settings = { origin, allowInsecureLoopback: true, locale: 'en' }
    const client = new Exchanger(settings)
    settings.locale = 'de'
    const system = client.system

    await system.check()
    await system.check({ locale: 'fr-CA' })
    await system.check()

    assert.deepEqual(languages, ['en', 'fr-CA', 'en'])
    assert.throws(() => new Exchanger({ ...settings, locale: 'bad locale' }), InputError)
    await assert.rejects(system.check({ locale: 'bad locale' }), InputError)
    assert.equal(languages.length, 3)
})

test('private ping requires both credentials and plain HTTP requires numeric loopback', async () => {
    for (const origin of [
        'http://localhost',
        'http://127.1',
        'https://user:pass@example.test',
        'https://example.test/a/..',
    ]) {
        assert.throws(() => new Session({ origin, allowInsecureLoopback: true }), InputError)
    }
    const client = new Session({ origin: 'http://127.0.0.1', allowInsecureLoopback: true })
    await assert.rejects(client.send(operations.systemAuthenticate, {}, decodePing), InputError)
})

test('structured API errors expose server diagnostics only through explicit properties', async (t) => {
    const message = 'synthetic remote diagnostic'
    const origin = await listen(t, (_request, response) => {
        response.statusCode = 403
        response.end(
            JSON.stringify({
                state: 1,
                code: 403,
                message,
                error: { code: 'scope_denied', details: null },
                meta,
            }),
        )
    })

    await assert.rejects(
        new Session({ origin, allowInsecureLoopback: true }).send(operations.systemCheck, {}, decodePing),
        (error: unknown) => {
            assert(error instanceof ApiError)
            assert.equal(error.status, 403)
            assert.equal(error.code, 'scope_denied')
            assert.equal(error.localizedMessage, message)
            assert(!inspect(error).includes(message))
            assert(!JSON.stringify(error).includes(message))
            return true
        },
    )
})

test('transport limits cover chunked bodies and reject redirects before another request', async (t) => {
    let requests = 0
    const origin = await listen(t, (_request, response) => {
        ++requests
        if (requests === 1) {
            response.writeHead(302, { location: '/api/v3/ping' }).end()
        } else {
            response.write('x'.repeat(40))
            response.end('x'.repeat(40))
        }
    })
    const client = new Session({ origin, allowInsecureLoopback: true, maxResponseBytes: 64 })
    await assert.rejects(client.send(operations.systemCheck, {}, decodePing), {
        name: 'ProtocolError',
        message: 'The API origin returned a redirect.',
    })
    assert.equal(requests, 1)
    await assert.rejects(client.send(operations.systemCheck, {}, decodePing), {
        name: 'ProtocolError',
        message: 'The API response exceeds the configured byte limit.',
    })
    assert.equal(requests, 2)
})

test('deadline covers waiting for response headers and caller cancellation before dispatch', async (t) => {
    const origin = await listen(t, () => undefined)
    const client = new Session({ origin, allowInsecureLoopback: true, timeoutMs: 30 })
    await assert.rejects(
        client.send(operations.systemCheck, {}, decodePing),
        (error: unknown) => error instanceof TransportError && error.reason === 'timeout',
    )
    await assert.rejects(
        client.send(operations.systemCheck, { signal: AbortSignal.abort() }, decodePing),
        TransportError,
    )
})

test('native multipart streams an immutable snapshot and signs only the original file bytes', async (t) => {
    const original = Buffer.from('typescript-file-sample\n')
    const callerBytes = Buffer.from(original)
    const file = new Upload('receipt.txt', callerBytes, 'text/plain')
    callerBytes.fill(0)
    let capturedHeaders: IncomingMessage['headers'] = {}
    let wire = Buffer.alloc(0)
    const uploadPath = '/private/exchange/orders/synthetic-order/receipts'
    const origin = await listen(t, (request, response) => {
        capturedHeaders = request.headers
        const chunks: Buffer[] = []
        request.on('data', (chunk: unknown) => {
            if (Buffer.isBuffer(chunk)) {
                chunks.push(chunk)
            }
        })
        request.on('end', () => {
            wire = Buffer.concat(chunks)
            respond(response, { accepted: true })
        })
    })
    const executor = new Session({ origin, credentials: { token, secret }, allowInsecureLoopback: true })
    await assert.rejects(
        executor.send(
            operations.paymentsAttachReceipt,
            { path: { order: 'synthetic-order' }, file },
            acknowledge,
        ),
        InputError,
    )
    const result = await executor.send(
        operations.paymentsAttachReceipt,
        { path: { order: 'synthetic-order' }, file, key: 'file-example-0001' },
        acknowledge,
    )
    assert.equal(result.data.accepted, true)
    assert.equal(capturedHeaders['content-length'], String(wire.length))
    assert.match(String(capturedHeaders['content-type']), /^multipart\/form-data; boundary=iex-/u)
    assert.match(wire.toString(), /name="file"; filename="receipt.txt"\r\nContent-Type: text\/plain/u)
    assert(wire.includes(original))
    assert.equal(
        capturedHeaders['x-api-signature'],
        expectedSignature('POST', '/api/v3' + uploadPath, '', original, capturedHeaders),
    )
    assert(!inspect(file).includes('receipt.txt'))
})

test('multipart does not accept early success before its request body finishes writing', async (t) => {
    const file = new Upload('large-receipt.bin', new Uint8Array(8 * 1024 * 1024))
    let receivedBytes = 0
    let pausedRequest: IncomingMessage | undefined
    let firstChunkReceived: (() => void) | undefined
    const firstChunk = new Promise<void>((resolve) => {
        firstChunkReceived = resolve
    })
    const origin = await listen(t, (request, response) => {
        request.on('data', (chunk: Buffer) => {
            receivedBytes += chunk.length
            if (pausedRequest === undefined) {
                pausedRequest = request
                request.pause()
                response.shouldKeepAlive = true
                response.setHeader('Connection', 'keep-alive')
                respond(response, { accepted: true })
                firstChunkReceived?.()
            }
        })
    })
    const executor = new Session({
        origin,
        credentials: { token, secret },
        allowInsecureLoopback: true,
        timeoutMs: 3_000,
    })

    let succeeded = false
    const pending = executor.send(
        operations.paymentsAttachReceipt,
        { path: { order: 'synthetic-order' }, file, key: 'early-success-0001' },
        acknowledge,
    )
    void pending.then(
        () => {
            succeeded = true
        },
        () => undefined,
    )
    await firstChunk
    try {
        assert(receivedBytes < file.size)
        await new Promise<void>((resolve) => setTimeout(resolve, 50))
        assert.equal(succeeded, false, 'upload resolved while its request body was paused')
    } finally {
        pausedRequest?.resume()
    }
    const outcome = await pending.then(
        (result) => ({ kind: 'success' as const, result }),
        (error: unknown) => ({ kind: 'failure' as const, error }),
    )
    if (outcome.kind === 'success') {
        assert.equal(outcome.result.data.accepted, true)
    } else {
        assert(outcome.error instanceof TransportError)
    }
})

test('multipart early API rejection is surfaced without waiting for the unsent file', async (t) => {
    const file = new Upload('large-receipt.bin', new Uint8Array(8 * 1024 * 1024))
    const origin = await listen(t, (request, response) => {
        request.once('data', () => {
            request.pause()
            response.shouldKeepAlive = true
            response.writeHead(413, {
                'Content-Type': 'application/json',
                Connection: 'keep-alive',
            })
            response.end(
                JSON.stringify({
                    state: 1,
                    code: 413,
                    message: 'File exceeds installation limit',
                    error: { code: 'upload_too_large', details: null },
                    meta,
                }),
            )
        })
    })
    const executor = new Session({
        origin,
        credentials: { token, secret },
        allowInsecureLoopback: true,
        timeoutMs: 1_000,
    })

    await assert.rejects(
        executor.send(
            operations.paymentsAttachReceipt,
            { path: { order: 'synthetic-order' }, file, key: 'early-reject-0001' },
            acknowledge,
        ),
        (error: unknown) =>
            error instanceof ApiError && error.status === 413 && error.code === 'upload_too_large',
    )
})

test('caller cancellation interrupts a paused multipart upload', async (t) => {
    const file = new Upload('large-receipt.bin', new Uint8Array(8 * 1024 * 1024))
    let firstChunkReceived: (() => void) | undefined
    const firstChunk = new Promise<void>((resolve) => {
        firstChunkReceived = resolve
    })
    const origin = await listen(t, (request) => {
        request.once('data', () => {
            request.pause()
            firstChunkReceived?.()
        })
    })
    const executor = new Session({
        origin,
        credentials: { token, secret },
        allowInsecureLoopback: true,
        timeoutMs: 3_000,
    })
    const controller = new AbortController()
    const pending = executor.send(
        operations.paymentsAttachReceipt,
        { path: { order: 'synthetic-order' }, file, key: 'cancel-upload-0001', signal: controller.signal },
        acknowledge,
    )
    await firstChunk
    controller.abort()

    await assert.rejects(
        pending,
        (error: unknown) => error instanceof TransportError && error.reason === 'aborted',
    )
})

test('invalid ping results surface a protocol error instead of a typed success', async (t) => {
    const origin = await listen(t, (_request, response) => respond(response, { status: false }))
    const client = new Session({ origin, allowInsecureLoopback: true })
    await assert.rejects(client.send(operations.systemCheck, {}, decodePing), ProtocolError)
})

test('responses never expose silently rounded integers outside the JavaScript safe range', async (t) => {
    const origin = await listen(t, (_request, response) => {
        const envelope = JSON.stringify({ state: 0, message: 'OK', result: ping, meta })
        response.end(envelope.replace('"status":"ok"', '"status":"ok","remote_id":9007199254740993'))
    })
    const client = new Session({ origin, allowInsecureLoopback: true })
    await assert.rejects(client.send(operations.systemCheck, {}, decodePing), {
        name: 'ProtocolError',
        message: 'The API response contains a number outside the supported range.',
    })
})

test('serialized order retries keep exactly the same JSON bytes and key while renewing the signature', async (t) => {
    const sent: Array<{ body: Buffer; headers: IncomingMessage['headers'] }> = []
    const orderPath = '/private/exchange/orders'
    const origin = await listen(t, (request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: unknown) => {
            if (Buffer.isBuffer(chunk)) {
                chunks.push(chunk)
            }
        })
        request.on('end', () => {
            sent.push({ body: Buffer.concat(chunks), headers: request.headers })
            response.setHeader('Idempotency-Replayed', sent.length === 1 ? 'false' : 'true')
            respond(response, { accepted: true })
        })
    })
    const executor = new Session({ origin, credentials: { token, secret }, allowInsecureLoopback: true })
    const rawJson = '{ "route_id": 123, "give_amount": "0.001" }\n'
    const options = { body: rawJson, key: 'order-test-key-0001' }
    const first = await executor.send(operations.exchangeSubmit, options, acknowledge)
    const second = await executor.send(operations.exchangeSubmit, options, acknowledge)
    assert.equal(first.headers.get('idempotency-replayed'), 'false')
    assert.equal(second.headers.get('idempotency-replayed'), 'true')
    assert.equal(first.replayed, false)
    assert.equal(second.replayed, true)
    assert.equal(sent.length, 2)
    for (const { body, headers } of sent) {
        assert.equal(body.toString(), rawJson)
        assert.equal(headers['idempotency-key'], options.key)
        assert.equal(
            headers['x-api-signature'],
            expectedSignature('POST', '/api/v3' + orderPath, '', body, headers),
        )
    }
    assert.notEqual(sent[0]?.headers['x-api-nonce'], sent[1]?.headers['x-api-nonce'])
})

test('invalid request keys, headers and saved JSON are rejected before the first socket opens', async (t) => {
    let requests = 0
    const origin = await listen(t, (_request, response) => {
        requests++
        respond(response, { accepted: true })
    })
    const session = new Session({ origin, credentials: { token, secret }, allowInsecureLoopback: true })
    const key = 'fresh-operation-0001'
    const body = { route_id: 1, amount: '1.000000000000000001' }
    for (const invalid of [
        undefined,
        '',
        'abcd',
        ' leading-space',
        'ending-space ',
        'key-test\n',
        'é-operation',
        'a'.repeat(192),
    ]) {
        const binding = invalid === undefined ? { body } : { body, key: invalid }
        await assert.rejects(session.send(operations.exchangeSubmit, binding, acknowledge), InputError)
        await assert.rejects(session.send(operations.payoutsRequest, binding, acknowledge), InputError)
    }
    for (const raw of [
        '',
        'null',
        '[]',
        '{"id":9007199254740993}',
        '{"id":1,"\\u0069d":2}',
        '{"value":"\\ud800"}',
        '{"value":1e-500}',
        '{"value":"' + 'a'.repeat(1_048_576) + '"}',
    ]) {
        await assert.rejects(
            session.send(operations.exchangeSubmit, { body: raw, key }, acknowledge),
            InputError,
        )
    }
    for (const options of [
        { locale: 'en\r\nX-Other: value' },
        { correlationId: 'bad\n' },
        { correlationId: 'a'.repeat(129) },
        { body: {}, key },
        { file: new Upload('image.png', Buffer.from('test')) },
    ]) {
        await assert.rejects(session.send(operations.systemCheck, options, decodePing), InputError)
    }
    assert.equal(requests, 0)
})

test('the signer uses the final escaped path and indexed query without a URL round trip', async (t) => {
    const captured: Array<{ path: string; headers: IncomingMessage['headers'] }> = []
    const origin = await listen(t, (request, response) => {
        captured.push({ path: request.url ?? '', headers: request.headers })
        respond(response, { accepted: true })
    })
    const credentials = { token, secret }
    const session = new Session({ origin, credentials, allowInsecureLoopback: true })
    credentials.token = 'another-identity'
    credentials.secret = 'another-secret'
    const path = '/api/v3/private/exchange/orders/a%2Fb%27%20%C3%A9%25'
    const query = 'filter%5Bkey%5D%5B0%5D=%2B&filter%5Bkey%5D%5B1%5D=a%20b&sort=-id'
    await session.send(
        operations.ordersFind,
        {
            path: { order: "a/b' é%" },
            query: { sort: '-id', filter: { key: ['+', 'a b'] } },
        },
        acknowledge,
    )
    assert.equal(captured.length, 1)
    const [request] = captured
    assert(request)
    assert.equal(request.path, path + '?' + query)
    assert.equal(request.headers.authorization, 'Bearer ' + token)
    assert.equal(
        request.headers['x-api-signature'],
        expectedSignature('GET', path, query, Buffer.alloc(0), request.headers),
    )
})

test('a structured JSON write signs the actual UTF-8 bytes with the exact operation key', async (t) => {
    const received: Array<{ body: Buffer; headers: IncomingMessage['headers'] }> = []
    const origin = await listen(t, (request, response) => {
        const chunks: Buffer[] = []
        request.on('data', (chunk: Buffer) => chunks.push(chunk))
        request.on('end', () => {
            received.push({ body: Buffer.concat(chunks), headers: request.headers })
            respond(response, { accepted: true })
        })
    })
    const session = new Session({ origin, credentials: { token, secret }, allowInsecureLoopback: true })
    const body = { currency_id: 7, amount: '12.345678901234567890', wallet: 'A café' }
    for (const key of ['A_b.1:-2', 'A'.repeat(191)]) {
        await session.send(operations.payoutsRequest, { body, key }, acknowledge)
        const request = received.at(-1)
        assert(request)
        assert.equal(request.body.toString(), JSON.stringify(body))
        assert.equal(request.headers['content-length'], String(request.body.byteLength))
        assert.equal(request.headers['content-type'], 'application/json')
        assert.equal(request.headers['idempotency-key'], key)
        assert.equal(
            request.headers['x-api-signature'],
            expectedSignature('POST', '/api/v3/private/partner/payouts', '', request.body, request.headers),
        )
    }
    assert.equal(received.length, 2)
})

test('response limits apply to declared bytes, header count and aggregate header length', async (t) => {
    let requests = 0
    const origin = await listen(t, (_request, response) => {
        requests++
        if (requests === 1) {
            response.writeHead(200, { 'Content-Length': '9999999' })
            response.flushHeaders()
            return
        }
        if (requests === 2) {
            for (let index = 0; index < 129; index++) {
                response.setHeader('X-Budget-' + index, '1')
            }
        } else {
            response.setHeader('X-Budget', 'a'.repeat(33_000))
        }
        respond(response, ping)
    })
    const session = new Session({ origin, allowInsecureLoopback: true, timeoutMs: 1000 })
    for (let index = 0; index < 3; index++) {
        await assert.rejects(session.send(operations.systemCheck, {}, decodePing), ProtocolError)
    }
    assert.equal(requests, 3)
})

test('partial and cancelled exchanges report only a stable transport reason', async (t) => {
    const aborted = new AbortController()
    let requests = 0
    const origin = await listen(t, (_request, response) => {
        requests++
        response.write('{"state":0')
        if (requests === 1) {
            response.destroy()
        } else {
            aborted.abort(new Error(secret))
        }
    })
    const client = new Session({ origin, allowInsecureLoopback: true, timeoutMs: 1000 })
    for (const reason of ['network', 'aborted']) {
        await assert.rejects(
            client.send(operations.systemCheck, { signal: aborted.signal }, decodePing),
            (error: unknown) => {
                assert(error instanceof TransportError)
                assert.equal(error.reason, reason)
                assert(!inspect(error).includes(secret))
                assert(!JSON.stringify(error).includes(secret))
                return true
            },
        )
    }
    assert.equal(requests, 2)
})

test('origin and upload limits are checked before network calls', () => {
    const origin = 'https://example.test'
    for (const options of [
        { origin: 'http://127.0.0.1:8080' },
        { origin: 'http://[::1]' },
        { origin: 'https://example.test/?auth=private' },
        { origin: 'https://example.test#fragment' },
        { origin, credentials: { token: '', secret } },
        { origin, credentials: { token, secret: '' } },
        { origin, credentials: { token: 'invalid\r\nvalue', secret } },
        { origin, timeoutMs: 2_147_483_648 },
        { origin, maxResponseBytes: 0 },
    ]) {
        assert.throws(() => new Session(options), InputError)
    }
    assert.doesNotThrow(() => new Session({ origin: 'http://[::1]:8080', allowInsecureLoopback: true }))
    const body = Uint8Array.of(7, 8, 9)
    for (const name of ['', '..', '../file', 'a\\b', 'fake"\r\nname', '\ud800']) {
        assert.throws(() => new Upload(name, body), InputError)
    }
    assert.throws(() => new Upload('file', body, 'text/plain\r\n'), InputError)
    assert.throws(() => new Upload('file', new Uint8Array(0)), InputError)
    assert.throws(() => new Upload('file', new Uint8Array(16 * 1024 * 1024 + 1)), InputError)
    const file = new Upload('file', body.subarray(1))
    file.bytes.fill(0)
    assert.deepEqual(Array.from(file.bytes), [8, 9])
    assert.equal(file.size, 2)
})

test('reply metadata, nested secrets and reusable route snapshots have separate serialization policies', async (t) => {
    const checkoutUrl = 'https://checkout.example.test/opaque-customer-value'
    const snapshot = {
        route_id: 7,
        hash: 'a'.repeat(64),
        expiry_signature: 'b'.repeat(64),
        extensions: { rate: '1.00000000000000000001' },
    }
    const result = { payments: [{ url: checkoutUrl }], snapshot }
    const payload = {
        state: 0,
        message: 'Private message',
        result,
        meta: { ...meta, custom: { trace: 'extension' } },
    }
    const raw = ' ' + JSON.stringify(payload) + '\n'
    const origin = await listen(t, (_request, response) => {
        response.writeHead(201, { 'Content-Type': 'application/json', 'Idempotency-Replayed': 'true' })
        response.end(raw)
    })
    const client = new Session({ origin, allowInsecureLoopback: true, credentials: { token, secret } })
    const reply = await client.send(
        operations.exchangeSubmit,
        {
            key: 'response-snapshot-0001',
            body: { route_id: 7, amount: '10' },
        },
        (value) => {
            assert.deepEqual(value, result)
            return value
        },
    )
    assert.equal(reply.status, 201)
    assert.equal(reply.message, payload.message)
    assert.deepEqual(reply.meta.custom, payload.meta.custom)
    assert.equal(reply.raw, raw)
    reply.headers.set('Idempotency-Replayed', 'false')
    assert(reply.replayed)
    assert.equal(reply.data.payments[0]?.url, checkoutUrl)
    assert.equal(JSON.stringify(reply.data.snapshot), JSON.stringify(snapshot))
    for (const item of [reply, reply.data, reply.data.payments, reply.data.payments[0]]) {
        assert(!inspect(item).includes(checkoutUrl))
        assert(!JSON.stringify(item).includes(checkoutUrl))
    }
})

test('API errors require a machine code and an explicit details object or null', async (t) => {
    const failures = [
        { code: 'remote_failure' },
        { code: 'remote_failure', details: [] },
        { type: 'remote_failure', details: null },
        { code: 'future_code', details: null },
    ]
    const origin = await listen(t, (_request, response) => {
        response.writeHead(422)
        response.end(
            JSON.stringify({ state: 1, code: 422, message: 'Rejected', error: failures.shift(), meta }),
        )
    })
    const { system } = new Exchanger({ origin, allowInsecureLoopback: true })
    for (let index = 0; index < 3; index++) {
        await assert.rejects(system.check(), ProtocolError)
    }
    await assert.rejects(system.check(), (error: unknown) => {
        assert.ok(error instanceof ApiError)
        assert.equal(error.code, 'future_code')
        assert.equal(error.details, null)
        return true
    })
})

test('private rejection data is available to the caller without appearing in routine error output', async (t) => {
    const details = { fields: { wallet: ['synthetic-wallet-diagnostic'] }, reason: 'validation' }
    const raw = JSON.stringify({
        state: 1,
        code: 422,
        message: 'remote explanation',
        error: { code: 'validation_failed', details },
        meta,
    })
    const origin = await listen(t, (_request, response) => {
        response.writeHead(422, { 'X-Request-Id': meta.request_id })
        response.end(raw)
    })
    const client = new Session({ origin, allowInsecureLoopback: true })
    await assert.rejects(client.send(operations.systemCheck, {}, decodePing), (error: unknown) => {
        assert(error instanceof ApiError)
        assert.equal(error.raw, raw)
        assert.deepEqual(error.details, details)
        assert.equal(error.meta.request_id, meta.request_id)
        assert.equal(error.headers.get('x-request-id'), meta.request_id)
        assert(!inspect(error).includes('synthetic-wallet-diagnostic'))
        assert(!JSON.stringify(error).includes('remote explanation'))
        return true
    })
})

test('a shared abort signal cancels its own requests even if an earlier listener stops propagation', async (t) => {
    const controller = new AbortController()
    controller.signal.addEventListener('abort', (event) => event.stopImmediatePropagation())
    const active: string[] = []
    const origin = await listen(t, (request, response) => {
        const id = request.headers['x-correlation-id']
        assert.equal(typeof id, 'string')
        if (id !== 'unrelated') {
            active.push(String(id))
            if (active.length === 2) controller.abort(new Error(secret))
        } else {
            respond(response, ping)
        }
    })
    const { system } = new Exchanger({ origin, allowInsecureLoopback: true, timeoutMs: 1000 })
    const interrupted = ['first', 'second'].map((correlationId) =>
        assert.rejects(system.check({ correlationId, signal: controller.signal }), {
            name: 'TransportError',
            reason: 'aborted',
        }),
    )
    const unaffected = system.check({ correlationId: 'unrelated' })
    await Promise.all(interrupted)
    assert.deepEqual((await unaffected).data, ping)
    assert.deepEqual(active.sort(), ['first', 'second'])
})

test('ambiguous replay acknowledgements cannot be reported as a new operation', async (t) => {
    const acknowledgements = [['true', 'true'], ['true', 'false'], ['invalid'], ['TRUE'], ['False']]
    const origin = await listen(t, (_request, response) => {
        const values = acknowledgements.shift()
        assert(values)
        response.setHeader('Idempotency-Replayed', values)
        respond(response, { accepted: true })
    })
    const session = new Session({ origin, allowInsecureLoopback: true, credentials: { token, secret } })
    const parts = { body: { route_id: 1, amount: '1' }, key: 'saved-order-key' }
    for (let attempt = 0; attempt < 3; attempt++) {
        await assert.rejects(session.send(operations.exchangeSubmit, parts, acknowledge), ProtocolError)
    }
    assert.equal((await session.send(operations.exchangeSubmit, parts, acknowledge)).replayed, true)
    assert.equal((await session.send(operations.exchangeSubmit, parts, acknowledge)).replayed, false)
})

test('upload copies have dedicated storage and never consult caller conversion hooks', () => {
    let conversions = 0
    const input = Uint8Array.of(1, 2, 3)
    Object.defineProperty(input, 'valueOf', {
        value: () => {
            conversions++
            return Uint8Array.of(9)
        },
    })
    const upload = new Upload('document.bin', input)
    input.fill(0)
    assert.equal(conversions, 0)
    assert.deepEqual(Array.from(upload.bytes), [1, 2, 3])
    assert.equal(upload.bytes.buffer.byteLength, upload.size)
    const large = new Uint8Array(16 * 1024 * 1024 + 1)
    Object.defineProperty(large, 'byteLength', { value: 1 })
    assert.throws(() => new Upload('document.bin', large), InputError)
})
