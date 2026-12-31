# Changelog

## v0.3.0 — 2026-12-31

This release covers all 73 operations in OpenAPI 5.0.0. The base path remains `/api/v3`. Upgrade the server and client together.

Use a distinct idempotency key for each new order, receipt or payout. When retrying the same operation, reuse its key and original request bytes. See [Recover a write after a timeout](docs/workflows.md#recover-a-write-after-a-timeout).

### Breaking changes

- Choose a rate with `type_rate: 'fixed'` or `type_rate: 'floating'`. Omission and explicit `null` remain valid. Numeric choices fail before dispatch, including in saved orders.
- Use `route.rate.selectable` and `route.rate.default` to configure the rate picker. Catalog and quote mode maps contain both named choices or an empty object. Read the rate explanation from `capabilities.rate.description`.
- Use `client.catalog.resolve(query)` for the versioned operation contract and `client.catalog.capabilities(query)` for available actions and field requirements. Both accept a route ID in `{ route_id }` or an ordered pair of currency codes or IDs.
- Read the full order and its status with `client.orders.find()`. Use `client.orders.summary()` for a compact polling response. Single-order lookups no longer require separate history or status methods.
- Check `preflight.allowed` for the local eligibility decision. Quote responses expose fee options in `selector_fees` and applied selections in `adjustments.selected_fees`. The internal order payload is no longer part of a quote.
- Use `client.orders.cancel()` for cancellation. The API accepts only `POST /private/exchange/orders/{order}/cancel`.
- For quotes and orders, select a route by `route_id` or supply both currency sides. Identify each side by its currency ID or code.
- Build forms from each route field’s canonical key. The typed schema omits alternate input names that cannot be submitted.
- Use the upload UUID for file status, commits and verification forms. Identity lookups require the public reference returned by the manual verification service.
- Select verification requirements by exactly one order, route or complete payment system pair. Identity submissions require at least one answer or document field.
- Identity results expose the submission status and review. Lookups verify that the response belongs to the requested submission.
- Typed orders and saved JSON use the same set of request fields. A valid retry sends the original bytes.
- Standalone card checks require an `order` or `currency_id`. A card submitted as part of checkout takes its order from the URL. Unexpected verification fields and unsupported list filters fail before dispatch.
- Upload reservations accept nullable restrictions. When `resource_type` is `order`, provide a nonblank `resource_id`. A requested byte limit must be at least 1,024. Resource bindings, field keys and extensions are checked before dispatch.
- Use public UUIDs for webhook endpoints, events, deliveries and delivery filters. In test events, omit `endpoint_id` or send `null` to select all matching subscriptions.
- Webhook subscriptions accept up to 50 events. Supply at least one change when updating a receiver and use `status` only on updates.
- Quote, order and card verification requests preserve explicit nulls for nullable fields. Text limits count Unicode code points. Pricing rejects more than 128 selected fees, including in saved requests.
- Capabilities expose the route’s rate choices. A selectable route must include both modes. Quotes include calculated checkbox fees under `adjustments.checkbox_fees`.
- API errors require `error.code` and `error.details`. Read the details as an object or `null`, depending on whether the server provided context.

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
