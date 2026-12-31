import {
    shape,
    dictionary,
    flag,
    text,
    nonblank,
    positive,
    nullable,
    record,
    integer,
    count,
    list,
    oneOf,
    decimal,
    type Model,
} from '../internal/guards.js'

export const ping = shape({ status: nonblank, site_name: text, time: nonblank })
export const health = shape({
    health: shape({
        version: text,
        status: oneOf('ok', 'warning', 'blocked'),
        client: record,
        token: nullable(record),
        security: nullable(record),
        quota: nullable(record),
        webhooks: record,
        contracts: record,
        time: text,
    }),
})
const scope = shape({
    scope: text,
    group: text,
    title: text,
    description: text,
    risk: oneOf('low', 'standard', 'medium', 'high'),
    grantable: flag,
    endpoints: list(text),
})
export const scopes = shape({ scopes: list(scope) })
const token = shape(
    { id: positive, name: text, scopes: list(text) },
    {
        scope_details: list(scope),
        security: shape(
            {},
            { hmac_required: flag, hmac_verified: flag, signature_algorithm: oneOf('hmac-sha256-v2') },
        ),
        last_used_at: nullable(text),
        expires_at: nullable(text),
    },
)
const period = shape({
    limit: nullable(integer),
    used: count,
    remaining: nullable(integer),
    resets_at: text,
})
const usageCounters = shape(
    {},
    { requests: count, errors: count, billable_units: count, total_duration_ms: count },
)
export const usage = shape({
    api_token: nullable(
        shape({ id: positive, name: text }, { status: text, plan: nullable(text), billable: flag }),
    ),
    quota: nullable(shape({ day: period, month: period })),
    billing: nullable(
        shape({ currency: text, unit_price: decimal, billable_units: count, estimated_amount: decimal }),
    ),
    usage: dictionary(usageCounters),
})
const contract = shape({
    key: text,
    version: text,
    title: text,
    status: text,
    stability: text,
    description: text,
    headers: list(text),
    schemas: list(text),
})
const schema = shape({
    key: text,
    title: text,
    version: text,
    contract: text,
    content_type: text,
    endpoint: text,
})
export const contractList = shape({ contracts: list(contract) })
export const contractDetail = shape({ contract })
export const schemaList = shape({ schemas: list(schema) })
export const schemaDetail = shape({ schema: record })
export const profile = shape({
    id: positive,
    name: text,
    email: text,
    phone: nullable(text),
    locale: nullable(text),
    is_email_verified: flag,
    is_account_verified: flag,
    created_at: nullable(text),
    last_activity_at: nullable(text),
    balance: nullable(shape({ available: decimal, hold: decimal, currency: text })),
    orders: shape({
        total: count,
        completed: count,
        rejected: count,
        active: count,
        last_order_at: nullable(text),
    }),
    api_token: nullable(token),
})
const reviewOrder = shape({
    id: positive,
    public_id: nullable(text),
    tracking_id: nullable(text),
    amounts: shape({ give: decimal, receive: decimal }),
})
export const review = shape({
    id: positive,
    status: shape({ id: integer, name: oneOf('published', 'moderation'), is_published: flag }),
    name: nullable(text),
    text: nullable(text),
    rating: integer,
    order: nullable(reviewOrder),
    timestamps: shape({ created_at: nullable(text), updated_at: nullable(text) }),
})
export const reviewResult = shape({ review })

/**
 * Availability and clock of the selected installation.
 * The server time is returned unchanged so callers can compare it with their signing clock.
 */
export type Ping = Model<typeof ping>

/**
 * Health of the active client, signing policy and quota.
 * Inspect warning or blocked states before starting a workflow with irreversible effects.
 */
export type Health = Model<typeof health>['health']

/**
 * Named permission, affected endpoints and risk classification.
 * Check the scope identifier when checking permissions across different locales.
 */
export type ApiScope = Model<typeof scope>

/**
 * Profile token summary without the bearer token or signing secret.
 * Expanded permission details and lifecycle dates may be omitted by the installation.
 */
export type ApiTokenSummary = Model<typeof token>

/**
 * Reported usage, billing and token quota periods.
 * Null periods and limits represent unavailable information and must not be counted as zero.
 */
export type Usage = Model<typeof usage>

/**
 * Versioned API contract and its associated schema keys.
 * The version identifies the wire contract independently of the installed SDK version.
 */
export type ContractVersion = Model<typeof contract>

/**
 * Discoverable schema metadata. Use the key to request its full JSON Schema.
 * The contract key associates this entry with the version registry for the same installation.
 */
export type SchemaEntry = Model<typeof schema>

/**
 * JSON Schema document with deployment-specific keywords.
 * The consumer selects the appropriate validator for the document's advertised dialect.
 */
export type SchemaDocument = Model<typeof schemaDetail>['schema']

/**
 * Current account including contact details and order totals.
 * Treat this response as personal data even if the balance and token sections are absent.
 */
export type AccountProfile = Model<typeof profile>

/**
 * Review with its moderation state and optional owner-visible order.
 * A pending review may be visible to its author before it appears in the public list.
 */
export type Review = Model<typeof review>
