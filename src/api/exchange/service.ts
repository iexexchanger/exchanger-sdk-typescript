import type {
    ListParams,
    PublicApiResponse,
    RequestControlOptions,
    RequestWriteOptions,
} from '../contracts/protocol.js'
import { pathSegment } from '../../internal/encoding.js'
import type { RequestExecutor } from '../../internal/transport.js'
import type { Upload } from '../../upload.js'
import { snapshotServiceObject } from '../input.js'
import {
    isExchangeRoute,
    isExchangeRouteDetail,
    isFieldUploadResult,
    isPaymentSystem,
    isQuoteResult,
    isRouteCapabilitiesResult,
    isSimulationResult,
} from './guards.js'
import type {
    ExchangeDynamicFieldGroup,
    ExchangeOrderPreflightInput,
    ExchangeOrderSimulation,
    ExchangeQuoteInput,
    ExchangeRoute,
    ExchangeRouteDetail,
    OrderFieldUpload,
    PaymentSystem,
    QuoteResult,
    RouteCapabilities,
    RouteSelector,
} from './models.js'

/** Provides catalog, quote, sandbox, and route-field upload operations. */
export class ExchangeService {
    readonly #executor: RequestExecutor

    /** Binds exchange operations to the client's shared signed HTTP executor. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Lists active payment systems, with pagination and published filters. */
    paymentSystems(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<PaymentSystem[]>> {
        return this.#executor.request<PaymentSystem[]>(
            'GET',
            '/private/exchange/payment-systems',
            true,
            { ...snapshotServiceObject(options), query },
            (value) => Array.isArray(value) && value.every(isPaymentSystem),
        )
    }

    /** Lists active exchange directions for a currency pair or catalog page. */
    routes(
        query: ListParams = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<ExchangeRoute[]>> {
        return this.#executor.request<ExchangeRoute[]>(
            'GET',
            '/private/exchange/routes',
            true,
            { ...snapshotServiceObject(options), query },
            (value) => Array.isArray(value) && value.every(isExchangeRoute),
        )
    }

    /** Reads one direction by its numeric route ID. */
    route(routeId: number, options?: RequestControlOptions): Promise<PublicApiResponse<ExchangeRoute>> {
        return this.#executor.request<ExchangeRoute>(
            'GET',
            `/private/exchange/routes/${pathSegment(routeId)}`,
            true,
            options,
            isExchangeRoute,
        )
    }

    /** Resolves a route by ID or currency selectors and returns its operation detail. */
    routeDetailsBySelector(
        selector: RouteSelector,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<ExchangeRouteDetail>> {
        return this.#executor.request<ExchangeRouteDetail>(
            'GET',
            '/private/exchange/routes/details',
            true,
            { ...snapshotServiceObject(options), query: selector },
            isExchangeRouteDetail,
        )
    }

    /** Reads a route's current operation contract and signed snapshot. */
    routeDetails(
        routeId: number,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<ExchangeRouteDetail>> {
        return this.#executor.request<ExchangeRouteDetail>(
            'GET',
            `/private/exchange/routes/${pathSegment(routeId)}/details`,
            true,
            options,
            isExchangeRouteDetail,
        )
    }

    /** Reads available actions, requirements, and upload rules for a route. */
    routeCapabilities(
        routeId: number,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<{ capabilities: RouteCapabilities }>> {
        return this.#executor.request<{ capabilities: RouteCapabilities }>(
            'GET',
            `/private/exchange/routes/${pathSegment(routeId)}/capabilities`,
            true,
            options,
            isRouteCapabilitiesResult,
        )
    }

    /** Reads route details for ordered give and receive currency IDs. */
    routeDetailsByCurrencyIds(
        fromCurrencyId: number,
        toCurrencyId: number,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<ExchangeRouteDetail>> {
        return this.#executor.request<ExchangeRouteDetail>(
            'GET',
            `/private/exchange/routes/${pathSegment(fromCurrencyId)}/${pathSegment(toCurrencyId)}/details`,
            true,
            options,
            isExchangeRouteDetail,
        )
    }

    /** Reads route capabilities for ordered give and receive currency IDs. */
    routeCapabilitiesByCurrencyIds(
        fromCurrencyId: number,
        toCurrencyId: number,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<{ capabilities: RouteCapabilities }>> {
        return this.#executor.request<{ capabilities: RouteCapabilities }>(
            'GET',
            `/private/exchange/routes/${pathSegment(fromCurrencyId)}/${pathSegment(toCurrencyId)}/capabilities`,
            true,
            options,
            isRouteCapabilitiesResult,
        )
    }

    /** Calculates exact decimal amounts and returns the signed route snapshot. */
    quote(
        input: ExchangeQuoteInput,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<QuoteResult>> {
        return this.#executor.request<QuoteResult>(
            'POST',
            '/private/exchange/quotes',
            true,
            { ...snapshotServiceObject(options), body: input },
            isQuoteResult,
        )
    }

    /** Runs order preflight in sandbox without creating a real exchange task. */
    simulate(
        input: ExchangeOrderPreflightInput,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ simulation: ExchangeOrderSimulation }>> {
        return this.#executor.request<{ simulation: ExchangeOrderSimulation }>(
            'POST',
            '/private/sandbox/exchange/orders/simulate',
            true,
            { ...snapshotServiceObject(options), body: input },
            isSimulationResult,
        )
    }

    /** Uploads a route-field file and returns its one-time token. */
    uploadRouteFieldFile(
        routeId: number,
        group: ExchangeDynamicFieldGroup,
        fieldId: number,
        file: Upload,
        options?: RequestWriteOptions,
    ): Promise<PublicApiResponse<{ file: OrderFieldUpload }>> {
        if (!['in', 'out', 'direction', 'user'].includes(group)) {
            throw new TypeError('The route field group is not supported.')
        }

        const path = `/private/exchange/routes/${pathSegment(routeId)}/fields/${group}/${pathSegment(fieldId)}/files`
        return this.#executor.upload<{ file: OrderFieldUpload }>(path, file, options, isFieldUploadResult)
    }
}
