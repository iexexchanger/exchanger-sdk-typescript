import { printFields, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const { result } = await createClient(true).partner.statistics()

    printFields({
        available: result.balance.available,
        hold: result.balance.hold,
        currency: result.balance.currency,
        payouts: result.statistics.payouts.total,
    })
})
