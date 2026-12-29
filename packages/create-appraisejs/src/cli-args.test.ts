import { describe, expect, it } from 'vitest'
import { parseCliArgs } from './cli-args.js'

describe('parseCliArgs', () => {
  it('accepts --template starter', () => {
    expect(parseCliArgs(['--template', 'starter'])).toEqual({ template: 'starter' })
  })

  it('accepts --template blank', () => {
    expect(parseCliArgs(['--template', 'blank'])).toEqual({ template: 'blank' })
  })

  it('accepts --template=blank', () => {
    expect(parseCliArgs(['--template=blank'])).toEqual({ template: 'blank' })
  })

  it('rejects unsupported template values', () => {
    expect(() => parseCliArgs(['--template', 'custom'])).toThrow(
      'Invalid template "custom". Expected one of: starter, blank.',
    )
  })
})

it('keeps agent installation opt-in and distinguishes a local archive', () => {
  expect(parseCliArgs([]).withAgent).toBeUndefined()
  expect(parseCliArgs(['--with-agent']).withAgent).toBe(true)
  expect(parseCliArgs(['--with-agent=./cli.tgz']).withAgent).toBe('./cli.tgz')
  expect(() => parseCliArgs(['--with-agent=latest'])).toThrow(/local CLI/)
})
