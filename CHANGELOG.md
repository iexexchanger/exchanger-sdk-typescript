# Changelog

## v0.2.1 — 2026-12-31

- File metadata now includes typed `original_name`, `mime` and `checksum` fields. You can still read a pending reservation after the installation disables its upload purpose.
- Passing an already aborted signal stops an upload before the client copies the file into the multipart request.
- Upload responses must match the requested verification purpose or reservation. A commit with a different file size or an unfinished upload now raises a protocol error.
- Payment status rejects a confirmation flag that disagrees with its timestamp or a confirmation time without a valid date and time zone.
- The [integration guide](docs/workflows.md) covers upload recovery, provider confirmation and how to handle HTTP 409 during concurrent writes.

## v0.2.0 — 2026-12-31

The new `Exchanger` client groups all 79 Public API v3 operations into 14 typed resources. A Node.js service can share one client across requests while each call keeps its own locale, correlation ID and cancellation signal.

### Breaking changes

Use Node.js 24 or later with ES modules. Keep the token and signing secret in your server environment.

Replace the `Client` import with `Exchanger` from `@iexexchanger/exchanger-sdk`. Move `bearerToken` to `credentials.token` and `hmacSecret` to `credentials.secret`.

| Task | 0.1.x | 0.2.0 |
| --- | --- | --- |
| Constructor options | `{ origin, bearerToken, hmacSecret }` | `{ origin, credentials: { token, secret } }` |
| Check credentials | `client.platform.privatePing()` | `client.system.authenticate()` |
| Submit a saved order | `client.orders.create(body, key)` | `client.exchange.submit(body, key)` |
| Read a result | `reply.result` | `reply.data` |

### Working with the API

- Pass the complete quote snapshot into `client.exchange.preflight()` to see which form fields still need attention before checkout.
- Save `serializeOrder(order)` and the operation key together. After a timeout, resubmit that pair and check `reply.replayed` to identify a replay.
- Iterate over `client.history.pages()` with `for await...of`. Set `maxPages` to cap the work and pass an `AbortSignal` to cancel the entire traversal.
- Import `verifyWebhook` from `@iexexchanger/exchanger-sdk/webhook` to verify v2 deliveries without creating an API client.

### Validation and recovery

- Order queries accept repeated status filters. Order drafts preserve the destination and decimal amount for each split transfer.
- The SDK snapshots uploads and webhook bytes so later changes to the caller’s buffer cannot change the data being processed.
- Page traversal stops if a continuation changes the requested ordering or fails to advance.
- Saved payout requests reject unknown fields. An omitted or null amount still requests the full balance. The client checks the currency when present and accepts historical receipts with a null currency.
- Verification lookups require an order, a route or both payment systems.

See the [integration guide](docs/workflows.md) for the full workflow. This package is available under the [MIT License](LICENSE).

## 0.1.0

- Added the Node.js 24 TypeScript client and seven service groups for API v3 operations.
- Added HMAC v2 signing, canonical query serialization, bounded JSON and multipart transport, and exact order retry bodies.
- Added a standalone verifier for signed webhook deliveries v2.
- Added strict TypeScript build, declaration output, contract tests, and nine executable examples.
- Waited for the complete multipart request body before reporting upload success; retained readable early API errors and cancellation behavior.
- Rejected JSON number spellings that would round into a different integer, using one exact integer check for API responses and signed webhooks.
- Rejected caller accessors, proxies, and coercion hooks before service input properties are read or copied.
- Matched webhook endpoint and delivery types to the published optional fields while validating required delivery identifiers and diagnostics.
- Narrowed public request options by operation, removed executor-only options from the package export, and enabled unused-symbol compiler checks.
- Added isolated PostgreSQL integration-test instructions and a local package smoke test that installs the packed SDK as an external consumer.
- Configured scoped public npm publishing, package metadata, and installation instructions.
- Released the SDK under the MIT license with the license text included in the package archive.
- Validated complete partner profile, statistics, referral, exchange, payout method, and payout response shapes before returning typed data; optional historical payout fields remain optional.
- Validated all required order sections, payment timing, customer fields, verification requirements, and timeline states before returning typed orders.
- Aligned account token fields with their optional OpenAPI contract and validated present security, scope, and timestamp data plus decimal profile and review amounts.
- Validated route fee descriptions, operation contracts, and verification requirements before returning typed exchange and preflight results.
- Validated manual verification forms, card images, upload lifecycle data, identity review fields, and timestamps before returning typed verification results.
