import type { PublicApiResponse, RequestControlOptions } from '../contracts/protocol.js'
import type { RequestExecutor } from '../../internal/transport.js'
import { pathSegment } from '../../internal/encoding.js'
import type {
    ClientHealthResult,
    ContractResult,
    ContractsResult,
    PingResult,
    SchemaResult,
    SchemasResult,
    ScopesResult,
    UsageSummary,
} from './types.js'

/** Distinguishes JSON objects from null and lists while permitting additive fields. */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Accepts only nonnegative integers that JavaScript can represent exactly. */
function isSafeCount(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** Confirms a list of text values without interpreting extensible keys. */
function isStringList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((entry: unknown) => typeof entry === 'string')
}

/** Confirms the stable contract metadata returned by both registries. */
function isContractVersion(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.key === 'string' &&
        typeof value.version === 'string' &&
        typeof value.title === 'string' &&
        typeof value.status === 'string' &&
        typeof value.stability === 'string' &&
        typeof value.description === 'string' &&
        isStringList(value.headers) &&
        isStringList(value.schemas)
    )
}

/** Confirms one schema catalog entry without constraining schema documents. */
function isSchemaRegistryItem(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.key === 'string' &&
        typeof value.title === 'string' &&
        typeof value.version === 'string' &&
        typeof value.contract === 'string' &&
        typeof value.content_type === 'string' &&
        typeof value.endpoint === 'string'
    )
}

/** Confirms the published permission catalog's stable fields. */
function isApiScope(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.scope === 'string' &&
        typeof value.group === 'string' &&
        typeof value.title === 'string' &&
        typeof value.description === 'string' &&
        (value.risk === 'low' ||
            value.risk === 'standard' ||
            value.risk === 'medium' ||
            value.risk === 'high') &&
        typeof value.grantable === 'boolean' &&
        isStringList(value.endpoints)
    )
}

/** Confirms one server-defined quota window without imposing a plan policy. */
function isUsagePeriod(value: unknown): boolean {
    return (
        isRecord(value) &&
        (value.limit === null || isSafeCount(value.limit)) &&
        isSafeCount(value.used) &&
        (value.remaining === null || isSafeCount(value.remaining)) &&
        typeof value.resets_at === 'string'
    )
}

/** Confirms the two stable quota windows used by usage and client health. */
function isUsageQuota(value: unknown): boolean {
    return isRecord(value) && isUsagePeriod(value.day) && isUsagePeriod(value.month)
}

/** Confirms the stable counters within an extensible usage bucket map. */
function isUsageBucket(value: unknown): boolean {
    return (
        isRecord(value) &&
        isSafeCount(value.requests) &&
        isSafeCount(value.errors) &&
        isSafeCount(value.billable_units) &&
        isSafeCount(value.total_duration_ms)
    )
}

/** Checks the result wrappers shared by public and private contract endpoints. */
function hasContractsShape(value: unknown): boolean {
    return isRecord(value) && Array.isArray(value.contracts) && value.contracts.every(isContractVersion)
}

/** Checks the single-contract wrapper without rejecting future fields. */
function hasContractShape(value: unknown): boolean {
    return isRecord(value) && isContractVersion(value.contract)
}

/** Checks the registry list but leaves each schema document free to evolve. */
function hasSchemasShape(value: unknown): boolean {
    return isRecord(value) && Array.isArray(value.schemas) && value.schemas.every(isSchemaRegistryItem)
}

/** JSON Schema documents are dynamic; only their object wrapper is stable. */
function hasSchemaShape(value: unknown): boolean {
    return isRecord(value) && isRecord(value.schema)
}

/** Checks the current token's permission catalog. */
function hasScopesShape(value: unknown): boolean {
    return isRecord(value) && Array.isArray(value.scopes) && value.scopes.every(isApiScope)
}

/** Checks the health version and stable section boundaries, not their dynamic contents. */
function hasClientHealthShape(value: unknown): boolean {
    if (!isRecord(value) || !isRecord(value.health)) {
        return false
    }

    const health = value.health
    return (
        health.version === 'client-health-v1' &&
        (health.status === 'ok' || health.status === 'warning' || health.status === 'blocked') &&
        isRecord(health.client) &&
        (health.token === null || isRecord(health.token)) &&
        (health.security === null || isRecord(health.security)) &&
        (health.quota === null || isUsageQuota(health.quota)) &&
        isRecord(health.webhooks) &&
        isRecord(health.contracts) &&
        typeof health.time === 'string'
    )
}

