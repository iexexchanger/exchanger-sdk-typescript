import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Exchanger, ProtocolError } from '../src/index.js'
import { listen, respond, secret, token } from './support/http.js'
import {
    hasCardVerification,
    hasIdentityRequirements,
    hasIdentityVerification,
    hasRequirements,
    submission,
    hasUploadIntent,
} from '../src/models/verification.js'

const status = { key: 'pending', label: 'Pending', is_final_approved: false }

/**
 * A complete manual form has the nested fields required by the published schema.
 */
function identityRequirements(): Record<string, unknown> {
    return {
        requirements: {
            mode: 'manual',
            current: status,
            form: {
                id: 1,
                name: 'Synthetic identity form',
                description: null,
                purpose: 'identity_verification',
                version: 1,
                fields: [],
                upload: {
                    purpose: 'identity_verification',
                    endpoint: '/api/v3/private/files/upload-intents',
                    extensions: ['jpg'],
                    max_bytes: 1024,
                },
            },
            handoff_url: null,
        },
    }
}

/**
 * A card record may have no public photo URL before review completes.
 */
function cardVerification(): Record<string, unknown> {
    return {
        verification: {
            id: 1,
            card_mask: '**** 1111',
            status,
            file: { image: null, preview: null },
            additional_files: [{ image: '/synthetic/card.jpg', preview: null, size: 16 }],
        },
    }
}

/**
 * Intent file metadata is an object even while the upload is pending.
 */
function uploadIntent() {
    return {
        upload_intent: {
            id: 1,
            uuid: 'b45c6ecb-c1b6-42b1-936f-3267e59c391d',
            purpose: 'card_verification',
            status: 'pending',
            allowed_extensions: ['jpg'],
            max_bytes: 1024,
            file: { path: null, size: null },
        },
    }
}

test('manual identity form must retain its published fields and upload contract', () => {
    const complete = identityRequirements()
    assert.equal(hasIdentityRequirements(complete), true)

    const missingFields = identityRequirements()
    const requirements = missingFields.requirements as Record<string, unknown>
    requirements.form = {}
    assert.equal(hasIdentityRequirements(missingFields), false)

    const missingUpload = identityRequirements()
    const form = (missingUpload.requirements as Record<string, unknown>).form as Record<string, unknown>
    delete form.upload
    assert.equal(hasIdentityRequirements(missingUpload), false)

    const malformedField = identityRequirements()
    const fields = (malformedField.requirements as Record<string, unknown>).form as Record<string, unknown>
    fields.fields = [{}]
    assert.equal(hasIdentityRequirements(malformedField), false)
})

test('malformed identity mode is rejected without invoking value coercion', () => {
    const malformed = identityRequirements()
    const requirements = malformed.requirements as Record<string, unknown>
    requirements.mode = { toString: null }
    assert.equal(hasIdentityRequirements(malformed), false)
})

test('card image metadata and every additional image must match the published shape', () => {
    const complete = cardVerification()
    assert.equal(hasCardVerification(complete), true)

    const missingImage = cardVerification()
    const verification = missingImage.verification as Record<string, unknown>
    verification.file = {}
    assert.equal(hasCardVerification(missingImage), false)

    const malformedAdditional = cardVerification()
    const second = malformedAdditional.verification as Record<string, unknown>
    second.additional_files = [null]
    assert.equal(hasCardVerification(malformedAdditional), false)
})

test('identity records retain the required review and lifecycle fields', () => {
    const verification = {
        id: 1,
        uuid: 'opaque-public-identity',
        source: 'manual_kyc',
        purpose: 'identity_verification',
        status,
        review: { reason: null, comment: null, reviewed_at: null },
        created_at: null,
        updated_at: null,
    }
    assert.equal(hasIdentityVerification({ verification }), true)
    const { review: _review, ...missingReview } = verification
    assert.equal(hasIdentityVerification({ verification: missingReview }), false)
    // Unknown response extensions are opaque and never supply a public identifier.
    assert.ok(hasIdentityVerification({ verification: { ...verification, files: [10], full_name: null } }))
    const requirements = {
        identity: { required: true, current: status, create_endpoint: '/identity' },
        card: { required: false, current: status, create_endpoint: '/cards' },
    }
    assert.ok(submission({ submitted: { identity: verification }, requirements }))
    const { source: _source, ...withoutSource } = verification
    for (const invalid of [
        withoutSource,
        { ...verification, source: 'other' },
        { ...verification, status: { ...status, verification_id: 2 } },
        { ...verification, status: { ...status, verification_uuid: 'another-submission' } },
        ...[null, '', ' ', '00042', ' 42 ', 42].map((uuid) => ({ ...verification, uuid })),
    ]) {
        assert.equal(hasIdentityVerification({ verification: invalid }), false)
        assert.equal(submission({ submitted: { identity: invalid }, requirements }), false)
    }
})

