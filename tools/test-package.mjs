import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const manifest = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8'))
const archiveName = `${manifest.name.replace(/^@/, '').replace('/', '-')}-${manifest.version}.tgz`
const requiredFiles = new Set([
    'package.json',
    'README.md',
    'CHANGELOG.md',
    'LICENSE',
    'docs/api.md',
    'docs/workflows.md',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/webhook-verifier.js',
    'dist/webhook-verifier.d.ts',
])

/**
 * Run a local build tool without a shell, retaining its failure diagnostics.
 */
function run(command, args, cwd) {
    const result = spawnSync(command, args, {
        cwd,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        timeout: 120_000,
    })
    if (result.error !== undefined) {
        throw result.error
    }
    if (result.status !== 0) {
        throw new Error(`${command} failed: ${(result.stderr || result.stdout).trim()}`)
    }
    return result.stdout
}

/**
 * Reject archive paths outside the published allowlist, including private agent files.
 */
function checkArchive(archive) {
    const members = run('tar', ['-tzf', archive], packageRoot).trim().split('\n')
    const files = new Set()

    for (const member of members) {
        assert(member.startsWith('package/'), `Unexpected archive prefix: ${member}`)
        const relative = member.slice('package/'.length).replace(/\/$/, '')
        if (relative === '') {
            continue
        }
        const segments = relative.split('/')
        assert(
            segments.every((segment) => segment !== '' && segment !== '.' && segment !== '..'),
            `Invalid archive path: ${member}`,
        )
        assert(!relative.includes('\\'), `Invalid archive separator: ${member}`)

        const lowerSegments = segments.map((segment) => segment.toLowerCase())
        assert(
            !lowerSegments.some(
                (segment) =>
                    segment === 'agents.md' ||
                    segment === 'agents.override.md' ||
                    segment === '.env' ||
                    segment.startsWith('.env.') ||
                    segment === 'node_modules' ||
                    segment === 'tests' ||
                    segment === '.github' ||
                    segment === 'tools',
            ),
            `Private or development file in archive: ${member}`,
        )
        assert(
            requiredFiles.has(relative) || relative.startsWith('dist/'),
            `File outside package allowlist: ${member}`,
        )
        if (!member.endsWith('/')) {
            assert(!files.has(relative), `Duplicate archive file: ${member}`)
            files.add(relative)
        }
    }

    for (const required of requiredFiles) {
        assert(files.has(required), `Required package file is missing: ${required}`)
    }
    return files.size
}

const temporaryRoot = mkdtempSync(join(tmpdir(), 'iex-sdk-package-'))
try {
    // Packing into an empty temporary directory prevents a stale local tarball
    // from passing this check after an unrelated or failed build.
    run('pnpm', ['pack', '--pack-destination', temporaryRoot], packageRoot)
    const archive = join(temporaryRoot, archiveName)
    assert(existsSync(archive), `Fresh package archive is missing: ${basename(archive)}`)
    const fileCount = checkArchive(archive)

    const consumer = join(temporaryRoot, 'consumer')
    mkdirSync(consumer)
    writeFileSync(
        join(consumer, 'package.json'),
        JSON.stringify({ name: 'iex-sdk-package-consumer', private: true, type: 'module' }),
    )
    run(
        'npm',
        [
            'install',
            '--ignore-scripts',
            '--no-audit',
            '--no-fund',
            '--offline',
            '--no-package-lock',
            archive,
        ],
        consumer,
    )

    const smoke = `
        import assert from 'node:assert/strict'
        import { Exchanger, isFieldRequired, serializeOrder, serializePayout } from '@iexexchanger/exchanger-sdk'
        import { verifyWebhook } from '@iexexchanger/exchanger-sdk/webhook'

        const client = new Exchanger({ origin: 'https://exchange.example' })
        assert.equal(typeof client.system.check, 'function')
        assert.equal(typeof verifyWebhook, 'function')
        assert.equal(client.notifications.verifyWebhook, verifyWebhook)
        const order = { route_id: 7, amount: '10.00' }
        const payout = { currency_id: 7, wallet: 'synthetic-wallet', amount: '4.500' }
        assert.equal(serializeOrder(order), JSON.stringify(order))
        assert.equal(serializePayout(payout), JSON.stringify(payout))
        assert.equal(isFieldRequired({ key: 'office', type: 'select', required: true }, {}), true)
        assert.equal(typeof client.history.pages, 'function')
        assert.equal(typeof client.orders.find, 'function')
        assert.equal(typeof client.orders.summary, 'function')
        assert.equal(typeof client.payments.attachReceipt, 'function')
        assert.equal(typeof client.payouts.preview, 'function')
    `
    run(process.execPath, ['--input-type=module', '--eval', smoke], consumer)

    // Typecheck against installed declarations without resolving the local src/
    // tree. Node's declarations come from this SDK's pinned development tools.
    writeFileSync(
        join(consumer, 'consumer.mts'),
        smoke +
            `
        import type { OperationContract, OrderInput, QuoteInput, Order, OrderSummary } from '@iexexchanger/exchanger-sdk'
        const terms: OperationContract = (await client.catalog.resolve({ route_id: 1 })).data
        const form = await client.catalog.capabilities({ from: 'USD', to: 'EUR' })
        assert.equal(typeof form.data.capabilities.route_id, 'number')
        const rate = terms.route.rate
        const pricing: QuoteInput = {
            route_id: terms.route.id,
            amount: '10.50',
            ...(rate?.selectable ? { type_rate: rate.default } : {}),
        }
        const quote = await client.exchange.quote(pricing)
        const fixed: string | undefined = quote.data.quote.rate.modes.fixed?.display
        if (fixed !== undefined) assert.equal(typeof fixed, 'string')
        const input: OrderInput = { ...pricing, snapshot: quote.data.snapshot }
        const eligibility = await client.exchange.preflight(input)
        const ready: boolean = eligibility.data.preflight.allowed
        assert.equal(typeof ready, 'boolean')
        for await (const page of client.history.pages({pagination: 'cursor'}, {maxPages: 2})) {
            const item: Order | undefined = page.data[0]
            if (item) {
                const full: Order = (await client.orders.find(item.public_id)).data
                const summary: OrderSummary = (await client.orders.summary(item.public_id)).data
                assert.equal(full.public_id, summary.order.public_id)
                assert.equal(typeof full.status.key, 'string')
                assert.equal(typeof summary.status.key, 'string')
                const { data } = await client.payments.instructions(item.public_id)
                const instructions = data.payment_instructions
                if (instructions.mode === 'checkout' && instructions.details) {
                    const destination: string = instructions.details.checkout_url
                    assert.equal(typeof destination, 'string')
                }
            }
        }
    `,
    )
    run(
        'tsc',
        [
            '--strict',
            '--exactOptionalPropertyTypes',
            '--noUncheckedIndexedAccess',
            '--noEmit',
            '--module',
            'NodeNext',
            '--target',
            'ES2024',
            '--lib',
            'ES2024',
            '--typeRoots',
            join(packageRoot, 'node_modules', '@types'),
            '--types',
            'node',
            'consumer.mts',
        ],
        consumer,
    )
    process.stdout.write(`Package archive and consumer imports passed (${fileCount} files).\n`)
} finally {
    rmSync(temporaryRoot, { recursive: true, force: true })
}
