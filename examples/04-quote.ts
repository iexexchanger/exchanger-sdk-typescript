import { connect } from './connection.js'
import { routeId, run, setting } from './cli.js'

/**
 * Quote the amount the customer gives on the selected route. The SDK expects
 * a decimal string and returns both amounts and the rate as text. Keep the
 * snapshot with the inputs when continuing to preflight in your application.
 */
await run(async () => {
    const { exchange } = connect('signed')
    const input = { route_id: routeId(), amount: setting('IEX_SDK_AMOUNT') }
    const preview = await exchange.quote(input)
    const { amounts, rate } = preview.data.quote

    return { route: input.route_id, give: amounts.give, receive: amounts.receive, rate: rate.value }
})
