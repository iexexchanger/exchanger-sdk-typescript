import {
    AccountService,
    ExchangeService,
    OrdersService,
    PartnerService,
    PlatformService,
    VerificationService,
    WebhooksService,
} from './api/index.js'
import { normalizeConfig } from './config.js'
import type { ClientOptions } from './config.js'
import { HttpExecutor } from './internal/transport.js'

/** Connects typed iEXExchanger API services to one configured installation. */
export class Client {
    /** Ping, health, usage, scopes, and public API schemas. */
    readonly platform: PlatformService
    /** Exchange catalog, routes, and quotes. */
    readonly exchange: ExchangeService
    /** Order preparation, creation, payment, receipts, and status. */
    readonly orders: OrdersService
    /** Identity, card, and order verification. */
    readonly verification: VerificationService
    /** API client profile and exchange reviews. */
    readonly account: AccountService
    /** Partner statistics, referrals, exchanges, and payouts. */
    readonly partner: PartnerService
    /** Webhook subscriptions, events, and delivery history. */
    readonly webhooks: WebhooksService

    /** Configures an installation and its optional paired credentials without sending a request. */
    constructor(options: ClientOptions) {
        const executor = new HttpExecutor(normalizeConfig(options))
        this.platform = new PlatformService(executor)
        this.exchange = new ExchangeService(executor)
        this.orders = new OrdersService(executor)
        this.verification = new VerificationService(executor)
        this.account = new AccountService(executor)
        this.partner = new PartnerService(executor)
        this.webhooks = new WebhooksService(executor)
    }
}
