/**
 * UsageError carries only messages written by these programs. Never include
 * environment values or error text returned by a server in the message.
 */
export class UsageError extends Error {}

/**
 * Read a required setting without silently trimming a token or rounding
 * the decimal amount supplied by the caller.
 */
export function setting(name: string): string {
    const value = process.env[name]
    if (value === undefined || value.trim().length === 0) {
        throw new UsageError(`Supply ${name} before running this example.`)
    }
    return value
}

/**
 * Parse the catalog identifier before building the request. Decimal amounts
 * and public order references stay strings throughout the examples.
 */
export function routeId(): number {
    const text = setting('IEX_SDK_ROUTE_ID')
    const id = Number(text)
    if (!/^[1-9][0-9]*$/.test(text) || !Number.isSafeInteger(id)) {
        throw new UsageError('IEX_SDK_ROUTE_ID must be a positive safe integer.')
    }
    return id
}

/**
 * Print the fields selected by the command and return a failing exit code
 * on error. Raw responses and exception details can contain private data.
 */
export async function run(task: () => Promise<object | void>): Promise<void> {
    try {
        const summary = await task()
        if (summary !== undefined) {
            console.log(JSON.stringify(summary, null, 2))
        }
    } catch (error) {
        console.error(
            error instanceof UsageError
                ? error.message
                : 'Command failed. Check configuration, scopes and input.',
        )
        process.exitCode = 1
    }
}
