import { printFields, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const { exchange } = createClient(true)
    const systems = await exchange.paymentSystems({ per_page: 10 })
    const routes = await exchange.routes({ per_page: 10 })

    printFields({
        payment_systems: systems.result.map(({ id, name }) => ({ id, name })),
        routes: routes.result.map(({ id, name, is_enabled }) => ({ id, name, enabled: is_enabled })),
    })
})
