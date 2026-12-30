import { describe, expect, it } from 'vitest'

import { GET } from './route'

const get = (...file: string[]) => GET(new Request('http://localhost'), { params: Promise.resolve({ file }) })

describe('code editor files', () => {
  it('serves the installed code editor', async () => {
    const response = await get('loader.js')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/javascript')
  })

  it.each([
    ['a file above its folder', ['..', '..', 'min-maps', '..', '..', 'react', 'index.js']],
    ['an encoded path', ['../../../react/index.js']],
    ['a missing file', ['missing.js']],
  ])('refuses %s', async (_label, file) => {
    expect((await get(...file)).status).toBe(404)
  })
})
