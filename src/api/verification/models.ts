/** Requests and results for identity checks, card checks, and document upload intents. */

/** Selects the order, route, or payment-system pair for a requirements lookup. */
export type VerificationQuery = {
    readonly order?: string | number
    readonly route_id?: number
    readonly income_payment_system?: number
    readonly outcome_payment_system?: number
}

/** Starts a short-lived upload intent scoped to an identity or card verification. */
export type UploadIntentCreateInput = {
    readonly purpose: 'identity_verification' | 'card_verification'
    readonly resource_type?: string
    readonly resource_id?: string
    readonly field_key?: string
    readonly allowed_extensions?: readonly string[]
    readonly max_bytes?: number
}

/** File metadata; fields are null until an intent has received a document. */
export type UploadedFile = Readonly<Record<string, unknown>> & {
    readonly path?: string | null
    readonly original_name?: string | null
    readonly mime?: string | null
    readonly size?: number | null
    readonly checksum?: string | null
}

/** Lifecycle and limits of one verification document upload. */
export type UploadIntent = {
    readonly id: number
    readonly uuid: string
    readonly purpose: string
    readonly resource_type?: string | null
    readonly resource_id?: string | null
    readonly field_key?: string | null
    readonly status: 'pending' | 'committed' | 'consumed' | 'expired'
    readonly allowed_extensions: readonly string[]
    readonly max_bytes: number
    readonly file: UploadedFile
    readonly expires_at?: string | null
    readonly committed_at?: string | null
    readonly consumed_at?: string | null
}

/** Current verification decision and a reference usable in later requests. */
export type VerificationStatus = {
    readonly id?: number | null
    readonly key: 'not_submitted' | 'pending' | 'approved' | 'rejected' | (string & {})
    readonly label: string
    readonly is_final_approved: boolean
    readonly verification_id?: number
    readonly verification_uuid?: string
}

/** Optional supplementary card photos and the installation's file limits. */
export type CardVerificationAdditionalPhotos = {
    readonly enabled: boolean
    readonly max_count: number
    readonly max_file_size_mb: number
    readonly accepted_mime_types: readonly string[]
}

/** The identity check required by a route or an owned order. */
export type IdentityRequirement = {
    readonly required: boolean
    readonly mode?: string | null
    readonly description?: string | null
    readonly current: VerificationStatus
    readonly create_endpoint: string
    readonly blocks_payment?: boolean
    readonly can_submit?: boolean
    readonly flow?: string
}

/** The card check required by a route or an owned order. */
export type CardRequirement = {
    readonly required: boolean
    readonly mode?: number | null
    readonly description?: string | null
    readonly settings?: Readonly<Record<string, unknown>> | null
    readonly additional_photos?: CardVerificationAdditionalPhotos
    readonly current: VerificationStatus
    readonly create_endpoint: string
    readonly blocks_payment?: boolean
    readonly can_submit?: boolean
}

/** Combined identity, card, and extra-file requirements for a route or order. */
export type VerificationRequirements = {
    readonly route_id?: number | null
    readonly order?: Readonly<Record<string, unknown>> | null
    readonly identity: IdentityRequirement
    readonly card: CardRequirement
    readonly files?: Readonly<Record<string, unknown>> | null
}

/** A published identity form field and its input or upload constraints. */
export type IdentityVerificationField = {
    readonly key: string
    readonly type:
        | 'input'
        | 'description'
        | 'textarea'
        | 'email'
        | 'phone'
        | 'date'
        | 'select'
        | 'file'
        | 'image'
        | 'multi_file'
    readonly label: string
    readonly placeholder: string | null
    readonly help_text: string | null
    readonly required: boolean
    readonly sort: number
    readonly options: ReadonlyArray<Readonly<{ label: string; value: string }>>
    readonly validation:
        | Readonly<{
              min?: number | null
              max?: number
              regex?: string | null
              mimes?: readonly string[]
              max_mb?: number
              max_files?: number
          }>
        | readonly unknown[]
}

/** Published identity form or provider handoff for the integration's client. */
export type IdentityVerificationRequirements = {
    readonly mode: 'manual' | 'provider' | 'unavailable'
    readonly current: VerificationStatus
    readonly form: Readonly<{
        id: number | null
        name: string
        description: string | null
        purpose: string
        version: number
        fields: readonly IdentityVerificationField[]
        upload: Readonly<{
            purpose: 'identity_verification'
            endpoint: string
            extensions: readonly string[]
            max_bytes: number
        }>
    }> | null
    readonly handoff_url: string | null
}

/** Manual identity fields and references to committed document intents. */
export type IdentityVerificationCreateInput = {
    readonly fields?: Readonly<Record<string, string | number | boolean | readonly unknown[] | null>>
    readonly file_intents_by_field?: Readonly<Record<string, readonly string[]>>
    readonly full_name?: string | null
    readonly file_intents?: readonly string[]
}

/** An owned identity verification and its review state. */
export type IdentityVerification = Readonly<Record<string, unknown>> & {
    readonly id: number
    readonly uuid: string | null
    readonly source?: 'manual_kyc'
    readonly purpose: string
    readonly full_name?: string | null
    readonly files?: readonly string[]
    readonly status: VerificationStatus
    readonly review: Readonly<{
        reason: string | null
        comment: string | null
        reviewed_at: string | null
    }>
    readonly created_at: string | null
    readonly updated_at: string | null
}

/** Card data and committed primary or supplementary image intents. */
export type CardVerificationCreateInput = {
    readonly order?: string | number
    readonly order_id?: string | number
    readonly currency_id?: number
    readonly card_number: string
    readonly name?: string
    readonly file_intent: string
    readonly additional_file_intents?: readonly string[]
}

/** Public URLs for a card image and its preview. */
export type CardVerificationFile = {
    readonly image: string | null
    readonly preview: string | null
}

/** An additional card photo with optional server-owned file metadata. */
export type CardVerificationAdditionalFile = CardVerificationFile & {
    readonly original_name?: string | null
    readonly mime?: string | null
    readonly size?: number | null
}

/** An owned card verification and its masked card details. */
export type CardVerification = {
    readonly id: number
    readonly uuid?: string | null
    readonly order_id?: number | null
    readonly currency_id?: number | null
    readonly name?: string | null
    readonly card_mask: string
    readonly status: VerificationStatus
    readonly file: CardVerificationFile
    readonly additional_files: readonly CardVerificationAdditionalFile[]
    readonly message?: string | null
    readonly created_at?: string | null
    readonly updated_at?: string | null
}

/** Actions available while a verification is pending or after rejection. */
export type VerificationActions = {
    readonly status: VerificationStatus
    readonly allowed_actions: Readonly<{
        wait_review: Readonly<{ allowed: boolean }>
        resubmit_after_reject: Readonly<{ allowed: boolean }>
    }>
}

/** Identity and card steps to submit for one owned order. */
export type OrderVerificationSubmitInput = {
    readonly identity?: IdentityVerificationCreateInput
    readonly card?: CardVerificationCreateInput
}

/** Submitted checks are an object when populated, or an empty list otherwise. */
export type OrderVerificationSubmission = {
    readonly submitted: Readonly<{ identity?: IdentityVerification; card?: CardVerification }> | []
    readonly requirements: VerificationRequirements
}
