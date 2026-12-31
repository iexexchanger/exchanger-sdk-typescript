import assert from 'node:assert/strict'
import { createHash, createHmac } from 'node:crypto'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TestContext } from 'node:test'
export const token = 'synthetic-bearer-token'
export const secret = 'synthetic-hmac-secret'
export const meta = {
    request_id: 'typescript-test-request',
    correlation_id: 'typescript-test-correlation',
    timestamp: '2026-12-10T11:00:00Z',
}
/**
 * Starts a loopback-only HTTP fixture on an ephemeral port.
 * The test owns all sockets and closes them even when an assertion fails.
 */
export async function listen(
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

/**
 * Sends the same success envelope for each synthetic result.
 * Captured request data stays out of test output and diagnostics.
 */
export function respond(response: ServerResponse, result: unknown): void {
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify({ state: 0, message: 'OK', result, meta }))
}

/**
 * Constructs an independent expected signature from bytes captured by the HTTP
 * server. This checks the encoded query and body as actually sent over the wire.
 */
export function expectedSignature(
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
