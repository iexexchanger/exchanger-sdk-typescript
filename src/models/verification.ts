import {
    shape,
    flag,
    text,
    positive,
    uuid,
    nonblank,
    nullable,
    record,
    count,
    integer,
    list,
    oneOf,
    where,
    either,
    emptyList,
    type Model,
} from '../internal/guards.js'

const status = shape(
    {
        key: oneOf('not_submitted', 'pending', 'approved', 'rejected'),
        label: text,
        is_final_approved: flag,
    },
    { id: nullable(integer), verification_id: nullable(positive), verification_uuid: text },
)
const permissions = { required: flag, current: status, create_endpoint: text }
const policy = { description: nullable(text), blocks_payment: flag, can_submit: flag }
const photos = shape({
    enabled: flag,
    max_count: where(positive, (n) => n <= 5),
    max_file_size_mb: where(positive, (n) => n <= 10),
    accepted_mime_types: list(oneOf('image/jpeg', 'image/png')),
})
export const requirements = shape(
    {
        identity: shape(permissions, { ...policy, mode: nullable(text), flow: text }),
        card: shape(permissions, {
            ...policy,
            mode: nullable(integer),
            settings: nullable(record),
            additional_photos: photos,
        }),
    },
    { route_id: nullable(positive), order: nullable(record), files: nullable(record) },
)
export const hasRequirements = shape({ requirements })
const validation = shape(
    {},
    {
        min: nullable(integer),
        max: integer,
        regex: nullable(text),
        mimes: list(text),
        max_mb: integer,
        max_files: integer,
    },
)
const field = shape({
    key: text,
    type: oneOf(
        'input',
        'description',
        'textarea',
        'email',
        'phone',
        'date',
        'select',
        'file',
        'image',
        'multi_file',
    ),
    label: text,
    placeholder: nullable(text),
    help_text: nullable(text),
    required: flag,
    sort: integer,
    options: list(shape({ label: text, value: text })),
    validation: either(validation, emptyList),
})
const form = shape({
    id: nullable(positive),
    name: text,
    description: nullable(text),
    purpose: text,
    version: integer,
    fields: list(field),
    upload: shape({
        purpose: oneOf('identity_verification'),
        endpoint: text,
        extensions: list(text),
        max_bytes: positive,
    }),
})
export const hasIdentityRequirements = shape({
    requirements: shape({
        mode: oneOf('manual', 'provider', 'unavailable'),
        current: status,
        form: nullable(form),
        handoff_url: nullable(text),
    }),
})
/**
 * Identity submission IDs are opaque public strings. Decimal database IDs
 * cannot be used to look up a manual submission or its review actions.
 */
export const identityReference = where(nonblank, (value) => !/^\d+$/u.test(value.trim()))
const identityRecord = shape({
    id: positive,
    uuid: identityReference,
    source: oneOf('manual_kyc'),
    purpose: text,
    status,
    review: shape({ reason: nullable(text), comment: nullable(text), reviewed_at: nullable(text) }),
    created_at: nullable(text),
    updated_at: nullable(text),
})
// A manual review can repeat both identifiers in its status. Keep the
// decision attached to the same submission in standalone and combined replies.
const identity = where(
    identityRecord,
    ({ id, uuid, status }) =>
        (status.verification_uuid === undefined || status.verification_uuid === uuid) &&
        (status.verification_id == null || status.verification_id === id),
)
const photo = { image: nullable(text), preview: nullable(text) }
const card = shape(
    {
        id: positive,
        card_mask: text,
        status,
        file: shape(photo),
        additional_files: list(
            shape(photo, { original_name: nullable(text), mime: nullable(text), size: nullable(count) }),
        ),
    },
    {
        uuid: nullable(text),
        order_id: nullable(positive),
        currency_id: nullable(positive),
        name: nullable(text),
        message: nullable(text),
        created_at: nullable(text),
        updated_at: nullable(text),
    },
)
export const hasIdentityVerification = shape({ verification: identity })
export const hasCardVerification = shape({ verification: card })
const permission = shape({ allowed: flag })
export const hasActions = shape({
    actions: shape({
        status,
        allowed_actions: shape({ wait_review: permission, resubmit_after_reject: permission }),
    }),
})
export const submission = shape({
    submitted: either(shape({}, { identity, card }), emptyList),
    requirements,
})
const uploadFile = shape(
    {},
    {
        path: nullable(text),
        original_name: nullable(text),
        mime: nullable(text),
        size: nullable(count),
        checksum: nullable(where(text, (value) => /^[a-f0-9]{64}$/iu.test(value))),
    },
)
const intentFields = shape(
    {
        id: positive,
        uuid,
        purpose: text,
        status: oneOf('pending', 'committed', 'consumed', 'expired'),
        allowed_extensions: list(text),
        max_bytes: count,
        file: uploadFile,
    },
    {
        resource_type: nullable(text),
        resource_id: nullable(text),
        field_key: nullable(text),
        expires_at: nullable(text),
        committed_at: nullable(text),
        consumed_at: nullable(text),
    },
)
// If the installation disables a purpose after reservation, the pending intent
// remains readable but no longer permits any file type or upload size.
const intent = where(
    intentFields,
    (value) => value.max_bytes > 0 || (value.status === 'pending' && value.allowed_extensions.length === 0),
)
export const hasUploadIntent = shape({ upload_intent: intent })
export const fieldUpload = shape({
    file: shape({
        token: nonblank,
        public_id: nonblank,
        name: text,
        extension: text,
        mime_type: text,
        size_bytes: count,
        expires_at: text,
    }),
})

/**
 * Current identity and card policies for a route or an existing order.
 * Check each policy independently because one may block payment while the other is satisfied.
 */
export type VerificationRequirements = Model<typeof requirements>

/**
 * Manual form, provider handoff or unavailable state returned by the identity endpoint.
 * The mode determines whether the application should render fields or direct users elsewhere.
 */
export type IdentityRequirements = Model<typeof hasIdentityRequirements>['requirements']

/**
 * Applicant record with its current review and lifecycle timestamps.
 * A pending submission can lack a decision and review timestamp.
 */
export type IdentityVerification = Model<typeof identity>

/**
 * Masked card and its reviewed photo metadata.
 * Some images can have null URLs until processing or approval completes.
 */
export type CardVerification = Model<typeof card>

/**
 * Allowed next steps for a specific verification record.
 * Use the action flags to decide whether the applicant can resubmit a rejected record.
 */
export type VerificationActions = Model<typeof hasActions>['actions']

/**
 * Records accepted by a combined order submission and the updated policy.
 * An empty submitted collection carries no new verification identifiers.
 */
export type VerificationSubmission = Model<typeof submission>

/**
 * One-time file reservation, including the upload limits and consumption state.
 * A pending intent with no allowed extensions and zero max_bytes cannot accept
 * an upload. Check the committed file's SHA-256 checksum against the original
 * bytes before sending its UUID with the verification form.
 */
export type UploadIntent = Model<typeof intent>

/**
 * Route-bound file token to include in the corresponding order field.
 * The file expires independently of the form and cannot replace an identity upload intent.
 */
export type FieldUpload = Model<typeof fieldUpload>['file']
