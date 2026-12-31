import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import { isIP } from 'node:net'
import { dirname, join } from 'node:path'
import { Exchanger, Upload } from '../../src/index.js'

/**
 * Synthetic partner data supplied by the local integration runner.
 * Each suite uses a separate account so a write cannot affect another suite.
 */
export interface SandboxCredentials {
    readonly partner: string
    readonly owner_id: number
    readonly bearer_token: string
    readonly hmac_secret: string
    readonly route_id: number
    readonly card_order_tracking_id: string
    readonly review_order_tracking_id: string
    readonly route_field_id: number
    readonly route_field_key: string
    readonly payout_currency_id: number
    readonly webhooks: Readonly<Record<'v2', Readonly<{ id: string; secret: string }>>>
}

/**
 * One deliberately opted-in, loopback-only partner scenario.
 */
export interface SandboxScenario {
    readonly client: Exchanger
    readonly credentials: SandboxCredentials
    readonly credentialsPath: string
    readonly operator: readonly string[]
    readonly cardFile: string
    readonly fieldFile: string
    readonly receiptFile: string
    readonly captureFile: string
}

/**
 * Checks an unknown value before interpreting fixture fields.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Accepts only non-empty command arguments for the sandbox operator.
 */
function isCommand(value: unknown): value is string[] {
    return (
        Array.isArray(value) &&
        value.length > 0 &&
        value.every((part: unknown) => typeof part === 'string' && part.length > 0)
    )
}

/**
 * Parse a private fixture or captured event without forwarding JSON syntax errors.
 * A parser can include nearby input in its exception, exposing credentials in test logs.
 * The caller still validates the resulting value against its expected shape.
 */
export function parsePrivateJson(source: string): unknown {
    try {
        return JSON.parse(source)
    } catch {
        throw new Error('Invalid JSON in the private sandbox data.')
    }
}

/**
 * Limits test writes to a numeric loopback address and a high, explicit port.
 */
function sandboxOrigin(): string {
    const value = process.env.IEX_SDK_SANDBOX_ORIGIN
    assert.ok(value, 'IEX_SDK_SANDBOX_ORIGIN is required for sandbox integration')

    let parsed: URL
    try {
        parsed = new URL(value)
    } catch {
        throw new Error('The sandbox origin is not a valid URL.')
    }

    const host = parsed.hostname.replace(/^\[|\]$/gu, '')
    const port = Number(parsed.port)
    assert.equal(parsed.protocol, 'http:', 'Sandbox writes require the local HTTP listener')
    assert.ok(
        isIP(host) !== 0 && (host.startsWith('127.') || host === '::1'),
        'Sandbox writes require a numeric loopback address',
    )
    assert.ok(
        Number.isInteger(port) && port >= 1024 && port <= 65535,
        'Sandbox writes require an explicit unprivileged port',
    )
    assert.ok(
        parsed.username === '' &&
            parsed.password === '' &&
            parsed.pathname === '/' &&
            parsed.search === '' &&
            parsed.hash === '',
        'Sandbox writes require a bare origin without credentials, paths, queries or fragments',
    )
    return value
}

/**
 * Validates a fixture without displaying any of its credentials in failures.
 */
