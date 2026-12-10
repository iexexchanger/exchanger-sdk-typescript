import { isIP } from 'node:net'
import { RequestError } from './errors.js'

/** Configuration for one iEXExchanger installation and optional private API credentials. */
export interface ClientOptions {
    /** Installation origin, including an optional port. */
    readonly origin: string
    /** The scoped bearer token issued by the installation. */
    readonly bearerToken?: string
    /** The exact HMAC v2 signing secret issued with the bearer token. */
    readonly hmacSecret?: string
    /** Default locale sent through X-Locale when selected. */
    readonly locale?: string
    /** Request and response deadline in milliseconds. Defaults to 30,000. */
    readonly timeoutMs?: number
    /** Maximum response entity bytes. Defaults to 2 MiB. */
    readonly maxResponseBytes?: number
    /** Maximum JSON structural elements in a response. Defaults to 100,000. */
    readonly maxResponseTokens?: number
    /** Maximum request JSON bytes. Defaults to 4 MiB. */
    readonly maxRequestBytes?: number
    /** Maximum file bytes. Defaults to 64 MiB. */
    readonly maxUploadBytes?: number
    /** Allows HTTP on numeric loopback addresses for local integration tests. */
    readonly allowInsecureLoopback?: boolean
}

interface Credentials {
    readonly bearerToken: string
    readonly hmacSecret: string
}

/** Normalized internal settings; paired credentials remain inaccessible to resource services. */
export interface TransportConfig {
    readonly origin: URL
    readonly credentials: Credentials | undefined
    readonly locale: string | undefined
    readonly timeoutMs: number
    readonly maxResponseBytes: number
    readonly maxResponseTokens: number
    readonly maxRequestBytes: number
    readonly maxUploadBytes: number
}

/** Validates a locale before using it as an HTTP header. */
export function checkLocale(locale: string | undefined): void {
    if (
        locale !== undefined &&
        (typeof locale !== 'string' ||
            locale.length > 64 ||
            !/^[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*$/u.test(locale))
    ) {
        throw new RequestError('The request locale is invalid.')
    }
}

/** Returns a positive integral bound within the supported configuration range. */
export function positiveBound(value: number | undefined, fallback: number, maximum: number): number {
    const selected = value ?? fallback
    if (!Number.isSafeInteger(selected) || selected < 1 || selected > maximum) {
        throw new RequestError('The configured request limit is outside the supported range.')
    }
    return selected
}

/** Copies the configuration into internal state after validating all request boundaries. */
export function normalizeConfig(options: ClientOptions): TransportConfig {
    const rawOrigin = options.origin
    const match =
        typeof rawOrigin === 'string' && rawOrigin.length <= 2048
            ? /^(https?):\/\/(\[[0-9a-f:.]+\]|[^\s:/\\@?#]+)(?::[0-9]+)?\/?$/iu.exec(rawOrigin)
            : null
    if (match === null) {
        throw new RequestError('The API origin must be an absolute HTTP or HTTPS origin.')
    }

    let origin: URL
    try {
        origin = new URL(rawOrigin)
    } catch {
        throw new RequestError('The API origin is invalid.')
    }

    if (origin.protocol === 'http:') {
        const host = match[2] ?? ''
        const address = host.startsWith('[') ? host.slice(1, -1) : host
        const isNumericLoopback =
            (isIP(address) === 4 && address.startsWith('127.')) ||
            (isIP(address) === 6 && origin.hostname === '[::1]')
        if (options.allowInsecureLoopback !== true || !isNumericLoopback) {
            throw new RequestError('Plain HTTP requires an explicitly enabled numeric loopback origin.')
        }
    }

    if (
        origin.username !== '' ||
        origin.password !== '' ||
        origin.pathname !== '/' ||
        origin.search !== '' ||
        origin.hash !== ''
    ) {
        throw new RequestError('The API origin cannot contain credentials, a path, a query, or a fragment.')
    }

    const { bearerToken, hmacSecret } = options
    let credentials: Credentials | undefined
    if (bearerToken !== undefined || hmacSecret !== undefined) {
        if (
            typeof bearerToken !== 'string' ||
            bearerToken.length > 8192 ||
            !/^[!-~]+$/u.test(bearerToken) ||
            typeof hmacSecret !== 'string' ||
            hmacSecret.length === 0 ||
            hmacSecret.length > 8192
        ) {
            throw new RequestError('The bearer token and HMAC secret must both be valid.')
        }
        credentials = { bearerToken, hmacSecret }
    }

    checkLocale(options.locale)
    return {
        origin,
        credentials,
        locale: options.locale,
        timeoutMs: positiveBound(options.timeoutMs, 30_000, 2_147_483_647),
        maxResponseBytes: positiveBound(options.maxResponseBytes, 2 * 1024 * 1024, 64 * 1024 * 1024),
        maxResponseTokens: positiveBound(options.maxResponseTokens, 100_000, 1_000_000),
        maxRequestBytes: positiveBound(options.maxRequestBytes, 4 * 1024 * 1024, 64 * 1024 * 1024),
        maxUploadBytes: positiveBound(options.maxUploadBytes, 64 * 1024 * 1024, 256 * 1024 * 1024),
    }
}
