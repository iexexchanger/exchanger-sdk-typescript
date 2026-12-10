import { Client } from '../src/index.js'
import { requiredEnv, secretEnv } from './environment.js'

/**
 * Creates a client scoped to one installation. Public examples do not load credentials.
 * @param {boolean} signed
 * @returns {Client}
 */
export function createClient(signed: boolean): Client {
    const credentials = signed
        ? {
              bearerToken: secretEnv('IEX_SDK_BEARER_TOKEN'),
              hmacSecret: secretEnv('IEX_SDK_HMAC_SECRET'),
          }
        : {}

    return new Client({
        origin: requiredEnv('IEX_SDK_ORIGIN'),
        allowInsecureLoopback: process.env.IEX_SDK_ALLOW_INSECURE_LOOPBACK === '1',
        ...credentials,
    })
}
