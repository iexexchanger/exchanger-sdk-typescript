import { once } from 'node:events'
import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse } from 'node:http'
import {
    DEFAULT_WEBHOOK_MAX_BODY_BYTES,
    DEFAULT_WEBHOOK_MAX_HEADER_BYTES,
    DEFAULT_WEBHOOK_MAX_HEADER_FIELDS,
    verifyWebhook,
} from '../src/webhook-verifier.js'
import { ExampleInputError, runExample, secretEnv } from './environment.js'

/**
 * Reads a loopback-only bind address for the example server.
 * @returns {{host: string, port: number}}
 */
function listenAddress(): { host: string; port: number } {
    const setting = process.env.IEX_SDK_WEBHOOK_LISTEN ?? '127.0.0.1:8081'
    const segments = /^(127\.0\.0\.1|\[::1\]):([0-9]{1,5})$/.exec(setting)
    const host = segments?.[1]?.replace(/^\[|\]$/g, '')
    const port = Number(segments?.[2])
    if (!host || !(port >= 1 && port <= 65535)) {
        throw new ExampleInputError(
            'IEX_SDK_WEBHOOK_LISTEN must be a numeric loopback address and a valid port.',
        )
    }
    return { host, port }
}

/**
 * Reads raw bytes up to the verifier's limit and keeps the socket available for an HTTP 413.
 * @param {import('node:http').IncomingMessage} request
 * @returns {Promise<Buffer | null>}
 */
async function readBody(request: IncomingMessage): Promise<Buffer | null> {
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        if (!Buffer.isBuffer(chunk)) {
            throw new Error('Expected raw request bytes.')
        }
        length += chunk.byteLength
        if (length > DEFAULT_WEBHOOK_MAX_BODY_BYTES) {
            return null
        }
        chunks.push(chunk)
    }
    return Buffer.concat(chunks, length)
}

/**
 * Rejects the request without keeping its connection available for reuse.
 * @param {import('node:http').ServerResponse} response
 * @param {number} status
 */
function rejectRequest(response: ServerResponse, status: number): void {
    response.writeHead(status, { Connection: 'close' }).end()
}

await runExample(async () => {
    const secret = secretEnv('IEX_SDK_WEBHOOK_SECRET')
    const address = listenAddress()
    const server = createServer(
        {
            headersTimeout: 10_000,
            requestTimeout: 15_000,
            maxHeaderSize: DEFAULT_WEBHOOK_MAX_HEADER_BYTES,
        },
        async (request, response) => {
            if (request.url !== '/webhook') {
                rejectRequest(response, 404)
                return
            }
            if (request.method !== 'POST') {
                response.setHeader('Allow', 'POST')
                rejectRequest(response, 405)
                return
            }
            if (request.rawHeaders.length / 2 > DEFAULT_WEBHOOK_MAX_HEADER_FIELDS) {
                rejectRequest(response, 431)
                return
            }

            try {
                const body = await readBody(request)
                if (body === null) {
                    rejectRequest(response, 413)
                    return
                }

                // Keep separate header values so the verifier can reject duplicates.
                const notification = verifyWebhook(body, request.headersDistinct, { secret })
                if (notification === null) {
                    rejectRequest(response, 401)
                    return
                }

                // A production consumer persists the verified event ID before performing business work.
                response.writeHead(200, { 'Content-Type': 'application/json' })
                response.end(JSON.stringify({ event_id: notification.id, type: notification.type }))
            } catch {
                if (!response.headersSent) {
                    rejectRequest(response, 400)
                } else {
                    response.destroy()
                }
            }
        },
    )

    await once(server.listen(address), 'listening')
    server.on('error', () => {
        process.stderr.write('The local webhook receiver stopped.\n')
        process.exitCode = 1
        server.close()
    })
    process.stdout.write('The local webhook receiver is listening on POST /webhook.\n')
})
