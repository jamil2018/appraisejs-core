import { z } from 'zod'

export const tagSchema = z.object({
  name: z.string().trim().min(1, { message: 'Name is required' }),
  tagExpression: z
    .string()
    .trim()
    .min(1, { message: 'Tag expression is required' })
    .refine(value => /^@\S+$/.test(value), {
      message: 'Tag expression must be a single tag starting with @ and contain no spaces (e.g., "@smoke")',
    }),
})

export type Tag = z.infer<typeof tagSchema>

export const tagFormOpts = {
  defaultValues: {
    name: '',
    tagExpression: '',
  },
  validators: {
    onChange: tagSchema,
  },
}
