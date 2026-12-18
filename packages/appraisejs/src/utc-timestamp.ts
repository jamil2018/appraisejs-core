import { z } from 'zod'

// Our published wire schema accepts UTC timestamps at minute precision.
// Zod 4.6 requires seconds for datetime(), so compose its calendar and clock validators.
const date = z.regexes.date.source.slice(0, -1)
const time = z.regexes.time({}).source.slice(1, -1)
export const utcTimestamp = z
  .string()
  .regex(new RegExp(`${date}T(?:${time}(?:Z))$`))
  .meta({ format: 'date-time' })
