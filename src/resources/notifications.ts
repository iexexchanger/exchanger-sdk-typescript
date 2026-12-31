import { InputError } from '../errors.js'
import { verifyWebhook } from '../webhook-verifier.js'
import { Resource, checked, type CallOptions, type WriteOptions } from '../internal/resource.js'
import {
    requestShape,
    nonblank,
    boundedText,
    list,
    oneOf,
    record,
    where,
    nullable,
    uuid,
} from '../internal/guards.js'
import { operations } from '../internal/operations.js'
import {
    pageQuery,
    pages,
    dateFilters,
    type DateFilter,
    type ListQuery,
    type PageOptions,
} from '../internal/pages.js'
import * as model from '../models/notifications.js'
import type { Reply } from '../protocol.js'

/**
 * Destination for signed notifications. The receiving server needs the returned secret
 * to verify the exact bytes of each delivery independently of API authentication.
 */
interface Destination {
    readonly name: string
    readonly url: string
    readonly events: readonly string[]
    readonly payload_version?: 'v2'
}

/**
 * The service activates new subscriptions on creation. Supply the receiver
 * and event selection now, then use an update to pause or disable delivery.
 */
export interface SubscriptionInput extends Destination {
    readonly status?: never
}

/**
 * All settings that can be replaced after registration. The status controls
 * delivery without losing the selected events or changing the receiver.
 */
interface EditableSettings extends Destination {
    readonly status: 'active' | 'paused' | 'disabled'
}

/**
 * Each update supplies at least one change. Include only the settings to
 * replace so unrelated settings retain their current values on the server.
 */
export type SubscriptionUpdate = {
    [Key in keyof EditableSettings]-?: Required<Pick<EditableSettings, Key>> & Partial<EditableSettings>
}[keyof EditableSettings]

/**
 * Supply one endpoint UUID to restrict delivery. Omission or explicit null
 * selects all matching subscriptions. Keep custom test payloads synthetic.
 */
export interface TestInput {
    readonly endpoint_id?: string | null
    readonly event_type?: string
    readonly payload?: Readonly<Record<string, unknown>>
}

/**
 * Filters for recorded events. A resource can be identified by both type and ID.
 * Use correlation_id to follow events associated with a particular exchange request.
 */
export interface EventFilter extends DateFilter {
    readonly status?: string
    readonly event_type?: string
    readonly resource_type?: string
    readonly resource_id?: string
    readonly correlation_id?: string
}

/**
 * Filter deliveries by endpoint UUID, event UUID or request correlation ID.
 * A failed delivery can have multiple attempts, each reported under the same identifier.
 */
export interface DeliveryFilter extends DateFilter {
    readonly status?: 'queued' | 'sending' | 'succeeded' | 'failed'
    readonly endpoint_id?: string
    readonly event_id?: string
    readonly event_type?: string
    readonly correlation_id?: string
}

const destination = {
    name: boundedText(80),
    url: where(boundedText(500), (value) => value.startsWith('https://') && URL.canParse(value)),
    events: where(list(boundedText(120)), (values) => values.length > 0 && values.length <= 50),
}
const protocol = { payload_version: oneOf('v2') }
const subscriptionInput = requestShape(destination, protocol)
const update = where(
    requestShape({}, { ...destination, ...protocol, status: oneOf('active', 'paused', 'disabled') }),
    (value) => Object.keys(value).length > 0,
)
const testInput = requestShape({}, { endpoint_id: nullable(uuid), event_type: nonblank, payload: record })

/**
 * Webhook URLs identify subscriptions, events and deliveries by public UUID.
 * Reject malformed values before dispatch and keep the original spelling
 * intact for signing. Error messages must not include the supplied value.
 */
function requireWebhookUuid(value: string): void {
    if (!uuid(value)) {
        throw new InputError('Provide the public UUID of the webhook endpoint, event or delivery.')
    }
}

/**
 * `client.subscriptions` configures webhook destinations, event selections and signing
 * secrets. Creation and rotation expose a secret once. Keep it privately with the matching
 * destination and provision the receiver before relying on deliveries.
 *
 * Keep each signing secret with the matching endpoint ID. Verification uses the receiver
 * secret independently of the REST credentials that manage subscriptions.
 */
