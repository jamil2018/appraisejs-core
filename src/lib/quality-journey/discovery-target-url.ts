import { z } from 'zod'

export const discoveryTargetUrlSchema = z
  .string()
  .trim()
  .max(2_000)
  .refine(value => {
    const url = URL.parse(value)
    return (
      /^https?:\/\//i.test(value) &&
      !/[?#\\\s]/.test(value) &&
      url !== null &&
      !url.username &&
      !url.password &&
      !url.pathname.startsWith('//') &&
      url.href.length <= 2_000
    )
  }, 'Enter a page URL starting with http:// or https://, without credentials, query parameters, or a fragment.')
  .transform(value => new URL(value).href)
