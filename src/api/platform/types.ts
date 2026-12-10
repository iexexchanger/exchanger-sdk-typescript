/** The response to both public and signed installation pings. */
export interface PingResult {
    status: string
    site_name: string
    time: string
}

/** A permission advertised by the current installation. */
export interface ApiScope {
    scope: string
    group: string
    title: string
    description: string
    risk: 'low' | 'standard' | 'medium' | 'high'
    grantable: boolean
    endpoints: string[]
}

/** Signature policy fields advertised by an installation when available. */
export interface ApiTokenSecurity {
    hmac_required?: boolean
    hmac_verified?: boolean
    signature_algorithm?: 'hmac-sha256-v2'
}

/** Token metadata returned with a client profile; every member is optional in the published schema. */
export interface ApiTokenSummary {
    id?: number
    name?: string
    scopes?: string[]
    scope_details?: ApiScope[]
    security?: ApiTokenSecurity
    last_used_at?: string | null
    expires_at?: string | null
}

/** An API contract version and its related schema keys. */
export interface ContractVersion {
    key: string
    version: string
    title: string
    status: string
    stability: string
    description: string
    headers: string[]
    schemas: string[]
}

/** A registered JSON Schema document and its retrieval path. */
export interface SchemaRegistryItem {
    key: string
    title: string
    version: string
    contract: string
    content_type: string
    endpoint: string
}

/** Usage within one server-defined reset window. */
export interface UsagePeriod {
    limit: number | null
    used: number
    remaining: number | null
    resets_at: string
}

/** The daily and monthly quota for the active token. */
export interface UsageQuota {
    day: UsagePeriod
    month: UsagePeriod
}

/** The plan and billing status attached to the active token. */
export interface UsageToken {
    id: number
    name: string
    status: string
    plan: string
    billable: boolean
}

/** Exact decimal billing values; applications must not parse these as floats. */
export interface UsageBilling {
    currency: string
    unit_price: string
    billable_units: number
    estimated_amount: string
}

/** Counters for one server-defined usage bucket. */
export interface UsageBucket {
    requests: number
    errors: number
    billable_units: number
    total_duration_ms: number
}

/** Token usage, quota, and billing information for the current installation. */
export interface UsageSummary {
    api_token: UsageToken | null
    quota: UsageQuota | null
    billing: UsageBilling | null
    usage: Record<string, UsageBucket> | []
}

/** Client-specific health sections whose contents may grow with the server. */
export interface ClientApiHealth {
    version: 'client-health-v1'
    status: 'ok' | 'warning' | 'blocked'
    client: Record<string, unknown>
    token: Record<string, unknown> | null
    security: Record<string, unknown> | null
    quota: UsageQuota | null
    webhooks: Record<string, unknown>
    contracts: Record<string, unknown>
    time: string
}

/** The exact result wrapper for a contract registry page. */
export interface ContractsResult {
    contracts: ContractVersion[]
}

/** The exact result wrapper for one contract version. */
export interface ContractResult {
    contract: ContractVersion
}

/** The exact result wrapper for a JSON Schema registry page. */
export interface SchemasResult {
    schemas: SchemaRegistryItem[]
}

/** An extensible JSON Schema document in its API result wrapper. */
export interface SchemaResult {
    schema: Record<string, unknown>
}

/** The exact result wrapper for the private permission catalog. */
export interface ScopesResult {
    scopes: ApiScope[]
}

/** The exact result wrapper for client health diagnostics. */
export interface ClientHealthResult {
    health: ClientApiHealth
}
