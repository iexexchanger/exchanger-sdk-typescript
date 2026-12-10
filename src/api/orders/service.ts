import type {
    ListParams,
    PublicApiResponse,
    RequestControlOptions,
    RequestWriteOptions,
} from '../contracts/protocol.js'
import type {
    ExchangeOrderCreateInput,
    ExchangeOrderPreflightInput,
    OrderPreflightResult,
} from '../exchange/models.js'
import { RequestError } from '../../errors.js'
import { pathSegment } from '../../internal/encoding.js'
import type { RequestExecutor } from '../../internal/transport.js'
import type { Upload } from '../../upload.js'
import { snapshotServiceObject } from '../input.js'
import {
    isOrder,
    isOrderActionsResult,
    isOrderList,
    isOrderPaymentStatus,
    isOrderPreflightResult,
    isOrderResult,
    isOrderStatus,
    isOrderStatusesResult,
    isOrderStatusSummary,
    isPaymentInstructionsResult,
    isPaymentPreparationResult,
    isReceiptPage,
    isReceiptResult,
} from './guards.js'
import type {
    Order,
    OrderActionsResult,
    OrderConfirmInput,
    OrderPaymentStatus,
    OrderReference,
    OrderResult,
    OrderStatus,
    OrderStatusesResult,
    OrderStatusSummary,
    PaymentInstructionsResult,
    ReceiptPage,
    ReceiptQuery,
    ReceiptResult,
} from './models.js'

const exchangeOrdersPath = '/private/exchange/orders'
const accountOrdersPath = '/private/orders'
const idempotencyPattern = /^[A-Za-z0-9._:-]{8,191}$/u

/**
 * Requires a durable operation key before a write can reach the executor.
 *
 * The caller must persist the same key and request bytes for recovery after a
 * transport failure whose server-side outcome is unknown.
 */
function requiredIdempotencyKey(key: string): string {
    if (typeof key !== 'string') {
        throw new RequestError('This operation requires an idempotency key.')
    }

    const normalized = key.trim()
    if (!idempotencyPattern.test(normalized)) {
        throw new RequestError('The idempotency key must contain 8–191 supported ASCII characters.')
    }
    return normalized
}

/** Builds an exchange order path from one opaque, independently encoded segment. */
function exchangeOrderPath(order: OrderReference): string {
    return `${exchangeOrdersPath}/${pathSegment(order)}`
}

/**
 * Keeps payment destinations available by explicit property access while
 * excluding them from routine object inspection and JSON serialization.
 */
function protectPaymentDetails(
    response: PublicApiResponse<PaymentInstructionsResult>,
): PublicApiResponse<PaymentInstructionsResult> {
    const original = response.result.payment_instructions
    if (original.details === null) {
        return response
    }

    const instructions = { ...original }
    Object.defineProperty(instructions, 'details', {
        value: original.details,
        enumerable: false,
        writable: false,
        configurable: false,
    })

    return {
        ...response,
        result: { ...response.result, payment_instructions: instructions },
    }
}

/**
 * Accesses owned orders, their state transitions, payment status, and receipts.
 *
 * All methods return the API envelope and HTTP metadata. No method automatically
 * retries a write; an integration must deliberately reuse its operation key and
 * exact body or file bytes after an ambiguous transport failure.
 */
export class OrdersService {
    readonly #executor: RequestExecutor

