import type {
    QuoteInput,
    ApiError,
    RouteCapabilities,
    OperationContract,
    Quote,
    RouteSelector,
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

/**
 * Contract and form lookups share the same selector. Even a saved variable
 * cannot specify both a route and a pair, or two identifiers for one side.
 */
export type ContractSelector = Assert<Equal<Parameters<Exchanger['catalog']['resolve']>[0], RouteSelector>>
export type CapabilitySelector = Assert<
    Equal<Parameters<Exchanger['catalog']['capabilities']>[0], RouteSelector>
>
export type RejectAmbiguousRoute = Assert<
    Equal<{ route_id: number; from: string; to: string } extends RouteSelector ? true : false, false>
>
export type RejectDuplicateSource = Assert<
    Equal<
        { from: string; from_currency_id: number; to: string } extends RouteSelector ? true : false,
        false
    >
>

/**
 * Checkout preserves the exact named rate choice from the quote. Supplying
 * null explicitly and omitting the property are separate legal inputs.
 */
export type QuoteRateSelection = Assert<
    Equal<QuoteInput['type_rate'], 'fixed' | 'floating' | null | undefined>
>
export type OrderRateSelection = Assert<Equal<OrderInput['type_rate'], QuoteInput['type_rate']>>

/**
 * Route terms and capabilities expose the same rate mode names. Descriptions
 * and fees are nullable and a capability report can omit the rate options.
 */
export type CapabilityRateDefault = Assert<
    Equal<RouteCapabilities['rate']['default'], 'fixed' | 'floating' | undefined>
>
export type CapabilityRateFee = Assert<
    Equal<NonNullable<NonNullable<RouteCapabilities['rate']['modes']>['fixed']>['fee'], string | null>
>
export type ContractRateDescription = Assert<
    Equal<NonNullable<OperationContract['contract']['rate']>['description'], string | null | undefined>
>

/**
 * The server calculates checkbox charges. Their entry format belongs to
 * the installation, while the surrounding list is part of the quote.
 */
export type CalculatedCheckboxFees = Assert<
    Equal<NonNullable<Quote['adjustments']>['checkbox_fees'], readonly unknown[] | undefined>
>

/**
 * An absent explanation is represented by null. Every other details value
 * is a map whose entries depend on the rejection code.
 */
export type ErrorContext = Assert<Equal<ApiError['details'], Readonly<Record<string, unknown>> | null>>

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
 * Checkout requests identify exactly one context. A variable containing
 * unrelated selectors must also fail structural type checking.
 */
export type ForbidMixedVerificationSelectors = Assert<
    Equal<
        { order: string; route_id: number } extends import('../src/index.js').VerificationQuery
            ? true
            : false,
        false
    >
>

/**
 * A published identity form may request only documents. The standalone
 * request and the identity section of a combined request share this type.
 */
export type AllowDocumentOnlyIdentity = Assert<
    Equal<
        { file_intents_by_field: { proof: string[] } } extends import('../src/index.js').IdentityInput
            ? true
            : false,
        true
    >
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

/**
 * Current identity records are addressed by their public string. The numeric
 * row ID belongs to a separate namespace and cannot identify a submission.
 */
export type IdentityReference = Assert<Equal<Parameters<Exchanger['verification']['identity']>[0], string>>
export type IdentityActionReference = Assert<
    Equal<Parameters<Exchanger['verification']['identityActions']>[0], string>
>
export type IdentityPublicID = Assert<Equal<import('../src/index.js').IdentityVerification['uuid'], string>>
export type IdentitySource = Assert<
    Equal<import('../src/index.js').IdentityVerification['source'], 'manual_kyc'>
>

/**
 * Route selectors use the published route ID or the two currency sides.
 * Verification policy lookups keep their independent payment-system selectors.
 */
export type RejectDirectionAlias = Assert<
    Equal<{ direction_id: number } extends import('../src/index.js').RouteSelector ? true : false, false>
>
export type RejectPaymentPairAlias = Assert<
    Equal<
        { income_payment_system: number; outcome_payment_system: number; amount: string } extends QuoteInput
            ? true
            : false,
        false
    >
>

/**
 * Card evidence links to an order through the same key used by checkout.
 * Order references on a returned verification remain independent.
 */
export type RejectCardOrderAlias = Assert<
    Equal<'order_id' extends keyof import('../src/index.js').CardInput ? true : false, false>
>

/**
 * A form builder can rely on the published field key. Server extensions
 * cannot supply a second typed spelling for an order input.
 */
export type CanonicalFormKeys = Assert<
    Equal<import('../src/index.js').RouteCapabilities['fields'][number]['aliases'], unknown>
>

/**
 * Only the checkout endpoint receives an order from its path. Standalone
 * checks must identify the order or provide the source currency in the body.
 */
type UnboundCard = { card_number: string; file_intent: string }
export type StandaloneCardNeedsContext = Assert<
    Equal<UnboundCard extends Parameters<Exchanger['verification']['submitCard']>[0] ? true : false, false>
>
export type CheckoutSuppliesCardContext = Assert<
    Equal<
        { card: UnboundCard } extends Parameters<Exchanger['verification']['submit']>[1] ? true : false,
        true
    >
>

/**
 * Creation cannot pause a webhook. The update endpoint accepts a status
 * change on its own but needs at least one field, even with a typed variable.
 */
type PausedDestination = { name: string; url: string; events: string[]; status: 'paused' }
export type CreateRejectsStatus = Assert<
    Equal<
        PausedDestination extends Parameters<Exchanger['subscriptions']['subscribe']>[0] ? true : false,
        false
    >
>
export type PatchRequiresAChange = Assert<
    Equal<{} extends Parameters<Exchanger['subscriptions']['update']>[1] ? true : false, false>
>
