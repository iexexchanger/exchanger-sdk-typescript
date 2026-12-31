import type { Reply } from '../../src/index.js'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ApiError, verifyWebhook } from '../../src/index.js'
import { loadSandboxScenario, runSandboxOperator, sandboxUpload } from './sandbox.js'

const credentialsPath = process.env.IEX_SDK_SANDBOX_CREDENTIALS

/**
 * Narrows parsed fixture data without trusting its declared JSON shape.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Validates the captured receiver's header value forms before signature verification.
 */
function isCapturedHeaders(value: unknown): value is Record<string, string | readonly string[]> {
    return (
        isRecord(value) &&
        Object.values(value).every(
            (entry) =>
                typeof entry === 'string' ||
                (Array.isArray(entry) && entry.every((item: unknown) => typeof item === 'string')),
        )
    )
}

/**
 * Loads the method field of every pinned operation for exact live GET coverage.
 */
function operationMethods(): Record<string, string> {
    const source: unknown = JSON.parse(
        readFileSync(join(process.cwd(), 'tests/fixtures/contract/operations.json'), 'utf8'),
    )
    assert.ok(isRecord(source), 'The pinned operation fixture must be an object')

    const methods: Record<string, string> = {}
    for (const [name, operation] of Object.entries(source)) {
        assert.ok(isRecord(operation) && typeof operation.method === 'string')
        methods[name] = operation.method
    }
    return methods
}

/**
 * Exercises SDK operations against a freshly seeded test partner on loopback.
 * The private runner creates a new partner for each invocation because approval,
 * payout, review, and order operations deliberately advance fixture state.
 */
