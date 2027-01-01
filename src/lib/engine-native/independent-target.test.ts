import { expect, it, vi } from 'vitest'
import {
  independentNativeTargetUrl,
  makeIndependentNativeTargetReview,
  readIndependentNativeTargetReview,
} from './independent-target'

const input = {
  version: 1 as const,
  projectId: 'project',
  environmentId: 'stage',
  scopeVersion: 1,
  baseUrl: 'https://shop.example/',
  engine: 'selenium' as const,
  artifactHash: 'sha256:' + 'a'.repeat(64),
}
it('binds the exact selected engine, anonymous target and environment version separately from the executable', () => {
  const sealed = makeIndependentNativeTargetReview(input)
  expect(readIndependentNativeTargetReview(sealed.json, sealed.hash)).toEqual(input)
  for (const change of [
    { scopeVersion: 2 },
    { baseUrl: 'https://new.example/' },
    { environmentId: 'other' },
    { engine: 'playwright' as const },
  ]) {
    const other = makeIndependentNativeTargetReview({ ...input, ...change })
    expect(other.hash).not.toBe(sealed.hash)
    expect(() => readIndependentNativeTargetReview(other.json, sealed.hash)).toThrow('changed')
  }
})
it('rejects credentials, query, fragment, non-browser URL and direct coordinator aliases', () => {
  vi.stubEnv('PORT', '3225')
  try {
    for (const url of [
      'https://user:pass@shop.example/',
      'https://shop.example/?key=secret',
      'https://shop.example/#secret',
      'file:///tmp/test',
      'http://127.1:3225/',
      'http://localhost.:3225/',
    ])
      expect(() => independentNativeTargetUrl(url, true)).toThrow()
    expect(independentNativeTargetUrl('https://127.0.0.1:43217', true)).toBe('https://127.0.0.1:43217/')
  } finally {
    vi.unstubAllEnvs()
  }
})
it('historical target review is canonical and not reinterpreted with current coordinator settings', () => {
  const sealed = makeIndependentNativeTargetReview({ ...input, baseUrl: 'http://127.0.0.1:3225/' })
  vi.stubEnv('PORT', '3225')
  try {
    expect(readIndependentNativeTargetReview(sealed.json, sealed.hash).baseUrl).toBe('http://127.0.0.1:3225/')
  } finally {
    vi.unstubAllEnvs()
  }
})

it('binds data-changing approval explicitly without altering retained executable identity', () => {
  const readOnly = makeIndependentNativeTargetReview(input)
  const changing = makeIndependentNativeTargetReview({ ...input, allowDataChanges: true })
  expect(changing.hash).not.toBe(readOnly.hash)
  expect(changing.value.artifactHash).toBe(readOnly.value.artifactHash)
  expect(() => readIndependentNativeTargetReview(changing.json, readOnly.hash)).toThrow()
})
