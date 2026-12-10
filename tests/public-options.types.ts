import type { Client, RequestControlOptions, RequestWriteOptions } from '../src/index.js'

/** Fails compilation when two public option types drift apart. */
type Equal<Left, Right> =
    (<Value>() => Value extends Left ? 1 : 2) extends <Value>() => Value extends Right ? 1 : 2
        ? true
        : false

/** Makes each assertion a required part of the strict TypeScript build. */
type Assert<Value extends true> = Value

/** Public reads accept tracing without accepting executor payload or replay fields. */
export type ReadAllowsCorrelationId = Assert<
    Equal<{ correlationId: string } extends RequestControlOptions ? true : false, true>
>
export type ReadRejectsBody = Assert<
    Equal<'body' extends keyof RequestControlOptions ? true : false, false>
>
export type ReadRejectsQuery = Assert<
    Equal<'query' extends keyof RequestControlOptions ? true : false, false>
>
export type ReadRejectsReplayKey = Assert<
    Equal<'idempotencyKey' extends keyof RequestControlOptions ? true : false, false>
>

/** Mutations may use a replay key but cannot override endpoint payloads or queries. */
export type WriteAllowsReplayKey = Assert<
    Equal<{ idempotencyKey: string } extends RequestWriteOptions ? true : false, true>
>
export type WriteRejectsBody = Assert<Equal<'body' extends keyof RequestWriteOptions ? true : false, false>>
export type WriteRejectsRawJson = Assert<
    Equal<'rawJson' extends keyof RequestWriteOptions ? true : false, false>
>
export type WriteRejectsQuery = Assert<
    Equal<'query' extends keyof RequestWriteOptions ? true : false, false>
>

/** Representative methods pin the option boundary in every resource group. */
export type PlatformRead = Assert<
    Equal<NonNullable<Parameters<Client['platform']['ping']>[0]>, RequestControlOptions>
>
export type ExchangeRead = Assert<
    Equal<NonNullable<Parameters<Client['exchange']['routes']>[1]>, RequestControlOptions>
>
export type ExchangeQuoteRead = Assert<
    Equal<NonNullable<Parameters<Client['exchange']['quote']>[1]>, RequestControlOptions>
>
export type ExchangeSimulationRead = Assert<
    Equal<NonNullable<Parameters<Client['exchange']['simulate']>[1]>, RequestControlOptions>
>
export type OrdersRead = Assert<
    Equal<NonNullable<Parameters<Client['orders']['receipts']>[2]>, RequestControlOptions>
>
export type OrdersPreflightRead = Assert<
    Equal<NonNullable<Parameters<Client['orders']['preflight']>[1]>, RequestControlOptions>
>
export type VerificationRead = Assert<
    Equal<NonNullable<Parameters<Client['verification']['identity']>[1]>, RequestControlOptions>
>
export type AccountRead = Assert<
    Equal<NonNullable<Parameters<Client['account']['reviews']>[1]>, RequestControlOptions>
>
export type PartnerRead = Assert<
    Equal<NonNullable<Parameters<Client['partner']['payout']>[1]>, RequestControlOptions>
>
export type PartnerPayoutPreviewRead = Assert<
    Equal<NonNullable<Parameters<Client['partner']['previewPayout']>[1]>, RequestControlOptions>
>
export type WebhooksRead = Assert<
    Equal<NonNullable<Parameters<Client['webhooks']['list']>[0]>, RequestControlOptions>
>

export type ExchangeWrite = Assert<
    Equal<NonNullable<Parameters<Client['exchange']['uploadRouteFieldFile']>[4]>, RequestWriteOptions>
>
export type OrdersWrite = Assert<
    Equal<NonNullable<Parameters<Client['orders']['create']>[2]>, RequestWriteOptions>
>
export type VerificationWrite = Assert<
    Equal<NonNullable<Parameters<Client['verification']['createIdentity']>[1]>, RequestWriteOptions>
>
export type AccountWrite = Assert<
    Equal<NonNullable<Parameters<Client['account']['createReview']>[1]>, RequestWriteOptions>
>
export type PartnerWrite = Assert<
    Equal<NonNullable<Parameters<Client['partner']['createPayout']>[2]>, RequestWriteOptions>
>
export type WebhooksWrite = Assert<
    Equal<NonNullable<Parameters<Client['webhooks']['create']>[1]>, RequestWriteOptions>
>
