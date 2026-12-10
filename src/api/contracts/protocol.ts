/** Shared response, pagination, query, and request-control contracts for API v3. */

/** A successful API envelope. HTTP status and headers remain in `PublicApiResponse.http`. */
export interface ApiEnvelope<T> {
    readonly state: 0
    readonly message: string
    readonly result: T
    readonly meta: ApiMeta
}

/** A successful envelope with transport metadata that is not part of the JSON body. */
export type PublicApiResponse<T> = ApiEnvelope<T> & {
    readonly http: Readonly<{
        status: number
        headers: Headers
    }>
}

/** An issue associated with a particular request field or operation condition. */
export interface ApiIssue {
    readonly field: string | null
    readonly code: string
    readonly message: string
    readonly severity?: 'error' | 'warning' | 'info'
    readonly meta?: Record<string, unknown> | []
}

/** Common error details; individual installations may add more fields. */
export interface ApiErrorDetails {
    readonly fields?: Record<string, string[]>
    readonly issues?: ApiIssue[]
    readonly required_scopes?: string[]
    readonly retry_after?: number | null
    readonly headers?: string[]
    readonly algorithm?: string
    readonly ip?: string | null
    readonly max?: number
    readonly locked_until?: string | null
    readonly exceeded?: boolean
    readonly [key: string]: unknown
}

/** Machine error codes known to this SDK version; new server codes remain available as strings. */
export type ApiErrorCode =
    | 'authentication_required'
    | 'api_token_required'
    | 'api_disabled'
    | 'site_maintenance'
    | 'api_user_disabled'
    | 'account_banned'
    | 'verification_protection'
    | 'api_admin_account_denied'
    | 'ip_not_allowed'
    | 'scope_denied'
    | 'rate_limit_exceeded'
    | 'signature_required'
    | 'invalid_signature'
    | 'signature_expired'
    | 'signature_replay'
    | 'not_found'
    | 'method_not_allowed'
    | 'validation_failed'
    | 'invalid_filter'
    | 'invalid_cursor'
    | 'invalid_scope'
    | 'token_not_found'
    | 'token_inactive'
    | 'quota_exceeded'
    | 'idempotency_conflict'
    | 'idempotency_in_progress'
    | 'invalid_idempotency_key'
    | 'webhook_endpoint_limit_exceeded'
    | 'webhook_endpoint_not_found'
    | 'http_error'
    | 'server_error'

/** A failed API envelope. `Code` allows callers to preserve an unknown server code. */
export interface ApiErrorEnvelope<Code extends string = string> {
    readonly state: 1
    readonly message: string
    readonly code: number
    readonly error: Readonly<{
        code: Code
        type?: Code
        details?: ApiErrorDetails | [] | null
    }>
    readonly meta: ApiMeta
}

/** Metadata produced by the API independently of HTTP response headers. */
export interface ApiMeta {
    readonly request_id: string
    readonly correlation_id: string
    readonly timestamp: string
    readonly pagination?: ApiPagination
    readonly filters?: Record<string, unknown> | []
    readonly sort?: string[]
    readonly summary?: Record<string, unknown>
}

/** Numbered-page pagination with an exact total. */
export interface ApiPagePagination {
    readonly mode: 'page'
    readonly current_page: number
    readonly per_page: number
    readonly total: number
    readonly last_page: number
    readonly from: number | null
    readonly to: number | null
    readonly has_more: boolean
    readonly cursor?: never
    readonly next_cursor?: never
}

/** Opaque cursor pagination without an exact total. */
export interface ApiCursorPagination {
    readonly mode: 'cursor'
    readonly per_page: number
    readonly cursor: string | null
    readonly next_cursor: string | null
    readonly has_more: boolean
    readonly sort: Array<'id' | '-id'>
    readonly current_page?: never
    readonly total?: never
    readonly last_page?: never
    readonly from?: never
    readonly to?: never
}

/** Pagination metadata returned with either a numbered page or an opaque cursor. */
export type ApiPagination = ApiPagePagination | ApiCursorPagination

/** Filter values accepted by list operations; the server defines the available keys. */
export type ListFilter = Record<string, string | number | boolean | Array<string | number> | null>

/** Fields shared by numbered pages and the first or subsequent cursor page. */
export interface ListQueryContext {
    readonly per_page?: number
    readonly filter?: ListFilter
    readonly locale?: string
}

/** A numbered page, including endpoint-specific public sorting. */
export type PageListParams = ListQueryContext & {
    readonly page?: number
    readonly pagination?: 'page'
    readonly cursor?: never
    readonly sort?: string
}

/** The first cursor page, sorted only by the server's supported technical ID. */
export type FirstCursorListParams = ListQueryContext & {
    readonly page?: never
    readonly pagination: 'cursor'
    readonly cursor?: never
    readonly sort?: 'id' | '-id'
}

/** A later cursor page; the opaque cursor preserves the server's ordering. */
export type CursorContinuationListParams = ListQueryContext & {
    readonly page?: never
    readonly pagination?: 'cursor'
    readonly cursor: string
    readonly sort?: 'id' | '-id'
}

/** A numbered page, first cursor page, or continuation with mutually exclusive selectors. */
export type ListParams = PageListParams | FirstCursorListParams | CursorContinuationListParams

/** Values admitted by canonical query encoding, including nested filters. */
export type QueryValue =
    | string
    | number
    | boolean
    | null
    | undefined
    | readonly QueryValue[]
    | { readonly [key: string]: QueryValue }

/** Query input accepted by the executor. The server interprets endpoint-specific fields. */
export type RequestQuery = ListParams | Readonly<Record<string, QueryValue>>

/** Per-call cancellation, timeout, presentation, and tracing settings. */
export interface RequestControlOptions {
    readonly signal?: AbortSignal
    readonly timeoutMs?: number
    readonly locale?: string
    readonly correlationId?: string
}

/** Optional replay key for a mutation; durable writes require a key at their service boundary. */
export interface RequestWriteOptions extends RequestControlOptions {
    readonly idempotencyKey?: string
}

/** Internal executor options; `rawJson` preserves already serialized order bytes exactly. */
export interface RequestOptions extends RequestWriteOptions {
    readonly query?: RequestQuery
    readonly body?: unknown
    readonly rawJson?: string
}
