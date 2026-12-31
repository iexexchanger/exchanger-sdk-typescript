# iEXExchanger for TypeScript

Use Public API v3 from a Node.js service. Quote an exchange, validate an order, collect payment instructions and follow status changes. The package also exposes a standalone v2 webhook verifier.

[API reference](docs/api.md) · [Integration guide](docs/workflows.md) · [Examples on GitHub](https://github.com/iexexchanger/exchanger-sdk-typescript/tree/main/examples)

## Install

This checkout targets **OpenAPI 5.0.0** at `/api/v3`. To try the changes before release, run the examples from this checkout against a server with the same contract. The installation command below selects the published release. Check the [changelog](CHANGELOG.md) for differences.

Use Node.js 24 or newer with ES modules. Install the compiled package from the [GitHub release](https://github.com/iexexchanger/exchanger-sdk-typescript/releases/tag/v0.2.1) and keep signing credentials on the server.

```sh
npm install https://github.com/iexexchanger/exchanger-sdk-typescript/releases/download/v0.2.1/iexexchanger-exchanger-sdk-0.2.1.tgz
```

## Check your connection

Use the installation origin, such as `https://exchange.example`. The client adds `/api/v3` and signs private requests with the supplied credentials.

```ts
import { Exchanger, serializeOrder } from '@iexexchanger/exchanger-sdk'

const origin = process.env.IEX_SDK_ORIGIN
const token = process.env.IEX_SDK_BEARER_TOKEN
const secret = process.env.IEX_SDK_HMAC_SECRET

if (!origin || !token || !secret) {
    throw new Error('Set the installation origin, API token and signing secret.')
}

const client = new Exchanger({ origin, credentials: { token, secret } })
const ping = await client.system.authenticate()

console.log(ping.data.site_name, ping.data.status, ping.meta.request_id)
```

Reuse this client for the same account. A public availability check needs only `new Exchanger({ origin }).system.check()`.

## Quote an exchange

Pick an active direction from `(await client.catalog.routes()).data`. Replace `17` with the route ID. Keep monetary values as decimal strings and pass the entire snapshot into preflight.

```ts
const pricing = { route_id: 17, amount: '10.50' }
const offer = await client.exchange.quote(pricing)

console.log('Customer receives', offer.data.quote.amounts.receive)

const draft = { ...pricing, snapshot: offer.data.snapshot }
const review = await client.exchange.preflight(draft)
const { allowed, missing_fields, validation_issues, snapshot } = review.data.preflight

if (allowed) {
    const order = { ...draft, snapshot }
    const body = serializeOrder(order)
    console.log('Ready for customer approval', Buffer.byteLength(body), 'bytes')
} else {
    console.log('Missing fields', missing_fields.map(item => item.field))
    console.log('Validation codes', validation_issues.map(item => item.code))
}
```

Use `client.catalog.resolve({ route_id: 17 })` to read the operation contract. Its `data` contains the route, form settings and a matching snapshot. Pass the same selector to `client.catalog.capabilities({ route_id: 17 })` for available actions, required fields and upload rules.

Both methods can also look up a direction by currency pair. Choose a code or a currency ID for each side.

```ts
const pair = { from: 'USD', to: 'EUR' }
const terms = await client.catalog.resolve(pair)
const route = terms.data.route
const form = await client.catalog.capabilities({ route_id: route.id })
console.log('Route', route.id, 'Fields', form.data.capabilities.fields.length)
```

When `route.rate?.selectable` is true, initialize the choice with `route.rate.default`. Pass the customer's selection as `type_rate: 'fixed'` or `type_rate: 'floating'` throughout checkout. Omit the field or pass `null` to use the installation's default.

Read available fee options from `offer.data.quote.selector_fees` and applied choices from `offer.data.quote.adjustments?.selected_fees`.

Preflight checks the proposed order without creating it. Repeat the check after any edits. An `allowed` decision covers local checks. External checks run at submission.

## Submit and track an order

After the customer approves the terms, store the exact string from `serializeOrder(order)` together with a unique operation key. Call the first function from a worker that has loaded this pair. Save the returned public ID before scheduling a status check.

```ts
async function submitApprovedOrder(client: Exchanger, body: string, key: string): Promise<string> {
    const reply = await client.exchange.submit(body, key)
    return reply.data.order.public_id
}

async function readOrderState(client: Exchanger, publicId: string): Promise<string> {
    const reply = await client.orders.summary(publicId)
    return reply.data.status.key
}
```

Use `client.orders.summary(publicId)` to poll the current state. For a detail page, `client.orders.find(publicId)` returns the full order with `data.amounts`, `data.payment` and `data.status` in one call.

If submission times out, [retry with the same bytes and key](docs/workflows.md#recover-a-write-after-a-timeout). See the runnable examples for [submission](https://github.com/iexexchanger/exchanger-sdk-typescript/blob/main/examples/08-create-order.ts) and [tracking](https://github.com/iexexchanger/exchanger-sdk-typescript/blob/main/examples/05-order-status.ts).

## Read order history

```ts
const query = { pagination: 'cursor', per_page: 25 } as const
const options = { maxPages: 4, signal: AbortSignal.timeout(15_000) }

for await (const page of client.history.pages(query, options)) {
    for (const order of page.data) {
        console.log(order.public_id)
    }
}
```

The iterator requests up to four pages, one at a time. The signal bounds the whole traversal. Breaking the outer loop stops further requests. Use `client.history.list(query)` for a single page.

## Handle failures

| Error | What to do |
| --- | --- |
| `InputError` | Correct a local request or configuration problem. |
| `ApiError` | Branch on `code` and use `localizedMessage` for display. |
| `TransportError` | Check the cancellation or connection outcome. |
| `ProtocolError` | Investigate the unexpected response before resuming the workflow. |

A timeout can occur after a write succeeds. Keep the original key and request bytes until you can reconcile it. Use `client.notifications.verifyWebhook` to authenticate incoming deliveries. A standalone receiver can import `verifyWebhook` from `@iexexchanger/exchanger-sdk/webhook`. See [recovery and webhook processing](docs/workflows.md) for the delivery lifecycle.

## License

This SDK is available under the [MIT License](LICENSE).
