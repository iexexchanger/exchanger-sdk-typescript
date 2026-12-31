import { connect } from './connection.js'
import { run } from './cli.js'

/**
 * Count orders using an opaque cursor and a three-page request budget.
 * When has_more remains true, persist the last cursor privately after processing
 * the page and resume with the same sort, filters and page size.
 */
await run(async () => {
    const { history } = connect('signed')
    const pages = history.pages({ per_page: 25, pagination: 'cursor', sort: '-id' }, { maxPages: 3 })
    let pagesRead = 0
    let orders = 0
    let more = false
    for await (const reply of pages) {
        pagesRead += 1
        orders += reply.data.length
        more = reply.meta.pagination?.has_more ?? false
        // Commit your processed rows before saving this page's continuation cursor.
    }
    return { pages: pagesRead, orders, has_more: more }
})
