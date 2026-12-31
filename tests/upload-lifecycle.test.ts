import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { Exchanger, ProtocolError, TransportError, Upload, type IntentInput } from '../src/index.js'
import { listen, respond, secret, token } from './support/http.js'

const reservation = {
    id: 7,
    uuid: 'a7b3bee9-8a12-4c04-a41a-d021e71acdd9',
    purpose: 'card_verification',
    status: 'pending',
    max_bytes: 1024,
    allowed_extensions: ['jpg'],
    file: {},
}
const photo = new Upload('photo.jpg', Uint8Array.of(1, 2, 3), 'image/jpeg')
const committed = { ...reservation, status: 'committed', file: { size: photo.size } }

/**
 * Return the chosen reservation through the public service after reading the
 * entire request. Each test owns its loopback server and synthetic responses.
 */
async function filesWith(t: TestContext, intent: typeof reservation) {
    const origin = await listen(t, (request, response) => {
        request.on('end', () => respond(response, { upload_intent: intent }))
        request.resume()
    })
    return new Exchanger({ origin, credentials: { token, secret }, allowInsecureLoopback: true }).files
}

test('a reservation must start pending and belong to the requested purpose', async (t) => {
    const files = await filesWith(t, reservation)
    const request: { purpose: IntentInput['purpose'] } = { purpose: 'card_verification' }
    const accepted = files.begin(request)
    request.purpose = 'identity_verification'
    await accepted
    await assert.rejects(files.begin({ purpose: 'identity_verification' }), ProtocolError)
    const stale = await filesWith(t, committed)
    await assert.rejects(stale.begin({ purpose: 'card_verification' }), ProtocolError)
})

test('concurrent status lookups bind each result to its UUID or decimal identifier', async (t) => {
    const files = await filesWith(t, committed)
    await Promise.all([
        files.status(reservation.uuid.toUpperCase()),
        files.status('0007'),
        // JavaScript callers can also pass a positive numeric path identifier.
        Reflect.apply(files.status, files, [7]),
        assert.rejects(files.status('8'), ProtocolError),
        assert.rejects(files.status('a7b3bee9-8a12-4c04-a41a-d021e71acdda'), ProtocolError),
    ])
})

test('a commit cannot acknowledge another reservation, a pending file or a different byte count', async (t) => {
    const files = await filesWith(t, committed)
    const upload = new Upload(photo.filename, photo.bytes, photo.contentType)
    const attempt = files.commit(reservation.uuid.toUpperCase(), upload)
    Object.defineProperty(upload, 'size', { value: 0 })
    await attempt
    // A persisted file may already have been consumed when the server recovers the commit.
    const recovered = await filesWith(t, {
        ...committed,
        status: 'consumed',
        file: { size: null, checksum: null },
    })
    await recovered.commit('007', photo)
    await assert.rejects(files.commit('8', photo), ProtocolError)
    const pending = await filesWith(t, reservation)
    await assert.rejects(pending.commit(reservation.uuid, photo), ProtocolError)
    const truncated = await filesWith(t, { ...committed, file: { size: photo.size - 1 } })
    await assert.rejects(truncated.commit(reservation.uuid, photo), ProtocolError)
})

test('an already canceled commit avoids copying the file into a multipart payload', async (t) => {
    const files = await filesWith(t, reservation)
    let copies = 0
    /**
     * Count each defensive allocation by the transport without measuring heap
     * usage or depending on the runtime's garbage collection schedule.
     */
    class CountedUpload extends Upload {
        /**
         * Forward the original immutable bytes and observe how many times
         * this attempt materializes the full document.
         */
        override get bytes(): Uint8Array {
            copies++
            return super.bytes
        }
    }
    const file = new CountedUpload('photo.jpg', Uint8Array.of(1), 'image/jpeg')
    await assert.rejects(
        files.commit(reservation.uuid, file, { signal: AbortSignal.abort() }),
        (error: unknown) => error instanceof TransportError && error.reason === 'aborted',
    )
    assert.equal(copies, 0)
})
