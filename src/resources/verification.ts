import { InputError } from '../errors.js'
import {
    Resource,
    checked,
    identifier,
    reference,
    type Reference,
    type CallOptions,
    type WriteOptions,
} from '../internal/resource.js'
import {
    requestShape,
    record,
    positive,
    boundedText,
    nullable,
    text,
    list,
    oneOf,
    where,
    dictionary,
    uuid,
    either,
} from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import * as model from '../models/verification.js'
import { Upload, type Reply } from '../protocol.js'
import type { FieldValues } from './exchange.js'

/**
 * Resolve the checkout policy for an order, a route or a complete payment pair.
 * Use identityForm for the authenticated account's own verification policy.
 */
export type VerificationQuery =
    | {
          readonly order: Reference
          readonly route_id?: never
          readonly income_payment_system?: never
          readonly outcome_payment_system?: never
      }
    | {
          readonly order?: never
          readonly route_id: number
          readonly income_payment_system?: never
          readonly outcome_payment_system?: never
      }
    | {
          readonly order?: never
          readonly route_id?: never
          readonly income_payment_system: number
          readonly outcome_payment_system: number
      }

/**
 * Upload UUIDs grouped by the exact document keys from the published form.
 * Each of the thirty possible groups holds at most ten unique documents.
 */
type IdentityDocuments = Readonly<Record<string, readonly string[]>>

/**
 * Supply at least one answer or document field. A document-only form can omit
 * the answer map. Upload UUIDs must be unique across the entire submission.
 */
export type IdentityInput =
    | { readonly fields: FieldValues; readonly file_intents_by_field?: IdentityDocuments }
    | { readonly fields?: FieldValues; readonly file_intents_by_field: IdentityDocuments }

/**
 * A card photo and optional supporting images. Use committed intent IDs only.
 * Use the order reference when submitting for a checkout. Include at most
 * five additional photos, all distinct from each other and the primary photo.
 * The returned card policy can impose a smaller limit.
 */
export interface CardEvidence {
    readonly card_number: string
    readonly file_intent: string
    readonly additional_file_intents?: readonly string[]
    readonly name?: string | null
    readonly currency_id?: number | null
    readonly order?: Reference | null
}

/**
 * Standalone verification needs the order that determines the source currency
 * or a currency ID for account-level checks. An order takes precedence when
 * both are present. Checkout submissions already carry the order in the URL.
 */
export type CardInput = CardEvidence & ({ readonly order: Reference } | { readonly currency_id: number })

/**
 * Submit one or both verification records for an existing order.
 * The server can return a separate review status for each supplied record.
 */
export type VerificationInput =
    { identity: IdentityInput; card?: CardEvidence } | { identity?: IdentityInput; card: CardEvidence }

/**
 * Request an upload reservation, optionally constrained to a field and file limits.
 * An order binding requires its nonblank resource_id. Supply at least 1,024
 * bytes when requesting a limit. Null restrictions use the server defaults.
 * Only the returned limits govern the commit.
 */
export interface IntentInput {
    readonly purpose: 'identity_verification' | 'card_verification'
    readonly resource_type?: string | null
    readonly resource_id?: string | null
    readonly field_key?: string | null
    readonly allowed_extensions?: readonly string[] | null
    readonly max_bytes?: number | null
}

/**
 * Group of a file field as published in a route's dynamic form.
 * The same field ID can occur in distinct groups. Forward the server's group unchanged.
 */
export type FieldGroup = 'in' | 'out' | 'direction' | 'user'

/**
 * Each upload can supply only one document in a submission. Compare UUIDs
 * without case distinctions while preserving the submitted spelling on HTTP.
 */
function distinctUploads(values: readonly string[]): boolean {
    return new Set(values.map((value) => value.toLowerCase())).size === values.length
}

