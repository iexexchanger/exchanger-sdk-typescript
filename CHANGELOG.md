# Changelog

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
