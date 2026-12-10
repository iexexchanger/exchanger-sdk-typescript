import { printFields, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const { result, meta } = await createClient(false).platform.ping()
    printFields({
        status: result.status,
        site_name: result.site_name,
        time: result.time,
        request_id: meta.request_id,
    })
})
