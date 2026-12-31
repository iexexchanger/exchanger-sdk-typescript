import type {
    QuoteInput,
    OrderInput,
    OrderFilter,
    Exchanger,
    CallOptions,
    WriteOptions,
} from '../src/index.js'

/**
 * Fails compilation when two public option types drift apart.
 */
type Equal<Left, Right> =
    (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
        ? true
        : false

/**
 * Makes each assertion a required part of the strict TypeScript build.
 */
type Assert<Value extends true> = Value

/**
 * Public reads accept tracing without accepting executor payload or replay fields.
 */
export type ReadAllowsCorrelationId = Assert<
    Equal<{ correlationId: string } extends CallOptions ? true : false, true>
>
export type ReadRejectsBody = Assert<Equal<'body' extends keyof CallOptions ? true : false, false>>
export type ReadRejectsQuery = Assert<Equal<'query' extends keyof CallOptions ? true : false, false>>
export type ReadRejectsReplayKey = Assert<Equal<'key' extends keyof CallOptions ? true : false, false>>

/**
 * Mutations may use a replay key but cannot override endpoint payloads or queries.
 */
export type WriteAllowsReplayKey = Assert<Equal<{ key: string } extends WriteOptions ? true : false, true>>
export type WriteRejectsBody = Assert<Equal<'body' extends keyof WriteOptions ? true : false, false>>
export type WriteRejectsRawJson = Assert<Equal<'rawJson' extends keyof WriteOptions ? true : false, false>>
export type WriteRejectsQuery = Assert<Equal<'query' extends keyof WriteOptions ? true : false, false>>

/**
 * Representative methods pin the option boundary in every resource group.
 */
export type PlatformRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['system']['check']>[0]>, CallOptions>
>
export type ExchangeRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['catalog']['routes']>[1]>, CallOptions>
>
export type ExchangeQuoteRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['exchange']['quote']>[1]>, CallOptions>
>
export type ExchangeSimulationRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['exchange']['simulate']>[1]>, CallOptions>
>
export type OrdersRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['payments']['receipts']>[2]>, CallOptions>
>
export type OrdersPreflightRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['exchange']['preflight']>[1]>, CallOptions>
>
export type VerificationRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['verification']['identity']>[1]>, CallOptions>
>
export type AccountRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['account']['reviews']>[1]>, CallOptions>
>
export type PartnerRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['payouts']['get']>[1]>, CallOptions>
>
export type PartnerPayoutPreviewRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['payouts']['preview']>[1]>, CallOptions>
>
export type WebhooksRead = Assert<
    Equal<NonNullable<Parameters<Exchanger['subscriptions']['list']>[0]>, CallOptions>
>

export type ExchangeWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['files']['attachField']>[4]>, WriteOptions>
>
export type OrdersWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['exchange']['submit']>[2]>, CallOptions>
>
export type VerificationWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['verification']['submitIdentity']>[1]>, WriteOptions>
>
export type AccountWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['account']['review']>[1]>, WriteOptions>
>
export type PartnerWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['payouts']['request']>[2]>, CallOptions>
>
export type WebhooksWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['subscriptions']['subscribe']>[1]>, WriteOptions>
>

/**
 * Durable writes accept the persisted key once. Additional replay keys would
 * make the value signed for one logical operation ambiguous to the caller.
 */
export type ReceiptWrite = Assert<
    Equal<NonNullable<Parameters<Exchanger['payments']['attachReceipt']>[3]>, CallOptions>
>

/**
 * Reject underspecified pricing inputs at compile time, before any local encoding
 * or network attempt. Currency pairs must include both send and receive sides.
 */
export type RejectMissingAmount = Assert<
    Equal<{ route_id: number } extends QuoteInput ? true : false, false>
>
export type RejectIncompletePair = Assert<
    Equal<{ from: string; amount: string } extends QuoteInput ? true : false, false>
>
export type RejectNumericAmount = Assert<
    Equal<{ route_id: number; amount: number } extends OrderInput ? true : false, false>
>
export type RejectTwoStateSelectors = Assert<
    Equal<{ status: 'active'; status_id: number } extends OrderFilter ? true : false, false>
>
export type ExactChoiceCode = Assert<
    Equal<
        { value: number; label: string } extends import('../src/index.js').FieldChoice ? true : false,
        false
    >
>

/**
 * The requirements lookup is contextual. Account-only checks use the dedicated
 * identity form endpoint so an empty request cannot slip into a checkout.
 */
export type RequireVerificationSelector = Assert<
    Equal<{} extends import('../src/index.js').VerificationQuery ? true : false, false>
>

/**
 * The original file name arrives with committed evidence. Pending or cleaned
 * records can report null, and an installation may omit this extension.
 */
export type UploadOriginalName = Assert<
    Equal<import('../src/index.js').UploadIntent['file']['original_name'], string | null | undefined>
>

/**
 * Keep the server-detected MIME type separate from the client's multipart
 * declaration, with an explicit absence state before commitment.
 */
export type UploadMediaType = Assert<
    Equal<import('../src/index.js').UploadIntent['file']['mime'], string | null | undefined>
>

/**
 * Allow comparing a committed document with its local hexadecimal checksum
 * without casting an unvalidated response extension to a string.
 */
export type UploadChecksum = Assert<
    Equal<import('../src/index.js').UploadIntent['file']['checksum'], string | null | undefined>
>
