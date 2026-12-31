import { connect } from './connection.js'
import { run } from './cli.js'

/**
 * Check the token and signing secret with one authenticated request.
 * Save the request ID for support. Check individual resource permissions
 * separately because a successful ping does not establish those permissions.
 */
await run(async () => {
    const client = connect('signed')
    const ping = await client.system.authenticate()
    return { status: ping.data.status, request_id: ping.meta.request_id }
})