test('optional card-photo policy fields are checked when the server includes them', () => {
    const requirements = {
        identity: { required: false, create_endpoint: '/identity', current: status },
        card: {
            required: true,
            create_endpoint: '/cards',
            current: status,
            additional_photos: {
                enabled: true,
                max_count: 2,
                max_file_size_mb: 5,
                accepted_mime_types: ['image/jpeg'],
            },
        },
    }
    assert.equal(hasRequirements({ requirements }), true)
    assert.equal(
        hasRequirements({
            requirements: {
                ...requirements,
                card: {
                    ...requirements.card,
                    additional_photos: {
                        ...requirements.card.additional_photos,
                        accepted_mime_types: [10],
                    },
                },
            },
        }),
        false,
    )
})

test('upload reservations require an issued UUID', () => {
    const { upload_intent } = uploadIntent()
    assert.ok(
        hasUploadIntent({ upload_intent: { ...upload_intent, uuid: upload_intent.uuid.toUpperCase() } }),
    )
    for (const uuid of ['1', 'reservation', upload_intent.uuid.slice(1), upload_intent.uuid + ' ']) {
        assert.equal(hasUploadIntent({ upload_intent: { ...upload_intent, uuid } }), false)
    }
})

test('upload intent rejects an undocumented lifecycle state and malformed file size', () => {
    const { upload_intent } = uploadIntent()
    assert.ok(hasUploadIntent({ upload_intent }))
    assert.equal(hasUploadIntent({ upload_intent: { ...upload_intent, status: 'queued' } }), false)
    assert.equal(hasUploadIntent({ upload_intent: { ...upload_intent, file: { size: '1024' } } }), false)
})

test('upload metadata retains the original name, detected media type and SHA-256 checksum', () => {
    const pending = uploadIntent().upload_intent
    const file = {
        original_name: 'synthetic-card.jpg',
        mime: 'image/jpeg',
        size: 512,
        checksum: 'a1'.repeat(32),
    }
    const committed = { ...pending, status: 'committed', file }
    assert.ok(hasUploadIntent({ upload_intent: committed }))
    const uppercase = { ...file, checksum: file.checksum.toUpperCase() }
    assert.ok(hasUploadIntent({ upload_intent: { ...committed, file: uppercase } }))
    assert.ok(
        hasUploadIntent({
            upload_intent: { ...pending, file: { original_name: null, mime: null, checksum: null } },
        }),
    )
    for (const malformed of [
        { original_name: 4 },
        { mime: false },
        { checksum: 'x'.repeat(64) },
        { checksum: 1 },
    ]) {
        assert.equal(
            hasUploadIntent({ upload_intent: { ...committed, file: { ...file, ...malformed } } }),
            false,
        )
    }
})

test('a disabled upload policy can report zero bytes and no allowed extensions', () => {
    const pending = uploadIntent().upload_intent
    const unavailable = { ...pending, max_bytes: 0, allowed_extensions: [] }
    assert.ok(hasUploadIntent({ upload_intent: unavailable }))
    assert.equal(hasUploadIntent({ upload_intent: { ...unavailable, max_bytes: -1 } }), false)
    assert.equal(hasUploadIntent({ upload_intent: { ...unavailable, status: 'committed' } }), false)
    assert.equal(hasUploadIntent({ upload_intent: { ...unavailable, allowed_extensions: ['jpg'] } }), false)
})

test('identity lookups and actions stay bound to the requested manual submission', async (t) => {
    const uuid = 'Opaque-Public-Identity'
    const current = { ...status, verification_id: 7, verification_uuid: uuid }
    const record = {
        id: 7,
        uuid,
        source: 'manual_kyc',
        purpose: 'identity',
        status: current,
        review: { reason: null, comment: null, reviewed_at: null },
        created_at: null,
        updated_at: null,
    }
    const allowed_actions = { wait_review: { allowed: true }, resubmit_after_reject: { allowed: false } }
    const responses = [
        { verification: record },
        { verification: { ...record, uuid: 'another-submission', status } },
        { verification: { ...record, status: { ...current, verification_id: 8 } } },
        { verification: { ...record, status: { ...current, verification_uuid: 'another-submission' } } },
        { actions: { status: current, allowed_actions } },
        { actions: { status: { ...current, verification_uuid: uuid.toLowerCase() }, allowed_actions } },
        { actions: { status, allowed_actions } },
        { actions: { status, allowed_actions } },
    ]
    const origin = await listen(t, (_request, response) => respond(response, responses.shift()))
    const { verification } = new Exchanger({
        origin,
        allowInsecureLoopback: true,
        credentials: { token, secret },
    })
    assert.equal((await verification.identity(uuid)).data.verification.uuid, uuid)
    for (let index = 0; index < 3; index++) {
        await assert.rejects(verification.identity(uuid), ProtocolError)
    }
    assert.equal((await verification.identityActions(uuid)).data.actions.status.verification_uuid, uuid)
    await assert.rejects(verification.identityActions(uuid), ProtocolError)
    await assert.rejects(verification.identityActions(uuid), ProtocolError)
    assert.ok((await verification.cardActions(7)).data.actions.allowed_actions.wait_review.allowed)
})
