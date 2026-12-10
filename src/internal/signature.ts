import { createHash, createHmac, randomBytes } from 'node:crypto'

/** Returns the canonical lowercase SHA-256 digest for exact wire bytes. */
export function sha256(bytes: Uint8Array): string {
    return createHash('sha256').update(bytes).digest('hex')
}

/** Signs the eight-line HMAC v2 message, including the empty final key when absent. */
export function signatureV2(
    method: string,
    path: string,
    query: string,
    digest: string,
    timestamp: string,
    nonce: string,
    idempotencyKey: string,
    secret: string,
): string {
    const canonical = ['v2', method, path, query, digest, timestamp, nonce, idempotencyKey].join('\n')
    return `sha256=${createHmac('sha256', secret).update(canonical, 'utf8').digest('hex')}`
}

/** Adds credentials and a fresh nonce before dispatch on the configured origin. */
export function sign(
    headers: Record<string, string>,
    method: string,
    path: string,
    query: string,
    digest: string,
    credentials: { bearerToken: string; hmacSecret: string },
    idempotencyKey: string,
): void {
    const timestamp = String(Math.floor(Date.now() / 1000))
    const nonce = randomBytes(16).toString('hex')
    headers['Authorization'] = `Bearer ${credentials.bearerToken}`
    headers['X-Api-Signature-Version'] = 'v2'
    headers['X-Api-Timestamp'] = timestamp
    headers['X-Api-Nonce'] = nonce
    headers['X-Api-Signature'] = signatureV2(
        method,
        path,
        query,
        digest,
        timestamp,
        nonce,
        idempotencyKey,
        credentials.hmacSecret,
    )
}
