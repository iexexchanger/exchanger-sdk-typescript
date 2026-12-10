# Executable examples

These TypeScript examples require Node.js 24. Run `pnpm run build:examples`
from the repository root after installing the development dependencies. The
command compiles the examples into `.test-build/examples/`. In a separate
project, import the client from `@iexexchanger/exchanger-sdk` and the verifier
from `@iexexchanger/exchanger-sdk/webhook`.

```sh
export IEX_SDK_ORIGIN=https://exchange.example
node .test-build/examples/01-public-ping.js
```

Signed examples read `IEX_SDK_BEARER_TOKEN` and `IEX_SDK_HMAC_SECRET` from your
local secret source. Set the installation origin without an API path. For a
local HTTP sandbox, use a numeric loopback origin and set
`IEX_SDK_ALLOW_INSECURE_LOOPBACK=1`. Run signed examples on the server or in the
terminal so the credentials stay outside browser bundles.

| File                     | Task                                        | Additional input                                  |
| ------------------------ | ------------------------------------------- | ------------------------------------------------- |
| `01-public-ping.ts`      | Check API availability                      | None                                              |
| `02-signed-ping.ts`      | Validate Bearer and HMAC v2 credentials     | Signed credentials                                |
| `03-catalog.ts`          | Read one page of payment systems and routes | Signed credentials                                |
| `04-quote.ts`            | Quote the exact give amount                 | `IEX_SDK_ROUTE_ID`, `IEX_SDK_AMOUNT`              |
| `05-order-status.ts`     | Read an order's status and amounts          | `IEX_SDK_ORDER_ID`                                |
| `06-partner-balance.ts`  | Read the partner balance and payout count   | Partner scope                                     |
| `07-preflight.ts`        | Inspect eligibility and required fields     | Route ID and amount, optional requisites          |
| `08-create-order.ts`     | Send a prepared order with a durable key    | Prepared JSON file, key and explicit write switch |
| `09-webhook-receiver.ts` | Verify incoming HMAC v2 notifications       | A separate webhook subscription secret            |

For example, quote and preflight the same route.

```sh
export IEX_SDK_ROUTE_ID=123
export IEX_SDK_AMOUNT=10.50
node .test-build/examples/04-quote.js
node .test-build/examples/07-preflight.js
```

Keep money in decimal strings. The preflight example accepts
`IEX_SDK_FROM_REQUISITE` and `IEX_SDK_TO_REQUISITE`. Check the route's published
capabilities for other required fields. Obtain a fresh quote after its snapshot
expires.

## Creating an order

Prepare the JSON object after preflight and store its exact UTF-8 bytes with
a new idempotency key before the first attempt. Point `IEX_SDK_ORDER_BODY_FILE`
at the saved file and set `IEX_SDK_IDEMPOTENCY_KEY` to the paired key.

```sh
IEX_SDK_ALLOW_WRITES=1 node .test-build/examples/08-create-order.js
```

The program accepts a regular file up to 1 MiB. After a transport failure with
an unknown outcome, look up the order or retry with the same bytes and key. The
SDK signs the new HTTP attempt separately. Keep the saved file private because
it can contain customer details.

## Receiving webhooks

Set `IEX_SDK_WEBHOOK_SECRET` to the subscription secret.

```sh
node .test-build/examples/09-webhook-receiver.js
```

The server defaults to `127.0.0.1:8081`. Set `IEX_SDK_WEBHOOK_LISTEN` to another
numeric loopback address and port if needed. The handler accepts
`POST /webhook`, bounds the HTTP headers and body, verifies their signature with
the original body bytes, and returns the verified event ID and type. In
production, put the handler behind HTTPS and persist the event ID with a unique
constraint before processing. Repeated delivery of the same event must be safe.
