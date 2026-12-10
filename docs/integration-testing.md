# Isolated integration testing

The integration suite exercises the SDK against the real JPcoin Public API v3
on a numeric loopback origin. It creates synthetic partners and advances orders,
verification, payouts, and webhook deliveries in a **dedicated PostgreSQL
database**. Do not point it at a shared staging or production installation.

The suite is opt-in: `pnpm test:integration` skips its scenario when
`IEX_SDK_SANDBOX_CREDENTIALS` is unset. Run `pnpm test` and `pnpm test:package`
locally without creating a database. A sandbox run is required before
release whenever resource services or the wire contract change.

## Prepare the sandbox

Use the SDK workspace layout containing `exchanger-sdk-typescript/` and
`tools/sandbox/control.py`, alongside a JPcoin checkout with Composer
dependencies installed. You need Node.js 24 or newer with the pnpm 12.21.0
Corepack shim, PHP 8.5 with PDO PostgreSQL and GD, Python 3.9 or newer,
PostgreSQL client tools, and a dedicated loopback PostgreSQL cluster. The
PostgreSQL role needs permission to create and migrate the test database.

From the SDK workspace root, set the paths and create a fresh database. Supply
the application's database password through `PUBLIC_API_SANDBOX_PG_PASSWORD`
if needed; configure libpq authentication for `createdb` separately, for
example with a private `.pgpass` file. Never place credentials in the SDK
checkout or command output.

```sh
export IEX_SDK_JPCOIN_CHECKOUT=/path/to/jpcoin
export PUBLIC_API_SANDBOX_PG_PORT=55432
export PUBLIC_API_SANDBOX_PG_USER=sandbox_owner
export PUBLIC_API_SANDBOX_DATABASE="codex_jpcoin_test_$(openssl rand -hex 8)"
umask 077
SDK_SANDBOX_ROOT="$(mktemp -d)"
export PUBLIC_API_SANDBOX_STORAGE="$SDK_SANDBOX_ROOT/$PUBLIC_API_SANDBOX_DATABASE"

createdb --host=127.0.0.1 --port="$PUBLIC_API_SANDBOX_PG_PORT" \
  --username="$PUBLIC_API_SANDBOX_PG_USER" --template=template0 \
  "$PUBLIC_API_SANDBOX_DATABASE"
python3 tools/sandbox/control.py init
```

The initializer requires an empty database and private storage named after that
database. It records a sandbox marker checked by the HTTP runner; it does not
reuse application `.env` files. The fixture controller generates synthetic
uploads locally and saves expiring test keys in owner-only JSON files.

## Run the TypeScript scenario

```sh
python3 tools/sandbox/control.py run typescript --port 18123
```

The controller starts the local HTTP server, issues fresh TypeScript partner
fixtures, runs `pnpm test:integration`, and stops the server. It sets all inputs
the test requires:

| Variable                                       | Purpose                                                      |
| ---------------------------------------------- | ------------------------------------------------------------ |
| `IEX_SDK_SANDBOX_ORIGIN`                       | Explicit numeric loopback HTTP origin and high port.         |
| `IEX_SDK_SANDBOX_CREDENTIALS`                  | Owner-only JSON for the primary synthetic partner.           |
| `IEX_SDK_SANDBOX_ORDER_SUBMISSION_CREDENTIALS` | Separate partner for order-linked card submission.           |
| `IEX_SDK_SANDBOX_OPERATOR`                     | JSON command array for approved synthetic state transitions. |
| `IEX_SDK_SANDBOX_CARD_FILE`                    | Generated JPEG upload.                                       |
| `IEX_SDK_SANDBOX_FIELD_FILE`                   | Generated CSV route-field upload.                            |
| `IEX_SDK_SANDBOX_RECEIPT_FILE`                 | Generated PDF receipt upload.                                |

If the default `node` is older than 24, set `IEX_SDK_NODE` to the absolute
Node.js 24 executable before running the controller. Its adjacent pnpm shim
must exist. The test checks the fixture file's owner-only permissions and the
loopback origin before any API write. The operator applies only synthetic
approval, payment, and webhook queue transitions. The suite also verifies a
captured webhook against its exact HTTP bytes.

Each run creates fresh fixture accounts because earlier runs advance their
state. The database, private JSON files, logs, and captured webhooks remain in
the selected storage after the server stops. Retain them only as long as needed
for debugging and remove them through your normal test-environment cleanup.
