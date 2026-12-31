# Changelog

## Unreleased · 0.2.0

- Built a new client with fourteen resources over one shared connection. The [integration guide](docs/workflows.md) covers configuration, checkout, recovery and incoming events.
- Bound all 79 Public API operations to a native catalog generated from OpenAPI. Each operation owns its route template, authentication, body format and operation key policy.
- Introduced typed requests, result models, structured failures and tracing metadata. Monetary inputs preserve decimal precision and route snapshots carry the published form revision.
- Added bounded page traversal, standalone webhook verification and explicit recovery for saved writes.
- Reject unknown fields in saved payouts before submission. Omitted or null amounts still request the full balance.
- Verify the destination currency when a payout receipt supplies one. Historical receipts can still have a null currency.
- Stop pagination when a continuation changes the original ordering or fails to advance.
- Check that a verification lookup includes an order, a route or both payment systems before sending it.
- Support repeated status filters and split transfer recipients. Preserve the original bytes of approved writes.
- Isolate uploaded file contents and webhook bytes from caller mutations during asynchronous handling.
- Added eleven executable examples and public distribution checks. The API in this release requires updating application code before upgrading.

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
