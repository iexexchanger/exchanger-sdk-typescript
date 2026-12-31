import { connect } from './connection.js'
import { routeId, run, setting } from './cli.js'

/**
 * Quote a decimal amount with the route's default pricing. The response may
 * include fixed and floating alternatives. Keep the snapshot and any explicit
 * rate choice with the amount when continuing to preflight.
 */
await run(async () => {
    const { exchange } = connect('signed')
    const input = { route_id: routeId(), amount: setting('IEX_SDK_AMOUNT') }
    const preview = await exchange.quote(input)
    const { amounts, rate } = preview.data.quote

    return {
        route: input.route_id,
        give: amounts.give,
        receive: amounts.receive,
        rate: rate.value,
        selected: rate.selected,
        modes: rate.modes,
    }
})
