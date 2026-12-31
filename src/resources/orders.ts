import { InputError } from '../errors.js'
import {
    Resource,
    checked,
    reference,
    type CallOptions,
    type WriteOptions,
    type Reference,
} from '../internal/resource.js'
import { list, nonblank, oneOf, positive, requestShape, where } from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import {
    pages,
    pageQuery,
    dateFilters,
    type DateFilter,
    type ListQuery,
    type PageOptions,
} from '../internal/pages.js'
import * as model from '../models/orders.js'
import type { Reply, Upload } from '../protocol.js'

/**
 * Filter order history by one status, several keys or a numeric status ID.
 * Use a nonempty array for multiple statuses. Amount bounds apply to the give
 * amount, with the same decimal spelling and trailing zeros as the original query.
 */
export type OrderFilter = DateFilter & {
    readonly id?: number
    readonly public_id?: string
    readonly tracking_id?: string
    readonly email?: string
    readonly from_requisite?: string
    readonly to_requisite?: string
    readonly currency?: string
    readonly amount_min?: string
    readonly amount_max?: string
} & (
        | { readonly status?: string | readonly string[]; readonly status_id?: never }
        | { readonly status?: never; readonly status_id?: number }
    )

const statusKey = where(nonblank, (value) => !value.includes(','))
const statusKeys = where(list(statusKey), (values) => values.length > 0)

/**
 * A customer declaration. Only the payment status endpoint reports provider confirmation.
 * Choose paid only after the customer confirms their transfer.
 */
export interface Confirmation {
    readonly type: 'paid' | 'unpaid'
}

/**
 * Exclusive receipt position and the maximum records to fetch, from one to one hundred.
 * Omit after_id for the initial batch and reuse a returned continuation for later batches.
 */
export interface ReceiptQuery {
    readonly after_id?: number
    readonly limit?: number
}

/**
 * `client.orders` tracks individual exchanges and issues customer actions. An order can be
 * located by database ID, public number or tracking reference. Permission to act depends on
 * its current state.
 *
 * Pass public and tracking references as strings to preserve their exact spelling. Numeric
 * references must be positive safe integers. Refresh the action list if a transition fails.
 */
export class Orders extends Resource {
    /**
     * Retrieves the authenticated client's order by ID, public number or tracking reference.
     *
     * Use the order's exact amounts and state to render its details. The record may include
     * payment data and customer contact information. Prefer the compact summary when polling
     * needs only the current state.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns An order directly in `data`, including the customer's amounts and payment state.
     * @throws ApiError - The reference must identify an order accessible to the current client.
     * @see `client.orders.summary`
     */
    find(order: Reference, options?: CallOptions): Promise<Reply<model.Order>> {
        return this.call(operations.ordersFind, model.isOrder, options, { path: { order } })
    }

    /**
     * Requests cancellation of the identified exchange using the HTTP DELETE operation.
     *
     * The result describes the order after the cancellation request. Its history remains
     * relevant. Check the current actions before attempting a transition. If the response is
     * lost, read the order before sending another cancellation.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The order returned after the DELETE action under `data.order`.
     * @throws ApiError - The server can reject cancellation after the order advances.
     * @see `client.orders.actions`
     */
    cancelByDelete(order: Reference, options?: WriteOptions): Promise<Reply<{ order: model.Order }>> {
        return this.write(operations.ordersCancelByDelete, model.orderResult, options, { path: { order } })
    }

    /**
     * Reads the order and its current status together for a supplied order reference.
     *
     * Use the returned status key and finality flag to decide whether to continue polling. A
     * customer declaration and a provider confirmation are distinct signals. Read payment
     * progress when a settlement decision matters.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A consistent pair of `data.status` and `data.order` from one request.
     * @throws ApiError - The order must remain visible to the current token.
     * @see `client.payments.status`
     */
    status(
        order: Reference,
        options?: CallOptions,
    ): Promise<Reply<{ status: model.OrderState; order: model.Order }>> {
        return this.call(operations.ordersStatus, model.statusResult, options, { path: { order } })
    }