const documents = where(list(uuid), (items) => items.length <= 10)
const documentGroups = where(dictionary(documents), (fields) => {
    const groups = Object.values(fields)
    return groups.length <= 30 && distinctUploads(groups.flat())
})
const identityGuard = where(
    requestShape({}, { fields: record, file_intents_by_field: documentGroups }),
    (value) => {
        const answers = Object.keys(value.fields ?? {}).length
        return answers <= 80 && (answers > 0 || Object.keys(value.file_intents_by_field ?? {}).length > 0)
    },
)
const orderReference = either(boundedText(128), positive)
const intentGuard = where(
    requestShape(
        { purpose: oneOf('identity_verification', 'card_verification') },
        {
            resource_type: nullable(boundedText(64)),
            resource_id: nullable(boundedText(128)),
            field_key: nullable(boundedText(128)),
            allowed_extensions: nullable(list(boundedText(16))),
            max_bytes: nullable(where(positive, (value) => value >= 1024)),
        },
    ),
    ({ resource_type, resource_id }) => resource_type?.trim() !== 'order' || resource_id != null,
)
const cardGuard = where(
    requestShape(
        { card_number: boundedText(255), file_intent: uuid },
        {
            order: nullable(orderReference),
            name: nullable(boundedText(255, text)),
            currency_id: nullable(positive),
            additional_file_intents: where(list(uuid), (items) => items.length <= 5),
        },
    ),
    ({ file_intent, additional_file_intents = [] }) =>
        distinctUploads([file_intent, ...additional_file_intents]),
)

/**
 * Normalize numeric order references only after screening the entire card input.
 * The original caller object remains unchanged for reuse or durable storage.
 */
function cardBody(input: CardEvidence): CardEvidence {
    checked(input, cardGuard, 'Invalid card submission.')
    return {
        ...input,
        ...(typeof input.order === 'number' ? { order: reference(input.order) } : {}),
    }
}

/**
 * `client.verification` discovers identity and card checks and submits the evidence requested
 * by the installation. Check which actions are allowed before resubmitting a rejected
 * verification.
 *
 * Use the published form keys to associate each answer with its committed upload intents.
 * Avoid including personal data from the request or response in diagnostics.
 */
export class Verification extends Resource {
    /**
     * Reads the identity and card checks currently applicable to a specific order.
     *
     * Inspect the current verification states, submission permissions and payment restrictions
     * separately. A required check may already be under review. Refresh this view before
     * requesting additional evidence from the customer.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The current order policy under `data.requirements`.
     * @throws ApiError - The token needs permission to inspect checks for the specified order.
     * @see `client.verification.submit`
     */
    forOrder(
        order: Reference,
        options?: CallOptions,
    ): Promise<Reply<{ requirements: model.VerificationRequirements }>> {
        return this.call(operations.verificationForOrder, model.hasRequirements, options, {
            path: { order },
        })
    }

    /**
     * Sends the selected identity check, card check or both in the context of one order.
     *
     * Reference committed uploads in the appropriate fields. The result identifies submitted
     * records and the remaining requirements. Submission may leave a check pending. If the
     * response is lost, inspect the order requirements before reusing one-time uploads.
     *
     * @param order - Database ID, public order number or tracking reference.
     * @param input - Identity answers, card evidence or both, limited to the checks being submitted.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The submitted checks and the refreshed requirements for the order.
     * @throws ApiError - Missing evidence or a consumed intent can prevent creation of a requested check.
     * @see `client.verification.forOrder`
     */
    async submit(
        order: Reference,
        input: VerificationInput,
        options?: WriteOptions,
    ): Promise<Reply<model.VerificationSubmission>> {
        checked(
            input,
            where(
                requestShape({}, { identity: identityGuard, card: cardGuard }),
                (value) => !!value.identity || !!value.card,
            ),
            'Supply identity or card evidence.',
        )
        const body = { ...input, ...(input.card === undefined ? {} : { card: cardBody(input.card) }) }
        return this.write(operations.verificationSubmit, model.submission, options, {
            path: { order },
            body,
        })
    }

