import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { ApiError, verifyWebhook } from '../../src/index.js'
import { loadSandboxScenario, runSandboxOperator, sandboxUpload } from './sandbox.js'

const credentialsPath = process.env.IEX_SDK_SANDBOX_CREDENTIALS

/** Narrows parsed fixture data without trusting its declared JSON shape. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Validates the captured receiver's header value forms before signature verification. */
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

/** Loads the method field of every pinned operation for exact live GET coverage. */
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
 * Exercises SDK operations against a freshly seeded JPcoin partner on loopback.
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
            const publicPing = await client.platform.ping()
            const privatePing = await client.platform.privatePing()
            assert.equal(publicPing.http.status, 200)
            assert.equal(publicPing.result.status, 'ok')
            assert.equal(privatePing.result.site_name, publicPing.result.site_name)

            const [publicContracts, contracts, health, profile] = await Promise.all([
                client.platform.publicContracts(),
                client.platform.contracts(),
                client.platform.clientHealth(),
                client.account.profile(),
            ])
            assert.ok(publicContracts.result.contracts.length > 0)
            assert.ok(contracts.result.contracts.length > 0)
            assert.equal(health.result.health.version, 'client-health-v1')
            assert.equal(profile.result.id, credentials.owner_id)

            const routes = await client.exchange.routes({ per_page: 1, sort: '-id' })
            const capabilities = await client.exchange.routeCapabilities(credentials.route_id)
            const route = await client.exchange.route(credentials.route_id)
            assert.equal(routes.meta.pagination?.per_page, 1)
            assert.equal(capabilities.result.capabilities.route_id, credentials.route_id)
            assert.ok(route.result.from && route.result.to)
            references.fromCurrencyId = route.result.from.id
            references.toCurrencyId = route.result.to.id
        })

        await t.test('quote, preflight, order replay, and receipt replay', async () => {
            const fieldUpload = sandboxUpload(scenario.fieldFile, 'order-field.csv', 'text/csv')
            const field = await client.exchange.uploadRouteFieldFile(
                credentials.route_id,
                'in',
                credentials.route_field_id,
                fieldUpload,
            )
            assert.ok(field.result.file.token)
            assert.equal(field.result.file.size_bytes, fieldUpload.size)

            const quote = await client.exchange.quote({ route_id: credentials.route_id, amount: '10' })
            assert.equal(quote.result.quote.amounts.give, '10')
            assert.equal(quote.result.quote.amounts.receive, '12.5')
            assert.ok(quote.result.snapshot.hash)

            const orderInput = {
                route_id: credentials.route_id,
                amount: '10',
                from_requisite: 'synthetic-typescript-source',
                to_requisite: 'synthetic-typescript-destination',
                fields_in: { [credentials.route_field_key]: [field.result.file.token] },
                snapshot: quote.result.snapshot,
            }
            const preflight = await client.orders.preflight(orderInput)
            assert.equal(preflight.result.preflight.can_create_order, true)
            assert.equal(preflight.result.preflight.quote.amounts.receive, '12.5')

            const orderKey = `ts-order-${randomUUID()}`
            const original = await client.orders.create(orderInput, orderKey)
            const replay = await client.orders.create(orderInput, orderKey)
            assert.equal(original.http.status, 201)
            assert.equal(replay.result.order.id, original.result.order.id)
            assert.equal(replay.http.headers.get('idempotency-replayed'), 'true')
            assert.equal(original.result.order.amounts.receive, '12.5')
            const order = original.result.order.tracking_id
            assert.ok(order)
            assert.equal((await client.orders.get(order)).result.id, original.result.order.id)
            assert.equal(
                (await client.orders.statusSummary(order)).result.order.public_id,
                original.result.order.public_id,
            )

            const receiptFile = sandboxUpload(
                scenario.receiptFile,
                'synthetic-receipt.pdf',
                'application/pdf',
            )
            const receiptKey = `ts-receipt-${randomUUID()}`
            const receipt = await client.orders.attachReceipt(order, receiptFile, receiptKey)
            const receiptReplay = await client.orders.attachReceipt(order, receiptFile, receiptKey)
            const receipts = await client.orders.receipts(order, { limit: 1 })
            assert.equal(receipt.http.status, 201)
            assert.equal(receiptReplay.result.receipt.id, receipt.result.receipt.id)
            assert.equal(receiptReplay.http.headers.get('idempotency-replayed'), 'true')
            assert.equal(receipts.result.receipts.length, 1)
            assert.equal(receipts.result.receipts[0]?.id, receipt.result.receipt.id)

            const simulated = await client.exchange.simulate({
                route_id: credentials.route_id,
                amount: '10',
                from_requisite: 'synthetic-typescript-source',
                to_requisite: 'synthetic-typescript-destination',
            })
            assert.ok(simulated.result.simulation.id)
            assert.ok(simulated.result.simulation.event_id)
            assert.equal(simulated.result.simulation.will_create_order, false)
            assert.equal(simulated.result.simulation.created_task_id, null)
            assert.equal(simulated.result.simulation.preflight.can_create_order, true)
        })

        await t.test('both order cancellation routes', async () => {
            const input = {
                route_id: credentials.route_id,
                amount: '10',
                from_requisite: 'synthetic-typescript-source',
                to_requisite: 'synthetic-typescript-destination',
            }
            const first = await client.orders.create(input, `ts-cancel-post-${randomUUID()}`)
            const second = await client.orders.create(input, `ts-cancel-delete-${randomUUID()}`)
            const firstOrder = first.result.order.tracking_id
            const secondOrder = second.result.order.tracking_id
            assert.ok(firstOrder && secondOrder)
            assert.notEqual(first.result.order.id, second.result.order.id)

            const byPost = await client.orders.cancel(firstOrder)
            const byDelete = await client.orders.cancelByDelete(secondOrder)
            assert.equal(byPost.result.order.id, first.result.order.id)
            assert.equal(byDelete.result.order.id, second.result.order.id)
            assert.equal((await client.orders.get(firstOrder)).result.status.key, 'canceled_by_user')
            assert.equal((await client.orders.get(secondOrder)).result.status.key, 'canceled_by_user')
        })

        await t.test('manual identity approval', async () => {
            const requirements = await client.verification.identityRequirements()
            assert.equal(requirements.result.requirements.mode, 'manual')
            const created = await client.verification.createIdentity({
                fields: { full_name: 'Synthetic TypeScript SDK applicant' },
            })
            const identityId = created.result.verification.uuid
            assert.ok(identityId)
            references.identityId = identityId
            runSandboxOperator(scenario, 'approve-identity', credentials.partner, identityId)

            const [identity, actions] = await Promise.all([
                client.verification.identity(identityId),
                client.verification.identityActions(identityId),
            ])
            assert.equal(identity.result.verification.status.key, 'approved')
            assert.equal(actions.http.status, 200)
        })

        await t.test('card upload, verification, and provider payment confirmation', async () => {
            const order = credentials.card_order_tracking_id
            const before = await client.orders.paymentInstructions(order)
            assert.equal(before.result.payment_instructions.status, 'verification_required')
            const intent = await client.verification.createUploadIntent({
                purpose: 'card_verification',
                resource_type: 'order',
                resource_id: order,
            })
            const intentId = intent.result.upload_intent.uuid
            assert.ok(intentId)
            references.uploadIntentId = intentId
            const committed = await client.verification.commitUploadIntent(
                intentId,
                sandboxUpload(scenario.cardFile, 'synthetic-card.jpg', 'image/jpeg'),
            )
            assert.equal(committed.result.upload_intent.status, 'committed')
            assert.equal(
                (await client.verification.uploadIntent(intentId)).result.upload_intent.uuid,
                intentId,
            )

            const created = await client.verification.createCard({
                order,
                card_number: '4111 1111 1111 1111',
                name: 'Synthetic TypeScript cardholder',
                file_intent: intentId,
            })
            const cardId = created.result.verification.uuid ?? created.result.verification.id
            assert.ok(cardId)
            references.cardId = cardId
            runSandboxOperator(scenario, 'approve-card', credentials.partner, order)
            const [card, actions] = await Promise.all([
                client.verification.card(cardId),
                client.verification.cardActions(cardId),
            ])
            assert.equal(card.result.verification.status.key, 'approved')
            assert.equal(actions.http.status, 200)

            const prepared = await client.orders.preparePaymentInstructions(order)
            const ready = await client.orders.paymentInstructions(order)
            assert.equal(prepared.result.payment_instructions.tracking_id, order)
            assert.equal(ready.result.payment_instructions.status, 'ready')
            assert.ok(ready.result.payment_instructions.details)

            await client.orders.confirm(order, { type: 'paid' })
            assert.equal(
                (await client.orders.paymentStatus(order)).result.payment.provider_confirmed,
                false,
            )
            runSandboxOperator(scenario, 'accept-payment', credentials.partner, order)
            const accepted = await client.orders.paymentStatus(order)
            assert.equal(accepted.result.payment.provider_confirmed, true)
            assert.ok(accepted.result.payment.provider_confirmed_at)
        })

        await t.test('order-linked card submission uses a separate synthetic partner', async () => {
            const linkedPath = process.env.IEX_SDK_SANDBOX_ORDER_SUBMISSION_CREDENTIALS
            assert.ok(linkedPath, 'The linked-order fixture path is required')
            const linked = loadSandboxScenario(linkedPath)
            const order = linked.credentials.card_order_tracking_id
            const requirements = await linked.client.verification.forOrder(order)
            assert.equal(requirements.result.requirements.card.required, true)

            const intent = await linked.client.verification.createUploadIntent({
                purpose: 'card_verification',
                resource_type: 'order',
                resource_id: order,
            })
            const intentId = intent.result.upload_intent.uuid
            const committed = await linked.client.verification.commitUploadIntent(
                intentId,
                sandboxUpload(linked.cardFile, 'synthetic-linked-card.jpg', 'image/jpeg'),
            )
            assert.equal(committed.result.upload_intent.status, 'committed')

            const submitted = await linked.client.verification.submitForOrder(order, {
                card: {
                    card_number: '4111 1111 1111 1111',
                    file_intent: intentId,
                    name: 'Synthetic TypeScript cardholder',
                },
            })
            assert.equal(submitted.http.status, 200)
            assert.ok(!Array.isArray(submitted.result.submitted) && submitted.result.submitted.card)
            assert.equal(
                (await linked.client.verification.uploadIntent(intentId)).result.upload_intent.status,
                'consumed',
            )
        })

        await t.test('partner payout preview and replay', async () => {
            const methods = await client.partner.payoutMethods()
            assert.ok(methods.result.balance.can_request)
            assert.ok(
                methods.result.methods.some(
                    (method) =>
                        method.currency_id === credentials.payout_currency_id && method.code === 'XTS',
                ),
            )

            const input = {
                currency_id: credentials.payout_currency_id,
                wallet: 'synthetic-typescript-payout',
                amount: '10.125',
            }
            const preview = await client.partner.previewPayout(input)
            assert.equal(preview.result.preview.amount.requested, input.amount)

            const key = `ts-payout-${randomUUID()}`
            const created = await client.partner.createPayout(input, key)
            references.payoutId = created.result.payout.id
            const afterCreate = await client.partner.payoutMethods()
            const replay = await client.partner.createPayout(input, key)
            const afterReplay = await client.partner.payoutMethods()
            assert.equal(created.http.status, 201)
            assert.equal(replay.result.payout.id, created.result.payout.id)
            assert.equal(replay.result.payout.amount.base, preview.result.preview.amount.base)
            assert.ok(replay.http.headers.get('idempotency-replayed') === 'true' || replay.result.replayed)
            assert.notEqual(afterCreate.result.balance.available, methods.result.balance.available)
            assert.equal(afterReplay.result.balance.available, afterCreate.result.balance.available)
            assert.equal(
                (await client.partner.payout(created.result.payout.id)).result.payout.id,
                created.result.payout.id,
            )
        })

        await t.test('completed order review enters moderation', async () => {
            const response = await client.account.createReview(
                {
                    name: 'Synthetic TypeScript SDK reviewer',
                    text: 'Review created by the isolated TypeScript SDK scenario.',
                    rating: 5,
                    tracking_id: credentials.review_order_tracking_id,
                },
                { idempotencyKey: `ts-review-${randomUUID()}` },
            )
            assert.equal(response.http.status, 201)
            assert.ok(response.result.review.id > 0)
            assert.equal(response.result.review.status.name, 'moderation')
            assert.equal(response.result.review.status.is_published, false)
        })

        await t.test('webhook subscription lifecycle and durable secret recovery', async () => {
            const key = `ts-hook-create-${randomUUID()}`
            const request = {
                name: 'Synthetic TypeScript subscription',
                url: `https://8.8.8.8/jpcoin-partner-sandbox/${credentials.partner}/v2`,
                events: ['order.payment_received'],
                payload_version: 'v2' as const,
            }
            const created = await client.webhooks.create(request, { idempotencyKey: key })
            const replay = await client.webhooks.create(request, { idempotencyKey: key })
            const endpoint = created.result.endpoint
            assert.equal(created.http.status, 201)
            assert.ok(endpoint.secret)
            assert.equal(replay.result.endpoint.id, endpoint.id)
            assert.equal(replay.result.endpoint.secret, endpoint.secret)
            assert.equal(replay.http.headers.get('idempotency-replayed'), 'true')
            assert.equal((await client.webhooks.get(endpoint.id)).result.endpoint.secret, undefined)

            const updated = await client.webhooks.update(endpoint.id, {
                name: 'Updated synthetic TypeScript subscription',
            })
            assert.equal(updated.result.endpoint.id, endpoint.id)
            assert.equal(updated.result.endpoint.name, 'Updated synthetic TypeScript subscription')

            const rotationKey = `ts-hook-rotate-${randomUUID()}`
            const rotated = await client.webhooks.rotateSecret(endpoint.id, { idempotencyKey: rotationKey })
            const rotationReplay = await client.webhooks.rotateSecret(endpoint.id, {
                idempotencyKey: rotationKey,
            })
            assert.ok(rotated.result.endpoint.secret)
            assert.notEqual(rotated.result.endpoint.secret, endpoint.secret)
            assert.equal(rotationReplay.result.endpoint.secret, rotated.result.endpoint.secret)
            assert.equal(rotationReplay.http.headers.get('idempotency-replayed'), 'true')

            const removed = await client.webhooks.delete(endpoint.id)
            assert.equal(removed.result.deleted, true)
            assert.equal(removed.result.id, endpoint.id)
            await assert.rejects(
                () => client.webhooks.get(endpoint.id),
                (error: unknown) => error instanceof ApiError && error.status === 404,
            )
        })

        await t.test('captured webhook delivery verifies against exact HTTP bytes', async () => {
            const fixture = credentials.webhooks.v2
            const queued = await client.webhooks.test(
                {
                    endpoint_id: fixture.id,
                    event_type: 'order.payment_received',
                },
                { idempotencyKey: `ts-hook-test-${randomUUID()}` },
            )
            assert.equal(queued.result.event.type, 'api.test')
            assert.equal(queued.result.deliveries.length, 1)
            const eventId = queued.result.event.id
            const deliveryId = queued.result.deliveries[0]?.id
            assert.ok(deliveryId)
            references.eventId = eventId
            references.deliveryId = deliveryId

            const retried = await client.webhooks.retryDelivery(deliveryId)
            assert.equal(retried.result.delivery.id, deliveryId)
            assert.equal(retried.result.delivery.signature_version, 'v2')
            runSandboxOperator(scenario, 'drain-webhooks')
            const [event, delivery] = await Promise.all([
                client.webhooks.getEvent(eventId),
                client.webhooks.getDelivery(deliveryId),
            ])
            assert.equal(event.result.event.id, eventId)
            assert.equal(delivery.result.delivery.status, 'succeeded')
            assert.equal(delivery.result.delivery.signature_version, 'v2')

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
            const readCalls: Record<string, () => Promise<{ readonly http: { readonly status: number } }>> =
                {
                    getPing: () => client.platform.ping(),
                    getPublicContracts: () => client.platform.publicContracts(),
                    getPublicContractsByContract: () => client.platform.publicContract('route-api'),
                    getPublicSchemas: () => client.platform.publicSchemas(),
                    getPublicSchemasBySchema: () => client.platform.publicSchema('success-envelope.v1'),
                    getPrivatePing: () => client.platform.privatePing(),
                    getPrivateHealthClient: () => client.platform.clientHealth(),
                    getPrivateContracts: () => client.platform.contracts(),
                    getPrivateContractsByContract: () => client.platform.contract('route-api'),
                    getPrivateSchemas: () => client.platform.schemas(),
                    getPrivateSchemasBySchema: () => client.platform.schema('success-envelope.v1'),
                    getPublicOrdersStatuses: () => client.orders.publicStatuses(),
                    getPrivateScopes: () => client.platform.scopes(),
                    getPrivateUsage: () => client.platform.usage(),
                    getPrivateWebhooks: () => client.webhooks.list(),
                    getPrivateWebhooksEvents: () => client.webhooks.listEvents(),
                    getPrivateWebhooksEventsByEvent: () => client.webhooks.getEvent(eventId),
                    getPrivateWebhooksDeliveries: () => client.webhooks.listDeliveries(),
                    getPrivateWebhooksDeliveriesByDelivery: () => client.webhooks.getDelivery(deliveryId),
                    getPrivateWebhooksByWebhook: () => client.webhooks.get(endpoint),
                    getPrivateClient: () => client.account.profile(),
                    getPrivateExchangePaymentSystems: () => client.exchange.paymentSystems(),
                    getPrivateExchangeRoutes: () => client.exchange.routes(),
                    getPrivateExchangeRoutesByRoute: () => client.exchange.route(route),
                    getPrivateExchangeRoutesDetails: () =>
                        client.exchange.routeDetailsBySelector({
                            from_currency_id: fromCurrencyId,
                            to_currency_id: toCurrencyId,
                        }),
                    getPrivateExchangeRoutesByRouteDetails: () => client.exchange.routeDetails(route),
                    getPrivateExchangeRoutesByRouteCapabilities: () =>
                        client.exchange.routeCapabilities(route),
                    getPrivateExchangeRoutesByFromByToDetails: () =>
                        client.exchange.routeDetailsByCurrencyIds(fromCurrencyId, toCurrencyId),
                    getPrivateExchangeRoutesByFromByToCapabilities: () =>
                        client.exchange.routeCapabilitiesByCurrencyIds(fromCurrencyId, toCurrencyId),
                    getPrivateExchangeOrdersByOrder: () => client.orders.get(order),
                    getPrivateExchangeOrdersByOrderStatus: () => client.orders.status(order),
                    getPrivateExchangeOrdersByOrderActions: () => client.orders.actions(order),
                    getPrivateExchangeOrdersByOrderPaymentInstructions: () =>
                        client.orders.paymentInstructions(order),
                    getPrivateExchangeOrdersByOrderVerifications: () => client.verification.forOrder(order),
                    getPrivateFilesUploadIntentsByIntent: () =>
                        client.verification.uploadIntent(uploadIntentId),
                    getPrivateVerificationsRequirements: () =>
                        client.verification.requirements({ route_id: route }),
                    getPrivateVerificationsIdentity: () => client.verification.identityRequirements(),
                    getPrivateVerificationsIdentityByVerification: () =>
                        client.verification.identity(identityId),
                    getPrivateVerificationsIdentityByVerificationActions: () =>
                        client.verification.identityActions(identityId),
                    getPrivateVerificationsCardsByVerification: () => client.verification.card(cardId),
                    getPrivateVerificationsCardsByVerificationActions: () =>
                        client.verification.cardActions(cardId),
                    getPrivateReviews: () => client.account.reviews(),
                    getPrivateOrdersStatuses: () => client.orders.privateStatuses(),
                    getPrivateOrders: () => client.orders.list(),
                    getPrivateOrdersByOrder: () => client.orders.getAccountOrder(order),
                    getPrivatePartner: () => client.partner.profile(),
                    getPrivatePartnerStatistics: () => client.partner.statistics(),
                    getPrivatePartnerReferrals: () => client.partner.referrals(),
                    getPrivatePartnerExchanges: () => client.partner.exchanges(),
                    getPrivatePartnerPayoutMethods: () => client.partner.payoutMethods(),
                    getPrivatePartnerPayouts: () => client.partner.payouts(),
                    getPrivatePartnerPayoutsByPayout: () => client.partner.payout(payoutId),
                    getPrivateExchangeOrdersByOrderStatusSummary: () => client.orders.statusSummary(order),
                    getPrivateExchangeOrdersByOrderPaymentStatus: () => client.orders.paymentStatus(order),
                    getPrivateExchangeOrdersByOrderReceipts: () => client.orders.receipts(order),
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
                assert.equal(response.http.status, 200, operation)
            }
        })
    },
)
