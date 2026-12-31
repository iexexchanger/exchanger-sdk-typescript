import {
    Resource,
    checked,
    reference,
    type CallOptions,
    type WriteOptions,
    type Reference,
} from '../internal/resource.js'
import { list, nonblank, positive, requestShape, where, either } from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import {
    pages,
    pageQuery,
    dateFilters,
    type DateFilter,
    type ListQuery,
    type PageOptions,
} from '../internal/pages.js'
import * as model from '../models/platform.js'
import type { Reply } from '../protocol.js'

/**
 * `client.system` checks installation availability, authentication and account health. Start
 * with the public ping, then use the signed ping to distinguish a connectivity problem from a
 * credential failure.
 *
 * One client can run both probes against the same origin. Public checks omit its credentials.
 * The private health and usage responses may contain account-specific data.
 */
export class System extends Resource {
    /**
     * Reads the site's display name, status and clock without sending credentials.
     *
     * Use this probe before configuring a token. A successful response confirms public API
     * reachability only. The server clock can help diagnose rejected signed requests when the
     * local clock differs.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The site's name, status and clock in `reply.data`.
     * @throws ApiError - The installation can reject a public probe during maintenance.
     * @see `client.system.authenticate`
     */
    check(options?: CallOptions): Promise<Reply<model.Ping>> {
        return this.call(operations.systemCheck, model.ping, options)
    }

    /**
     * Checks the configured token and HMAC secret against the private ping endpoint.
     *
     * The reply carries the installation's name, status and time. A token can pass the ping
     * and still lack the order creation scope. Inspect the token on the account profile before
     * enabling writes.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The private ping result with the request ID in `reply.meta`.
     * @throws ApiError - An invalid token, mismatched signing secret or excessive clock skew can cause
     *     authentication to fail.
     * @see `client.account.profile`
     */
    authenticate(options?: CallOptions): Promise<Reply<model.Ping>> {
        return this.call(operations.systemAuthenticate, model.ping, options)
    }

    /**
     * Reads the current client's integration health, including token, security and quota
     * diagnostics.
     *
     * Use the returned component states to distinguish a webhook problem from an exhausted
     * quota or disabled token. The health status can report a problem even when the HTTP
     * request succeeds.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A health report under `data.health`, including the overall status and component checks.
     * @throws ApiError - Client health diagnostics require access to the account's health or profile
     *     scope.
     * @see `client.system.usage`
     */
    health(options?: CallOptions): Promise<Reply<{ health: model.Health }>> {
        return this.call(operations.systemHealth, model.health, options)
    }

    /**
     * Loads the installation's scope catalog with risk labels and affected endpoints.
     *
     * Use these descriptions when choosing permissions for a new token. A grantable scope in
     * the catalog may still be absent from the current token. Read the profile for the actual
     * grants.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The permission catalog in `data.scopes`, including endpoint and risk information.
     * @throws ApiError - Reading the scope catalog requires permission to inspect scopes.
     * @see `client.account.profile`
     */
    scopes(options?: CallOptions): Promise<Reply<{ scopes: readonly model.ApiScope[] }>> {
        return this.call(operations.systemScopes, model.scopes, options)
    }

    /**
     * Reports token usage, quota windows and any billing estimate available to this client.
     *
     * The daily and monthly limits can be absent. Keep that distinction when calculating
     * remaining capacity, and present the estimated amount with its reported currency. The
     * report does not reserve future requests.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns Current quota, billing and activity sections. Some sections can be null.
     * @throws ApiError - The server may withhold metering data from tokens without usage access.
     * @see `client.system.health`
     */
    usage(options?: CallOptions): Promise<Reply<model.Usage>> {
        return this.call(operations.systemUsage, model.usage, options)
    }
}

/**
 * `client.registry` discovers versioned API contracts and the JSON Schemas they reference.
 * Choose the public or signed registry consistently when following keys between entries.
 *
 * Follow the schema keys from an entry in the same registry, keeping the installation and
 * access context together if you cache the resulting document.
 */
export class Registry extends Resource {
    /**
     * Lists the contract versions advertised to anonymous consumers.
     *
     * Inspect each key, version and stability label before choosing a contract. The response
     * links to schema keys, so a discovery request can populate a selector without downloading
     * the schema documents.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns An anonymous discovery result with the available versions in `data.contracts`.
     * @throws ApiError - The public registry may be unavailable on the selected installation.
     * @see `client.registry.publicContract`
     */
    publicContracts(
        options?: CallOptions,
    ): Promise<Reply<{ contracts: readonly model.ContractVersion[] }>> {
        return this.call(operations.registryPublicContracts, model.contractList, options)
    }