    /**
     * Looks up verification policy by order, route or payment system selection.
     *
     * Provide the context available at this stage of checkout. Order lookups also require
     * verification-read permission. The returned identity and card policies describe what may
     * block payment without creating a verification record.
     *
     * @param query - An order, a route ID or both payment system identifiers.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The selected route or order policy under `data.requirements`.
     * @throws InputError - Select exactly one order, route or complete payment system pair.
     * @throws ApiError - Looking up a particular order requires verification-read access.
     * @see `client.verification.forOrder`
     */
    async requirements(
        query: VerificationQuery,
        options?: CallOptions,
    ): Promise<Reply<{ requirements: model.VerificationRequirements }>> {
        checked(
            query,
            either(
                requestShape({ order: orderReference }),
                either(
                    requestShape({ route_id: positive }),
                    requestShape({ income_payment_system: positive, outcome_payment_system: positive }),
                ),
            ),
            'Select one order, one route or a complete payment system pair.',
        )
        const order = query.order === undefined ? undefined : reference(query.order)
        if (order?.trim() === '0') {
            throw new InputError('Provide a nonzero order reference of at most 128 characters.')
        }
        const parameters = { ...query, ...(order === undefined ? {} : { order }) }
        return this.call(operations.verificationRequirements, model.hasRequirements, options, {
            query: parameters,
        })
    }

    /**
     * Loads the current identity status and the installation's identity collection mode.
     *
     * In manual mode, build the form from the published keys, constraints and upload limits.
     * In provider mode, use the authenticated handoff URL privately. An unavailable mode
     * cannot accept a manual submission.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The active mode, status and form or provider handoff in `data.requirements`.
     * @throws ApiError - Identity form discovery requires the current account's verification-read
     *     permission.
     * @see `client.verification.submitIdentity`
     */
    identityForm(options?: CallOptions): Promise<Reply<{ requirements: model.IdentityRequirements }>> {
        return this.call(operations.verificationIdentityForm, model.hasIdentityRequirements, options)
    }

    /**
     * Creates a manual identity verification from field answers and committed upload
     * references.
     *
     * Group document IDs by the exact published field keys. Save the returned verification
     * reference for status checks. A new record can await review, so check its actions before
     * submitting replacement evidence.
     *
     * @param input - Answers and lists of committed intent UUIDs grouped by form field.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The new identity check in `data.verification`, including its initial status.
     * @throws ApiError - The installation can reject fields or files that no longer match its published
     *     form.
     * @see `client.verification.identityActions`
     */
    async submitIdentity(
        input: IdentityInput,
        options?: WriteOptions,
    ): Promise<Reply<{ verification: model.IdentityVerification }>> {
        const body = checked(input, identityGuard, 'Invalid identity form submission.')
        return this.write(operations.verificationSubmitIdentity, model.hasIdentityVerification, options, {
            body,
        })
    }

    /**
     * Retrieves the status and review details of an identity verification owned by the client.
     *
     * Keep the exact public identifier from the submission response. Review comments can
     * contain personal information. Use the action endpoint to determine whether a rejection
     * permits another submission.
     *
     * @param verification - Opaque identity verification reference returned at submission.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The selected identity record and review details in `data.verification`.
     * @throws ApiError - The supplied reference must belong to an accessible identity submission.
     * @see `client.verification.identityActions`
     */
    async identity(
        verification: string,
        options?: CallOptions,
    ): Promise<Reply<{ verification: model.IdentityVerification }>> {
        if (!model.identityReference(verification)) {
            throw new InputError('Provide the public identity verification reference.')
        }
        const result = where(
            model.hasIdentityVerification,
            (data) => data.verification.uuid === verification,
        )
        return this.call(operations.verificationIdentity, result, options, {
            path: { verification },
        })
    }

    /**
     * Checks whether an identity verification should await review or may be resubmitted.
     *
     * The result pairs the current status with the allowed actions. Use it to decide whether
     * to collect replacement documents. Reading the actions does not restart the review or
     * consume file references.
     *
     * @param verification - Reference of the identity check whose next action is being evaluated.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns Permitted next steps for this identity check under `data.actions`.
     * @throws ApiError - Action discovery can fail if the identity record is no longer accessible.
     * @see `client.verification.identity`
     */
    async identityActions(
        verification: string,
        options?: CallOptions,
    ): Promise<Reply<{ actions: model.VerificationActions }>> {
        if (!model.identityReference(verification)) {
            throw new InputError('Provide the public identity verification reference.')
        }
        const result = where(
            model.hasActions,
            (data) => data.actions.status.verification_uuid === verification,
        )
        return this.call(operations.verificationIdentityActions, result, options, {
            path: { verification },
        })
    }

