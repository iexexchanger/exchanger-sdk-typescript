import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { connect } from './connection.js'
import { run, setting, UsageError } from './cli.js'

/**
 * Read one saved request, including original whitespace. Check the open file
 * and cap the actual read as well, in case the file grows after stat().
 */
async function loadOrder(path: string): Promise<string> {
    const limit = 1024 * 1024
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK)
    try {
        const info = await file.stat()
        if (!info.isFile() || info.size === 0 || info.size > limit) {
            throw new UsageError('Supply a nonempty regular JSON file up to 1 MiB.')
        }
        const bytes = Buffer.alloc(limit + 1)
        let size = 0
        while (size <= limit) {
            const chunk = await file.read(bytes, size, bytes.length - size)
            if (chunk.bytesRead === 0) {
                break
            }
            size += chunk.bytesRead
        }
        if (size !== info.size) {
            throw new UsageError('The order file changed during the read.')
        }

        // Reject malformed UTF-8 and preserve a leading BOM for validation.
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, size))
    } finally {
        await file.close()
    }
}

/**
 * Submit one previously saved request with its original operation key.
 * Enable writes explicitly after confirming the target installation. Check
 * the replay flag in the response. After a timeout, the outcome may be unknown
 * and changing the key could create a second order.
 */
await run(async () => {
    if (process.env.IEX_SDK_ALLOW_WRITES !== '1') {
        throw new UsageError('Creating an order requires IEX_SDK_ALLOW_WRITES=1.')
    }

    const { exchange } = connect('signed')
    const key = setting('IEX_SDK_IDEMPOTENCY_KEY')
    const saved = await loadOrder(setting('IEX_SDK_ORDER_BODY_FILE'))
    const confirmation = await exchange.submit(saved, key)

    return {
        public_id: confirmation.data.order.public_id,
        replayed: confirmation.replayed,
        request_id: confirmation.meta.request_id,
    }
})