test(
    'synthetic partner API workflows',
    { skip: credentialsPath === undefined, timeout: 240_000 },
    async (t) => {
        assert.ok(credentialsPath)
        const scenario = loadSandboxScenario(credentialsPath)
        const { client, credentials } = scenario
        const references: {
            fromCurrencyId?: number
            toCurrencyId?: number
            identityId?: string
            cardId?: string | number
            uploadIntentId?: string
            payoutId?: number
            eventId?: string
            deliveryId?: string
        } = {}

        await t.test('public and signed platform reads', async () => {
            const publicPing = await client.system.check()
            const privatePing = await client.system.authenticate()
            assert.equal(publicPing.status, 200)
            assert.equal(publicPing.data.status, 'ok')
            assert.equal(privatePing.data.site_name, publicPing.data.site_name)

            const [publicContracts, contracts, health, profile] = await Promise.all([
                client.registry.publicContracts(),
                client.registry.contracts(),
                client.system.health(),
                client.account.profile(),
            ])
            assert.ok(publicContracts.data.contracts.length > 0)
            assert.ok(contracts.data.contracts.length > 0)
            assert.equal(health.data.health.version, 'client-health-v1')
            assert.equal(profile.data.id, credentials.owner_id)

            const routes = await client.catalog.routes({ per_page: 1, sort: '-id' })
            const capabilities = await client.catalog.capabilities(credentials.route_id)
            const route = await client.catalog.route(credentials.route_id)
            assert.equal(routes.meta.pagination?.per_page, 1)
            assert.equal(capabilities.data.capabilities.route_id, credentials.route_id)
            assert.ok(route.data.from && route.data.to)
            references.fromCurrencyId = route.data.from.id
            references.toCurrencyId = route.data.to.id
        })

        await t.test('quote, preflight, order replay, and receipt replay', async () => {
            const fieldUpload = sandboxUpload(scenario.fieldFile, 'order-field.csv', 'text/csv')
            const field = await client.files.attachField(
                credentials.route_id,
                'in',
                credentials.route_field_id,
                fieldUpload,
            )
            assert.ok(field.data.file.token)
            assert.equal(field.data.file.size_bytes, fieldUpload.size)

            const quote = await client.exchange.quote({ route_id: credentials.route_id, amount: '10' })
            assert.equal(quote.data.quote.amounts.give, '10')
            assert.equal(quote.data.quote.amounts.receive, '12.5')
            assert.ok(quote.data.snapshot.hash)

            const orderInput = {
                route_id: credentials.route_id,
                amount: '10',
                income_account: 'synthetic-typescript-source',
                outcome_account: 'synthetic-typescript-destination',
                fields_in: { [credentials.route_field_key]: [field.data.file.token] },
                snapshot: quote.data.snapshot,
            }
            const preflight = await client.exchange.preflight(orderInput)
            assert.equal(preflight.data.preflight.can_create_order, true)
            assert.equal(preflight.data.preflight.quote.amounts.receive, '12.5')

            const orderKey = `ts-order-${randomUUID()}`
            const original = await client.exchange.submit(orderInput, orderKey)
            const replay = await client.exchange.submit(orderInput, orderKey)
            assert.equal(original.status, 201)
            assert.equal(replay.data.order.id, original.data.order.id)
            assert.equal(replay.headers.get('idempotency-replayed'), 'true')
            assert.equal(original.data.order.amounts.receive, '12.5')
            const order = original.data.order.tracking_id
            assert.ok(order)
            assert.equal((await client.orders.find(order)).data.id, original.data.order.id)
            assert.equal(
                (await client.orders.summary(order)).data.order.public_id,
                original.data.order.public_id,
            )

            const receiptFile = sandboxUpload(
                scenario.receiptFile,
                'synthetic-receipt.pdf',
                'application/pdf',
            )
            const receiptKey = `ts-receipt-${randomUUID()}`
            const receipt = await client.payments.attachReceipt(order, receiptFile, receiptKey)
            const receiptReplay = await client.payments.attachReceipt(order, receiptFile, receiptKey)
            const receipts = await client.payments.receipts(order, { limit: 1 })
            assert.equal(receipt.status, 201)
            assert.equal(receiptReplay.data.receipt.id, receipt.data.receipt.id)
            assert.equal(receiptReplay.headers.get('idempotency-replayed'), 'true')
            assert.equal(receipts.data.receipts.length, 1)
            assert.equal(receipts.data.receipts[0]?.id, receipt.data.receipt.id)

            const simulated = await client.exchange.simulate({
                route_id: credentials.route_id,
                amount: '10',
                income_account: 'synthetic-typescript-source',
                outcome_account: 'synthetic-typescript-destination',
            })
            assert.ok(simulated.data.simulation.id)
            assert.ok(simulated.data.simulation.event_id)
            assert.equal(simulated.data.simulation.will_create_order, false)
            assert.equal(simulated.data.simulation.created_task_id, null)
            assert.equal(simulated.data.simulation.preflight.can_create_order, true)
        })

        await t.test('both order cancellation routes', async () => {
            const input = {
                route_id: credentials.route_id,
                amount: '10',
                income_account: 'synthetic-typescript-source',
                outcome_account: 'synthetic-typescript-destination',
            }
            const first = await client.exchange.submit(input, `ts-cancel-post-${randomUUID()}`)
            const second = await client.exchange.submit(input, `ts-cancel-delete-${randomUUID()}`)
            const firstOrder = first.data.order.tracking_id
            const secondOrder = second.data.order.tracking_id
            assert.ok(firstOrder && secondOrder)
            assert.notEqual(first.data.order.id, second.data.order.id)

            const byPost = await client.orders.cancel(firstOrder)
            const byDelete = await client.orders.cancelByDelete(secondOrder)
            assert.equal(byPost.data.order.id, first.data.order.id)
            assert.equal(byDelete.data.order.id, second.data.order.id)
            assert.equal((await client.orders.find(firstOrder)).data.status.key, 'canceled_by_user')
            assert.equal((await client.orders.find(secondOrder)).data.status.key, 'canceled_by_user')
        })

        await t.test('bounded cursor traversal returns distinct orders and server metadata', async () => {
            const seen = new Set<number>()
            const pages = client.history.pages(
                { pagination: 'cursor', sort: '-id', per_page: 1 },
                { maxPages: 2 },
            )
            for await (const page of pages) {
                assert.equal(page.meta.pagination?.mode, 'cursor')
                assert.equal(page.data.length, 1)
                const order = page.data[0]
                assert.ok(order)
                seen.add(order.id)
            }
            assert.equal(seen.size, 2)
        })

        await t.test('manual identity approval', async () => {
            const requirements = await client.verification.identityForm()
            assert.equal(requirements.data.requirements.mode, 'manual')
            const created = await client.verification.submitIdentity({
                fields: { full_name: 'Synthetic TypeScript SDK applicant' },
            })
            const identityId = created.data.verification.uuid
            assert.ok(identityId)
            references.identityId = identityId
            runSandboxOperator(scenario, 'approve-identity', credentials.partner, identityId)

            const [identity, actions] = await Promise.all([
                client.verification.identity(identityId),
                client.verification.identityActions(identityId),
            ])
            assert.equal(identity.data.verification.status.key, 'approved')
            assert.equal(actions.status, 200)
        })

        await t.test('card upload, verification, and provider payment confirmation', async () => {
            const order = credentials.card_order_tracking_id
            const before = await client.payments.instructions(order)
            assert.equal(before.data.payment_instructions.status, 'verification_required')
            const intent = await client.files.begin({
                purpose: 'card_verification',
                resource_type: 'order',
                resource_id: order,
            })
            const intentId = intent.data.upload_intent.uuid
            assert.ok(intentId)
            references.uploadIntentId = intentId
            const committed = await client.files.commit(
                intentId,
                sandboxUpload(scenario.cardFile, 'synthetic-card.jpg', 'image/jpeg'),
            )
            assert.equal(committed.data.upload_intent.status, 'committed')
            assert.equal((await client.files.status(intentId)).data.upload_intent.uuid, intentId)

            const created = await client.verification.submitCard({
                order,
                card_number: '4111 1111 1111 1111',
                name: 'Synthetic TypeScript cardholder',
                file_intent: intentId,
            })
            const cardId = created.data.verification.uuid ?? created.data.verification.id
            assert.ok(cardId)
            references.cardId = cardId
            runSandboxOperator(scenario, 'approve-card', credentials.partner, order)
            const [card, actions] = await Promise.all([
                client.verification.card(cardId),
                client.verification.cardActions(cardId),
            ])
            assert.equal(card.data.verification.status.key, 'approved')
            assert.equal(actions.status, 200)

            const prepared = await client.payments.prepare(order)
            const ready = await client.payments.instructions(order)
            assert.equal(prepared.data.payment_instructions.tracking_id, order)
            assert.equal(ready.data.payment_instructions.status, 'ready')
            assert.ok(ready.data.payment_instructions.details)

            await client.orders.confirm(order, { type: 'paid' })
            assert.equal((await client.payments.status(order)).data.payment.provider_confirmed, false)
            runSandboxOperator(scenario, 'accept-payment', credentials.partner, order)
            const accepted = await client.payments.status(order)
            assert.equal(accepted.data.payment.provider_confirmed, true)
            assert.ok(accepted.data.payment.provider_confirmed_at)
        })

        await t.test('order-linked card submission uses a separate synthetic partner', async () => {
            const linkedPath = process.env.IEX_SDK_SANDBOX_ORDER_SUBMISSION_CREDENTIALS
            assert.ok(linkedPath, 'The linked-order fixture path is required')
            const linked = loadSandboxScenario(linkedPath)
            const order = linked.credentials.card_order_tracking_id
            const requirements = await linked.client.verification.forOrder(order)
            assert.equal(requirements.data.requirements.card.required, true)

            const intent = await linked.client.files.begin({
                purpose: 'card_verification',
                resource_type: 'order',
                resource_id: order,
            })
            const intentId = intent.data.upload_intent.uuid
            const committed = await linked.client.files.commit(
                intentId,
                sandboxUpload(linked.cardFile, 'synthetic-linked-card.jpg', 'image/jpeg'),
            )
            assert.equal(committed.data.upload_intent.status, 'committed')

            const submitted = await linked.client.verification.submit(order, {
                card: {
                    card_number: '4111 1111 1111 1111',
                    file_intent: intentId,
                    name: 'Synthetic TypeScript cardholder',
                },
            })
            assert.equal(submitted.status, 200)
            assert.ok('card' in submitted.data.submitted && submitted.data.submitted.card)
            assert.equal((await linked.client.files.status(intentId)).data.upload_intent.status, 'consumed')
        })

        await t.test('partner payout preview and replay', async () => {
            const methods = await client.payouts.methods()
            assert.ok(methods.data.balance.can_request)
            assert.ok(
                methods.data.methods.some(
                    (method) =>
                        method.currency_id === credentials.payout_currency_id && method.code === 'XTS',
                ),
            )

            const input = {
                currency_id: credentials.payout_currency_id,
                wallet: 'synthetic-typescript-payout',
                amount: '10.125',
            }
            const preview = await client.payouts.preview(input)
            assert.equal(preview.data.preview.amount.requested, input.amount)

            const key = `ts-payout-${randomUUID()}`
            const created = await client.payouts.request(input, key)
            references.payoutId = created.data.payout.id
            const afterCreate = await client.payouts.methods()
            const replay = await client.payouts.request(input, key)
            const afterReplay = await client.payouts.methods()
            assert.equal(created.status, 201)
            assert.equal(replay.data.payout.id, created.data.payout.id)
            assert.equal(replay.data.payout.amount.base, preview.data.preview.amount.base)
            assert.ok(replay.headers.get('idempotency-replayed') === 'true' || replay.data.replayed)
            assert.notEqual(afterCreate.data.balance.available, methods.data.balance.available)
            assert.equal(afterReplay.data.balance.available, afterCreate.data.balance.available)
            assert.equal(
                (await client.payouts.get(created.data.payout.id)).data.payout.id,
                created.data.payout.id,
            )
        })

        await t.test('completed order review enters moderation', async () => {
            const response = await client.account.review(
                {
                    name: 'Synthetic TypeScript SDK reviewer',
                    text: 'Review created by the isolated TypeScript SDK scenario.',
                    rating: 5,
                    tracking_id: credentials.review_order_tracking_id,
                },
                { key: `ts-review-${randomUUID()}` },
            )
            assert.equal(response.status, 201)
            assert.ok(response.data.review.id > 0)
            assert.equal(response.data.review.status.name, 'moderation')
            assert.equal(response.data.review.status.is_published, false)
        })

        await t.test('webhook subscription lifecycle and durable secret recovery', async () => {
            const sink = process.env.IEX_SDK_SANDBOX_WEBHOOK_SINK
            assert.ok(sink, 'The sandbox runner must supply its webhook sink')
            const key = `ts-hook-create-${randomUUID()}`
            const request = {
                name: 'Synthetic TypeScript subscription',
                url: `${sink}${credentials.partner}/v2`,
                events: ['order.payment_received'],
                payload_version: 'v2' as const,
            }
            const created = await client.subscriptions.subscribe(request, { key: key })
            const replay = await client.subscriptions.subscribe(request, { key: key })
            const endpoint = created.data.endpoint
            assert.equal(created.status, 201)
            assert.ok(endpoint.secret)
            assert.equal(replay.data.endpoint.id, endpoint.id)
            assert.equal(replay.data.endpoint.secret, endpoint.secret)
            assert.equal(replay.headers.get('idempotency-replayed'), 'true')
            assert.equal((await client.subscriptions.get(endpoint.id)).data.endpoint.secret, undefined)

            const updated = await client.subscriptions.update(endpoint.id, {
                name: 'Updated synthetic TypeScript subscription',
            })
            assert.equal(updated.data.endpoint.id, endpoint.id)
            assert.equal(updated.data.endpoint.name, 'Updated synthetic TypeScript subscription')

            const rotationKey = `ts-hook-rotate-${randomUUID()}`
            const rotated = await client.subscriptions.rotateSecret(endpoint.id, { key: rotationKey })
            const rotationReplay = await client.subscriptions.rotateSecret(endpoint.id, {
                key: rotationKey,
            })
            assert.ok(rotated.data.endpoint.secret)
            assert.notEqual(rotated.data.endpoint.secret, endpoint.secret)
            assert.equal(rotationReplay.data.endpoint.secret, rotated.data.endpoint.secret)
            assert.equal(rotationReplay.headers.get('idempotency-replayed'), 'true')

            const removed = await client.subscriptions.unsubscribe(endpoint.id)
            assert.equal(removed.data.deleted, true)
            assert.equal(removed.data.id, endpoint.id)
            await assert.rejects(
                () => client.subscriptions.get(endpoint.id),
                (error: unknown) => error instanceof ApiError && error.status === 404,
            )
        })

        await t.test('captured webhook delivery verifies against exact HTTP bytes', async () => {
            const fixture = credentials.webhooks.v2
            const queued = await client.subscriptions.test(
                {
                    endpoint_id: fixture.id,
                    event_type: 'order.payment_received',
                },
                { key: `ts-hook-test-${randomUUID()}` },
            )
            assert.equal(queued.data.event.type, 'api.test')
            assert.equal(queued.data.deliveries.length, 1)
            const eventId = queued.data.event.id
            const deliveryId = queued.data.deliveries[0]?.id
            assert.ok(deliveryId)
            references.eventId = eventId
            references.deliveryId = deliveryId

            const retried = await client.notifications.retry(deliveryId)
            assert.equal(retried.data.delivery.id, deliveryId)
            assert.equal(retried.data.delivery.signature_version, 'v2')
            runSandboxOperator(scenario, 'drain-webhooks')
            const [event, delivery] = await Promise.all([
                client.notifications.event(eventId),
                client.notifications.delivery(deliveryId),
            ])
            assert.equal(event.data.event.id, eventId)
            assert.equal(delivery.data.delivery.status, 'succeeded')
            assert.equal(delivery.data.delivery.signature_version, 'v2')

            const rows = readFileSync(scenario.captureFile, 'utf8').split('\n').filter(Boolean)
            let found = false
            for (const row of rows) {
                const captured: unknown = JSON.parse(row)
                if (typeof captured !== 'object' || captured === null || Array.isArray(captured)) continue
                const body = 'body' in captured ? captured.body : undefined
                const headers = 'headers' in captured ? captured.headers : undefined
                if (typeof body !== 'string' || !isCapturedHeaders(headers)) {
                    continue
                }
                const rawBody = Buffer.from(body, 'utf8')
                const verified = verifyWebhook(rawBody, headers, {
                    secret: fixture.secret,
                })
                if (verified?.id !== eventId) continue
                assert.equal(verified.type, 'api.test')
                assert.equal(verified.sample_of, 'order.payment_received')
                assert.equal(verified.payload_version, 'v2')
                assert.equal(
                    verifyWebhook(Buffer.from(`${body} `), headers, {
                        secret: fixture.secret,
                    }),
                    null,
                )
                found = true
                break
            }
            assert.equal(found, true, 'The synthetic receiver did not capture the expected signed event')
        })

        await t.test('all 55 pinned GET operations return through their public SDK methods', async () => {
            const {
                fromCurrencyId,
                toCurrencyId,
                identityId,
                cardId,
                uploadIntentId,
                payoutId,
                eventId,
                deliveryId,
            } = references
            assert.ok(
                fromCurrencyId &&
                    toCurrencyId &&
                    identityId &&
                    cardId &&
                    uploadIntentId &&
                    payoutId &&
                    eventId &&
                    deliveryId,
                'The write workflows did not produce every read-matrix identifier',
            )

            const order = credentials.card_order_tracking_id
            const route = credentials.route_id
            const endpoint = credentials.webhooks.v2.id
            const readCalls: Record<string, () => Promise<Reply<unknown>>> = {
                getPing: () => client.system.check(),
                getPublicContracts: () => client.registry.publicContracts(),
                getPublicContractsByContract: () => client.registry.publicContract('route-api'),
                getPublicSchemas: () => client.registry.publicSchemas(),
                getPublicSchemasBySchema: () => client.registry.publicSchema('success-envelope.v1'),
                getPrivatePing: () => client.system.authenticate(),
                getPrivateHealthClient: () => client.system.health(),
                getPrivateContracts: () => client.registry.contracts(),
                getPrivateContractsByContract: () => client.registry.contract('route-api'),
                getPrivateSchemas: () => client.registry.schemas(),
                getPrivateSchemasBySchema: () => client.registry.schema('success-envelope.v1'),
                getPublicOrdersStatuses: () => client.history.publicStatuses(),
                getPrivateScopes: () => client.system.scopes(),
                getPrivateUsage: () => client.system.usage(),
                getPrivateWebhooks: () => client.subscriptions.list(),
                getPrivateWebhooksEvents: () => client.notifications.events(),
                getPrivateWebhooksEventsByEvent: () => client.notifications.event(eventId),
                getPrivateWebhooksDeliveries: () => client.notifications.deliveries(),
                getPrivateWebhooksDeliveriesByDelivery: () => client.notifications.delivery(deliveryId),
                getPrivateWebhooksByWebhook: () => client.subscriptions.get(endpoint),
                getPrivateClient: () => client.account.profile(),
                getPrivateExchangePaymentSystems: () => client.catalog.paymentSystems(),
                getPrivateExchangeRoutes: () => client.catalog.routes(),
                getPrivateExchangeRoutesByRoute: () => client.catalog.route(route),
                getPrivateExchangeRoutesDetails: () =>
                    client.catalog.resolve({
                        from_currency_id: fromCurrencyId,
                        to_currency_id: toCurrencyId,
                    }),
                getPrivateExchangeRoutesByRouteDetails: () => client.catalog.details(route),
                getPrivateExchangeRoutesByRouteCapabilities: () => client.catalog.capabilities(route),
                getPrivateExchangeRoutesByFromByToDetails: () =>
                    client.catalog.pairDetails(fromCurrencyId, toCurrencyId),
                getPrivateExchangeRoutesByFromByToCapabilities: () =>
                    client.catalog.pairCapabilities(fromCurrencyId, toCurrencyId),
                getPrivateExchangeOrdersByOrder: () => client.orders.find(order),
                getPrivateExchangeOrdersByOrderStatus: () => client.orders.status(order),
                getPrivateExchangeOrdersByOrderActions: () => client.orders.actions(order),
                getPrivateExchangeOrdersByOrderPaymentInstructions: () =>
                    client.payments.instructions(order),
                getPrivateExchangeOrdersByOrderVerifications: () => client.verification.forOrder(order),
                getPrivateFilesUploadIntentsByIntent: () => client.files.status(uploadIntentId),
                getPrivateVerificationsRequirements: () =>
                    client.verification.requirements({ route_id: route }),
                getPrivateVerificationsIdentity: () => client.verification.identityForm(),
                getPrivateVerificationsIdentityByVerification: () =>
                    client.verification.identity(identityId),
                getPrivateVerificationsIdentityByVerificationActions: () =>
                    client.verification.identityActions(identityId),
                getPrivateVerificationsCardsByVerification: () => client.verification.card(cardId),
                getPrivateVerificationsCardsByVerificationActions: () =>
                    client.verification.cardActions(cardId),
                getPrivateReviews: () => client.account.reviews(),
                getPrivateOrdersStatuses: () => client.history.statuses(),
                getPrivateOrders: () => client.history.list(),
                getPrivateOrdersByOrder: () => client.history.get(order),
                getPrivatePartner: () => client.partners.profile(),
                getPrivatePartnerStatistics: () => client.partners.statistics(),
                getPrivatePartnerReferrals: () => client.partners.referrals(),
                getPrivatePartnerExchanges: () => client.partners.exchanges(),
                getPrivatePartnerPayoutMethods: () => client.payouts.methods(),
                getPrivatePartnerPayouts: () => client.payouts.list(),
                getPrivatePartnerPayoutsByPayout: () => client.payouts.get(payoutId),
                getPrivateExchangeOrdersByOrderStatusSummary: () => client.orders.summary(order),
                getPrivateExchangeOrdersByOrderPaymentStatus: () => client.payments.status(order),
                getPrivateExchangeOrdersByOrderReceipts: () => client.payments.receipts(order),
            }

            const expected = Object.entries(operationMethods())
                .filter(([, method]) => method === 'GET')
                .map(([operation]) => operation)
                .sort()
            assert.equal(expected.length, 55)
            assert.deepEqual(Object.keys(readCalls).sort(), expected)

            for (const operation of expected) {
                const invoke = readCalls[operation]
                assert.ok(invoke)
                const response = await invoke()
                assert.equal(response.status, 200, operation)
                assert.ok(response.meta.request_id, operation)
                assert.ok(response.meta.correlation_id, operation)
            }

            const matrixPath = process.env.IEX_SDK_READ_MATRIX_IDS
            if (matrixPath) {
                const identifiers = {
                    from_currency_id: fromCurrencyId,
                    to_currency_id: toCurrencyId,
                    identity_id: identityId,
                    card_id: cardId,
                    upload_intent_id: uploadIntentId,
                    payout_id: payoutId,
                    event_id: eventId,
                    delivery_id: deliveryId,
                }
                writeFileSync(matrixPath, JSON.stringify(identifiers), { flag: 'wx', mode: 0o600 })
            }
        })
    },
)