    /**
     * Creates a card or account verification using the primary committed photo and any allowed
     * additional photos.
     *
     * Supply an order reference or a currency ID with the number. The result includes a
     * masked value and review state. If submission times out, check the order's current
     * requirements before uploading the same evidence again.
     *
     * @param input - Card details, primary intent UUID and any secondary photo references allowed by the
     *     installation.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The card check in `data.verification` with its masked number and current status.
     * @throws InputError - A standalone check requires an order reference or a currency ID.
     * @throws ApiError - The server can reject an invalid photo reference or unsupported additional
     *     evidence.
     * @see `client.verification.cardActions`
     */
    async submitCard(
        input: CardInput,
        options?: WriteOptions,
    ): Promise<Reply<{ verification: model.CardVerification }>> {
        const body = cardBody(input)
        if (body.order == null && body.currency_id == null) {
            throw new InputError('Provide an order reference or currency ID for a standalone card check.')
        }
        return this.write(operations.verificationSubmitCard, model.hasCardVerification, options, { body })
    }

    /**
     * Reads the authenticated client's card verification by the reference returned when it was
     * created.
     *
     * Inspect the masked account value, current status and any reviewer message. Protect the
     * returned photo and preview references. The lookup does not start another review.
     *
     * @param verification - Identifier of the card or account check to retrieve.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The current card review and any supporting file references in `data.verification`.
     * @throws ApiError - The check must belong to the authenticated client.
     * @see `client.verification.cardActions`
     */
    card(
        verification: Reference,
        options?: CallOptions,
    ): Promise<Reply<{ verification: model.CardVerification }>> {
        return this.call(operations.verificationCard, model.hasCardVerification, options, {
            path: { verification },
        })
    }

    /**
     * Reports the review and resubmission actions available for a card verification.
     *
     * Use these permissions when offering replacement photos after a rejection. A record
     * waiting for review may disallow another submission. Recheck the actions if the state
     * changes before the customer responds.
     *
     * @param verification - Card verification reference associated with the current evidence.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The allowed card review transitions in `data.actions`.
     * @throws ApiError - The client must be allowed to inspect the referenced card check.
     * @see `client.verification.card`
     */
    cardActions(
        verification: Reference,
        options?: CallOptions,
    ): Promise<Reply<{ actions: model.VerificationActions }>> {
        return this.call(operations.verificationCardActions, model.hasActions, options, {
            path: { verification },
        })
    }
}

/**
 * `client.files` handles temporary verification uploads and exchange form files. Verification
 * submissions use committed intent UUIDs. Exchange field answers carry expiring tokens scoped
 * to one field.
 *
 * Check the published extension, expiry and size limits before sending an Upload. Keep its
 * original bytes intact until the server confirms which reference to use.
 */
export class Files extends Resource {
    /**
     * Allocates a one-time upload intent for an identity document or card photo.
     *
     * Supply the purpose and any resource or field binding required by the form. Read the
     * returned UUID, allowed extensions, size limit and expiry before uploading. Reserving an
     * intent transfers no file data.
     *
     * @param input - Verification purpose, optional resource binding and requested file restrictions.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The reserved slot in `data.upload_intent`. Use its UUID in `commit`.
     * @throws InputError - An upload for an order requires a nonblank resource ID.
     * @throws ApiError - The server may reject a purpose or restriction that does not match the target
     *     field.
     * @see `client.files.commit`
     */
    async begin(
        input: IntentInput,
        options?: WriteOptions,
    ): Promise<Reply<{ upload_intent: model.UploadIntent }>> {
        const body = checked(input, intentGuard, 'Invalid upload intent.')
        const purpose = body.purpose
        const result = where(
            model.hasUploadIntent,
            ({ upload_intent }) => upload_intent.purpose === purpose && upload_intent.status === 'pending',
        )
        return this.write(operations.filesBegin, result, options, { body })
    }

