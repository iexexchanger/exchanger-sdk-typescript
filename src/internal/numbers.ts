const MAX_SAFE_INTEGER_TEXT = '9007199254740991'
const MAX_INTEGER_SOURCE_LENGTH = 256

const jsonNumberPattern = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?[0-9]+))?$/

/**
 * Check a JSON number's mathematical value before JavaScript can round it.
 * The lexical budget also bounds exponent expansion and digit processing.
 */
export function isExactSafeIntegerSource(source: string): boolean {
    if (source.length > MAX_INTEGER_SOURCE_LENGTH) {
        return false
    }
    const parts = jsonNumberPattern.exec(source)
    const integer = parts?.[2]
    if (integer === undefined) {
        return false
    }
    const fraction = parts?.[3] ?? ''
    const exponent = Number(parts?.[4] ?? '0')
    if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > MAX_INTEGER_SOURCE_LENGTH) {
        return false
    }

    const digits = integer + fraction
    if (!/[1-9]/.test(digits)) {
        return true
    }
    const decimalPosition = integer.length + exponent
    if (decimalPosition <= 0) {
        return false
    }
    for (let index = decimalPosition; index < digits.length; index++) {
        if (digits[index] !== '0') {
            return false
        }
    }

    let wholeDigits = digits.slice(0, decimalPosition)
    if (decimalPosition > digits.length) {
        wholeDigits += '0'.repeat(decimalPosition - digits.length)
    }
    wholeDigits = wholeDigits.replace(/^0+/, '')
    return (
        wholeDigits.length < MAX_SAFE_INTEGER_TEXT.length ||
        (wholeDigits.length === MAX_SAFE_INTEGER_TEXT.length && wholeDigits <= MAX_SAFE_INTEGER_TEXT)
    )
}
