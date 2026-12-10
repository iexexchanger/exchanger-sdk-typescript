import { printFields, requiredEnv, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const orderId = requiredEnv('IEX_SDK_ORDER_ID')
    const { result, meta } = await createClient(true).orders.get(orderId)

    printFields({
        public_id: result.public_id,
        state: result.status.key,
        give: result.amounts.give,
        receive: result.amounts.receive,
        request_id: meta.request_id,
    })
})