export class Subscriptions extends Resource {
    /**
     * Reads the current webhook endpoints, subscribable event catalog and account limits.
     *
     * Use the published event names when creating or updating an endpoint. Inspect existing
     * URLs and statuses before repeating a registration whose response was lost. Listing
     * displays fingerprints without revealing the signing secrets.
     *
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The registered endpoints, available event types and subscription limits.
     * @throws ApiError - Endpoint discovery requires the webhook read scope.
     * @see `client.subscriptions.subscribe`
     */
    list(options?: CallOptions): Promise<Reply<model.SubscriptionList>> {
        return this.call(operations.subscriptionsList, model.subscriptions, options)
    }

    /**
     * Registers an HTTPS receiver for a selected set of events.
     *
     * Supply a name, destination and event keys from the catalog. Store the returned endpoint
     * ID and one-time signing secret together. On an uncertain response, check the existing
     * subscriptions before registering another destination. Ordinary reads cannot recover the
     * secret.
     *
     * @param input - Receiver name, HTTPS URL, event selection and optional v2 payload version.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The new `data.endpoint`. Store its one-time `secret` immediately when present.
     * @throws ApiError - A disallowed destination or subscription limit can prevent registration.
     * @see `client.subscriptions.list`
     */
    async subscribe(
        input: SubscriptionInput,
        options?: WriteOptions,
    ): Promise<Reply<{ endpoint: model.Subscription }>> {
        const body = checked(
            input,
            subscriptionInput,
            'Invalid subscription destination, version or events.',
        )
        return this.write(operations.subscriptionsSubscribe, model.subscription, options, { body })
    }

    /**
     * Queues an api.test notification and reports the event and scheduled delivery IDs.
     *
     * Select a sample event type and optionally restrict it to one endpoint. The deliveries
     * list may be empty if nothing matches. Scheduling succeeds independently of receiver
     * acknowledgement. Check delivery history before queuing another sample.
     *
     * @param input - Optional endpoint UUID, sample event type and payload. A null or omitted
     *     endpoint selects all matching subscriptions.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The test event and the deliveries scheduled for matching receivers.
     * @throws InputError - An explicit endpoint must be a UUID or null.
     * @throws ApiError - The installation can reject an unknown endpoint or unsupported sample type.
     * @see `client.notifications.deliveries`
     */
    async test(input: TestInput = {}, options?: WriteOptions): Promise<Reply<model.SubscriptionTest>> {
        const body = checked(input, testInput, 'Invalid test event.')
        return this.write(operations.subscriptionsTest, model.testResult, options, { body })
    }

    /**
     * Reads the configuration and delivery health of a registered endpoint by ID.
     *
     * Compare the URL, subscribed events and status with the intended settings after an
     * update. The fingerprint can help identify the installed secret, but the response cannot
     * be used to reconstruct that secret.
     *
     * @param webhook - Endpoint UUID from the subscription list.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The current destination and delivery counters in `data.endpoint`.
     * @throws ApiError - The endpoint must belong to the integration whose credentials are in use.
     * @see `client.subscriptions.update`
     */
    async get(webhook: string, options?: CallOptions): Promise<Reply<{ endpoint: model.Subscription }>> {
        requireWebhookUuid(webhook)
        return this.call(operations.subscriptionsGet, model.subscription, options, { path: { webhook } })
    }

    /**
     * Applies a partial change to an existing receiver and returns the updated endpoint.
     *
     * Provide only the properties that should change. Verify the returned destination, event
     * selection and status. If the reply is interrupted, read the endpoint before repeating a
     * change that affects future deliveries.
     *
     * @param webhook - Endpoint UUID from the subscription list.
     * @param input - Nonempty patch containing only the endpoint settings to replace.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The receiver configuration after the patch in `data.endpoint`.
     * @throws ApiError - The installation can reject a disabled destination or unsupported event
     *     selection.
     * @see `client.subscriptions.get`
     */
    async update(
        webhook: string,
        input: SubscriptionUpdate,
        options?: WriteOptions,
    ): Promise<Reply<{ endpoint: model.Subscription }>> {
        requireWebhookUuid(webhook)
        const body = checked(input, update, 'Invalid or empty subscription update.')
        return this.write(operations.subscriptionsUpdate, model.subscription, options, {
            path: { webhook },
            body,
        })
    }

