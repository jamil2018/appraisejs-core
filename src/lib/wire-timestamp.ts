import { z } from 'zod'

// Stored records and worker messages allow UTC timestamps without seconds.
// Project manifests also allow signed offsets with or without a colon.
const date = z.regexes.date.source.slice(0, -1)
const time = z.regexes.time({}).source.slice(1, -1)
export const utcTimestamp = z
  .string()
  .regex(new RegExp(`${date}T${time}Z$`))
  .meta({ format: 'date-time' })
export const offsetTimestamp = z
  .string()
  .regex(new RegExp(String.raw`${date}T${time}(?:Z|[+-]\d{2}:?\d{2})$`))
  .meta({ format: 'date-time' })