/** Checks quota, billing strings, and counters without limiting period names. */
function hasUsageShape(value: unknown): boolean {
    if (!isRecord(value)) {
        return false
    }

    const token = value.api_token
    const billing = value.billing
    const usage = value.usage
    return (
        (token === null ||
            (isRecord(token) &&
                isSafeCount(token.id) &&
                typeof token.name === 'string' &&
                typeof token.status === 'string' &&
                typeof token.plan === 'string' &&
                typeof token.billable === 'boolean')) &&
        (value.quota === null || isUsageQuota(value.quota)) &&
        (billing === null ||
            (isRecord(billing) &&
                typeof billing.currency === 'string' &&
                typeof billing.unit_price === 'string' &&
                isSafeCount(billing.billable_units) &&
                typeof billing.estimated_amount === 'string')) &&
        (Array.isArray(usage)
            ? usage.length === 0
            : isRecord(usage) && Object.values(usage).every(isUsageBucket))
    )
}

/** Confirms the three stable fields of a public or signed ping result. */
function isPingResult(value: unknown): boolean {
    return (
        isRecord(value) &&
        typeof value.status === 'string' &&
        typeof value.site_name === 'string' &&
        typeof value.time === 'string'
    )
}

/** Reads installation health, API registries, permissions, and token usage. */
export class PlatformService {
    #executor: RequestExecutor

    /** Binds platform operations to the client's shared HTTP executor. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Checks public API availability without attaching credentials. */
    ping(options?: RequestControlOptions): Promise<PublicApiResponse<PingResult>> {
        return this.#executor.request<PingResult>('GET', '/ping', false, options, isPingResult)
    }

    /** Checks the active Bearer token and a freshly signed private request. */
    privatePing(options?: RequestControlOptions): Promise<PublicApiResponse<PingResult>> {
        return this.#executor.request<PingResult>('GET', '/private/ping', true, options, isPingResult)
    }

    /** Lists the public contract versions and their related schema keys. */
    publicContracts(options?: RequestControlOptions): Promise<PublicApiResponse<ContractsResult>> {
        return this.#executor.request<ContractsResult>(
            'GET',
            '/public/contracts',
            false,
            options,
            hasContractsShape,
        )
    }

    /** Reads one public contract by its opaque registry key. */
    publicContract(
        contract: string,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<ContractResult>> {
        return this.#executor.request<ContractResult>(
            'GET',
            `/public/contracts/${pathSegment(contract)}`,
            false,
            options,
            hasContractShape,
        )
    }

    /** Lists JSON Schemas available without credentials. */
    publicSchemas(options?: RequestControlOptions): Promise<PublicApiResponse<SchemasResult>> {
        return this.#executor.request<SchemasResult>(
            'GET',
            '/public/schemas',
            false,
            options,
            hasSchemasShape,
        )
    }

    /** Reads one public JSON Schema without modifying its extensible document. */
    publicSchema(
        schema: string,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<SchemaResult>> {
        return this.#executor.request<SchemaResult>(
            'GET',
            `/public/schemas/${pathSegment(schema)}`,
            false,
            options,
            hasSchemaShape,
        )
    }

    /** Lists contract versions available to the authenticated token. */
    contracts(options?: RequestControlOptions): Promise<PublicApiResponse<ContractsResult>> {
        return this.#executor.request<ContractsResult>(
            'GET',
            '/private/contracts',
            true,
            options,
            hasContractsShape,
        )
    }

    /** Reads one authenticated contract by its opaque registry key. */
    contract(
        contract: string,
        options?: RequestControlOptions,
    ): Promise<PublicApiResponse<ContractResult>> {
        return this.#executor.request<ContractResult>(
            'GET',
            `/private/contracts/${pathSegment(contract)}`,
            true,
            options,
            hasContractShape,
        )
    }

    /** Lists JSON Schemas available to the authenticated token. */
    schemas(options?: RequestControlOptions): Promise<PublicApiResponse<SchemasResult>> {
        return this.#executor.request<SchemasResult>(
            'GET',
            '/private/schemas',
            true,
            options,
            hasSchemasShape,
        )
    }

    /** Reads one authenticated JSON Schema by its opaque registry key. */
    schema(schema: string, options?: RequestControlOptions): Promise<PublicApiResponse<SchemaResult>> {
        return this.#executor.request<SchemaResult>(
            'GET',
            `/private/schemas/${pathSegment(schema)}`,
            true,
            options,
            hasSchemaShape,
        )
    }

    /** Reads the current client's access, quota, and webhook health sections. */
    clientHealth(options?: RequestControlOptions): Promise<PublicApiResponse<ClientHealthResult>> {
        return this.#executor.request<ClientHealthResult>(
            'GET',
            '/private/health/client',
            true,
            options,
            hasClientHealthShape,
        )
    }

    /** Lists the installation's grantable and restricted API scopes. */
    scopes(options?: RequestControlOptions): Promise<PublicApiResponse<ScopesResult>> {
        return this.#executor.request<ScopesResult>('GET', '/private/scopes', true, options, hasScopesShape)
    }

    /** Reads quota reset windows and exact decimal billing values. */
    usage(options?: RequestControlOptions): Promise<PublicApiResponse<UsageSummary>> {
        return this.#executor.request<UsageSummary>('GET', '/private/usage', true, options, hasUsageShape)
    }
}
