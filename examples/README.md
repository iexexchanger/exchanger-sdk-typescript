# Running the TypeScript examples

Use Node.js 24 and pnpm 12.21.0 from the repository root. Install development
dependencies and compile the examples with the SDK sources. Set the test
installation's origin without the API path.

```sh
pnpm install
pnpm run build:examples
export IEX_SDK_ORIGIN=https://exchange.example
node .test-build/examples/01-public-ping.js
```

For a local HTTP sandbox, use a numeric loopback address and set
`IEX_SDK_ALLOW_INSECURE_LOOPBACK=1`. [01](01-public-ping.ts) works without
credentials. [09](09-webhook-receiver.ts) needs only its subscription secret.
For the other examples, load `IEX_SDK_BEARER_TOKEN` and `IEX_SDK_HMAC_SECRET`
in a server-side process from your secret store. See [API permissions](../docs/api.md).

## Read data and check eligibility

| Source                                         | Result                                           | Additional settings                  |
| ---------------------------------------------- | ------------------------------------------------ | ------------------------------------ |
| [02-signed-ping.ts](02-signed-ping.ts)         | Authentication status and request ID             | None                                 |
| [03-catalog.ts](03-catalog.ts)                 | A page of payment systems and routes             | None                                 |
| [04-quote.ts](04-quote.ts)                     | Exact amounts and rate                           | `IEX_SDK_ROUTE_ID`, `IEX_SDK_AMOUNT` |
| [05-order-status.ts](05-order-status.ts)       | Current state and amounts                        | `IEX_SDK_ORDER_ID`                   |
| [06-partner-balance.ts](06-partner-balance.ts) | Balances and payout count                        | Partner statistics scope             |
| [07-preflight.ts](07-preflight.ts)             | Eligibility, missing fields and validation codes | Quote settings and optional accounts |
| [10-order-pages.ts](10-order-pages.ts)         | Page and order counts, continuation flag         | None                                 |
| [11-route-fields.ts](11-route-fields.ts)       | Send-side options and conditional requirements   | Route ID and optional selection      |

Choose an enabled route from example 03 and replace the sample ID below.
Keep the amount as a positive decimal string throughout the workflow.

```sh
node .test-build/examples/02-signed-ping.js
node .test-build/examples/03-catalog.js
export IEX_SDK_ROUTE_ID=123
export IEX_SDK_AMOUNT=10.50
node .test-build/examples/04-quote.js
node .test-build/examples/07-preflight.js
```

Example 07 obtains its own quote, forwards the snapshot and checks the draft.
It accepts `IEX_SDK_INCOME_ACCOUNT` and `IEX_SDK_OUTCOME_ACCOUNT` when the
route needs payment details. Check `can_create_order` even on HTTP success.

Example 11 evaluates conditions locally within `fields_in`. Use the key and
option code from your route. Codes like `007` must stay strings.

```sh
IEX_SDK_FIELD_KEY=bank IEX_SDK_FIELD_VALUE=007 node .test-build/examples/11-route-fields.js
```

## Submit a saved request

**Only [08-create-order.ts](08-create-order.ts) creates an order.** In your
application complete the draft, run preflight again and resolve any issues.
When `allowed` and `can_create_order` are both true, call
`serializeOrder({ ...draft, snapshot: review.data.preflight.snapshot })`.
Save the returned UTF-8 bytes privately alongside a new idempotency key
before sending anything.

Set `IEX_SDK_ORDER_BODY_FILE` to the saved file (up to 1 MiB) and
`IEX_SDK_IDEMPOTENCY_KEY` to its paired key. Confirm the target installation
before enabling writes for this command.

```sh
IEX_SDK_ALLOW_WRITES=1 node .test-build/examples/08-create-order.js
```

A timeout can leave the result unknown. Look up the order if possible.
When retrying, reuse the exact bytes and key. Each call to `exchange.submit`
creates a fresh signature.

## Stop and resume a history scan

Example 10 uses `for await` to read at most three pages of 25 orders.
A `break` stops further requests. After committing each page, privately save
`reply.meta.pagination?.next_cursor`. If `has_more` is true, pass the saved
cursor to `history.pages` with the original filters, sort and page size.

## Verify a local webhook

Set `IEX_SDK_WEBHOOK_SECRET` to the subscription secret and start the receiver.

```sh
node .test-build/examples/09-webhook-receiver.js
```

Send signed notifications to `POST /webhook` on `127.0.0.1:8081`. Set
`IEX_SDK_WEBHOOK_LISTEN` for another numeric loopback host and port.
The handler limits the body to 1 MiB and authenticates the original bytes
and header values. It responds with only the verified event ID and type.
In production, use HTTPS and deduplicate the event ID transactionally
before applying any changes.