    /**
     * Deletes the selected webhook endpoint and reports its ID and deletion flag.
     *
     * Confirm the destination ID before removal. Already received events remain the consumer's
     * responsibility. If the request times out, reconcile against the endpoint list before
     * attempting another deletion.
     *
     * @param webhook - Endpoint UUID from the subscription list.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The deleted endpoint ID and the server's `deleted` acknowledgement.
     * @throws ApiError - A previously removed endpoint can leave no matching subscription to delete.
     * @see `client.subscriptions.list`
     */
    async unsubscribe(webhook: string, options?: WriteOptions): Promise<Reply<model.RemovedSubscription>> {
        requireWebhookUuid(webhook)
        return this.write(operations.subscriptionsUnsubscribe, model.removed, options, {
            path: { webhook },
        })
    }

    /**
     * Replaces the signing secret for one endpoint and returns the new secret once.
     *
     * Update the receiver's secret store for that endpoint and verify a test delivery. A lost
     * response can leave the endpoint using a different secret. Inspect its fingerprint and
     * coordinate recovery before issuing another rotation.
     *
     * @param webhook - Endpoint UUID from the subscription list.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The updated endpoint in `data.endpoint` with its newly issued secret.
     * @throws ApiError - Rotation requires write permission for the specified endpoint.
     * @throws TransportError - The receiver may need a new signing secret even if no response arrived.
     * @see `client.notifications.verifyWebhook`
     */
    async rotateSecret(
        webhook: string,
        options?: WriteOptions,
    ): Promise<Reply<{ endpoint: model.Subscription }>> {
        requireWebhookUuid(webhook)
        return this.write(operations.subscriptionsRotateSecret, model.subscription, options, {
            path: { webhook },
        })
    }
}

/**
 * `client.notifications` links webhook events to individual deliveries and authenticates
 * inbound payloads. One event can reach multiple destinations and one delivery can have
 * several attempts. Deduplicate business work by the verified event ID.
 *
 * Call verifyWebhook for local authentication of inbound bytes. Event and delivery lookups use
 * the signed HTTP session and are useful for reconciling missed acknowledgements.
 */
export class Notifications extends Resource {
    /**
     * Authenticates one incoming delivery locally using the endpoint secret from registration
     * or rotation.
     *
     * Pass the original body bytes and preserve repeated header values. A failed check returns
     * null. Deduplicate each verified event ID before applying customer-visible effects. This
     * operation never contacts the API.
     *
     * @param body - Unmodified notification bytes before JSON parsing.
     * @param headers - Signed request headers including all repeated occurrences.
     * @param options - Endpoint secret and optional clock and size limits.
     * @returns The authenticated compact event or null when verification fails.
     */
    readonly verifyWebhook = verifyWebhook

    /**
     * Reads a page of webhook events matching resource, type, status or trace filters.
     *
     * Use event IDs to correlate a resource change with all its scheduled deliveries. The
     * number of deliveries is separate from the number of business events. Reading this list
     * schedules no additional notifications.
     *
     * @param query - Event filters and page position for the activity period under review.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A page of event records in `data.events`.
     * @throws ApiError - Invalid resource or event filters can prevent a history search.
     * @see `client.notifications.event`
     */
    async events(
        query: ListQuery<EventFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<{ events: readonly model.NotificationEvent[] }>> {
        return this.call(operations.notificationsEvents, model.events, options, {
            query: pageQuery(query, [
                ...dateFilters,
                'status',
                'event_type',
                'resource_type',
                'resource_id',
                'correlation_id',
            ]),
        })
    }

    /**
     * Traverses webhook events on demand for a fixed resource or time selection.
     *
     * Choose a positive page budget and commit each group of event IDs before advancing the
     * checkpoint. A missing or repeated continuation fails the scan. Stop early when the
     * target event is found.
     *
     * @param query - Starting event window with the original resource, type and trace filters.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns An async generator yielding replies with a `data.events` array.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.notifications.events`
     */
    eventPages(query: ListQuery<EventFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.events(next, control))
    }

    /**
     * Retrieves a recorded webhook event and its associated delivery information by event ID.
     *
     * Inspect the resource and correlation identifiers to trace the originating API action. An
     * event can have more than one delivery. Use the destination-specific delivery ID for
     * troubleshooting or retrying a single notification.
     *
     * @param event - Event UUID shared by associated deliveries.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The event record and any delivery summaries under `data.event`.
     * @throws ApiError - The event must be visible to the authenticated integration.
     * @see `client.notifications.delivery`
     */
    async event(event: string, options?: CallOptions): Promise<Reply<{ event: model.NotificationEvent }>> {
        requireWebhookUuid(event)
        return this.call(operations.notificationsEvent, model.eventResult, options, { path: { event } })
    }