    /**
     * Retrieves one published contract by its registry key without authentication.
     *
     * Use its version, declared headers and schema identifiers to prepare an integration. An
     * unknown key fails the lookup. Refresh the public index before assuming the installation
     * publishes that contract.
     *
     * @param contract - Contract key as returned by the corresponding registry index.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The selected contract in `data.contract` with its published schema keys.
     * @throws ApiError - The key must identify a contract in the public registry.
     * @see `client.registry.publicContracts`
     */
    publicContract(
        contract: string,
        options?: CallOptions,
    ): Promise<Reply<{ contract: model.ContractVersion }>> {
        return this.call(operations.registryPublicContract, model.contractDetail, options, {
            path: { contract },
        })
    }

    /**
     * Lists anonymously discoverable schema keys and their parent contracts.
     *
     * Use the returned content type and version to choose a document. The registry contains
     * descriptions and references, so fetch the selected key separately when a validator needs
     * the document itself.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The public metadata entries in `data.schemas`.
     * @throws ApiError - The anonymous schema index must be available at the configured origin.
     * @see `client.registry.publicSchema`
     */
    publicSchemas(options?: CallOptions): Promise<Reply<{ schemas: readonly model.SchemaEntry[] }>> {
        return this.call(operations.registryPublicSchemas, model.schemaList, options)
    }

    /**
     * Fetches the public JSON Schema for a selected schema key.
     *
     * Pass the key from the public index as a single path value. The result contains the
     * schema document. The SDK leaves application payload validation against that document to
     * the caller.
     *
     * @param schema - Schema key from the index, without URL encoding.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The full JSON Schema document in `data.schema`.
     * @throws ApiError - The key must identify a published schema in the public index.
     * @see `client.registry.publicSchemas`
     */
    publicSchema(schema: string, options?: CallOptions): Promise<Reply<{ schema: model.SchemaDocument }>> {
        return this.call(operations.registryPublicSchema, model.schemaDetail, options, { path: { schema } })
    }

    /**
     * Reads the contract index through the authenticated registry.
     *
     * Compare the reported version and stability of each contract with the integration's
     * supported versions. A permissions failure belongs to this credential set and does not
     * trigger an anonymous lookup.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The signed registry's contract list under `data.contracts`.
     * @throws ApiError - The token needs contract or scope catalog access to query this registry.
     * @see `client.registry.contract`
     */
    contracts(options?: CallOptions): Promise<Reply<{ contracts: readonly model.ContractVersion[] }>> {
        return this.call(operations.registryContracts, model.contractList, options)
    }

    /**
     * Loads the signed registry entry for a specific contract key.
     *
     * Use its required headers and schema references when checking an authenticated
     * integration. If the key is no longer available, rediscover it in the signed contract
     * list before changing request formats.
     *
     * @param contract - Contract key as returned by the corresponding registry index.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The selected contract metadata and stability information under `data.contract`.
     * @throws ApiError - The contract key must be visible to the current token.
     * @see `client.registry.contracts`
     */
    contract(contract: string, options?: CallOptions): Promise<Reply<{ contract: model.ContractVersion }>> {
        return this.call(operations.registryContract, model.contractDetail, options, { path: { contract } })
    }

    /**
     * Discovers the JSON Schemas visible through the authenticated registry.
     *
     * Match a document to its contract and version before fetching it. Cache the index by
     * installation and access context to avoid mixing documents from different registries.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The schema index for the signed session in `data.schemas`.
     * @throws ApiError - Schema discovery requires schema, contract or scope catalog access.
     * @see `client.registry.schema`
     */
    schemas(options?: CallOptions): Promise<Reply<{ schemas: readonly model.SchemaEntry[] }>> {
        return this.call(operations.registrySchemas, model.schemaList, options)
    }

