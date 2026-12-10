/** Checks the stable verification result fields before exposing typed data. */

function isObject(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Checks an integer without accepting a value rounded by JavaScript arithmetic. */
function isSafeInteger(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value)
}

/** Allows the nullable text fields published by the verification schemas. */
function isNullableString(value: unknown): value is string | null {
    return value === null || typeof value === 'string'
}

/** Checks an optional field without requiring it from older server responses. */
function isOptionalNullableString(value: unknown): boolean {
    return value === undefined || isNullableString(value)
}

/** Checks a documented text list, including each item. */
function isStringList(value: unknown): value is string[] {
    return Array.isArray(value) && value.every((item: unknown) => typeof item === 'string')
}

function isStatus(value: unknown): boolean {
    return (
        isObject(value) &&
        typeof value.key === 'string' &&
        value.key.length > 0 &&
        typeof value.label === 'string' &&
        typeof value.is_final_approved === 'boolean' &&
        (value.id === undefined || value.id === null || isSafeInteger(value.id)) &&
        (value.verification_id === undefined || isSafeInteger(value.verification_id)) &&
        (value.verification_uuid === undefined || typeof value.verification_uuid === 'string')
    )
}

/** Validates the display and input constraints of one published manual-form field. */
function isIdentityFormField(value: unknown): boolean {
    if (!isObject(value) || !Array.isArray(value.options)) {
        return false
    }

    const validation = value.validation
    const validValidation =
        Array.isArray(validation) ||
        (isObject(validation) &&
            (validation.min === undefined || validation.min === null || isSafeInteger(validation.min)) &&
            (validation.max === undefined || isSafeInteger(validation.max)) &&
            isOptionalNullableString(validation.regex) &&
            (validation.mimes === undefined || isStringList(validation.mimes)) &&
            (validation.max_mb === undefined || isSafeInteger(validation.max_mb)) &&
            (validation.max_files === undefined || isSafeInteger(validation.max_files)))

    return (
        typeof value.key === 'string' &&
        typeof value.type === 'string' &&
        [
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
        ].includes(value.type) &&
        typeof value.label === 'string' &&
        isNullableString(value.placeholder) &&
        isNullableString(value.help_text) &&
        typeof value.required === 'boolean' &&
        isSafeInteger(value.sort) &&
        value.options.every(
            (option: unknown) =>
                isObject(option) && typeof option.label === 'string' && typeof option.value === 'string',
        ) &&
        validValidation
    )
}

/** Requires the nested form and upload fields that callers use to submit identity documents. */
function isIdentityForm(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.upload)) {
        return false
    }

    return (
        (value.id === null || isSafeInteger(value.id)) &&
        typeof value.name === 'string' &&
        isNullableString(value.description) &&
        typeof value.purpose === 'string' &&
        isSafeInteger(value.version) &&
        Array.isArray(value.fields) &&
        value.fields.every(isIdentityFormField) &&
        value.upload.purpose === 'identity_verification' &&
        typeof value.upload.endpoint === 'string' &&
        isStringList(value.upload.extensions) &&
        isSafeInteger(value.upload.max_bytes)
    )
}

function isRequirements(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.identity) || !isObject(value.card)) {
        return false
    }

    const photos = value.card.additional_photos
    const validPhotos =
        photos === undefined ||
        (isObject(photos) &&
            typeof photos.enabled === 'boolean' &&
            isSafeInteger(photos.max_count) &&
            photos.max_count >= 1 &&
            photos.max_count <= 5 &&
            isSafeInteger(photos.max_file_size_mb) &&
            photos.max_file_size_mb >= 1 &&
            photos.max_file_size_mb <= 10 &&
            Array.isArray(photos.accepted_mime_types) &&
            photos.accepted_mime_types.every(
                (mime: unknown) => mime === 'image/jpeg' || mime === 'image/png',
            ))

    return (
        (value.route_id === undefined || value.route_id === null || isSafeInteger(value.route_id)) &&
        (value.order === undefined || value.order === null || isObject(value.order)) &&
        typeof value.identity.required === 'boolean' &&
        isOptionalNullableString(value.identity.mode) &&
        isOptionalNullableString(value.identity.description) &&
        typeof value.identity.create_endpoint === 'string' &&
        isStatus(value.identity.current) &&
        (value.identity.blocks_payment === undefined ||
            typeof value.identity.blocks_payment === 'boolean') &&
        (value.identity.can_submit === undefined || typeof value.identity.can_submit === 'boolean') &&
        (value.identity.flow === undefined || typeof value.identity.flow === 'string') &&
        typeof value.card.required === 'boolean' &&
        (value.card.mode === undefined || value.card.mode === null || isSafeInteger(value.card.mode)) &&
        isOptionalNullableString(value.card.description) &&
        (value.card.settings === undefined ||
            value.card.settings === null ||
            isObject(value.card.settings)) &&
        validPhotos &&
        typeof value.card.create_endpoint === 'string' &&
        isStatus(value.card.current) &&
        (value.card.blocks_payment === undefined || typeof value.card.blocks_payment === 'boolean') &&
        (value.card.can_submit === undefined || typeof value.card.can_submit === 'boolean') &&
        (value.files === undefined || value.files === null || isObject(value.files))
    )
}