    /**
     * Inspects a temporary upload by the UUID returned when reserving it.
     *
     * Check the reported status, file metadata and commit or consumption timestamps before
     * retrying a transfer. If the intent has expired or been consumed, request an appropriate
     * new slot for new evidence.
     *
     * @param intent - UUID returned when the upload was reserved.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The slot lifecycle and available file metadata in `data.upload_intent`.
     * @throws ApiError - Only an accessible upload intent can be inspected.
     * @see `client.files.begin`
     */
    async status(
        intent: string,
        options?: CallOptions,
    ): Promise<Reply<{ upload_intent: model.UploadIntent }>> {
        if (!uuid(intent)) {
            throw new InputError('Provide the upload intent UUID.')
        }
        const result = where(
            model.hasUploadIntent,
            ({ upload_intent }) => intent.toLowerCase() === upload_intent.uuid.toLowerCase(),
        )
        return this.call(operations.filesStatus, result, options, { path: { intent } })
    }

    /**
     * Sends one file to a reserved upload intent and returns the updated intent.
     *
     * Use the UUID from allocation and respect the published file type, byte limit and expiry.
     * The committed UUID can then be supplied with the appropriate verification. Inspect the
     * intent after a timeout before attempting another upload. A recovered commit
     * may already be consumed, in which case the document cannot be reused.
     *
     * @param intent - UUID of the unconsumed upload slot.
     * @param file - Original document or photo bytes with the intended filename and media type.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The uploaded intent in `data.upload_intent`, retaining the UUID needed for submission.
     * @throws ApiError - An expired slot or a file outside its allowed limits can prevent commitment.
     * @throws TransportError - Check the intent state before repeating a transfer.
     * @see `client.files.status`
     */
    async commit(
        intent: string,
        file: Upload,
        options?: WriteOptions,
    ): Promise<Reply<{ upload_intent: model.UploadIntent }>> {
        if (!uuid(intent)) {
            throw new InputError('Provide the upload intent UUID.')
        }
        // Retain only the original byte count for this attempt's response check.
        const size = file instanceof Upload ? file.size : undefined
        const result = where(model.hasUploadIntent, ({ upload_intent }) => {
            const { status, file: metadata } = upload_intent
            return (
                intent.toLowerCase() === upload_intent.uuid.toLowerCase() &&
                (status === 'committed' || status === 'consumed') &&
                (metadata.size == null || metadata.size === size)
            )
        })
        return this.write(operations.filesCommit, result, options, {
            path: { intent },
            file,
        })
    }

    /**
     * Uploads a file for one route, field group and numeric field ID.
     *
     * Use the upload coordinates published for the field. The response contains a one-time
     * token tied to this integration and field. Supply it in the matching answers before
     * expiry. For a user field, place tokens in a list under the published user field key.
     *
     * @param route - Direction ID from the field's upload instructions.
     * @param group - Upload group from the contract, one of in, out, direction or user.
     * @param field - Numeric upload field ID, distinct from the key used to submit answers.
     * @param file - File whose extension and size meet this field's restrictions.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The scoped token in `data.file.token` and the file's expiry and metadata.
     * @throws ApiError - The installation can reject an obsolete field ID, mismatched group or unsupported
     *     file.
     * @see `client.catalog.capabilities`
     */
    async attachField(
        route: number,
        group: FieldGroup,
        field: number,
        file: Upload,
        options?: WriteOptions,
    ): Promise<Reply<{ file: model.FieldUpload }>> {
        if (!oneOf('in', 'out', 'direction', 'user')(group)) {
            throw new InputError('Invalid route field group.')
        }
        return this.write(operations.filesAttachField, model.fieldUpload, options, {
            path: { route: identifier(route), group, field: identifier(field) },
            file,
        })
    }
}
