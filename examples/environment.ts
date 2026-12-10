/** Carries a diagnostic written by an example about its local configuration. */
export class ExampleInputError extends Error {}

/**
 * Reads a required setting without printing its value on failure.
 * @param {string} name
 * @returns {string}
 */
export function requiredEnv(name: string): string {
    const value = process.env[name]?.trim()
    if (!value) {
        throw new ExampleInputError(`Set ${name} before running this example.`)
    }
    return value
}

/**
 * Reads a credential without altering its exact bytes.
 * @param {string} name
 * @returns {string}
 */
export function secretEnv(name: string): string {
    const value = process.env[name]
    if (!value) {
        throw new ExampleInputError(`Set ${name} before running this example.`)
    }
    return value
}

/**
 * Reads an exact give amount and a positive route ID for the quote and preflight examples.
 * @returns {{route_id: number, amount: string}}
 */
export function readPricing(): { route_id: number; amount: string } {
    const route = requiredEnv('IEX_SDK_ROUTE_ID')
    const routeId = Number(route)
    if (!/^[1-9][0-9]*$/.test(route) || !Number.isSafeInteger(routeId)) {
        throw new ExampleInputError('IEX_SDK_ROUTE_ID must be a positive safe integer.')
    }

    const amount = requiredEnv('IEX_SDK_AMOUNT')
    if (!/^[0-9]+(?:\.[0-9]+)?$/.test(amount) || !/[1-9]/.test(amount)) {
        throw new ExampleInputError('IEX_SDK_AMOUNT must be a positive decimal string.')
    }

    return { route_id: routeId, amount }
}

/**
 * Prints fields the example explicitly selected for its output.
 * @param {Record<string, unknown>} fields
 */
export function printFields(fields: Record<string, unknown>): void {
    process.stdout.write(`${JSON.stringify(fields, null, 2)}\n`)
}

/**
 * Runs an example while keeping raw request, response, and transport diagnostics out of stderr.
 * @param {() => Promise<void>} execute
 * @returns {Promise<void>}
 */
export async function runExample(execute: () => Promise<void>): Promise<void> {
    try {
        await execute()
    } catch (error) {
        const message =
            error instanceof ExampleInputError
                ? error.message
                : 'The example could not complete. Check the installation, permissions, and required inputs.'
        process.stderr.write(`${message}\n`)
        process.exitCode = 1
    }
}
