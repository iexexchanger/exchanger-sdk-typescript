import { printFields, runExample } from './environment.js'
import { createClient } from './example-client.js'

await runExample(async () => {
    const { result, meta } = await createClient(true).platform.privatePing()
    printFields({
        status: result.status,
        site_name: result.site_name,
        request_id: meta.request_id,
    })
})
