import { connect } from './connection.js'
import { routeId, run, setting } from './cli.js'

/**
 * Request a fresh quote, attach its snapshot to the draft and check eligibility.
 * Inspect both flags and any missing field names or validation codes even on
 * HTTP success. This command never submits the draft or saves payment details.
 */
await run(async () => {
    const { exchange } = connect('signed')
    const pricing = { route_id: routeId(), amount: setting('IEX_SDK_AMOUNT') }
    const preview = await exchange.quote(pricing)
    const source = process.env.IEX_SDK_INCOME_ACCOUNT
    const destination = process.env.IEX_SDK_OUTCOME_ACCOUNT

    // Keep all pricing inputs and the snapshot returned for this exact quote.
    const review = await exchange.preflight({
        ...pricing,
        snapshot: preview.data.snapshot,
        ...(source ? { income_account: source } : {}),
        ...(destination ? { outcome_account: destination } : {}),
    })
    const { allowed, can_create_order, missing_fields, validation_issues } = review.data.preflight
    return {
        allowed,
        can_create_order,
        missing_fields: missing_fields.map((item) => item.field),
        validation_issues: validation_issues.map((item) => ({ field: item.field, code: item.code })),
    }
})
