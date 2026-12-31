import { connect } from './connection.js'
import { run } from './cli.js'

/**
 * Probe the installation configured in IEX_SDK_ORIGIN with the public client.
 * The server name helps confirm the destination before loading credentials.
 * A successful check establishes reachability only.
 */
await run(async () => {
    const client = connect('public')
    const ping = await client.system.check()
    return { site: ping.data.site_name, status: ping.data.status }
})
