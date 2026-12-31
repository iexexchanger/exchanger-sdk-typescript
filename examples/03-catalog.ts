import { connect } from './connection.js'
import { run } from './cli.js'

/**
 * Read one page each of payment systems and routes with the same page size.
 * Choose an enabled route ID for the quote and form commands. A payment
 * system ID refers to a single side of an exchange.
 */
await run(async () => {
    const { catalog } = connect('signed')
    const page = { per_page: 10 }
    const systems = await catalog.paymentSystems(page)
    const routes = await catalog.routes(page)

    return {
        payment_systems: systems.data.map(({ id, name }) => ({ id, name })),
        routes: routes.data.map(({ id, name, is_enabled }) => ({ id, name, is_enabled })),
    }
})
