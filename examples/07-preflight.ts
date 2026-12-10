import { printFields, readPricing, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const client = createClient(true)
    const pricing = readPricing()
    const {
        result: { snapshot },
    } = await client.exchange.quote(pricing)

    const fromRequisite = process.env.IEX_SDK_FROM_REQUISITE?.trim()
    const toRequisite = process.env.IEX_SDK_TO_REQUISITE?.trim()

    // Forward the complete snapshot, including its signed expiration fields.
    const {
        result: { preflight },
    } = await client.orders.preflight({
        ...pricing,
        ...(fromRequisite ? { from_requisite: fromRequisite } : {}),
        ...(toRequisite ? { to_requisite: toRequisite } : {}),
        snapshot,
    })

    printFields({
        allowed: preflight.allowed,
        can_create_order: preflight.can_create_order,
        missing_fields: preflight.missing_fields.map(({ field, type }) => ({ field, type })),
        validation_issues: preflight.validation_issues.map(({ field, code }) => ({ field, code })),
    })
})