/** Validates the current identity and card policy returned for a route or order. */
export function hasRequirements(value: unknown): boolean {
    return isObject(value) && isRequirements(value.requirements)
}

/** Validates the current identity mode and provider or manual-form result. */
export function hasIdentityRequirements(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.requirements)) {
        return false
    }

    const requirements = value.requirements
    return (
        (requirements.mode === 'manual' ||
            requirements.mode === 'provider' ||
            requirements.mode === 'unavailable') &&
        isStatus(requirements.current) &&
        (requirements.form === null || isIdentityForm(requirements.form)) &&
        (requirements.handoff_url === null || typeof requirements.handoff_url === 'string')
    )
}

function isIdentityVerification(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.review)) {
        return false
    }

    return (
        isSafeInteger(value.id) &&
        isNullableString(value.uuid) &&
        (value.source === undefined || value.source === 'manual_kyc') &&
        typeof value.purpose === 'string' &&
        isOptionalNullableString(value.full_name) &&
        (value.files === undefined || isStringList(value.files)) &&
        isStatus(value.status) &&
        isNullableString(value.review.reason) &&
        isNullableString(value.review.comment) &&
        isNullableString(value.review.reviewed_at) &&
        isNullableString(value.created_at) &&
        isNullableString(value.updated_at)
    )
}

/** Validates the stable identity and current decision of an owned identity check. */
export function hasIdentityVerification(value: unknown): boolean {
    return isObject(value) && isIdentityVerification(value.verification)
}

/** Requires image and preview values from the card-file schema. */
function isCardFile(value: unknown): boolean {
    return isObject(value) && isNullableString(value.image) && isNullableString(value.preview)
}

/** Checks a supplementary photo's optional server-owned metadata. */
function isAdditionalCardFile(value: unknown): boolean {
    return (
        isCardFile(value) &&
        isObject(value) &&
        isOptionalNullableString(value.original_name) &&
        isOptionalNullableString(value.mime) &&
        (value.size === undefined || value.size === null || (isSafeInteger(value.size) && value.size >= 0))
    )
}

function isCardVerification(value: unknown): boolean {
    return (
        isObject(value) &&
        isSafeInteger(value.id) &&
        typeof value.card_mask === 'string' &&
        isStatus(value.status) &&
        isCardFile(value.file) &&
        Array.isArray(value.additional_files) &&
        value.additional_files.every(isAdditionalCardFile)
    )
}

/** Validates a card check and its image metadata. */
export function hasCardVerification(value: unknown): boolean {
    return isObject(value) && isCardVerification(value.verification)
}

/** Validates the two documented decision actions and current status. */
export function hasVerificationActions(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.actions)) {
        return false
    }

    const actions = value.actions
    if (!isObject(actions.allowed_actions)) {
        return false
    }

    const allowed = actions.allowed_actions
    return (
        isStatus(actions.status) &&
        isObject(allowed.wait_review) &&
        typeof allowed.wait_review.allowed === 'boolean' &&
        isObject(allowed.resubmit_after_reject) &&
        typeof allowed.resubmit_after_reject.allowed === 'boolean'
    )
}

/** Accepts the API's empty-list or populated-object submitted-check representation. */
export function hasSubmission(value: unknown): boolean {
    if (!isObject(value) || !isRequirements(value.requirements)) {
        return false
    }

    const submitted = value.submitted
    if (Array.isArray(submitted)) {
        return submitted.length === 0
    }
    return (
        isObject(submitted) &&
        (submitted.identity === undefined || isIdentityVerification(submitted.identity)) &&
        (submitted.card === undefined || isCardVerification(submitted.card))
    )
}

function isUploadIntent(value: unknown): boolean {
    if (!isObject(value) || !isObject(value.file)) {
        return false
    }

    return (
        isSafeInteger(value.id) &&
        typeof value.uuid === 'string' &&
        value.uuid.length > 0 &&
        typeof value.purpose === 'string' &&
        value.purpose.length > 0 &&
        (value.status === 'pending' ||
            value.status === 'committed' ||
            value.status === 'consumed' ||
            value.status === 'expired') &&
        isStringList(value.allowed_extensions) &&
        isSafeInteger(value.max_bytes) &&
        isOptionalNullableString(value.file.path) &&
        isOptionalNullableString(value.file.original_name) &&
        isOptionalNullableString(value.file.mime) &&
        (value.file.size === undefined ||
            value.file.size === null ||
            (isSafeInteger(value.file.size) && value.file.size >= 0)) &&
        isOptionalNullableString(value.file.checksum)
    )
}

/** Validates the upload intent identity, lifecycle, file metadata, and byte limit. */
export function hasUploadIntent(value: unknown): boolean {
    return isObject(value) && isUploadIntent(value.upload_intent)
}
