# Changelog

## Unreleased

### Breaking changes

- For quotes and orders, select a route by `route_id` or supply both currency sides. Identify each side by its currency ID or code.
- Build forms from each route field’s canonical key. The typed schema omits alternate input names that cannot be submitted.
- Use the upload UUID for file status, commits and verification forms. Identity lookups require the public reference returned by the manual verification service.
- Identity results expose the submission status and review. Lookups verify that the response belongs to the requested submission.
- Typed orders and saved JSON use the same set of request fields. A valid retry sends the original bytes.
- Use `order` to associate a card check with a checkout. Unexpected fields in verification requests and unsupported list filters fail before dispatch.
- Explicit null values for the rate mode, handover and receive amount survive serialization. The courier address limit counts Unicode code points.

## v0.2.1 — 2026-12-31

- File metadata now includes typed `original_name`, `mime` and `checksum` fields. You can still read a pending reservation after the installation disables its upload purpose.
- Passing an already aborted signal stops an upload before the client copies the file into the multipart request.
- Upload responses must match the requested verification purpose or reservation. A commit with a different file size or an unfinished upload now raises a protocol error.
- Payment status rejects a confirmation flag that disagrees with its timestamp or a confirmation time without a valid date and time zone.
- The [integration guide](docs/workflows.md) covers upload recovery, provider confirmation and how to handle HTTP 409 during concurrent writes.

## v0.2.0 — 2026-12-31

The new `Exchanger` client groups all 79 Public API v3 operations into 14 typed resources. A Node.js service can share one client across requests while each call keeps its own locale, correlation ID and cancellation signal.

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

[Earlier releases](https://github.com/iexexchanger/exchanger-sdk-typescript/releases)
