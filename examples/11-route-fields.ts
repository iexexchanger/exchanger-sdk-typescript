import { isFieldRequired } from '../src/index.js'
import { connect } from './connection.js'
import { routeId, run, UsageError } from './cli.js'

/**
 * Evaluate required fields using one optional answer from the same form group.
 * The input only changes the local preview. Refresh the definitions after
 * a route revision and recheck the draft before submitting an order.
 */
await run(async () => {
    const key = process.env.IEX_SDK_FIELD_KEY
    const answer = process.env.IEX_SDK_FIELD_VALUE
    let selections: Record<string, string> = {}
    if (key !== undefined || answer !== undefined) {
        if (!key || answer === undefined) {
            throw new UsageError('Supply IEX_SDK_FIELD_KEY and IEX_SDK_FIELD_VALUE together.')
        }
        // Keep option codes such as "007" intact, even when the code looks numeric.
        selections = { [key]: answer }
    }

    const { catalog } = connect('signed')
    const route = await catalog.capabilities({ route_id: routeId() })
    const incoming = route.data.capabilities.dynamic_fields?.fields_in ?? []

    return {
        fields_in: incoming.map((field) => ({
            key: field.key,
            required: isFieldRequired(field, selections),
            options: field.options,
        })),
    }
})