    /**
     * Lists delivery records matching an endpoint, event, status or correlation ID.
     *
     * Check the current attempt and next retry time when diagnosing a failed destination. A
     * scheduled retry can already exist. This read does not start a new attempt or change the
     * receiver configuration.
     *
     * @param query - Endpoint, event, outcome and date selection with the requested page.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns A page of destination-specific attempts in `data.deliveries`.
     * @throws ApiError - The server can reject unsupported attempt filters.
     * @see `client.notifications.delivery`
     */
    async deliveries(
        query: ListQuery<DeliveryFilter> = {},
        options?: CallOptions,
    ): Promise<Reply<{ deliveries: readonly model.Delivery[] }>> {
        const parameters = pageQuery(query, [
            ...dateFilters,
            'status',
            'endpoint_id',
            'event_id',
            'event_type',
            'correlation_id',
        ])
        // Read filter values only after pageQuery screens the input for accessors.
        for (const id of [query.filter?.endpoint_id, query.filter?.event_id]) {
            if (id !== undefined) {
                requireWebhookUuid(id)
            }
        }
        return this.call(operations.notificationsDeliveries, model.deliveries, options, {
            query: parameters,
        })
    }

    /**
     * Iterates through the selected delivery records under a positive request budget.
     *
     * Keep the same endpoint and status filters across pages. Process each delivery's attempts
     * before saving progress. If the iterator reports an error, retain the previous checkpoint
     * and avoid retrying deliveries based on an incomplete scan.
     *
     * @param query - Initial delivery position and the conditions defining the diagnostic scan.
     * @param options - Positive `maxPages` budget and optional signal, locale or correlation ID for the
     *     entire traversal.
     * @returns A lazy sequence of delivery batches. Consume each reply's `data.deliveries` with `for await`.
     * @throws InputError if the page budget or initial query is invalid.
     * @throws ProtocolError during iteration if the server changes pagination mode or repeats a cursor.
     * @see `client.notifications.deliveries`
     */
    deliveryPages(query: ListQuery<DeliveryFilter>, options: PageOptions) {
        return pages(query, options, (next, control) => this.deliveries(next, control))
    }

    /**
     * Looks up one delivery by ID and reports its attempts, receiver response and retry state.
     *
     * Inspect the latest HTTP status, timing, recorded error and retry restrictions before
     * requesting another attempt. The receiver response omits body contents, so use trace
     * identifiers to correlate diagnostics.
     *
     * @param delivery - UUID of the delivery to this particular destination.
     * @param options - Abort signal, locale and correlation ID for this request.
     * @returns The delivery status, attempts and retry restrictions in `data.delivery`.
     * @throws ApiError - The identifier must reference an accessible delivery rather than its parent
     *     event.
     * @see `client.notifications.retry`
     */
    async delivery(delivery: string, options?: CallOptions): Promise<Reply<{ delivery: model.Delivery }>> {
        requireWebhookUuid(delivery)
        return this.call(operations.notificationsDelivery, model.deliveryResult, options, {
            path: { delivery },
        })
    }

    /**
     * Requests another attempt for a specific delivery and returns its updated state.
     *
     * Inspect the retry restriction first. An archived protocol can produce HTTP 409 with
     * reason protocol_retired. A successful request does not prove receipt. Check the delivery
     * again after a timeout and deduplicate by event ID at the receiver.
     *
     * @param delivery - UUID of the delivery to this particular destination.
     * @param options - Optional operation key, abort signal, response locale and correlation ID.
     * @returns The retry scheduling state in `data.delivery`. Read it again for the eventual receiver outcome.
     * @throws ApiError - An archived delivery cannot be retried after its protocol is retired.
     * @throws TransportError - A retry may already have been queued.
     * @see `client.notifications.delivery`
     */
    async retry(delivery: string, options?: WriteOptions): Promise<Reply<{ delivery: model.Delivery }>> {
        requireWebhookUuid(delivery)
        return this.write(operations.notificationsRetry, model.deliveryResult, options, {
            path: { delivery },
        })
    }
}
