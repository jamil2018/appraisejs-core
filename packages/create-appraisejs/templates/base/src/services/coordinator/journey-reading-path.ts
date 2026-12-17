import { actionPath } from '../../../packages/cucumber-runtime/src/verified-navigation'

// Signed document reads may open a checkout for inspection, never a command.
export function readingPath(path: string) {
  try {
    const decoded = decodeURIComponent(path).normalize('NFKC')
    return !/[%\\]|(?:^|[^\w])redirect(?:$|[^\w])/i.test(decoded) && !actionPath(decoded, false)
  } catch {
    return false
  }
}
