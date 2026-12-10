import { Blob } from 'node:buffer'
import { RequestError } from './errors.js'

/** One immutable upload file. The SDK signs the file bytes independently of multipart framing. */
export class Upload {
    #blob: Blob
    #filename: string
    #contentType: string

    /** Validates file metadata and copies the bytes before they can be signed or sent. */
    constructor(filename: string, bytes: Uint8Array, contentType = 'application/octet-stream') {
        if (
            typeof filename !== 'string' ||
            filename.length < 1 ||
            filename.length > 255 ||
            Buffer.byteLength(filename) > 255 ||
            !filename.isWellFormed() ||
            /[\u0000-\u001f\u007f"\\/]/u.test(filename)
        ) {
            throw new RequestError('The upload filename is invalid.')
        }
        if (
            typeof contentType !== 'string' ||
            contentType.length > 127 ||
            !/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/iu.test(contentType)
        ) {
            throw new RequestError('The upload content type is invalid.')
        }
        if (
            !(bytes instanceof Uint8Array) ||
            bytes.byteLength === 0 ||
            bytes.byteLength > 256 * 1024 * 1024
        ) {
            throw new RequestError('The upload file size is outside the supported range.')
        }

        // Blob keeps an immutable snapshot, so caller mutations cannot change bytes after signing.
        this.#blob = new Blob([Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)], {
            type: contentType,
        })
        this.#filename = filename
        this.#contentType = contentType
    }

    /** File length in bytes, excluding multipart boundaries and headers. */
    get size(): number {
        return this.#blob.size
    }

    /** The filename sent in the single multipart file part. */
    get filename(): string {
        return this.#filename
    }

    /** The media type sent in the multipart file part. */
    get contentType(): string {
        return this.#contentType
    }

    /** Streams an independent view of the immutable file. */
    stream(): ReadableStream<Uint8Array> {
        return this.#blob.stream()
    }

    /** Returns a mutable copy for explicit use outside the SDK. */
    async arrayBuffer(): Promise<ArrayBuffer> {
        return this.#blob.arrayBuffer()
    }
}
