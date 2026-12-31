import { Session } from './internal/session.js'
import type { ExchangerOptions } from './protocol.js'
import { Account, Registry, System } from './resources/platform.js'
import { Catalog, Exchange } from './resources/exchange.js'
import { History, Orders, Payments } from './resources/orders.js'
import { Files, Verification } from './resources/verification.js'
import { Partners, Payouts } from './resources/partners.js'
import { Notifications, Subscriptions } from './resources/notifications.js'

export * from './errors.js'
export * from './webhook-verifier.js'
export { Reply, Upload } from './protocol.js'
export type {
    ExchangerOptions,
    Credentials,
    ResponseMeta,
    Pagination,
    PagePagination,
    CursorPagination,
} from './protocol.js'
export type { CallOptions, WriteOptions, Reference } from './internal/resource.js'
export type { ListQuery, PageOptions, DateFilter } from './internal/pages.js'
export type * from './resources/platform.js'
export type * from './resources/exchange.js'
export type * from './resources/orders.js'
export type * from './resources/verification.js'
export type * from './resources/partners.js'
export type * from './resources/notifications.js'
export type * from './models/platform.js'
export type * from './models/exchange.js'
export type * from './models/orders.js'
export type * from './models/verification.js'
export type * from './models/partners.js'
export type * from './models/notifications.js'
export { isFieldRequired } from './models/exchange.js'
export { serializeOrder } from './resources/exchange.js'
export { serializePayout } from './resources/partners.js'

/**
 * Entry point for one exchange installation. Resources share an origin, credentials
 * and response limits but never share pagination positions or operation keys.
 * Public reads need only an origin. Signed calls require a matching token and secret.
 */
export class Exchanger {
    /**
     * Check the installation anonymously or verify the configured credentials.
     * Inspect health, scopes and usage before starting a privileged workflow.
     */
    readonly system: System

    /**
     * Discover the deployed API versions and their JSON Schema documents.
     * Public methods work before credentials have been configured.
     */
    readonly registry: Registry

    /**
     * Find a direction and its accepted currencies, grouped fields and upload rules.
     * Use the resulting route identifier when requesting a quote from exchange.
     */
    readonly catalog: Catalog

    /**
     * Price a route, preflight the customer's answers and submit the approved order.
     * Preserve the serialized request with its key for recovery after a timeout.
     */
    readonly exchange: Exchange

    /**
     * Search orders belonging to the current account and interpret status keys.
     * The page iterator accepts an explicit budget for bounded background jobs.
     */
    readonly history: History

    /**
     * Inspect an existing order, check available actions and declare payment or cancel.
     * Use summary for polling when the customer's complete details are unnecessary.
     */
    readonly orders: Orders

    /**
     * Prepare and read payment instructions, attach a receipt and follow settlement.
     * Provider confirmation is independent of a customer's declaration through orders.
     */
    readonly payments: Payments

    /**
     * Determine the applicable identity and card checks, then submit their evidence.
     * Retrieve the current review before deciding whether to ask for another document.
     */
    readonly verification: Verification

    /**
     * Reserve and commit verification files, or upload directly for a route field.
     * The two workflows return distinct identifiers for their respective submissions.
     */
    readonly files: Files

    /**
     * Read the authenticated customer's profile and browse published reviews.
     * An owned completed order can be referenced when submitting a review for moderation.
     */
    readonly account: Account

    /**
     * Review partner membership, referral activity and earnings across currencies.
     * Use payouts to inspect the currencies and limits available for withdrawal.
     */
    readonly partners: Partners

    /**
     * Preview and request partner withdrawals, then reconcile their recorded status.
     * Persist each request's own key and serialized input before moving funds.
     */
    readonly payouts: Payouts

    /**
     * Register webhook receivers, rotate their secrets and schedule test events.
     * Keep each receiver's secret separate for verification through notifications.
     */
    readonly subscriptions: Subscriptions

    /**
     * Verify incoming bytes locally and inspect recorded events and delivery attempts.
     * Only the API lookups and explicit retry action use the client's REST credentials.
     */
    readonly notifications: Notifications

    /**
     * Validate the local configuration and bind every resource without performing I/O.
     * Reuse the instance for one installation and credential pair. Each call receives
     * an independent request deadline, signature and cancellation signal.
     *
     * @param options Bare HTTPS origin, optional private credentials and transport limits.
     * @throws {InputError} The origin, credential pair or resource limits are invalid.
     */
    constructor(options: ExchangerOptions) {
        const session = new Session(options)
        this.system = new System(session)
        this.registry = new Registry(session)
        this.catalog = new Catalog(session)
        this.exchange = new Exchange(session)
        this.history = new History(session)
        this.orders = new Orders(session)
        this.payments = new Payments(session)
        this.verification = new Verification(session)
        this.files = new Files(session)
        this.account = new Account(session)
        this.partners = new Partners(session)
        this.payouts = new Payouts(session)
        this.subscriptions = new Subscriptions(session)
        this.notifications = new Notifications(session)
    }
}
