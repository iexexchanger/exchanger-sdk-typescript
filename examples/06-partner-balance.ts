import { connect } from './connection.js'
import { run } from './cli.js'

/**
 * Read partner statistics with a token that has the statistics scope.
 * Both balances share the reported currency. The payout total counts
 * requests and should never be treated as an amount.
 */
await run(async () => {
    const { partners } = connect('signed')
    const report = await partners.statistics()
    const { currency, available, hold } = report.data.balance

    return { currency, available, hold, payouts: report.data.statistics.payouts.total }
})
