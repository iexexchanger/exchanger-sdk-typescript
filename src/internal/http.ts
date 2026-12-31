import { addAbortListener } from 'node:events'
import { request as httpRequest } from 'node:http'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { ProtocolError, TransportError } from '../errors.js'

/**
 * Immutable request material prepared by the signer. The multipart framing
 * and the original file can be written separately without concatenating them.
 */
export interface Attempt {
    readonly origin: URL
    readonly method: string
    readonly path: string
    readonly headers: Readonly<Record<string, string>>
    readonly chunks: readonly Uint8Array[]
    readonly timeoutMs: number
    readonly maxResponseBytes: number
    readonly signal: AbortSignal | undefined
}

/**
 * A single bounded response, before envelope and resource checks.
 * The buffered bytes still include the exact number spellings sent by the server.
 */
interface Received {
    readonly status: number
    readonly headers: Headers
    readonly bytes: Buffer
}

/**
 * Read headers in original occurrence order. Reject excessive field counts
 * and ambiguity before allowing normalization by the Headers constructor.
 */
function readHeaders(response: IncomingMessage): Headers {
    if (response.rawHeaders.length > 256) {
        throw new ProtocolError('The API response contains too many headers.')
    }
    const headers = new Headers()
    for (let index = 0; index < response.rawHeaders.length; index += 2) {
        const name = response.rawHeaders[index]
        const value = response.rawHeaders[index + 1]
        if (name === undefined || value === undefined) {
            throw new ProtocolError('Malformed HTTP response headers.')
        }
        headers.append(name, value)
    }
    const replay = headers.get('idempotency-replayed')?.toLowerCase()
    // Headers joins repeated fields with commas. Only one unambiguous acknowledgement
    // may identify the response as an original write or a replay.
    if (replay !== undefined && replay !== 'true' && replay !== 'false') {
        throw new ProtocolError('Invalid idempotency replay acknowledgement.')
    }
    if (headers.has('content-encoding') && headers.get('content-encoding')?.toLowerCase() !== 'identity') {
        throw new ProtocolError('Unsupported API response encoding.')
    }
    return headers
}

/**
 * Enforce the byte limit both on a declared content length and while streaming.
 * Disallow redirects, including redirects back to the configured origin.
 */
async function receive(response: IncomingMessage, limit: number): Promise<Received> {
    const status = response.statusCode ?? 0
    if (status >= 300 && status < 400) {
        throw new ProtocolError('The API origin returned a redirect.')
    }
    const headers = readHeaders(response)
    if (Number(headers.get('content-length')) > limit) {
        throw new ProtocolError('The API response exceeds the configured byte limit.')
    }
    const chunks: Buffer[] = []
    let length = 0
    for await (const chunk of response) {
        if (!Buffer.isBuffer(chunk)) {
            throw new ProtocolError('Unexpected HTTP stream encoding.')
        }
        length += chunk.length
        if (length > limit) {
            throw new ProtocolError('The API response exceeds the configured byte limit.')
        }
        chunks.push(chunk)
    }
    if (!response.complete) {
        throw new TransportError('network')
    }
    return { status, headers, bytes: Buffer.concat(chunks, length) }
}

/**
 * Translate platform failures without retaining a cause containing addresses,
 * request headers or remote data. Header overflow is a protocol violation.
 */
function safeFailure(error: unknown): ProtocolError | TransportError {
    if (error instanceof ProtocolError || error instanceof TransportError) {
        return error
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === 'HPE_HEADER_OVERFLOW') {
        return new ProtocolError('The API response headers exceed the byte limit.')
    }
    return new TransportError('network')
}

/**
 * Execute one HTTP request, with one deadline for DNS, connect, upload and
 * response. A peer may reject an upload immediately. A successful response
 * becomes usable only once the full request was written to the socket.
 */
export async function dispatch(attempt: Attempt): Promise<Received> {
    if (attempt.signal?.aborted) {
        throw new TransportError('aborted')
    }
    const connect = attempt.origin.protocol === 'https:' ? httpsRequest : httpRequest
    let request: ClientRequest
    try {
        request = connect(attempt.origin, {
            method: attempt.method,
            path: attempt.path,
            headers: attempt.headers,
            maxHeaderSize: 32_768,
        })
    } catch {
        throw new TransportError('network')
    }
    // Preserve every occurrence within the byte budget for the field count check.
    request.maxHeadersCount = 0
    let timer: NodeJS.Timeout | undefined
    let cancellation: Disposable | undefined

    try {
        return await new Promise<Received>((resolve, reject) => {
            let pendingSuccess: Received | undefined
            if (attempt.signal) {
                // Other libraries can listen on the same signal and stop event propagation.
                // Each pending request must still observe cancellation independently.
                cancellation = addAbortListener(attempt.signal, () => reject(new TransportError('aborted')))
            }
            timer = setTimeout(() => reject(new TransportError('timeout')), attempt.timeoutMs)

            request.on('error', (error) => reject(safeFailure(error)))
            request.once('finish', () => {
                if (pendingSuccess) {
                    resolve(pendingSuccess)
                }
            })
            request.once('close', () => {
                if (!request.writableFinished) {
                    reject(new TransportError('network'))
                }
            })
            request.once('upgrade', (_response, socket) => {
                socket.destroy()
                reject(new ProtocolError('Unexpected HTTP protocol upgrade.'))
            })
            request.once('response', (response) => {
                void receive(response, attempt.maxResponseBytes).then((result) => {
                    if (result.status >= 400 || request.writableFinished) {
                        resolve(result)
                    } else {
                        pendingSuccess = result
                    }
                }, reject)
            })
            for (const chunk of attempt.chunks) {
                request.write(chunk)
            }
            request.end()
        })
    } catch (error) {
        throw safeFailure(error)
    } finally {
        clearTimeout(timer)
        cancellation?.[Symbol.dispose]()
        if (!request.writableFinished || !request.destroyed) {
            request.destroy()
        }
    }
}
