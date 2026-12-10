import { printFields, readPricing, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const {
        result: { quote },
        meta,
    } = await createClient(true).exchange.quote(readPricing())
    printFields({
        route_id: quote.route.id,
        give: quote.amounts.give,
        receive: quote.amounts.receive,
        rate: quote.rate.value,
        request_id: meta.request_id,
    })
})
