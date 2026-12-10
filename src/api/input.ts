import { types as nodeTypes } from 'node:util'

/**
 * Takes a shallow snapshot before a service reads or spreads caller properties.
 *
 * The snapshot has no prototype and retains own property order and descriptors,
 * so ordinary payload bytes stay unchanged. Nested query and JSON values remain
 * under the transport encoder's bounded validation.
 */
export function snapshotServiceObject<T extends object>(value: T): T {
    if (value === null || typeof value !== 'object') {
        throw new TypeError('The API service input must be a plain object.')
    }
    if (nodeTypes.isProxy(value)) {
        throw new TypeError('The API service input must not contain proxies.')
    }
    if (Array.isArray(value)) {
        throw new TypeError('The API service input must be a plain object.')
    }
    const prototype: unknown = Object.getPrototypeOf(value)
    if (prototype !== Object.prototype && prototype !== null) {
        throw new TypeError('The API service input must be a plain object.')
    }

    const descriptors = Object.getOwnPropertyDescriptors(value)
    for (const key of Reflect.ownKeys(descriptors)) {
        if (typeof key === 'symbol') {
            throw new TypeError('The API service input must not contain symbol properties.')
        }
        const descriptor = descriptors[key]
        if (descriptor === undefined || !('value' in descriptor)) {
            throw new TypeError('The API service input must not contain accessors.')
        }
    }

    const snapshot = Object.create(null) as T
    Object.defineProperties(snapshot, descriptors)
    return snapshot
}