    /**
     * Inspects the current transitions and requirements for an order without applying them.
     *
     * Use the allowed actions to enable confirmation or cancellation controls. The order can
     * advance between this read and a write. Refresh the action list if the server rejects a
     * transition that was previously available.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The current transition rules and requirements under `data.actions`.
     * @throws ApiError - The server can deny access to the requested order's transition rules.
     * @see `client.orders.confirm`
     */
    actions(order: Reference, options?: CallOptions): Promise<Reply<{ actions: model.OrderActions }>> {
        return this.call(operations.ordersActions, model.isOrderActionsResult, options, { path: { order } })
    }

    /**
     * Records the customer's paid or unpaid declaration for the identified order.
     *
     * Inspect the returned order state. A customer declaration does not establish provider
     * settlement. After an uncertain response, read the order and payment progress before
     * declaring again.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param input - The customer declaration in input.type, either "paid" or "unpaid".
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The order after the declaration in `data.order`.
     * @throws InputError - The declaration must select `paid` or `unpaid`.
     * @throws ApiError - The current order state can disallow the selected declaration.
     * @see `client.payments.status`
     */
    async confirm(
        order: Reference,
        input: Confirmation,
        options?: WriteOptions,
    ): Promise<Reply<{ order: model.Order }>> {
        const body = checked(
            input,
            requestShape({ type: oneOf('paid', 'unpaid') }),
            'Invalid order confirmation.',
        )
        return this.write(operations.ordersConfirm, model.orderResult, options, { path: { order }, body })
    }

    /**
     * Requests cancellation through the order's POST action and returns the resulting order.
     *
     * Cancellation is subject to the current state. If another actor advanced the order or the
     * request timed out, inspect the latest state and permitted actions before trying again.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The resulting exchange state in `data.order`.
     * @throws ApiError - A state change can make the cancellation action unavailable.
     * @see `client.orders.actions`
     */
    cancel(order: Reference, options?: WriteOptions): Promise<Reply<{ order: model.Order }>> {
        return this.write(operations.ordersCancel, model.orderResult, options, { path: { order } })
    }

    /**
     * Reads the order references, current status and last update time for lightweight polling.
     *
     * Use the stable status key for decisions and the localized name for display. Stop polling
     * when the status is final. Fetch the full record separately when amounts or customer
     * information are needed.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The compact state, public references and available update time.
     * @throws ApiError - Loss of access to the order must stop polling.
     * @see `client.orders.find`
     */
    summary(order: Reference, options?: CallOptions): Promise<Reply<model.OrderSummary>> {
        return this.call(operations.ordersSummary, model.orderSummary, options, { path: { order } })
    }
}

/**
 * `client.history` provides order searches, status dictionaries and point lookups for imports.
 * The public dictionary is available before sign-in. Order records are always scoped to the
 * authenticated client.
 *
 * Use list for a single response or consume pages with for await. Each traversal has its own
 * continuation and request budget, so independent imports can reuse the same client.
 */
export class History extends Resource {
    /**
     * Loads the public order status dictionary without authenticating a client.
     *
     * Use the stable keys to build a filter and the translated names for display. The
     * dictionary contains no private order data and does not grant permission to perform an
     * action on an order.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The public status entries in `data.statuses`, including labels and presentation details.
     * @throws ApiError - The installation may reject the public dictionary request.
     * @see `client.history.list`
     */
    publicStatuses(options?: CallOptions): Promise<Reply<{ statuses: readonly model.StatusEntry[] }>> {
        return this.call(operations.historyPublicStatuses, model.statuses, options)
    }

    /**
     * Retrieves the status dictionary through the authenticated order history endpoint.
     *
     * Use the published IDs and keys when building order filters. Sort and presentation fields
     * describe the dictionary. To learn what a customer can do with one order, read that
     * order's allowed actions.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The signed dictionary in `data.statuses` with identifiers for order searches.
     * @throws ApiError - The token needs status dictionary or order history access.
     * @see `client.orders.actions`
     */
    statuses(options?: CallOptions): Promise<Reply<{ statuses: readonly model.StatusEntry[] }>> {
        return this.call(operations.historyStatuses, model.statuses, options)
    }

