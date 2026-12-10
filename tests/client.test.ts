import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import test from 'node:test'
import type { TestContext } from 'node:test'
import { inspect } from 'node:util'
import { ApiError, Client, ProtocolError, RequestError, TransportError, Upload } from '../src/index.js'
import { normalizeConfig } from '../src/config.js'
import { HttpExecutor } from '../src/internal/transport.js'

const token = 'synthetic-bearer-token'
const secret = 'synthetic-hmac-secret'
const meta = {
    request_id: 'typescript-test-request',
    correlation_id: 'typescript-test-correlation',
    timestamp: '2026-12-10T11:00:00Z',
}
const ping = { status: 'ok', site_name: 'SDK fixture', time: '2026-12-10T11:00:00Z' }

async function listen(
    t: TestContext,
    handler: (request: IncomingMessage, response: ServerResponse) => void,
): Promise<string> {
    const server = createServer(handler)
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    t.after(
        () =>
            new Promise<void>((resolve, reject) => {
                server.close((error) => (error === undefined ? resolve() : reject(error)))
                server.closeAllConnections()
            }),
    )
    const address = server.address()
    assert(address !== null && typeof address !== 'string')
    return `http://127.0.0.1:${address.port}`
}

function respond(response: ServerResponse, result: unknown): void {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ state: 0, message: 'OK', result, meta }))
}

function expectedSignature(
    method: string,
    pathname: string,
    query: string,
    bytes: Uint8Array,
    headers: IncomingMessage['headers'],
): string {
    const digest = createHash('sha256').update(bytes).digest('hex')
    const signingInput = [
        'v2',
        method,
        pathname,
        query,
        digest,
        headers['x-api-timestamp'],
        headers['x-api-nonce'],
        headers['idempotency-key'] ?? '',
    ].join('\n')
    return 'sha256=' + createHmac('sha256', secret).update(signingInput).digest('hex')
}

test('public and private ping use their exact routes and per-request credentials', async (t) => {
    const seen: Array<{ url: string | undefined; headers: IncomingMessage['headers'] }> = []
    const origin = await listen(t, (request, response) => {
        seen.push({ url: request.url, headers: request.headers })
        respond(response, ping)
    })
    const client = new Client({
        origin,
        allowInsecureLoopback: true,
        bearerToken: token,
        hmacSecret: secret,
    })

    assert.deepEqual((await client.platform.ping()).result, ping)
    const options = { locale: 'en', correlationId: 'ping-example', query: { q: 'space & café', page: 2 } }
    assert.deepEqual((await client.platform.privatePing(options)).result, ping)
    await client.platform.privatePing(options)

    const [publicRequest, first, second] = seen
    assert(publicRequest && first && second)
    assert.equal(publicRequest.url, '/api/v3/ping')
    assert.equal(publicRequest.headers.authorization, undefined)
    const path = '/api/v3/private/ping'
    const query = 'page=2&q=space%20%26%20caf%C3%A9'
    assert.equal(first.url, `${path}?${query}`)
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

test('private ping requires both credentials and plain HTTP requires numeric loopback', async () => {
    for (const origin of [
        'http://localhost',
        'http://127.1',
        'https://user:pass@example.test',
        'https://example.test/a/..',
    ]) {
        assert.throws(() => new Client({ origin, allowInsecureLoopback: true }), RequestError)
    }
    const client = new Client({ origin: 'http://127.0.0.1', allowInsecureLoopback: true })
    await assert.rejects(client.platform.privatePing(), RequestError)
})

test('structured API errors expose server diagnostics only through explicit properties', async (t) => {
    const message = 'synthetic remote diagnostic'
    const origin = await listen(t, (_request, response) => {
        response.statusCode = 403
        response.end(
            JSON.stringify({ state: 1, code: 403, message, error: { code: 'scope_denied' }, meta }),
        )
    })

    await assert.rejects(
        new Client({ origin, allowInsecureLoopback: true }).platform.ping(),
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
    const client = new Client({ origin, allowInsecureLoopback: true, maxResponseBytes: 64 })
    await assert.rejects(client.platform.ping(), {
        name: 'ProtocolError',
        message: 'The API origin returned a redirect.',
    })
    assert.equal(requests, 1)
    await assert.rejects(client.platform.ping(), {
        name: 'ProtocolError',
        message: 'The API response exceeds the configured byte limit.',
    })
    assert.equal(requests, 2)
})

test('deadline covers waiting for response headers and caller cancellation before dispatch', async (t) => {
    const origin = await listen(t, () => undefined)
    const client = new Client({ origin, allowInsecureLoopback: true, timeoutMs: 30 })
    await assert.rejects(
        client.platform.ping(),
        (error: unknown) => error instanceof TransportError && error.reason === 'aborted',
    )
    await assert.rejects(client.platform.ping({ signal: AbortSignal.abort() }), TransportError)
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
            if (Buffer.isBuffer(chunk)) chunks.push(chunk)
        })
        request.on('end', () => {
            wire = Buffer.concat(chunks)
            respond(response, { accepted: true })
        })
    })
    const executor = new HttpExecutor(
        normalizeConfig({ origin, bearerToken: token, hmacSecret: secret, allowInsecureLoopback: true }),
    )
    await assert.rejects(executor.upload(uploadPath, file), RequestError)
    const result = await executor.upload<{ accepted: boolean }>(uploadPath, file, {
        idempotencyKey: 'file-example-0001',
    })
    assert.equal(result.result.accepted, true)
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
    const executor = new HttpExecutor(
        normalizeConfig({
            origin,
            bearerToken: token,
            hmacSecret: secret,
            allowInsecureLoopback: true,
            timeoutMs: 3_000,
        }),
    )

    let succeeded = false
    const pending = executor.upload<{ accepted: boolean }>(
        '/private/exchange/orders/synthetic-order/receipts',
        file,
        { idempotencyKey: 'early-success-0001' },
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
        assert.equal(outcome.result.result.accepted, true)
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
                    error: { code: 'upload_too_large' },
                    meta,
                }),
            )
        })
    })
    const executor = new HttpExecutor(
        normalizeConfig({
            origin,
            bearerToken: token,
            hmacSecret: secret,
            allowInsecureLoopback: true,
            timeoutMs: 1_000,
        }),
    )

    await assert.rejects(
        executor.upload('/private/exchange/orders/synthetic-order/receipts', file, {
            idempotencyKey: 'early-reject-0001',
        }),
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
    const executor = new HttpExecutor(
        normalizeConfig({
            origin,
            bearerToken: token,
            hmacSecret: secret,
            allowInsecureLoopback: true,
            timeoutMs: 3_000,
        }),
    )
    const controller = new AbortController()
    const pending = executor.upload('/private/exchange/orders/synthetic-order/receipts', file, {
        idempotencyKey: 'cancel-upload-0001',
        signal: controller.signal,
    })
    await firstChunk
    controller.abort()

    await assert.rejects(
        pending,
        (error: unknown) => error instanceof TransportError && error.reason === 'aborted',
    )
})

