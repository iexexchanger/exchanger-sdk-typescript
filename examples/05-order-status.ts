import { connect } from './connection.js'
import { run, setting } from './cli.js'

/**
 * Look up the order reference supplied in IEX_SDK_ORDER_ID without converting
 * it to a number. Display the state key and amounts only alongside the public
 * ID so the terminal never receives customer details or checkout links.
 */
await run(async () => {
    const { orders } = connect('signed')
    const order = await orders.find(setting('IEX_SDK_ORDER_ID'))
    const { public_id, status, amounts } = order.data

    return { public_id, state: status.key, give: amounts.give, receive: amounts.receive }
})
