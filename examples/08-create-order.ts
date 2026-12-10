import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { ExampleInputError, printFields, requiredEnv, runExample } from './environment.js'
import { createClient } from './example-client.js'

const maximumBodyBytes = 1_048_576

/**
 * Reads a bounded UTF-8 JSON object from a regular file and returns its original text.
 * @param {string} filename
 * @returns {Promise<string>}
 */
async function readOrderBody(filename: string): Promise<string> {
    try {
        // Reject pipes and devices before reading to keep the byte limit useful.
        const file = await open(filename, constants.O_RDONLY | constants.O_NONBLOCK)
        try {
            if (!(await file.stat()).isFile()) {
                throw new ExampleInputError('The prepared order path must refer to a regular file.')
            }

            const chunks: Buffer[] = []
            let bytesRead = 0
            while (bytesRead <= maximumBodyBytes) {
                const chunk = Buffer.alloc(Math.min(8192, maximumBodyBytes + 1 - bytesRead))
                const result = await file.read(chunk)
                if (result.bytesRead === 0) {
                    break
                }
                bytesRead += result.bytesRead
                chunks.push(chunk.subarray(0, result.bytesRead))
            }
            if (bytesRead > maximumBodyBytes) {
                throw new ExampleInputError('The prepared order body must be at most 1 MiB.')
            }

            const body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
                Buffer.concat(chunks, bytesRead),
            )
            const input: unknown = JSON.parse(body)
            if (input === null || typeof input !== 'object' || Array.isArray(input)) {
                throw new ExampleInputError('The prepared order body must contain a JSON object.')
            }
            return body
        } finally {
            await file.close()
        }
    } catch (error) {
        if (error instanceof ExampleInputError) {
            throw error
        }
        throw new ExampleInputError(
            'The prepared order file must be readable and contain valid UTF-8 JSON.',
        )
    }
}

await runExample(async () => {
    if (process.env.IEX_SDK_ALLOW_WRITES !== '1') {
        throw new ExampleInputError('Set IEX_SDK_ALLOW_WRITES=1 to create an order.')
    }

    const filename = requiredEnv('IEX_SDK_ORDER_BODY_FILE')
    const key = requiredEnv('IEX_SDK_IDEMPOTENCY_KEY')
    const body = await readOrderBody(filename)

    // Retry with this same body and operation key if the server outcome is unknown.
    const {
        result: { order },
        meta,
        http,
    } = await createClient(true).orders.create(body, key)
    printFields({
        public_id: order.public_id,
        request_id: meta.request_id,
        idempotency_replayed: http.headers.get('Idempotency-Replayed') === 'true',
    })
})
