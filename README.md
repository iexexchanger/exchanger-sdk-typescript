# iEXExchanger for TypeScript

Use Public API v3 from a Node.js service. Quote an exchange, validate an order, collect payment instructions and follow status changes. The package also exposes a standalone v2 webhook verifier.

[API reference](docs/api.md) · [Integration guide](docs/workflows.md) · [Examples on GitHub](https://github.com/iexexchanger/exchanger-sdk-typescript/tree/main/examples)

## Install

The package uses ES modules on Node.js 24 or newer. Keep signing credentials on the server.

```sh
npm install @iexexchanger/exchanger-sdk
```

**Upgrading from 0.1.x?** Version 0.2 changes the client constructor, resource methods and response fields. Review the [migration table](CHANGELOG.md#breaking-changes) before upgrading.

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

const order = { ...pricing, snapshot: offer.data.snapshot }
const review = await client.exchange.preflight(order)
const { can_create_order, missing_fields } = review.data.preflight

if (can_create_order) {
    const body = serializeOrder(order)
    console.log('Ready for customer approval', Buffer.byteLength(body), 'bytes')
} else {
    console.log('Missing fields', missing_fields.map(item => item.field))
}
```

Preflight checks the proposed order without creating it. Use `await client.catalog.capabilities(17)` to discover required fields and uploads. Repeat preflight after completing the form.

Once the customer approves the final terms, persist the serialized body and a unique operation key together. Submit the saved pair with `await client.exchange.submit(body, key)`. Read `reply.data.order.public_id` to track the order and `reply.replayed` to recognize a replay.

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
