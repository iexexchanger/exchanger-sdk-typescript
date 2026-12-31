import type { Reply, Upload, UploadIntent, VerificationActions } from '../../src/index.js'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import {
    ApiError,
    serializeOrder,
    serializePayout,
    TransportError,
    verifyWebhook,
} from '../../src/index.js'
import { loadSandboxScenario, parsePrivateJson, runSandboxOperator, sandboxUpload } from './sandbox.js'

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
 * Exercise each public numbered iterator within the existing GET request budget.
 * Returning the first reply closes the iterator and keeps the operation's trace
 * metadata available for the common read checks, even when the collection is empty.
 */
async function firstNumberedPage<T>(pages: AsyncIterable<Reply<T>>): Promise<Reply<T>> {
    for await (const page of pages) {
        const position = page.meta.pagination
        assert.ok(position?.mode === 'page', 'Expected a numbered page')
        assert.equal(position.current_page, 1)
        return page
    }
    assert.fail('The iterator did not return the first page')
}

/**
 * Convert the synthetic XTS amounts to a common decimal scale for exact subtraction.
 * Keep every significant digit and reject excessive precision instead of rounding a debit.
 */
function xtsUnits(amount: string): bigint {
    assert.ok(/^\d+(?:\.\d+)?$/u.test(amount), 'Expected a nonnegative decimal balance')
    const [whole, fraction = ''] = amount.split('.')
    const significant = fraction.replace(/0+$/u, '')
    assert.ok(whole && significant.length <= 18, 'Unexpected precision in the XTS fixture')
    return BigInt(whole + significant.padEnd(18, '0'))
}

/**
 * Confirm that the server recorded the exact photo and its original metadata.
 * Compare the checksum as a boolean so a failed assertion never prints a file fingerprint.
 */
function assertCommittedPhoto(intent: UploadIntent, id: string, photo: Upload): void {
    assert.equal(intent.uuid, id)
    assert.equal(intent.status, 'committed')
    assert.ok(intent.committed_at)
    assert.equal(intent.file.original_name, photo.filename)
    assert.equal(intent.file.mime, photo.contentType)
    assert.equal(intent.file.size, photo.size)
    const checksum = createHash('sha256').update(photo.bytes).digest('hex')
    assert.ok(intent.file.checksum === checksum, 'The stored photo checksum differs from the upload')
}

/**
 * Check the next actions a verification UI would show before and after approval.
 * Both records go directly from pending to approved, so neither should permit resubmission.
 */
