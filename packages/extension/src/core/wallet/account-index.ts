const MAX_ZCASH_ACCOUNT_INDEX = 0x7fffffff

export function isZcashAccountIndex(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_ZCASH_ACCOUNT_INDEX
  )
}

export function selectNextZcashAccountIndex(
  metadataIndexes: readonly number[],
  wasmIndexes: readonly (number | null)[]
): number {
  const indexes = [
    ...metadataIndexes,
    ...wasmIndexes.filter((value): value is number => value !== null)
  ]
  for (const index of indexes) {
    if (!isZcashAccountIndex(index)) throw new Error('Invalid Zcash account derivation index')
  }

  const nextIndex = indexes.length === 0 ? 0 : Math.max(...indexes) + 1
  if (nextIndex > MAX_ZCASH_ACCOUNT_INDEX) {
    throw new Error('Zcash account derivation index is exhausted')
  }
  return nextIndex
}