test('invalid ping results surface a protocol error instead of a typed success', async (t) => {
    const origin = await listen(t, (_request, response) => respond(response, { status: false }))
    const client = new Client({ origin, allowInsecureLoopback: true })
    await assert.rejects(client.platform.ping(), ProtocolError)
})

test('responses never expose silently rounded integers outside the JavaScript safe range', async (t) => {
    const origin = await listen(t, (_request, response) => {
        const envelope = JSON.stringify({ state: 0, message: 'OK', result: ping, meta })
        response.end(envelope.replace('"status":"ok"', '"status":"ok","remote_id":9007199254740993'))
    })
    const client = new Client({ origin, allowInsecureLoopback: true })
    await assert.rejects(client.platform.ping(), {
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
            if (Buffer.isBuffer(chunk)) chunks.push(chunk)
        })
        request.on('end', () => {
            sent.push({ body: Buffer.concat(chunks), headers: request.headers })
            response.setHeader('Idempotency-Replayed', sent.length === 1 ? 'false' : 'true')
            respond(response, { accepted: true })
        })
    })
    const executor = new HttpExecutor(
        normalizeConfig({ origin, bearerToken: token, hmacSecret: secret, allowInsecureLoopback: true }),
    )
    const rawJson = '{ "route_id": 123, "give_amount": "0.001" }\n'
    const options = { rawJson, idempotencyKey: 'order-test-key-0001' }
    const first = await executor.request('POST', orderPath, true, options)
    const second = await executor.request('POST', orderPath, true, options)
    assert.equal(first.http.headers.get('idempotency-replayed'), 'false')
    assert.equal(second.http.headers.get('idempotency-replayed'), 'true')
    assert.equal(sent.length, 2)
    for (const { body, headers } of sent) {
        assert.equal(body.toString(), rawJson)
        assert.equal(headers['idempotency-key'], options.idempotencyKey)
        assert.equal(
            headers['x-api-signature'],
            expectedSignature('POST', '/api/v3' + orderPath, '', body, headers),
        )
    }
    assert.notEqual(sent[0]?.headers['x-api-nonce'], sent[1]?.headers['x-api-nonce'])
})