function assertReviewState(actions: VerificationActions, expected: 'pending' | 'approved'): void {
    assert.equal(actions.status.key, expected)
    assert.equal(actions.status.is_final_approved, expected === 'approved')
    assert.equal(actions.allowed_actions.wait_review.allowed, expected === 'pending')
    assert.equal(actions.allowed_actions.resubmit_after_reject.allowed, false)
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
        const canceledOrderIds: number[] = []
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
            const correlationId = randomUUID()
            const privatePing = await client.system.authenticate({ locale: 'en', correlationId })
            assert.equal(publicPing.status, 200)
            assert.equal(publicPing.data.status, 'ok')
            assert.equal(privatePing.data.site_name, publicPing.data.site_name)
            assert.equal(privatePing.meta.correlation_id, correlationId)
            assert.equal(privatePing.headers.get('x-correlation-id'), correlationId)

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
            const lookup = { route_id: credentials.route_id }
            const terms = await client.catalog.resolve(lookup)
            const capabilities = await client.catalog.capabilities(lookup)
            const route = await client.catalog.route(credentials.route_id)
            assert.equal(routes.meta.pagination?.per_page, 1)
            assert.equal(terms.data.route.id, credentials.route_id)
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
            assert.ok(field.data.file.token, 'The field upload did not issue a file token')
            assert.equal(field.data.file.extension, 'csv')
            assert.equal(field.data.file.size_bytes, fieldUpload.size)

            const quote = await client.exchange.quote({ route_id: credentials.route_id, amount: '10' })
            assert.equal(quote.data.quote.amounts.give, '10')
            assert.equal(quote.data.quote.amounts.receive, '12.5')
            assert.equal(quote.data.snapshot.route_id, credentials.route_id)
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
            assert.equal(preflight.data.preflight.allowed, true)
            assert.equal(preflight.data.preflight.snapshot.route_id, credentials.route_id)
            assert.equal(preflight.data.preflight.quote.amounts.receive, '12.5')

            const orderKey = `ts-order-${randomUUID()}`
            const savedOrder = serializeOrder(orderInput)
            const original = await client.exchange.submit(savedOrder, orderKey)
            const replay = await client.exchange.submit(savedOrder, orderKey)
            assert.equal(original.status, 201)
            assert.equal(original.replayed, false)
            assert.equal(replay.replayed, true)
            assert.notEqual(replay.meta.request_id, original.meta.request_id)
            assert.equal(replay.data.order.id, original.data.order.id)
            assert.equal(replay.data.order.public_id, original.data.order.public_id)
            assert.equal(replay.data.order.tracking_id, original.data.order.tracking_id)
            assert.equal(original.data.order.direction.id, credentials.route_id)
            assert.equal(original.data.order.amounts.give, quote.data.quote.amounts.give)
            assert.equal(original.data.order.amounts.receive, quote.data.quote.amounts.receive)
            const order = original.data.order.tracking_id
            assert.ok(order)
            const full = await client.orders.find(order)
            assert.equal(full.data.id, original.data.order.id)
            assert.equal(full.data.amounts.receive, quote.data.quote.amounts.receive)
            assert.ok(full.data.status.key)
            const summary = await client.orders.summary(order)
            assert.equal(summary.data.order.public_id, full.data.public_id)
            assert.equal(summary.data.status.key, full.data.status.key)
            assert.equal('amounts' in summary.data.order, false)

            const receiptFile = sandboxUpload(
                scenario.receiptFile,
                'synthetic-receipt.pdf',
                'application/pdf',
            )
            const receiptKey = `ts-receipt-${randomUUID()}`
            const receipt = await client.payments.attachReceipt(order, receiptFile, receiptKey)
            const receiptReplay = await client.payments.attachReceipt(order, receiptFile, receiptKey)
            assert.equal(receipt.status, 201)
            assert.equal(receipt.replayed, false)
            assert.equal(receipt.data.receipt.size_bytes, receiptFile.size)
            assert.equal(receipt.data.receipt.mime_type, receiptFile.contentType)
            assert.equal(receiptReplay.data.receipt.id, receipt.data.receipt.id)
            assert.equal(receiptReplay.replayed, true)

            const secondReceipt = await client.payments.attachReceipt(
                order,
                sandboxUpload(scenario.receiptFile, 'synthetic-second-receipt.pdf', 'application/pdf'),
                `ts-receipt-${randomUUID()}`,
            )
            assert.equal(secondReceipt.replayed, false)
            assert.ok(secondReceipt.data.receipt.id > receipt.data.receipt.id)
            const receipts = await client.payments.receipts(order, { limit: 1 })
            assert.equal(receipts.data.receipts.length, 1)
            assert.equal(receipts.data.receipts[0]?.id, receipt.data.receipt.id)
            const afterId = receipts.data.next_after_id
            assert.equal(afterId, receipt.data.receipt.id)
            const remaining = await client.payments.receipts(order, { after_id: afterId, limit: 1 })
            assert.equal(remaining.data.receipts.length, 1)
            assert.equal(remaining.data.receipts[0]?.id, secondReceipt.data.receipt.id)
            assert.equal(remaining.data.next_after_id, null)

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
            assert.equal(simulated.data.simulation.preflight.allowed, true)
            assert.equal(
                simulated.data.simulation.preflight.quote.amounts.receive,
                quote.data.quote.amounts.receive,
            )
        })

        await t.test('cancel by tracking reference and public order number', async () => {
            const input = {
                route_id: credentials.route_id,
                amount: '10',
                income_account: 'synthetic-typescript-source',
                outcome_account: 'synthetic-typescript-destination',
            }
            const first = await client.exchange.submit(input, `ts-cancel-tracking-${randomUUID()}`)
            const second = await client.exchange.submit(input, `ts-cancel-number-${randomUUID()}`)
            const firstOrder = first.data.order.tracking_id
            const secondOrder = second.data.order.public_id
            assert.ok(firstOrder && secondOrder)
            assert.notEqual(first.data.order.id, second.data.order.id)

            const firstCancellation = await client.orders.cancel(firstOrder)
            const secondCancellation = await client.orders.cancel(secondOrder)
            assert.equal(firstCancellation.data.order.id, first.data.order.id)
            assert.equal(secondCancellation.data.order.id, second.data.order.id)
            assert.equal(firstCancellation.data.order.status.key, 'canceled_by_user')
            assert.equal(secondCancellation.data.order.status.key, 'canceled_by_user')
            assert.equal((await client.orders.find(firstOrder)).data.status.key, 'canceled_by_user')
            assert.equal((await client.orders.find(secondOrder)).data.status.key, 'canceled_by_user')
            canceledOrderIds.push(second.data.order.id, first.data.order.id)
        })

        await t.test('canceled history traversal resumes from its last committed cursor', async () => {
            // These two statuses select exactly the two canceled orders and the seeded
            // completed order. A missing filter on any page would include pending orders.
            const query = { filter: { status: ['canceled_by_user', 'completed'] }, per_page: 1 }
            const controller = new AbortController()
            const initial = client.history.pages(
                { ...query, pagination: 'cursor', sort: '-id' },
                { maxPages: 3, signal: controller.signal },
            )
            const first = await initial.next()
            assert.ok(!first.done, 'Expected the most recent canceled order')
            const start = first.value.meta.pagination
            assert.ok(start?.mode === 'cursor')
            assert.equal(start.per_page, 1)
            assert.ok(start.cursor === null, 'Unexpected starting cursor')
            assert.deepEqual(start.sort, ['-id'])
            assert.equal(start.has_more, true)
            assert.ok(start.next_cursor, 'Missing continuation after the first order')
            assert.equal(first.value.data.length, 1)
            assert.equal(first.value.data[0]?.id, canceledOrderIds[0])
            assert.equal(first.value.data[0]?.status.key, 'canceled_by_user')
            controller.abort()
            await assert.rejects(
                initial.next(),
                (error: unknown) => error instanceof TransportError && error.reason === 'aborted',
            )

            // A fresh iterator must recover both the pagination mode and direction
            // from the cursor, while the caller supplies the original filters.
            let checkpoint: string | null = start.next_cursor
            const resumed = client.history.pages({ ...query, cursor: checkpoint }, { maxPages: 2 })
            let count = 0
            for await (const page of resumed) {
                const position = page.meta.pagination
                assert.ok(position?.mode === 'cursor')
                assert.ok(position.cursor === checkpoint, 'The cursor did not resume at the saved position')
                assert.equal(position.per_page, 1)
                assert.deepEqual(position.sort, ['-id'])
                assert.equal(page.data.length, 1)
                const order = page.data[0]
                assert.ok(order)
                if (count === 0) {
                    assert.equal(order.id, canceledOrderIds[1])
                    assert.equal(order.status.key, 'canceled_by_user')
                    assert.equal(position.has_more, true)
                    assert.ok(position.next_cursor, 'Missing continuation for the completed order')
                } else {
                    assert.equal(order.tracking_id, credentials.review_order_tracking_id)
                    assert.equal(order.status.key, 'completed')
                    assert.equal(position.has_more, false)
                }
                checkpoint = position.next_cursor
                count++
            }
            assert.equal(count, 2)
            assert.ok(checkpoint === null, 'The final order must end the traversal')
        })

        await t.test('manual identity approval', async () => {
            const requirements = await client.verification.identityForm()
            assert.equal(requirements.data.requirements.mode, 'manual')
            assert.equal(requirements.data.requirements.current.key, 'not_submitted')
            assert.ok(
                requirements.data.requirements.form?.fields.some(
                    (field) => field.key === 'full_name' && field.type === 'input' && field.required,
                ),
                'The identity form must advertise the required full name',
            )
            const created = await client.verification.submitIdentity({
                fields: { full_name: 'Synthetic TypeScript SDK applicant' },
            })
            const identityId = created.data.verification.uuid
            assert.ok(identityId)
            assert.equal(created.data.verification.status.key, 'pending')
            assertReviewState(
                (await client.verification.identityActions(identityId)).data.actions,
                'pending',
            )
            references.identityId = identityId
            runSandboxOperator(scenario, 'approve-identity', credentials.partner, identityId)

            const [identity, actions] = await Promise.all([
                client.verification.identity(identityId),
                client.verification.identityActions(identityId),
            ])
            assert.equal(identity.data.verification.status.key, 'approved')
            assert.equal(identity.data.verification.id, created.data.verification.id)
            assertReviewState(actions.data.actions, 'approved')
        })

        await t.test('card upload, verification, and provider payment confirmation', async () => {
            const order = credentials.card_order_tracking_id
            const before = await client.payments.instructions(order)
            assert.equal(before.data.payment_instructions.status, 'verification_required')
            assert.ok(
                before.data.payment_instructions.details === null,
                'Payment details must wait for card approval',
            )
            const intent = await client.files.begin({
                purpose: 'card_verification',
                resource_type: 'order',
                resource_id: order,
            })
            const intentId = intent.data.upload_intent.uuid
            assert.ok(intentId)
            assert.equal(intent.data.upload_intent.purpose, 'card_verification')
            assert.equal(intent.data.upload_intent.status, 'pending')
            references.uploadIntentId = intentId
            const photo = sandboxUpload(scenario.cardFile, 'synthetic-card.jpg', 'image/jpeg')
            assert.ok(intent.data.upload_intent.max_bytes >= photo.size)
            const committed = await client.files.commit(intentId, photo)
            assertCommittedPhoto(committed.data.upload_intent, intentId, photo)

            const created = await client.verification.submitCard({
                order,
                card_number: '4111 1111 1111 1111',
                name: 'Synthetic TypeScript cardholder',
                file_intent: intentId,
            })
            const cardId = created.data.verification.uuid ?? created.data.verification.id
            assert.ok(cardId)
            assert.equal(created.data.verification.status.key, 'pending')
            const consumed = await client.files.status(intentId)
            assert.equal(consumed.data.upload_intent.uuid, intentId)
            assert.equal(consumed.data.upload_intent.status, 'consumed')
            assert.ok(consumed.data.upload_intent.consumed_at)
            assertReviewState((await client.verification.cardActions(cardId)).data.actions, 'pending')
            references.cardId = cardId
            runSandboxOperator(scenario, 'approve-card', credentials.partner, order)
            const [card, actions] = await Promise.all([
                client.verification.card(cardId),
                client.verification.cardActions(cardId),
            ])
            assert.equal(card.data.verification.status.key, 'approved')
            assert.equal(card.data.verification.id, created.data.verification.id)
            assertReviewState(actions.data.actions, 'approved')

            const prepared = await client.payments.prepare(order)
            const ready = await client.payments.instructions(order)
            assert.equal(prepared.data.payment_instructions.tracking_id, order)
            assert.ok(
                prepared.data.payment_instructions.details === null,
                'Preparation must withhold payment details',
            )
            assert.equal(ready.data.payment_instructions.status, 'ready')
            assert.equal(ready.data.payment_instructions.mode, 'requisites')
            assert.ok(ready.data.payment_instructions.details?.account, 'Missing approved payment account')

            const declared = await client.orders.confirm(order, { type: 'paid' })
            assert.equal(declared.data.order.status.key, 'waiting_handle')
            const waiting = await client.payments.status(order)
            assert.equal(waiting.data.payment.provider_confirmed, false)
            assert.equal(waiting.data.payment.provider_confirmed_at, null)
            runSandboxOperator(scenario, 'accept-payment', credentials.partner, order)
            const accepted = await client.payments.status(order)
            assert.equal(accepted.data.payment.provider_confirmed, true)
            assert.ok(accepted.data.payment.provider_confirmed_at)
        })

        await t.test('order-linked card submission uses a separate synthetic partner', async () => {
            const linkedPath = process.env.IEX_SDK_SANDBOX_ORDER_SUBMISSION_CREDENTIALS
            assert.ok(linkedPath, 'The linked-order fixture path is required')
            const linked = loadSandboxScenario(linkedPath)
            assert.notEqual(linked.credentials.owner_id, credentials.owner_id)
            const order = linked.credentials.card_order_tracking_id
            const requirements = await linked.client.verification.forOrder(order)
            assert.equal(requirements.data.requirements.card.required, true)

            const intent = await linked.client.files.begin({
                purpose: 'card_verification',
                resource_type: 'order',
                resource_id: order,
            })
            const intentId = intent.data.upload_intent.uuid
            assert.equal(intent.data.upload_intent.status, 'pending')
            const photo = sandboxUpload(linked.cardFile, 'synthetic-linked-card.jpg', 'image/jpeg')
            const committed = await linked.client.files.commit(intentId, photo)
            assertCommittedPhoto(committed.data.upload_intent, intentId, photo)

            const submitted = await linked.client.verification.submit(order, {
                card: {
                    card_number: '4111 1111 1111 1111',
                    file_intent: intentId,
                    name: 'Synthetic TypeScript cardholder',
                },
            })
            assert.equal(submitted.status, 200)
            assert.ok('card' in submitted.data.submitted && submitted.data.submitted.card)
            assert.equal(submitted.data.submitted.card.status.key, 'pending')
            assert.equal(submitted.data.requirements.card.current.key, 'pending')
            assert.equal((await linked.client.files.status(intentId)).data.upload_intent.status, 'consumed')
        })

        await t.test('partner payout preview and replay', async () => {
            const methods = await client.payouts.methods()
            assert.ok(methods.data.balance.can_request)
            assert.equal(methods.data.balance.currency, 'XTS')
            const initialBalance = xtsUnits(methods.data.balance.available)
            assert.equal(initialBalance, xtsUnits('100'))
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
            assert.equal(preview.data.preview.currency.id, input.currency_id)
            assert.equal(preview.data.preview.amount.base_currency, methods.data.balance.currency)
            const debit = xtsUnits(preview.data.preview.amount.base)
            assert.equal(debit, xtsUnits(input.amount))

            const key = `ts-payout-${randomUUID()}`
            const savedPayout = serializePayout(input)
            const created = await client.payouts.request(savedPayout, key)
            references.payoutId = created.data.payout.id
            const afterCreate = await client.payouts.methods()
            const replay = await client.payouts.request(savedPayout, key)
            const afterReplay = await client.payouts.methods()
            assert.equal(created.status, 201)
            assert.equal(created.replayed, false)
            assert.equal(created.data.replayed, false)
            assert.equal(created.data.payout.status, 'pending')
            assert.equal(created.data.payout.currency?.id, input.currency_id)
            assert.equal(xtsUnits(created.data.payout.amount.base), debit)
            assert.equal(created.data.payout.amount.base_currency, methods.data.balance.currency)
            assert.equal(replay.data.payout.id, created.data.payout.id)
            assert.equal(replay.data.payout.amount.base, preview.data.preview.amount.base)
            assert.ok(replay.replayed || replay.data.replayed)
            assert.equal(afterCreate.data.balance.currency, methods.data.balance.currency)
            assert.equal(initialBalance - xtsUnits(afterCreate.data.balance.available), debit)
            assert.equal(afterReplay.data.balance.available, afterCreate.data.balance.available)
            const detail = await client.payouts.get(created.data.payout.id)
            assert.equal(detail.data.payout.id, created.data.payout.id)
            assert.equal(detail.data.payout.currency?.id, input.currency_id)
            assert.equal(xtsUnits(detail.data.payout.amount.base), debit)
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
            assert.ok(endpoint.secret, 'Missing secret on subscription creation')
            assert.equal(replay.data.endpoint.id, endpoint.id)
            assert.ok(
                replay.data.endpoint.secret === endpoint.secret,
                'Replay must recover the issued secret',
            )
            assert.equal(replay.replayed, true)
            const lookup = await client.subscriptions.get(endpoint.id)
            assert.ok(lookup.data.endpoint.secret === undefined, 'A normal lookup must withhold the secret')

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
            assert.ok(rotated.data.endpoint.secret, 'Missing secret on rotation')
            assert.ok(
                rotated.data.endpoint.secret !== endpoint.secret,
                'Rotation must issue a different secret',
            )
            assert.ok(
                rotationReplay.data.endpoint.secret === rotated.data.endpoint.secret,
                'Replay must recover the rotated secret',
            )
            assert.equal(rotationReplay.replayed, true)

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
            assert.equal(queued.data.deliveries[0]?.endpoint_id, fixture.id)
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
            assert.equal(delivery.data.delivery.id, deliveryId)
            assert.equal(delivery.data.delivery.event?.id, eventId)
            assert.equal(delivery.data.delivery.endpoint?.id, fixture.id)
            assert.equal(delivery.data.delivery.status, 'succeeded')
            assert.equal(delivery.data.delivery.signature_version, 'v2')

            const rows = readFileSync(scenario.captureFile, 'utf8').split('\n').filter(Boolean)
            let found = false
            for (const row of rows) {
                const captured = parsePrivateJson(row)
                if (typeof captured !== 'object' || captured === null || Array.isArray(captured)) continue
                const body = 'body' in captured ? captured.body : undefined
                const headers = 'headers' in captured ? captured.headers : undefined
                if (typeof body !== 'string' || !isCapturedHeaders(headers)) {
                    continue
                }
                const rawBody = Buffer.from(body, 'utf8')
                const verified = client.notifications.verifyWebhook(rawBody, headers, {
                    secret: fixture.secret,
                })
                if (verified?.id !== eventId) continue
                assert.equal(verified.type, 'api.test')
                assert.equal(verified.test, true)
                assert.equal(verified.sample_of, 'order.payment_received')
                assert.equal(verified.payload_version, 'v2')
                const altered = verifyWebhook(Buffer.from(`${body} `), headers, { secret: fixture.secret })
                assert.ok(altered === null, 'Changing the captured HTTP bytes must invalidate the event')
                found = true
                break
            }
            assert.equal(found, true, 'The synthetic receiver did not capture the expected signed event')
        })

        await t.test('all 50 pinned GET operations return through their public SDK methods', async () => {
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
                getPrivateWebhooksEvents: () =>
                    firstNumberedPage(client.notifications.eventPages({}, { maxPages: 1 })),
                getPrivateWebhooksEventsByEvent: () => client.notifications.event(eventId),
                getPrivateWebhooksDeliveries: () =>
                    firstNumberedPage(client.notifications.deliveryPages({}, { maxPages: 1 })),
                getPrivateWebhooksDeliveriesByDelivery: () => client.notifications.delivery(deliveryId),
                getPrivateWebhooksByWebhook: () => client.subscriptions.get(endpoint),
                getPrivateClient: () => client.account.profile(),
                getPrivateExchangePaymentSystems: () =>
                    firstNumberedPage(client.catalog.paymentSystemPages({}, { maxPages: 1 })),
                getPrivateExchangeRoutes: () =>
                    firstNumberedPage(client.catalog.routePages({}, { maxPages: 1 })),
                getPrivateExchangeRoutesByRoute: () => client.catalog.route(route),
                getPrivateExchangeRoutesDetails: () =>
                    client.catalog.resolve({
                        from_currency_id: fromCurrencyId,
                        to_currency_id: toCurrencyId,
                    }),
                getPrivateExchangeRoutesCapabilities: () =>
                    client.catalog.capabilities({
                        from_currency_id: fromCurrencyId,
                        to_currency_id: toCurrencyId,
                    }),
                getPrivateExchangeOrdersByOrder: () => client.orders.find(order),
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
                getPrivateReviews: () => firstNumberedPage(client.account.reviewPages({}, { maxPages: 1 })),
                getPrivateOrdersStatuses: () => client.history.statuses(),
                getPrivateOrders: () => client.history.list(),
                getPrivatePartner: () => client.partners.profile(),
                getPrivatePartnerStatistics: () => client.partners.statistics(),
                getPrivatePartnerReferrals: () =>
                    firstNumberedPage(client.partners.referralPages({}, { maxPages: 1 })),
                getPrivatePartnerExchanges: () =>
                    firstNumberedPage(client.partners.exchangePages({}, { maxPages: 1 })),
                getPrivatePartnerPayoutMethods: () => client.payouts.methods(),
                getPrivatePartnerPayouts: () =>
                    firstNumberedPage(client.payouts.pages({}, { maxPages: 1 })),
                getPrivatePartnerPayoutsByPayout: () => client.payouts.get(payoutId),
                getPrivateExchangeOrdersByOrderStatusSummary: () => client.orders.summary(order),
                getPrivateExchangeOrdersByOrderPaymentStatus: () => client.payments.status(order),
                getPrivateExchangeOrdersByOrderReceipts: () => client.payments.receipts(order),
            }

            const expected = Object.entries(operationMethods())
                .filter(([, method]) => method === 'GET')
                .map(([operation]) => operation)
                .sort()
            assert.equal(expected.length, 50)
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