    /**
     * Returns a single page of the current client's orders matching the supplied filters.
     *
     * Select a status key or a numeric status ID and preserve decimal amount bounds as text.
     * Use pagination metadata to distinguish an empty page from the end of a larger import.
     * The query never changes order state.
     *
     * @param query - Order filters, sort and the requested page or cursor position.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns One array of orders in `data` and the server's position in `meta.pagination` when available.
     * @throws InputError - The filter combines a status key with a numeric status ID.
     * @throws ApiError - An unsupported filter or sort can invalidate the order search.
     * @see `client.history.pages`
     */
    async list(
        query: ListQuery<OrderFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.Order[]>> {
        const parameters = pageQuery(
            query,
            [
                ...dateFilters,
                'id',
                'public_id',
                'tracking_id',
                'email',
                'from_requisite',
                'to_requisite',
                'currency',
                'amount_min',
                'amount_max',
                'status',
                'status_id',
            ],
            true,
        )
        const { status, status_id } = query.filter ?? {}
        if (
            (status_id !== undefined && (!positive(status_id) || status !== undefined)) ||
            (status !== undefined && !statusKey(status) && !statusKeys(status))
        ) {
            throw new InputError(
                'Supply a status key, a nonempty array of status keys or a positive status ID.',
            )
        }
        return this.call(operations.historyList, list(model.isOrder), options, { query: parameters })
    }

    /**
     * Iterates through a bounded number of order pages without prefetching.
     *
     * Set a positive page budget. Commit each page before recording its continuation. Resume
     * with the same filters, sort and page size. The iterator stops on cancellation or an
     * inconsistent position and leaves previously processed pages intact.
     *
     * @param query - Initial history position and the filters that define this import.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns An async generator of order replies. Persist the cursor from each committed page's metadata.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.history.list`
     */
    pages(query: ListQuery<OrderFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.list(next, control))
    }

    /**
     * Retrieves one order from the authenticated history using an ID, public number or
     * tracking reference.
     *
     * Use this lookup to reconcile an imported row with the latest server record. If the
     * account cannot access the order, no substitute row is returned. Keep customer details
     * out of import logs.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The matching historical order directly in `data`.
     * @throws ApiError - A private record outside the account's order history cannot be retrieved.
     * @see `client.orders.find`
     */
    get(order: Reference, options?: CallOptions): Promise<Reply<model.Order>> {
        return this.call(operations.historyGet, model.isOrder, options, { path: { order } })
    }
}

/**
 * `client.payments` separates preparation of payment instructions, provider progress and
 * receipt uploads. The customer declaration belongs to the order, while the provider reports
 * its own confirmation.
 *
 * Read instructions before requesting preparation. A response may describe a pending payment
 * without exposing a destination. The provider timeline and customer declaration answer
 * different questions.
 */
export class Payments extends Resource {
    /**
     * Reads the current payment instructions for an order without creating a provider invoice.
     *
     * Check the status and mode before using the details. Only a ready order can expose
     * requisites or a checkout URL. Treat both as private, and respect the returned expiry
     * when displaying instructions.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns Payment status, mode and any available details in `data.payment_instructions`.
     * @throws ApiError - An inaccessible order can fail the lookup independently of payment readiness.
     * @see `client.payments.prepare`
     */
    instructions(
        order: Reference,
        options?: CallOptions,
    ): Promise<Reply<{ payment_instructions: model.PaymentInstructions }>> {
        return this.call(operations.paymentsInstructions, model.instructionResult, options, {
            path: { order },
        })
    }

