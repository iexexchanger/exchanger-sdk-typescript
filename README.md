# iEXExchanger TypeScript SDK

A TypeScript client for the iEXExchanger Public API v3 and webhook deliveries v2.
The package uses ES modules and the standard library in Node.js 24 or later.
[Русская инструкция](docs/quickstart.ru.md)

## Quick start

Build the archive from this checkout with Node.js 24 and pnpm 12.21.0.

```sh
pnpm install --frozen-lockfile
pnpm build
pnpm pack
```

Install the resulting archive in a Node.js application.

```sh
pnpm add /path/to/iexexchanger-exchanger-sdk-0.1.0.tgz
```

```ts
import { Client } from '@iexexchanger/exchanger-sdk'

const client = new Client({ origin: 'https://exchange.example' })
const { result, http } = await client.platform.ping()
console.log(result.status, result.site_name, http.status)
```

Supply the token and its paired HMAC secret from your application's secret
storage to access private endpoints.

```ts
import { Client } from '@iexexchanger/exchanger-sdk'

const bearerToken = process.env.IEX_SDK_BEARER_TOKEN
const hmacSecret = process.env.IEX_SDK_HMAC_SECRET
if (!bearerToken || !hmacSecret) {
    throw new Error('Configure the SDK bearer token and HMAC secret.')
}

const client = new Client({
    origin: 'https://exchange.example',
    bearerToken,
    hmacSecret,
    locale: 'en',
})

const { result, meta } = await client.platform.privatePing()
console.log(result.status, meta.request_id)
```

Keep credentials in server processes. Release builds expose both the API client
and a separate `@iexexchanger/exchanger-sdk/webhook` entry point. Use the latter
when processing inbound webhook deliveries without a REST client.

## API services

| Service               | Operations | Area                                                                |
| --------------------- | ---------: | ------------------------------------------------------------------- |
| `client.platform`     |         13 | Ping, client health, scopes, usage, contracts, and schemas          |
| `client.exchange`     |         11 | Catalog, routes, capabilities, quotes, and sandbox simulation       |
| `client.orders`       |         18 | Preflight, creation, payments, statuses, receipts, and cancellation |
| `client.verification` |         13 | Identity, card, and order verification and upload intents           |
| `client.account`      |          3 | Profile and reviews                                                 |
| `client.partner`      |          9 | Statistics, referrals, exchanges, payout methods, and payouts       |
| `client.webhooks`     |         12 | Endpoints, event catalog, test deliveries, and delivery history     |

Responses preserve the server's `result` and `meta` fields. `http.status` and
`http.headers` expose transport metadata. Monetary amounts documented as
decimal strings remain strings. Responses with JSON integers outside
JavaScript's safe integer range, or numeric spellings that would round into a
different integer, raise a protocol error. Use per-call
`signal`, `timeoutMs`, `locale`, and `correlationId` options for cancellation
and tracing.

### Signing and retries

Private requests use HMAC v2 with a fresh nonce. The signature covers the
canonical route and query, exact JSON body bytes or original multipart file
bytes, and the idempotency key when present. The client sends each operation
once. Redirects surface as protocol errors.

Persist a unique idempotency key before creating an order, attaching a receipt,
or creating a partner payout. When the outcome is unknown, reuse the same key
with identical request input while the server retains the receipt. Order creation
also accepts the exact serialized JSON saved before the first attempt. The server
reports replays through `Idempotency-Replayed` and where applicable in the result.
Check the installation's retention policy before deciding when to retry.

### Errors and limits

- `RequestError` identifies invalid local configuration or request input.
- `TransportError` covers connection, timeout, and cancellation failures.
- `ProtocolError` covers unexpected HTTP or JSON responses and response limits.
- `ApiError` exposes the API's HTTP status and machine code. Access its
  localized message, details, and response headers only when needed.

The default request deadline is 30 seconds. The client bounds JSON request
size, JSON response bytes and structure, and upload size. Its HTTP transport
requests identity encoding so the byte limit applies directly to the incoming
entity. Configure intermediaries to honor `Accept-Encoding: identity`.
HTTPS is required for remote installations. Set `allowInsecureLoopback: true`
with a numeric loopback origin such as `http://127.0.0.1:18123` for a local sandbox.

## Examples and development

The source checkout includes nine executable TypeScript programs under `examples/`.
They cover unsigned and signed pings, catalog discovery, quotes, order status,
partner balances, preflight, idempotent order creation, and webhook reception.

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm build
pnpm test:package
```

The unit suite includes local HTTP wire tests. The opt-in integration suite
uses an isolated iEXExchanger sandbox and temporary credentials created by its
operator. Run it only against a sandbox with synthetic balances and orders.
See [integration testing](docs/integration-testing.md) for setup and the exact
command. Run `pnpm test:package` locally to inspect a freshly packed archive,
install it in a separate temporary consumer, and check both package entry points.