    /**
     * Downloads one schema document using the current account's credentials.
     *
     * Take the key from the signed schema index. A rejected lookup leaves no document to
     * validate against. Retain the contract version alongside the document if it will be used
     * offline.
     *
     * @param schema - Schema key from the index, without URL encoding.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The requested definition in `data.schema`, including installation-specific keywords.
     * @throws ApiError - Unknown or inaccessible schema keys can fail the signed lookup.
     * @see `client.registry.schemas`
     */
    schema(schema: string, options?: CallOptions): Promise<Reply<{ schema: model.SchemaDocument }>> {
        return this.call(operations.registrySchema, model.schemaDetail, options, { path: { schema } })
    }
}

/**
 * Filter published reviews by rating, order or date interval.
 * A rating selects reviews of that exact score, independently of their publication date.
 */
export interface ReviewFilter extends DateFilter {
    readonly rating?: number
    readonly order_id?: number
}

/**
 * Submit a review for exactly one owned order using its order or tracking ID.
 * Ratings are optional integers from one through five. The server controls publication.
 */
export type ReviewInput = {
    readonly name: string
    readonly text: string
    readonly rating?: number
    readonly rate_speed?: number
} & ({ order_id: Reference; tracking_id?: never } | { order_id?: never; tracking_id: string })

const rating = where(positive, (n) => n <= 5)
const reviewInput = requestShape(
    {
        name: where(nonblank, (name) => name.length <= 40),
        text: where(nonblank, (message) => message.length <= 200),
    },
    { rating, rate_speed: rating, tracking_id: nonblank, order_id: either(nonblank, positive) },
)

/**
 * `client.account` reads the signed-in client profile and manages order reviews. The profile
 * covers this account's token grants, while review searches contain only published entries.
 *
 * Use the authenticated profile to identify the client and its grants. Published reviews alone
 * cannot establish whether that client already submitted a review for a particular exchange.
 */
export class Account extends Resource {
    /**
     * Reads the current account and the permissions of the token used for this request.
     *
     * Use the profile to check account identity and effective scopes before starting an
     * operation. The result can contain contact details and token metadata. Keep it out of
     * public logs and shared caches.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The client profile and available token details for checking effective scopes.
     * @throws ApiError - The token needs permission to read the current client profile.
     * @see `client.system.scopes`
     */
    profile(options?: CallOptions): Promise<Reply<model.AccountProfile>> {
        return this.call(operations.accountProfile, model.profile, options)
    }

    /**
     * Returns one page of published customer reviews matching the order, rating or date
     * filters.
     *
     * Check publication state when comparing the list with a recent submission. A review still
     * awaiting moderation can be absent even if creation succeeded. Request another page only
     * when the metadata indicates more results.
     *
     * @param query - Review filters and requested position in the published list.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A page of published reviews directly in `data`.
     * @throws ApiError - The server can reject invalid review filters.
     * @see `client.account.reviewPages`
     */
    async reviews(
        query: ListQuery<ReviewFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<readonly model.Review[]>> {
        return this.call(operations.accountReviews, list(model.review), options, {
            query: pageQuery(query, [...dateFilters, 'rating', 'order_id']),
        })
    }

    /**
     * Iterates over published reviews in bounded batches while preserving the initial search
     * criteria.
     *
     * Use a positive page budget for an import and stop early when the target review is found.
     * Each page is fetched only on demand. An invalid continuation ends the scan without
     * silently skipping reviews.
     *
     * @param query - Starting window and fixed rating, order or creation-date filters.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns An async generator of published review pages. Stop with `break` to avoid another request.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.account.reviews`
     */
    reviewPages(query: ListQuery<ReviewFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.reviews(next, control))
    }

    /**
     * Submits a customer review for one of the current client's orders.
     *
     * Provide the author's name and text with exactly one order or tracking reference.
     * Optional scores range from one to five. Inspect the returned moderation status before
     * displaying the review. A missing public listing alone is no reason to post it twice.
     *
     * @param input - Review content, a single owned order reference and optional scores.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The submitted review under `data.review` with its moderation state.
     * @throws ApiError - The installation may reject an ineligible order or an existing review.
     * @see `client.account.reviews`
     */
    async review(input: ReviewInput, options?: WriteOptions): Promise<Reply<{ review: model.Review }>> {
        checked(
            input,
            where(
                reviewInput,
                (value) => Object.hasOwn(value, 'order_id') !== Object.hasOwn(value, 'tracking_id'),
            ),
            'Invalid order review.',
        )
        const body =
            input.order_id === undefined ? input : { ...input, order_id: reference(input.order_id) }
        return this.write(operations.accountReview, model.reviewResult, options, { body })
    }
}