    /**
     * Asks the installation to prepare payment for an order using a bodyless request.
     *
     * The acknowledgement reports preparation state and deliberately omits the destination and
     * checkout URL. Poll the instructions endpoint to obtain them. After an uncertain
     * response, check the current state before requesting preparation again.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns An acknowledgement under `data.payment_instructions` whose `details` is null.
     * @throws ApiError - Operator notification can be temporarily unavailable. Retry the same preparation
     *     request in that case.
     * @see `client.payments.instructions`
     */
    prepare(
        order: Reference,
        options?: WriteOptions,
    ): Promise<Reply<{ payment_instructions: model.PreparedPayment }>> {
        return this.write(operations.paymentsPrepare, model.preparationResult, options, { path: { order } })
    }

    /**
     * Reports whether the provider is checking or has confirmed payment for an order.
     *
     * The response includes up to 50 recorded transitions and a truncation indicator. Absence
     * of a stored confirmation alone cannot prove that funds were never received. Reconcile
     * the provider state before acting on an ambiguous result.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The order reference and provider progress, including `data.payment.provider_confirmed`.
     * @throws ApiError - The integration needs permission to read payment instructions for this order.
     * @see `client.orders.status`
     */
    status(order: Reference, options?: CallOptions): Promise<Reply<model.PaymentStatus>> {
        return this.call(operations.paymentsStatus, model.isOrderPaymentStatus, options, {
            path: { order },
        })
    }

    /**
     * Lists the authenticated client's receipt metadata for an order in ascending ID order.
     *
     * Start without `after_id` and use the returned `next_after_id` for the following batch. A
     * missing continuation ends the scan. Results contain file identifiers, sizes and media
     * types without downloading the evidence itself.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param query - Optional after_id from the previous batch and a limit from 1 through 100.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A batch of file descriptors and the next boundary in `data.next_after_id`.
     * @throws InputError - The exclusive receipt ID or batch size is outside the accepted range.
     * @throws ApiError - The installation can deny access to the order's receipt files.
     * @see `client.payments.attachReceipt`
     */
    async receipts(
        order: Reference,
        query: ReceiptQuery = {},
        options?: CallOptions,
    ): Promise<Reply<model.ReceiptBatch>> {
        checked(
            query,
            requestShape({}, { after_id: positive, limit: where(positive, (n) => n <= 100) }),
            'Invalid receipt position or limit.',
        )
        const { after_id = 0, limit = 25 } = query
        const batch = where(model.receiptList, ({ receipts, next_after_id }) => {
            if (receipts.length > limit) {
                return false
            }
            let previous = after_id
            for (const item of receipts) {
                if (item.id <= previous) {
                    return false
                }
                previous = item.id
            }
            // An empty batch cannot advance, and a later boundary would skip receipts.
            return next_after_id === null || next_after_id === receipts.at(-1)?.id
        })
        return this.call(operations.paymentsReceipts, batch, options, {
            path: { order },
            query: { ...query },
        })
    }

    /**
     * Attaches one receipt file to an owned order and returns the stored receipt metadata.
     *
     * Retain the order reference, key and original file bytes together. A replay with the same
     * key and file can recover the receipt after the response cache expires. If the receipt
     * disappears or changes owner, a 404 leaves the key occupied. Uploading evidence never
     * confirms payment.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param file - Original receipt file with its filename and media type.
     * @param key - Stable key reserved for this receipt on this order.
     * @param options - Abort signal and trace or locale overrides. Cancellation may leave the outcome
     *     unknown.
     * @returns The accepted or replayed receipt under `data.receipt`.
     * @throws InputError - The file exceeds the configured upload budget or the key is invalid.
     * @throws ApiError - A conflicting file or an unavailable original receipt can prevent recovery with
     *     the supplied key.
     * @throws TransportError - Keep the same file and key if the response was lost.
     * @see `client.orders.confirm`
     */
    async attachReceipt(
        order: Reference,
        file: Upload,
        key: string,
        options?: CallOptions,
    ): Promise<Reply<{ receipt: model.Receipt }>> {
        return this.call(operations.paymentsAttachReceipt, model.receiptResult, options, {
            path: { order: reference(order) },
            file,
            key,
        })
    }
}
