import { readFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
for (const route of ['test-cases', 'test-cases/create', 'test-runs/[id]', 'quality-journeys/[journeyId]']) {
  const key = '/(base)/' + route + '/page'
  require('../.next/server/app' + key + '_client-reference-manifest.js')
  const files = new Set(Object.values(globalThis.__RSC_MANIFEST[key].entryJSFiles).flat())
  const sizes = [...files].map(file => readFileSync('.next/' + file))
  console.log({
    route,
    bytes: sizes.reduce((n, v) => n + v.length, 0),
    gzip: sizes.reduce((n, v) => n + gzipSync(v).length, 0),
  })
}
