import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import {
    DEFAULT_WEBHOOK_MAX_BODY_BYTES,
    DEFAULT_WEBHOOK_MAX_HEADER_BYTES,
    verifyWebhook,
} from '../src/webhook-verifier.js'
import { run, setting, UsageError } from './cli.js'

/**
 * Accept an explicit loopback address and TCP port only. This sample server
 * has no TLS configuration and must stay on the local machine.
 */
function listenAddress(): { host: string; port: number } {
    const input = process.env.IEX_SDK_WEBHOOK_LISTEN ?? '127.0.0.1:8081'
    const separator = input.lastIndexOf(':')
    const address = input.slice(0, separator)
    const port = input.slice(separator + 1)
    if (
        (address !== '[::1]' && !(address.startsWith('127.') && isIPv4(address))) ||
        !/^[1-9][0-9]{0,4}$/.test(port) ||
        Number(port) > 65535
    ) {
        throw new UsageError('Use a numeric loopback host and port in IEX_SDK_WEBHOOK_LISTEN.')
    }
    return { host: address === '[::1]' ? '::1' : address, port: Number(port) }
}

/**
 * Authenticate one bounded delivery before responding. Preserve repeated
 * header values and the unparsed body so verification sees the original data.
 */
async function receive(request: IncomingMessage, response: ServerResponse, secret: string): Promise<void> {
    response.setHeader('Connection', 'close')
    if (request.url !== '/webhook') {
        response.writeHead(404).end()
        return
    }
    if (request.method !== 'POST') {
        response.writeHead(405, { Allow: 'POST' }).end()
        return
    }

    const parts: Buffer[] = []
    let size = 0
    for await (const part of request.iterator({ destroyOnReturn: false })) {
        if (!Buffer.isBuffer(part) || size + part.length > DEFAULT_WEBHOOK_MAX_BODY_BYTES) {
            response.writeHead(413).end()
            return
        }
        parts.push(part)
        size += part.length
    }
    const event = verifyWebhook(Buffer.concat(parts), request.headersDistinct, { secret })
    if (event === null) {
        response.writeHead(401).end()
        return
    }

    // Production receivers must durably deduplicate event IDs before applying changes.
    response.writeHead(200, { 'Content-Type': 'application/json' })
    response.end(JSON.stringify({ id: event.id, type: event.type }))
}

/**
 * Serve POST /webhook with the subscription secret alone. A successful response
 * acknowledges an authenticated event without performing any business action.
 * Reject other routes and methods before reading the notification body.
 */
await run(async () => {
    const secret = setting('IEX_SDK_WEBHOOK_SECRET')
    const address = listenAddress()
    const server = createServer(
        { maxHeaderSize: DEFAULT_WEBHOOK_MAX_HEADER_BYTES, headersTimeout: 5000, requestTimeout: 15000 },
        (request, response) => {
            receive(request, response, secret).catch(() => {
                response.writeHead(400).end()
            })
        },
    )
    // Pass every parsed header to the verifier instead of truncating duplicates.
    server.maxHeadersCount = 0
    server.on('error', () => {
        console.error('Unable to serve the local webhook endpoint.')
        process.exitCode = 1
    })
    server.listen(address)
})
