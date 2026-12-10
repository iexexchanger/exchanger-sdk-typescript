import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import {
    AccountService,
    ExchangeService,
    OrdersService,
    PartnerService,
    PlatformService,
    VerificationService,
    WebhooksService,
} from '../src/api/index.js'
import type { PublicApiResponse, RequestWriteOptions } from '../src/api/index.js'
import type { RequestOptions } from '../src/api/contracts/protocol.js'
import type { HttpMethod, RequestExecutor } from '../src/internal/transport.js'
import { Upload } from '../src/upload.js'

interface Operation {
    readonly method: HttpMethod
    readonly path: string
    readonly sample_path: string
    readonly path_parameters: Readonly<Record<string, string | number>>
    readonly signed: boolean
    readonly content_type: string | null
    readonly body_required: boolean
    readonly requires_key: boolean
}

interface Binding {
    readonly service: string
    readonly method: string
}

/** Keeps TypeScript's standard `Ids` spelling while sharing the PHP operation map. */
function typescriptMethod(binding: Binding): string {
    if (binding.method === 'routeDetailsByCurrencyIDs') return 'routeDetailsByCurrencyIds'
    if (binding.method === 'routeCapabilitiesByCurrencyIDs') return 'routeCapabilitiesByCurrencyIds'
    return binding.method
}

interface CapturedRequest {
    readonly kind: 'request' | 'upload'
    readonly method: HttpMethod
    readonly path: string
    readonly signed: boolean
    readonly options: RequestOptions | undefined
}

const fixtureDirectory = join(process.cwd(), 'tests', 'fixtures', 'contract')
const operationBytes = readFileSync(join(fixtureDirectory, 'operations.json'))
const operations = JSON.parse(operationBytes.toString('utf8')) as Record<string, Operation>
const bindings = JSON.parse(readFileSync(join(fixtureDirectory, 'coverage.json'), 'utf8')) as Record<
    string,
    Binding
>
const fixtureHash = '7cd5331f5a9c889bcd54bf8ac1604390af8ca28f4aff18ecfc695fa6e79cdc17'
const probe = new Error('The contract request reached the executor.')
const operationKey = 'sdk-contract-operation-01'
const file = new Upload('fixture.txt', new Uint8Array([1]), 'text/plain')

/** Captures service dispatch without network access or response decoding. */
class ProbeExecutor implements RequestExecutor {
    last: CapturedRequest | undefined

    clear(): void {
        this.last = undefined
    }

    readLast(): CapturedRequest | undefined {
        return this.last
    }

    request<T>(
        method: HttpMethod,
        path: string,
        signed: boolean,
        options?: RequestOptions,
        _validate?: (value: unknown) => boolean,
    ): Promise<PublicApiResponse<T>> {
        this.last = { kind: 'request', method, path, signed, options }
        return Promise.reject(probe)
    }

    upload<T>(
        path: string,
        _file: Upload,
        options?: RequestWriteOptions,
        _validate?: (value: unknown) => boolean,
    ): Promise<PublicApiResponse<T>> {
        this.last = { kind: 'upload', method: 'POST', path, signed: true, options }
        return Promise.reject(probe)
    }
}

/** Resolves path placeholders in their URL order, independent of object-key order. */
function pathArguments(operation: Operation): Array<string | number> {
    return [...operation.path.matchAll(/\{([^}]+)\}/gu)].map((match) => {
        const name = match[1]
        assert(name !== undefined)
        const value = operation.path_parameters[name]
        assert(value !== undefined, `Missing fixture value for path parameter ${name}.`)
        return value
    })
}

/** Supplies only the additional valid input needed to reach the executor. */
function argumentsFor(operation: Operation, binding: Binding): unknown[] {
    const path = pathArguments(operation)
    const method = `${binding.service}.${binding.method}`

    switch (method) {
        case 'account.createReview':
            return [{ name: 'Fixture', text: 'Synthetic review', tracking_id: 'sdk-fixture' }]
        case 'exchange.routeDetailsBySelector':
            return [{ route_id: 101 }]
        case 'exchange.quote':
            return [{ route_id: 101, amount: '10' }]
        case 'exchange.simulate':
        case 'orders.preflight':
            return [{ route_id: 101, amount: '10' }]
        case 'exchange.uploadRouteFieldFile':
            return [...path, file]
        case 'orders.create':
            return ['{"route_id":101,"amount":"10"}', operationKey]
        case 'orders.confirm':
            return [...path, { type: 'paid' }]
        case 'orders.attachReceipt':
            return [...path, file, operationKey]
        case 'partner.previewPayout':
            return [{ currency_id: 101, wallet: 'synthetic-wallet', amount: '10' }]
        case 'partner.createPayout':
            return [{ currency_id: 101, wallet: 'synthetic-wallet', amount: '10' }, operationKey]
        case 'verification.createUploadIntent':
            return [{ purpose: 'identity_verification' }]
        case 'verification.commitUploadIntent':
            return [...path, file]
        case 'verification.createIdentity':
            return [{ fields: {} }]
        case 'verification.createCard':
            return [{ card_number: 'synthetic-card', file_intent: 'synthetic-intent' }]
        case 'verification.submitForOrder':
            return [...path, { identity: { fields: {} } }]
        case 'webhooks.create':
            return [{ name: 'Fixture', url: 'https://receiver.example/hook', events: ['api.test'] }]
        case 'webhooks.update':
            return [...path, { name: 'Updated fixture' }]
        default:
            return path
    }
}

test('all pinned API operations dispatch the documented method, path, auth mode, and body kind', async () => {
    assert.equal(createHash('sha256').update(operationBytes).digest('hex'), fixtureHash)
    assert.equal(Object.keys(operations).length, 79)
    assert.deepEqual(Object.keys(bindings).sort(), Object.keys(operations).sort())

    const executor = new ProbeExecutor()
    const services: Record<string, object> = {
        platform: new PlatformService(executor),
        exchange: new ExchangeService(executor),
        orders: new OrdersService(executor),
        verification: new VerificationService(executor),
        account: new AccountService(executor),
        partner: new PartnerService(executor),
        webhooks: new WebhooksService(executor),
    }

    for (const [operationId, operation] of Object.entries(operations)) {
        const binding = bindings[operationId]
        assert(binding !== undefined, `Missing service binding for ${operationId}.`)
        const service = services[binding.service]
        assert(service !== undefined, `Unknown service for ${operationId}.`)
        const candidate: unknown = Reflect.get(service, typescriptMethod(binding))
        assert(typeof candidate === 'function', `${operationId} has no named public method.`)

        executor.clear()
        const args = argumentsFor(operation, binding)
        await assert.rejects(
            Promise.resolve().then(() => Reflect.apply(candidate, service, args)),
            (error: unknown) => error === probe,
            operationId,
        )

        const sent = executor.readLast()
        assert(sent !== undefined, `${operationId} did not dispatch.`)
        assert.equal(sent.method, operation.method, operationId)
        assert.equal(sent.path, operation.sample_path, operationId)
        assert.equal(sent.signed, operation.signed, operationId)
        assert.equal(sent.kind === 'upload', operation.content_type === 'multipart/form-data', operationId)

        if (operation.body_required && sent.kind === 'request') {
            assert(
                sent.options?.body !== undefined || sent.options?.rawJson !== undefined,
                `${operationId} omitted its required JSON body.`,
            )
        }
        if (operation.requires_key) {
            assert.equal(sent.options?.idempotencyKey, operationKey, operationId)
        }
    }
})
