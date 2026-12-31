# API reference

[Quick start](../README.md) · [Integration guide](workflows.md)

Paths are relative to `/api/v3`. Signed requests use a bearer token and HMAC v2.
When several scopes appear, any one is sufficient. **Key** marks a required caller-owned
idempotency key. Keep that key and the original input together before the first attempt.

[system](#system) · [registry](#registry) · [catalog](#catalog) · [exchange](#exchange) · [orders](#orders) · [history](#history) · [payments](#payments) · [verification](#verification) · [files](#files) · [account](#account) · [partners](#partners) · [payouts](#payouts) · [subscriptions](#subscriptions) · [notifications](#notifications)

## system

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.system.check` | Public health ping<br>`GET /ping` | — | Public |
| `client.system.authenticate` | Authenticated health ping<br>`GET /private/ping` | — | Signed |
| `client.system.health` | Current client API health<br>`GET /private/health/client` | — | `public-api:client:health:read`<br>`public-api:client:read` |
| `client.system.scopes` | List public API scopes<br>`GET /private/scopes` | — | `public-api:scopes:read` |
| `client.system.usage` | API usage, quota and billing summary<br>`GET /private/usage` | — | `public-api:usage:read` |

## registry

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.registry.publicContracts` | Public contract version registry<br>`GET /public/contracts` | — | Public |
| `client.registry.publicContract` | Show one public contract version<br>`GET /public/contracts/{contract}` | — | Public |
| `client.registry.publicSchemas` | Public JSON Schema registry<br>`GET /public/schemas` | — | Public |
| `client.registry.publicSchema` | Show one JSON Schema<br>`GET /public/schemas/{schema}` | — | Public |
| `client.registry.contracts` | Authenticated contract version registry<br>`GET /private/contracts` | — | `public-api:contracts:read`<br>`public-api:scopes:read` |
| `client.registry.contract` | Show authenticated contract version<br>`GET /private/contracts/{contract}` | — | `public-api:contracts:read`<br>`public-api:scopes:read` |
| `client.registry.schemas` | Authenticated JSON Schema registry<br>`GET /private/schemas` | — | `public-api:schemas:read`<br>`public-api:contracts:read` |
| `client.registry.schema` | Show authenticated JSON Schema<br>`GET /private/schemas/{schema}` | — | `public-api:schemas:read`<br>`public-api:contracts:read` |

## catalog

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.catalog.paymentSystems` | List active payment systems<br>`GET /private/exchange/payment-systems` | — | `public-api:exchange:routes:read` |
| `client.catalog.routes` | List active exchange routes<br>`GET /private/exchange/routes` | — | `public-api:exchange:routes:read` |
| `client.catalog.route` | Show active exchange route<br>`GET /private/exchange/routes/{route}` | — | `public-api:exchange:routes:read` |
| `client.catalog.resolve` | Show exchange route details by currency pair<br>`GET /private/exchange/routes/details` | — | `public-api:exchange:routes:read` |
| `client.catalog.details` | Show exchange route details by id<br>`GET /private/exchange/routes/{route}/details` | — | `public-api:exchange:routes:read` |
| `client.catalog.capabilities` | Show route capability matrix by id<br>`GET /private/exchange/routes/{route}/capabilities` | — | `public-api:exchange:capabilities:read`<br>`public-api:exchange:routes:read` |
| `client.catalog.pairDetails` | Show exchange route details by selected currency pair ids<br>`GET /private/exchange/routes/{from}/{to}/details` | — | `public-api:exchange:routes:read` |
| `client.catalog.pairCapabilities` | Show route capability matrix by selected currency pair ids<br>`GET /private/exchange/routes/{from}/{to}/capabilities` | — | `public-api:exchange:capabilities:read`<br>`public-api:exchange:routes:read` |

## exchange

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.exchange.quote` | Preview exchange calculation<br>`POST /private/exchange/quotes` | JSON | `public-api:exchange:quotes:read` |
| `client.exchange.simulate` | Simulate exchange order creation without writing tasks<br>`POST /private/sandbox/exchange/orders/simulate` | JSON | `public-api:sandbox:run` |
| `client.exchange.preflight` | Validate an exchange order before creation<br>`POST /private/exchange/orders/preflight` | JSON | `public-api:exchange:preflight:read`<br>`public-api:exchange:quotes:read` |
| `client.exchange.submit` | Create exchange order<br>`POST /private/exchange/orders` | JSON | `public-api:exchange:orders:create`<br>**Key** |

## orders

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.orders.find` | Show current client exchange order<br>`GET /private/exchange/orders/{order}` | — | `public-api:orders:detail:read`<br>`public-api:orders:read` |
| `client.orders.cancelByDelete` | Cancel current client exchange order<br>`DELETE /private/exchange/orders/{order}` | — | `public-api:exchange:orders:cancel` |
| `client.orders.status` | Show compact order status<br>`GET /private/exchange/orders/{order}/status` | — | `public-api:orders:detail:read`<br>`public-api:orders:read` |
| `client.orders.actions` | Show order state machine and allowed actions<br>`GET /private/exchange/orders/{order}/actions` | — | `public-api:exchange:orders:actions:read`<br>`public-api:orders:detail:read`<br>`public-api:orders:read` |
| `client.orders.confirm` | Confirm payment or mark order unpaid<br>`POST /private/exchange/orders/{order}/confirm` | JSON | `public-api:exchange:orders:confirm` |
| `client.orders.cancel` | Cancel current client exchange order<br>`POST /private/exchange/orders/{order}/cancel` | — | `public-api:exchange:orders:cancel` |
| `client.orders.summary` | Read a compact order status<br>`GET /private/exchange/orders/{order}/status-summary` | — | `public-api:orders:detail:read`<br>`public-api:orders:read` |

## history

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.history.publicStatuses` | Public order status dictionary<br>`GET /public/orders/statuses` | — | Public |
| `client.history.statuses` | Order status dictionary<br>`GET /private/orders/statuses` | — | `public-api:orders:statuses:read`<br>`public-api:orders:read` |
| `client.history.list` | List current client orders<br>`GET /private/orders` | — | `public-api:orders:read` |
| `client.history.get` | Show one current client order<br>`GET /private/orders/{order}` | — | `public-api:orders:detail:read`<br>`public-api:orders:read` |

## payments

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.payments.instructions` | Read current payment instructions<br>`GET /private/exchange/orders/{order}/payment-instructions` | — | `public-api:exchange:payment-instructions:read` |
| `client.payments.prepare` | Prepare payment instructions<br>`POST /private/exchange/orders/{order}/payment-instructions` | — | `public-api:exchange:payment-instructions:write` |
| `client.payments.status` | Read payment progress<br>`GET /private/exchange/orders/{order}/payment-status` | — | `public-api:exchange:payment-instructions:read` |
| `client.payments.receipts` | List payment receipt metadata<br>`GET /private/exchange/orders/{order}/receipts` | — | `public-api:files:read` |
| `client.payments.attachReceipt` | Attach payment receipt<br>`POST /private/exchange/orders/{order}/receipts` | File | `public-api:files:write`<br>**Key** |

## verification

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.verification.forOrder` | Show verification requirements for an order<br>`GET /private/exchange/orders/{order}/verifications` | — | `public-api:verifications:read`<br>`public-api:orders:detail:read` |
| `client.verification.submit` | Submit verification data for an order<br>`POST /private/exchange/orders/{order}/verifications/submit` | JSON | `public-api:verifications:write` |
| `client.verification.requirements` | Show verification requirements for route or order<br>`GET /private/verifications/requirements` | — | `public-api:verifications:read`<br>`public-api:exchange:routes:read` |
| `client.verification.identityForm` | Read identity verification requirements<br>`GET /private/verifications/identity` | — | `public-api:verifications:read` |
| `client.verification.submitIdentity` | Create identity verification<br>`POST /private/verifications/identity` | JSON | `public-api:verifications:write` |
| `client.verification.identity` | Show identity verification<br>`GET /private/verifications/identity/{verification}` | — | `public-api:verifications:read` |
| `client.verification.identityActions` | Show identity verification actions<br>`GET /private/verifications/identity/{verification}/actions` | — | `public-api:verifications:read` |
| `client.verification.submitCard` | Create card/account verification<br>`POST /private/verifications/cards` | JSON | `public-api:verifications:write` |
| `client.verification.card` | Show card/account verification<br>`GET /private/verifications/cards/{verification}` | — | `public-api:verifications:read` |
| `client.verification.cardActions` | Show card/account verification actions<br>`GET /private/verifications/cards/{verification}/actions` | — | `public-api:verifications:read` |

## files

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.files.begin` | Create a one-time upload intent<br>`POST /private/files/upload-intents` | JSON | `public-api:files:write` |
| `client.files.status` | Show upload intent status<br>`GET /private/files/upload-intents/{intent}` | — | `public-api:files:read`<br>`public-api:files:write` |
| `client.files.commit` | Upload file into an intent<br>`POST /private/files/upload-intents/{intent}/commit` | File | `public-api:files:write` |
| `client.files.attachField` | Upload an exchange field file<br>`POST /private/exchange/routes/{route}/fields/{group}/{field}/files` | File | `public-api:files:write` |

## account

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.account.profile` | Current client profile<br>`GET /private/client` | — | `public-api:client:read` |
| `client.account.reviews` | List published reviews<br>`GET /private/reviews` | — | `public-api:reviews:read` |
| `client.account.review` | Create review for own order<br>`POST /private/reviews` | JSON | `public-api:reviews:write` |

## partners

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.partners.profile` | Partner profile and summary<br>`GET /private/partner` | — | `public-api:partner:read` |
| `client.partners.statistics` | Partner aggregated statistics<br>`GET /private/partner/statistics` | — | `public-api:partner:statistics:read` |
| `client.partners.referrals` | Attracted clients list<br>`GET /private/partner/referrals` | — | `public-api:partner:referrals:read` |
| `client.partners.exchanges` | Referral bonus exchanges<br>`GET /private/partner/exchanges` | — | `public-api:partner:exchanges:read` |

## payouts

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.payouts.methods` | Available partner payout methods and balance<br>`GET /private/partner/payout-methods` | — | `public-api:partner:payouts:read` |
| `client.payouts.list` | Partner payout requests<br>`GET /private/partner/payouts` | — | `public-api:partner:payouts:read` |
| `client.payouts.get` | Show an owned partner payout request<br>`GET /private/partner/payouts/{payout}` | — | `public-api:partner:payouts:read` |
| `client.payouts.request` | Request a partner payout<br>`POST /private/partner/payouts` | JSON | `public-api:partner:payouts:create`<br>**Key** |
| `client.payouts.preview` | Preview a partner payout<br>`POST /private/partner/payouts/preview` | JSON | `public-api:partner:payouts:read` |

## subscriptions

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.subscriptions.list` | List webhook endpoints<br>`GET /private/webhooks` | — | `public-api:webhooks:read` |
| `client.subscriptions.subscribe` | Create webhook endpoint<br>`POST /private/webhooks` | JSON | `public-api:webhooks:write` |
| `client.subscriptions.test` | Create a test webhook event<br>`POST /private/webhooks/test` | JSON (optional) | `public-api:webhooks:write` |
| `client.subscriptions.get` | Show webhook endpoint<br>`GET /private/webhooks/{webhook}` | — | `public-api:webhooks:read` |
| `client.subscriptions.update` | Update webhook endpoint<br>`PATCH /private/webhooks/{webhook}` | JSON | `public-api:webhooks:write` |
| `client.subscriptions.unsubscribe` | Delete webhook endpoint<br>`DELETE /private/webhooks/{webhook}` | — | `public-api:webhooks:write` |
| `client.subscriptions.rotateSecret` | Rotate webhook signing secret<br>`POST /private/webhooks/{webhook}/rotate-secret` | — | `public-api:webhooks:write` |

## notifications

| Method | Operation | Request body | Access |
| --- | --- | --- | --- |
| `client.notifications.events` | List webhook events<br>`GET /private/webhooks/events` | — | `public-api:webhooks:deliveries:read`<br>`public-api:webhooks:read` |
| `client.notifications.event` | Show webhook event<br>`GET /private/webhooks/events/{event}` | — | `public-api:webhooks:deliveries:read`<br>`public-api:webhooks:read` |
| `client.notifications.deliveries` | List webhook delivery attempts<br>`GET /private/webhooks/deliveries` | — | `public-api:webhooks:deliveries:read`<br>`public-api:webhooks:read` |
| `client.notifications.delivery` | Show webhook delivery attempt<br>`GET /private/webhooks/deliveries/{delivery}` | — | `public-api:webhooks:deliveries:read`<br>`public-api:webhooks:read` |
| `client.notifications.retry` | Retry webhook delivery attempt<br>`POST /private/webhooks/deliveries/{delivery}/retry` | — | `public-api:webhooks:deliveries:retry`<br>`public-api:webhooks:write` |