function readCredentials(path: string): SandboxCredentials {
    assert.equal(statSync(path).mode & 0o077, 0, 'Sandbox credentials must be owner-only')
    const raw = parsePrivateJson(readFileSync(path, 'utf8'))
    assert.ok(isRecord(raw), 'Sandbox credentials must be a JSON object')
    assert.ok(typeof raw.partner === 'string')
    assert.ok(/^sdk-typescript-[a-f0-9]{6}$/u.test(raw.partner), 'Invalid synthetic partner')
    assert.ok(typeof raw.bearer_token === 'string' && raw.bearer_token.length > 0)
    assert.ok(typeof raw.hmac_secret === 'string' && raw.hmac_secret.length > 0)
    assert.ok(typeof raw.owner_id === 'number' && Number.isSafeInteger(raw.owner_id) && raw.owner_id > 0)
    assert.ok(typeof raw.route_id === 'number' && Number.isSafeInteger(raw.route_id) && raw.route_id > 0)
    assert.ok(
        typeof raw.route_field_id === 'number' &&
            Number.isSafeInteger(raw.route_field_id) &&
            raw.route_field_id > 0,
    )
    assert.ok(
        typeof raw.payout_currency_id === 'number' &&
            Number.isSafeInteger(raw.payout_currency_id) &&
            raw.payout_currency_id > 0,
    )
    assert.ok(typeof raw.card_order_tracking_id === 'string')
    assert.ok(/^SB-[A-Z0-9]{20}$/u.test(raw.card_order_tracking_id), 'Invalid card order reference')
    assert.ok(typeof raw.review_order_tracking_id === 'string')
    assert.ok(/^SB-[A-Z0-9]{20}$/u.test(raw.review_order_tracking_id), 'Invalid review order reference')
    assert.ok(typeof raw.route_field_key === 'string' && raw.route_field_key.length > 0)
    const webhooks = raw.webhooks
    assert.ok(isRecord(webhooks))
    const v2 = webhooks.v2
    assert.ok(isRecord(v2))
    assert.ok(typeof v2.id === 'string' && v2.id.length > 0)
    assert.ok(typeof v2.secret === 'string' && v2.secret.length > 0)

    return {
        partner: raw.partner,
        owner_id: raw.owner_id,
        bearer_token: raw.bearer_token,
        hmac_secret: raw.hmac_secret,
        route_id: raw.route_id,
        card_order_tracking_id: raw.card_order_tracking_id,
        review_order_tracking_id: raw.review_order_tracking_id,
        route_field_id: raw.route_field_id,
        route_field_key: raw.route_field_key,
        payout_currency_id: raw.payout_currency_id,
        webhooks: { v2: { id: v2.id, secret: v2.secret } },
    }
}

/**
 * Loads an explicitly selected partner and its private operator command.
 */
export function loadSandboxScenario(credentialsPath: string): SandboxScenario {
    const origin = sandboxOrigin()
    const credentials = readCredentials(credentialsPath)
    const operatorRaw = parsePrivateJson(process.env.IEX_SDK_SANDBOX_OPERATOR ?? 'null')
    assert.ok(isCommand(operatorRaw), 'IEX_SDK_SANDBOX_OPERATOR must be a JSON command array')
    const operator = operatorRaw
    const cardFile = process.env.IEX_SDK_SANDBOX_CARD_FILE
    const fieldFile = process.env.IEX_SDK_SANDBOX_FIELD_FILE
    const receiptFile = process.env.IEX_SDK_SANDBOX_RECEIPT_FILE
    assert.ok(cardFile && fieldFile && receiptFile, 'Sandbox upload fixture paths are required')

    return {
        client: new Exchanger({
            origin,
            credentials: { token: credentials.bearer_token, secret: credentials.hmac_secret },
            allowInsecureLoopback: true,
        }),
        credentials,
        credentialsPath,
        operator,
        cardFile,
        fieldFile,
        receiptFile,
        captureFile: join(dirname(credentialsPath), 'webhooks', `${credentials.partner}-v2.ndjson`),
    }
}

/**
 * Runs only the isolated fixture operator, with no shell or captured secret output.
 */
export function runSandboxOperator(scenario: SandboxScenario, action: string, ...args: string[]): void {
    const executable = scenario.operator[0]
    assert.ok(executable, 'The sandbox operator executable is missing')
    const result = spawnSync(executable, [...scenario.operator.slice(1), action, ...args], {
        stdio: 'ignore',
        timeout: 60_000,
    })
    assert.equal(result.status, 0, `The sandbox operator action ${action} failed`)
}

/**
 * Reads immutable synthetic bytes for a signed multipart request.
 */
export function sandboxUpload(path: string, filename: string, contentType: string): Upload {
    const bytes = readFileSync(path)
    assert.ok(bytes.length > 0, 'The synthetic upload fixture is empty')
    return new Upload(filename, bytes, contentType)
}