    /** Shares the configured request and signing boundary with other services. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Reads the localized order-state dictionary without credentials. */
    publicStatuses(options: RequestControlOptions = {}): Promise<PublicApiResponse<OrderStatusesResult>> {
        return this.#executor.request(
            'GET',
            '/public/orders/statuses',
            false,
            options,
            isOrderStatusesResult,
        )
    }

    /** Reads the localized order-state dictionary for the authenticated integration. */
    privateStatuses(options: RequestControlOptions = {}): Promise<PublicApiResponse<OrderStatusesResult>> {
        return this.#executor.request(
            'GET',
            `${accountOrdersPath}/statuses`,
            true,
            options,
            isOrderStatusesResult,
        )
    }

    /** Lists owned orders with the requested filters, ordering, and pagination. */
    list(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<readonly Order[]>> {
        return this.#executor.request(
            'GET',
            accountOrdersPath,
            true,
            { ...snapshotServiceObject(options), query },
            isOrderList,
        )
    }

    /** Reads one owned order through the account orders collection. */
    getAccountOrder(
        order: OrderReference,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<Order>> {
        return this.#executor.request(
            'GET',
            `${accountOrdersPath}/${pathSegment(order)}`,
            true,
            options,
            isOrder,
        )
    }

    /** Validates order inputs and the route snapshot without creating an order. */
    preflight(
        input: ExchangeOrderPreflightInput,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<OrderPreflightResult>> {
        return this.#executor.request(
            'POST',
            `${exchangeOrdersPath}/preflight`,
            true,
            { ...snapshotServiceObject(options), body: input },
            isOrderPreflightResult,
        )
    }

    /**
     * Creates an order under a persisted operation key.
     *
     * Pass the original serialized JSON string after an ambiguous failure to
     * replay its exact bytes. A structured input is encoded only once per call
     * by the shared executor.
     */
    create(
        input: ExchangeOrderCreateInput | string,
        idempotencyKey: string,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<OrderResult>> {
        const key = requiredIdempotencyKey(idempotencyKey)
        const payload =
            typeof input === 'string'
                ? { ...snapshotServiceObject(options), idempotencyKey: key, rawJson: input }
                : { ...snapshotServiceObject(options), idempotencyKey: key, body: input }

        return this.#executor.request('POST', exchangeOrdersPath, true, payload, isOrderResult)
    }

    /** Reads a full order by database ID, public ID, or tracking ID. */
    get(order: OrderReference, options: RequestControlOptions = {}): Promise<PublicApiResponse<Order>> {
        return this.#executor.request('GET', exchangeOrderPath(order), true, options, isOrder)
    }

    /** Requests cancellation through the documented DELETE alias. */
    cancelByDelete(
        order: OrderReference,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<OrderResult>> {
        return this.#executor.request('DELETE', exchangeOrderPath(order), true, options, isOrderResult)
    }

    /** Reads the current state and full order in one response. */
    status(
        order: OrderReference,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<OrderStatus>> {
        return this.#executor.request(
            'GET',
            `${exchangeOrderPath(order)}/status`,
            true,
            options,
            isOrderStatus,
        )
    }

    /** Reads the actions allowed by the current state and token scopes. */
    actions(
        order: OrderReference,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<OrderActionsResult>> {
        return this.#executor.request(
            'GET',
            `${exchangeOrderPath(order)}/actions`,
            true,
            options,
            isOrderActionsResult,
        )
    }

    /**
     * Reports the owner's paid or unpaid claim.
     *
     * This declaration does not confirm that a payment provider received funds;
     * use `paymentStatus` for the independent provider state.
     */
    confirm(
        order: OrderReference,
        input: OrderConfirmInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<OrderResult>> {
        const data = snapshotServiceObject(input)
        if (data.type !== 'paid' && data.type !== 'unpaid') {
            throw new RequestError('The payment confirmation must be paid or unpaid.')
        }

        const body: { type: 'paid' | 'unpaid'; income_code?: string } = { type: data.type }
        if (data.income_code !== undefined) {
            body.income_code = data.income_code
        }
        return this.#executor.request(
            'POST',
            `${exchangeOrderPath(order)}/confirm`,
            true,
            { ...snapshotServiceObject(options), body },
            isOrderResult,
        )
    }

    /** Requests order cancellation through the state-machine action. */
    cancel(
        order: OrderReference,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<OrderResult>> {
        return this.#executor.request(
            'POST',
            `${exchangeOrderPath(order)}/cancel`,
            true,
            options,
            isOrderResult,
        )
    }

    /**
     * Reads the latest checkout or transfer details without starting preparation.
     *
     * Access `result.payment_instructions.details` explicitly. The destination
     * is omitted from routine inspection and JSON serialization of this result.
     */
    paymentInstructions(
        order: OrderReference,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<PaymentInstructionsResult>> {
        return this.#executor
            .request<PaymentInstructionsResult>(
                'GET',
                `${exchangeOrderPath(order)}/payment-instructions`,
                true,
                options,
                isPaymentInstructionsResult,
            )
            .then(protectPaymentDetails)
    }

    /** Starts preparation; the acknowledgement must not include payment details. */
    preparePaymentInstructions(
        order: OrderReference,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<PaymentInstructionsResult>> {
        return this.#executor
            .request<PaymentInstructionsResult>(
                'POST',
                `${exchangeOrderPath(order)}/payment-instructions`,
                true,
                options,
                isPaymentPreparationResult,
            )
            .then(protectPaymentDetails)
    }

    /** Reads compact order identity and state data for polling. */
    statusSummary(
        order: OrderReference,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<OrderStatusSummary>> {
        return this.#executor.request(
            'GET',
            `${exchangeOrderPath(order)}/status-summary`,
            true,
            options,
            isOrderStatusSummary,
        )
    }

    /** Reads provider confirmation and the recorded payment timeline. */
    paymentStatus(
        order: OrderReference,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<OrderPaymentStatus>> {
        return this.#executor.request(
            'GET',
            `${exchangeOrderPath(order)}/payment-status`,
            true,
            options,
            isOrderPaymentStatus,
        )
    }

    /** Lists receipt metadata, returning the next `after_id` cursor when present. */
    receipts(
        order: OrderReference,
        query: ReceiptQuery = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<ReceiptPage>> {
        const data = snapshotServiceObject(query)
        const wireQuery: Record<string, number> = {}
        if (data.after_id !== undefined) {
            if (!Number.isSafeInteger(data.after_id) || data.after_id <= 0) {
                throw new RequestError('The receipt after_id must be a positive safe integer.')
            }
            wireQuery.after_id = data.after_id
        }
        if (data.limit !== undefined) {
            if (!Number.isSafeInteger(data.limit) || data.limit <= 0) {
                throw new RequestError('The receipt limit must be a positive safe integer.')
            }
            wireQuery.limit = data.limit
        }

        return this.#executor.request(
            'GET',
            `${exchangeOrderPath(order)}/receipts`,
            true,
            { ...snapshotServiceObject(options), query: wireQuery },
            isReceiptPage,
        )
    }

    /**
     * Attaches one payment receipt under a persisted operation key.
     *
     * Recover an ambiguous outcome with the same key, file bytes, name, and
     * media type; the SDK does not perform an automatic multipart retry.
     */
    attachReceipt(
        order: OrderReference,
        file: Upload,
        idempotencyKey: string,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<ReceiptResult>> {
        const key = requiredIdempotencyKey(idempotencyKey)
        return this.#executor.upload(
            `${exchangeOrderPath(order)}/receipts`,
            file,
            { ...snapshotServiceObject(options), idempotencyKey: key },
            isReceiptResult,
        )
    }
}
