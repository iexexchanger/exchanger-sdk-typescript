import { InputError, ProtocolError } from '../errors.js'
import type { Reply } from '../protocol.js'
import type { CallOptions } from './resource.js'
import { checkOptions } from './values.js'
import { integer, nonblank, positive, record } from './guards.js'
import { canonicalQuery } from './route.js'

/**
 * Filters shared by chronological lists. Timestamps are sent without timezone conversion.
 * Use the same interval when resuming a cursor so the underlying result set stays consistent.
 */
export interface DateFilter {
    readonly created_from?: string
    readonly created_to?: string
}

/**
 * Supports numbered and cursor positions. A supplied cursor implicitly selects cursor mode.
 * Set pagination to cursor on the initial page. Subsequent requests reuse its opaque token.
 */
export type ListQuery<Filter> = {
    readonly page?: number
    readonly cursor?: string
    readonly pagination?: 'page' | 'cursor'
    readonly sort?: string
    readonly per_page?: number
    readonly filter?: Filter
}

/**
 * Limits one independent traversal. Breaking out of the loop sends no further requests.
 * The signal is observed by each request, including one waiting for response headers.
 */
export interface PageOptions extends CallOptions {
    readonly maxPages: number
}

/**
 * Shared timestamp filters for chronological resources. Catalog listings
 * declare their own filters without these account-specific date fields.
 */
export const dateFilters = ['created_from', 'created_to'] as const satisfies readonly (keyof DateFilter)[]

const pageFields = new Set(['page', 'cursor', 'pagination', 'sort', 'per_page', 'filter'])

/**
 * Screens nested filters before reading the requested position.
 * Cursor lists support only a stable identifier ordering.
 */
export function pageQuery<F>(
    query: ListQuery<F>,
    filters: readonly (keyof F & string)[],
    allowStatusList = false,
): Record<string, unknown> {
    canonicalQuery(query)
    if (
        !record(query) ||
        Object.keys(query).some((key) => !pageFields.has(key)) ||
        (query.page !== undefined && !positive(query.page)) ||
        (query.per_page !== undefined && (!positive(query.per_page) || query.per_page > 100)) ||
        (query.pagination !== undefined && query.pagination !== 'page' && query.pagination !== 'cursor') ||
        (query.sort !== undefined && !nonblank(query.sort)) ||
        (query.filter !== undefined && !record(query.filter))
    ) {
        throw new InputError('Invalid page or filter.')
    }
    if (record(query.filter)) {
        // Nulls, empty containers and blank strings can silently turn a filtered
        // lookup into a broader request. Only order history accepts status lists.
        for (const [name, value] of Object.entries(query.filter)) {
            if (!filters.some((field) => field === name)) {
                throw new InputError('Unsupported filter for this resource.')
            }
            if (allowStatusList && name === 'status' && Array.isArray(value)) {
                continue
            }
            if (!nonblank(value) && !integer(value)) {
                throw new InputError('Supply a nonempty value for every list filter.')
            }
        }
    }
    if (query.cursor !== undefined || query.pagination === 'cursor') {
        if (
            query.page !== undefined ||
            query.pagination === 'page' ||
            (query.cursor !== undefined && !nonblank(query.cursor)) ||
            (query.sort !== undefined && query.sort !== 'id' && query.sort !== '-id')
        ) {
            throw new InputError('Invalid cursor or cursor ordering.')
        }
    }
    return { ...query }
}

/**
 * Validates the returned position before yielding. The next attempt always starts from
 * server metadata, even when the current collection is empty.
 */
export async function* pages<F, T>(
    initial: ListQuery<F>,
    options: PageOptions,
    fetchPage: (query: ListQuery<F>, options: CallOptions) => Promise<Reply<T>>,
): AsyncGenerator<Reply<T>> {
    checkOptions(options)
    const { maxPages, ...controls } = options
    if (!positive(maxPages)) {
        throw new InputError('A positive safe page budget is required.')
    }
    // Screen the input before cloning it. The individual resource validates
    // its own filters and pagination fields on the first and every later call.
    canonicalQuery(initial)
    if (!record(initial)) {
        throw new InputError('A list query must be a plain object.')
    }
    let query = structuredClone(initial)
    const cursors = new Set<string>()
    const cursorMode = query.pagination === 'cursor' || query.cursor !== undefined
    let pageSize = query.per_page
    // A resumed cursor carries its own direction. Only the first page without
    // a cursor has the documented default of descending ID order.
    let cursorSort = query.sort ?? (query.cursor === undefined ? '-id' : undefined)
    if (query.cursor !== undefined) {
        cursors.add(query.cursor)
    }
    for (let index = 0; index < maxPages; index++) {
        const reply = await fetchPage(query, controls)
        const position = reply.meta.pagination
        if (
            !position ||
            (position.mode === 'cursor') !== cursorMode ||
            !positive(position.per_page) ||
            position.per_page > 100 ||
            (pageSize !== undefined && position.per_page !== pageSize)
        ) {
            throw new ProtocolError('Invalid pagination metadata.')
        }
        pageSize = position.per_page
        const more = position.has_more
        if (position.mode === 'cursor') {
            const next = position.next_cursor
            const [sort] = position.sort
            const reportedSort = reply.meta.sort
            if (
                position.sort.length !== 1 ||
                (cursorSort !== undefined && sort !== cursorSort) ||
                (reportedSort !== undefined && (reportedSort.length !== 1 || reportedSort[0] !== sort))
            ) {
                throw new ProtocolError('The server returned an inconsistent cursor direction.')
            }
            cursorSort = sort
            if (
                position.cursor !== (query.cursor ?? null) ||
                more !== (next !== null) ||
                (next !== null && (!nonblank(next) || cursors.has(next)))
            ) {
                throw new ProtocolError('The server returned a missing, repeated or mismatched cursor.')
            }
            if (next !== null) {
                cursors.add(next)
                query = { ...query, cursor: next }
            }
        } else {
            const hasNextPage = position.current_page < position.last_page
            if (position.current_page !== (query.page ?? 1) || more !== hasNextPage) {
                throw new ProtocolError('The server returned an inconsistent page position.')
            }
            query = { ...query, page: position.current_page + 1 }
        }
        yield reply
        if (!more) {
            return
        }
    }
}
