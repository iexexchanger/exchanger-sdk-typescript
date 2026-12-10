import type { RequestExecutor } from '../../internal/transport.js'
import { pathSegment } from '../../internal/encoding.js'
import { RequestError } from '../../errors.js'
import type { Upload } from '../../upload.js'
import { snapshotServiceObject } from '../input.js'
import type {
    PublicApiResponse,
    RequestControlOptions,
    RequestWriteOptions,
} from '../contracts/protocol.js'
import type {
    CardVerification,
    CardVerificationCreateInput,
    IdentityVerification,
    IdentityVerificationCreateInput,
    IdentityVerificationRequirements,
    OrderVerificationSubmission,
    OrderVerificationSubmitInput,
    UploadIntent,
    UploadIntentCreateInput,
    VerificationActions,
    VerificationQuery,
    VerificationRequirements,
} from './models.js'
import {
    hasCardVerification,
    hasIdentityRequirements,
    hasIdentityVerification,
    hasRequirements,
    hasSubmission,
    hasUploadIntent,
    hasVerificationActions,
} from './guards.js'

/** Validates and stringifies order references without invoking caller coercion hooks. */
function orderReferenceForWire(value: string | number): string {
    if (typeof value !== 'string' && typeof value !== 'number') {
        throw new RequestError('An order reference must be a string or safe integer.')
    }
    if (typeof value === 'number' && !Number.isSafeInteger(value)) {
        throw new RequestError(
            'A numeric order reference must be a safe integer; use a string for larger IDs.',
        )
    }
    return String(value)
}

/** Converts numeric order references to the string representation required on the wire. */
function cardInputForWire(input: CardVerificationCreateInput): CardVerificationCreateInput {
    const data = snapshotServiceObject(input)
    return {
        ...data,
        ...(typeof data.order === 'number' ? { order: orderReferenceForWire(data.order) } : {}),
        ...(typeof data.order_id === 'number' ? { order_id: orderReferenceForWire(data.order_id) } : {}),
    }
}

/** Identity, card, and order-verification operations for the current integration. */
export class VerificationService {
    readonly #executor: RequestExecutor

    /** Binds verification operations to the client's shared signed HTTP executor. */
    constructor(executor: RequestExecutor) {
        this.#executor = executor
    }

    /** Reads requirements for an order, a route, or a pair of payment systems. */
    requirements(
        query: VerificationQuery = {},
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ requirements: VerificationRequirements }>> {
        const data = snapshotServiceObject(query)
        const wireQuery = {
            ...data,
            order: data.order === undefined ? undefined : orderReferenceForWire(data.order),
        }

        return this.#executor.request(
            'GET',
            '/private/verifications/requirements',
            true,
            { ...snapshotServiceObject(options), query: wireQuery },
            hasRequirements,
        )
    }

    /** Reads the current identity status, form, or provider handoff. */
    identityRequirements(
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ requirements: IdentityVerificationRequirements }>> {
        return this.#executor.request(
            'GET',
            '/private/verifications/identity',
            true,
            options,
            hasIdentityRequirements,
        )
    }

    /** Submits a manual identity form and its committed document intent references. */
    createIdentity(
        input: IdentityVerificationCreateInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<{ verification: IdentityVerification }>> {
        return this.#executor.request(
            'POST',
            '/private/verifications/identity',
            true,
            { ...snapshotServiceObject(options), body: input },
            hasIdentityVerification,
        )
    }

    /** Reads an owned identity verification by UUID or legacy numeric identifier. */
    identity(
        verification: string | number,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ verification: IdentityVerification }>> {
        return this.#executor.request(
            'GET',
            `/private/verifications/identity/${pathSegment(verification)}`,
            true,
            options,
            hasIdentityVerification,
        )
    }

    /** Reports whether identity review is pending or a rejected check may be resubmitted. */
    identityActions(
        verification: string | number,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ actions: VerificationActions }>> {
        return this.#executor.request(
            'GET',
            `/private/verifications/identity/${pathSegment(verification)}/actions`,
            true,
            options,
            hasVerificationActions,
        )
    }

    /** Creates a card check from a masked card source and committed image intents. */
    createCard(
        input: CardVerificationCreateInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<{ verification: CardVerification }>> {
        return this.#executor.request(
            'POST',
            '/private/verifications/cards',
            true,
            { ...snapshotServiceObject(options), body: cardInputForWire(input) },
            hasCardVerification,
        )
    }

    /** Reads an owned card verification by UUID or legacy numeric identifier. */
    card(
        verification: string | number,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ verification: CardVerification }>> {
        return this.#executor.request(
            'GET',
            `/private/verifications/cards/${pathSegment(verification)}`,
            true,
            options,
            hasCardVerification,
        )
    }

    /** Reports whether card review is pending or a rejected check may be resubmitted. */
    cardActions(
        verification: string | number,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ actions: VerificationActions }>> {
        return this.#executor.request(
            'GET',
            `/private/verifications/cards/${pathSegment(verification)}/actions`,
            true,
            options,
            hasVerificationActions,
        )
    }

    /** Reads identity and card requirements for one owned exchange order. */
    forOrder(
        order: string | number,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ requirements: VerificationRequirements }>> {
        return this.#executor.request(
            'GET',
            `/private/exchange/orders/${pathSegment(order)}/verifications`,
            true,
            options,
            hasRequirements,
        )
    }

    /** Submits identity or card checks against an order's current verification policy. */
    submitForOrder(
        order: string | number,
        input: OrderVerificationSubmitInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<OrderVerificationSubmission>> {
        const data = snapshotServiceObject(input)
        const body = {
            ...data,
            card: data.card === undefined ? undefined : cardInputForWire(data.card),
        }

        return this.#executor.request(
            'POST',
            `/private/exchange/orders/${pathSegment(order)}/verifications/submit`,
            true,
            { ...snapshotServiceObject(options), body },
            hasSubmission,
        )
    }

    /** Creates an upload intent and receives the server's accepted file constraints. */
    createUploadIntent(
        input: UploadIntentCreateInput,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<{ upload_intent: UploadIntent }>> {
        return this.#executor.request(
            'POST',
            '/private/files/upload-intents',
            true,
            { ...snapshotServiceObject(options), body: input },
            hasUploadIntent,
        )
    }

    /** Reads the current lifecycle state of an owned upload intent. */
    uploadIntent(
        intent: string,
        options: RequestControlOptions = {},
    ): Promise<PublicApiResponse<{ upload_intent: UploadIntent }>> {
        return this.#executor.request(
            'GET',
            `/private/files/upload-intents/${pathSegment(intent)}`,
            true,
            options,
            hasUploadIntent,
        )
    }

    /** Sends document bytes to an intent; the returned intent can then be used in a form. */
    commitUploadIntent(
        intent: string,
        file: Upload,
        options: RequestWriteOptions = {},
    ): Promise<PublicApiResponse<{ upload_intent: UploadIntent }>> {
        return this.#executor.upload(
            `/private/files/upload-intents/${pathSegment(intent)}/commit`,
            file,
            options,
            hasUploadIntent,
        )
    }
}
