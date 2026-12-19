/** Copy a plain record without the named fields, leaving the input available for verification. */
export function omitFields<T extends object, K extends keyof T>(record: T, ...keys: K[]): Omit<T, K> {
  const copy = { ...record }
  for (const key of keys) delete copy[key]
  return copy
}
