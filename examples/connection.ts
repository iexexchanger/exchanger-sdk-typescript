import { Exchanger } from '../src/index.js'
import { setting } from './cli.js'

/**
 * Create one client for a command. Public checks never read credentials,
 * even when the shell also has access to the signed examples.
 */
export function connect(access: 'public' | 'signed'): Exchanger {
    const options = {
        origin: setting('IEX_SDK_ORIGIN'),
        allowInsecureLoopback: process.env.IEX_SDK_ALLOW_INSECURE_LOOPBACK === '1',
    }
    if (access === 'public') {
        return new Exchanger(options)
    }
    return new Exchanger({
        ...options,
        credentials: {
            token: setting('IEX_SDK_BEARER_TOKEN'),
            secret: setting('IEX_SDK_HMAC_SECRET'),
        },
    })
}
