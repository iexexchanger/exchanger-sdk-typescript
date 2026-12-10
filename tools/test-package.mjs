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
    'docs/quickstart.ru.md',
    'docs/integration-testing.md',
    'dist/index.js',
    'dist/index.d.ts',
    'dist/webhook-verifier.js',
    'dist/webhook-verifier.d.ts',
])

/** Run a local build tool without a shell, retaining its failure diagnostics. */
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

/** Reject archive paths outside the published allowlist, including private agent files. */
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
            relative === 'package.json' ||
                relative === 'README.md' ||
                relative === 'CHANGELOG.md' ||
                relative === 'LICENSE' ||
                relative === 'docs/quickstart.ru.md' ||
                relative === 'docs/integration-testing.md' ||
                relative.startsWith('dist/'),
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
        import { Client } from '@iexexchanger/exchanger-sdk'
        import { verifyWebhook } from '@iexexchanger/exchanger-sdk/webhook'

        const client = new Client({ origin: 'https://exchange.example' })
        assert.equal(typeof client.platform.ping, 'function')
        assert.equal(typeof verifyWebhook, 'function')
    `
    run(process.execPath, ['--input-type=module', '--eval', smoke], consumer)
    process.stdout.write(`Package archive and consumer imports passed (${fileCount} files).\n`)
} finally {
    rmSync(temporaryRoot, { recursive: true, force: true })
}
