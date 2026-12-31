# Integration guide

[Quick start](../README.md) · [API reference](api.md) · [Source examples](https://github.com/iexexchanger/exchanger-sdk-typescript/tree/main/examples)

## Configure once and scope each call

Construct `Exchanger` once for each installation and credential pair. Set `locale` in the constructor for a default language or omit it to let the server choose. Pass only the required resource to a job. A `CallOptions` object selects the language, trace and cancellation signal for a single call, leaving other requests on the shared connection independent.

```ts
import type { CallOptions } from '@iexexchanger/exchanger-sdk'

const catalog = client.catalog
const settings: CallOptions = {
    locale: 'en',
    correlationId: 'checkout-417',
    signal: AbortSignal.timeout(5_000),
}
const routes = await catalog.routes({}, settings)

console.log(routes.meta.request_id)
```

Use a shared signal to give multiple calls one deadline. Read `reply.data` for the validated result, `reply.meta` for tracing and pagination, and `reply.headers` for the HTTP response headers. Do not log the complete body.

## Follow a customer through checkout

| Step | Data to carry forward |
| --- | --- |
| Discover the route | The ordered currency pair, route ID, available actions and upload rules. |
| Collect the form | Keep the source, destination, direction and user field groups separate. Use each field's key and its exact submitted value. |
| Request a quote | Preserve the original decimal input and the full returned snapshot, including any form revision. |
| Run preflight | Inspect missing fields and validation issues. External checks may still be pending after local tests pass. |
| Submit once | Save the approved request bytes and key before the first attempt. Record the resulting public order ID. |
| Collect payment | Prepare the destination if the route requires it. Fetch the instructions for display. Track provider confirmation separately from the customer's payment declaration. |

A form option can have the value `"007"` and the label `"Central office"`. Submit `"007"`. A conditional field depending on that option must compare the stored string in its own group. If the quote expires or the form revision changes, refresh the route, quote the new input and ask for confirmation again.

Files for a route field are uploaded against that route, group and field ID. The returned token belongs in the matching field. Identity documents follow an upload intent with its own purpose and expiry. A payment receipt belongs to an existing order.

### Choose a route and submit the form

Use `route_id` for a route selected from the catalog. To quote a pair instead, supply one sending currency (`from_currency_id` or `from`) and one receiving currency (`to_currency_id` or `to`). Keep currency codes as strings.

Use `amount` for the amount to send and `outcome_amount` for an explicit amount to receive. Pass the customer accounts in `income_account` and `outcome_account`.

Choose fees from the current route catalog. Send at most 128 entries in `selected_fees`, each with an `id` and an optional `scope` of `common` or `individual`. A single-choice route uses the first selection. Check `adjustments.selected_fees` on the quote before showing the total to the customer.

Put form answers under the group that declared them. For example, a form key called `email` in the user group belongs in `user_fields.email`.

### Reserve and recover a verification upload

For an order upload, set `resource_type` to `order` and put the order reference in `resource_id`. If you request a byte limit, use at least 1,024 bytes. The server can return a smaller limit.

For a standalone card check, provide `order` or `currency_id` with the card details. When submitting a card through an order, the URL already identifies the order.

Save the reservation UUID before uploading. If the transfer times out, call `await client.files.status(uuid)` before sending another copy. A pending reservation with no extensions and a zero byte limit cannot accept a file.

The client checks the reservation identifier and compares the reported byte count, when present, with the original upload. Compare `reply.data.upload_intent.file.checksum` with the SHA-256 digest of the original bytes when the server provides one. Only submit a `committed` document to verification. A recovered commit can return `consumed` if another worker already attached the document.

### Track an identity submission

For a manual form with one document, use the exact field key from the form and the UUID of a committed identity upload. Include the other required answers. Each upload belongs to one field and can be consumed only once.

```ts
import type { FieldValues } from '@iexexchanger/exchanger-sdk'

async function submitIdentityDocument(
    client: Exchanger,
    answers: FieldValues,
    field: string,
    uploadUuid: string,
): Promise<string> {
    const reply = await client.verification.submitIdentity({
        fields: answers,
        file_intents_by_field: { [field]: [uploadUuid] },
    })
    return reply.data.verification.uuid
}
```

Save the returned reference as an opaque string. Pass the exact value to `await client.verification.identity(reference)` to check the review. This reference identifies the submission. Each document has its own upload UUID.

### Check incoming payment

A customer can report a transfer or attach a receipt before the provider confirms payment. Call `await client.payments.status(order)` on your server. Match `reply.data.order.public_id` to the public ID saved at checkout.

If `reply.data.payment.provider_confirmed` is false, withhold fulfillment. A confirmation flag that disagrees with the recorded time produces a `ProtocolError`. In either case, check the latest order state before continuing. A canceled or expired order may already be final. Before releasing funds, also reconcile the amount and currency with the approved order.

## Recover a write after a timeout

1. Serialize the approved order with `serializeOrder(order)` from the package root. Store the bytes and a unique operation key atomically in your application.
2. Call `await client.exchange.submit(body, key)`. Use a separate key for each independent order, withdrawal or receipt.
3. If the connection fails, first check for a known result. Within the server's retention window, use the saved bytes and key to repeat the same operation. The SDK signs a fresh request for each attempt.
4. Record the returned identifier against the operation key before acknowledging the job. Check `reply.replayed` for an HTTP replay. A second worker can receive the same identifier, so enforce uniqueness in storage even when the flag is false.

A saved order is checked before transmission. If it contains an unsupported field, reconcile the original operation with the server before making another attempt. Editing the saved JSON can change the meaning of an approved order and invalidate its operation key.

### Handle concurrent submissions

For HTTP 409, check `ApiError.code` before deciding what to do.

| API code | Next step |
| --- | --- |
| `idempotency_in_progress` | Another request is processing the same key. Respect `Retry-After` from `error.headers.get('Retry-After')` when present, then retry with the original key and bytes. |
| `idempotency_conflict` | The key already belongs to different input. Stop automatic retries and reconcile the original operation before approving another write. |

### Recover a partner payout

A payout debits the partner balance in its base currency. The `currency_id` selects the currency delivered to the wallet. An omitted or null `amount` requests the entire available balance. For a partial payout, save an explicit decimal string with the approved `currency_id` and `wallet`. A saved payout with an unknown field such as `amout` is rejected before transmission.

Check `reply.data.replayed` as well as `reply.replayed`. The first flag belongs to the payout result. The second records whether the server marked this response as a replay. A cached response can contain the original result. Reconcile by operation key and payout ID before starting any follow-up action.

The key must contain 8 to 191 ASCII letters, digits, periods, underscores, colons or hyphens. A correlation ID links calls for tracing. It cannot deduplicate a write. For a receipt, retain the original file bytes, file name and MIME type alongside its key.

## Receive events

Use the secret returned by the subscription or rotation request for the corresponding destination. Keep it separate from the account token and outbound API signing secret.

Verify each delivery with `client.notifications.verifyWebhook(bytes, headers, { secret })`. A receiver that has no API credentials can use `verifyWebhook` from `@iexexchanger/exchanger-sdk/webhook` independently. Give the verifier the exact body bytes and uncombined header values before any JSON middleware changes them.

Reject a failed verification without applying changes. For a verified notification, check `event.test` before triggering business actions. Save `event.id` under a unique constraint with the resulting change. A retry may have a different delivery attempt number and the same event ID.

An order notification describes a transition that already happened. Read `await client.orders.summary(id)` for the latest stored status and `await client.orders.actions(id)` for the actions currently available to the customer. Handle a rejection if the order changes between the read and the next write.
