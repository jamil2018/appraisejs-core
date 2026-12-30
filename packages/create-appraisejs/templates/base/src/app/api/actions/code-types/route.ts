import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { NextResponse } from 'next/server'

const files = [
  '@playwright/test/index.d.ts',
  'playwright/test.d.ts',
  'playwright/types/test.d.ts',
  'playwright-core/index.d.ts',
  'playwright-core/types/structs.d.ts',
  'playwright-core/types/types.d.ts',
]

/** Playwright's own types, so the page's code editor can suggest and check calls on the page. */
export async function GET() {
  const root = path.join(process.cwd(), 'node_modules')
  const types = await Promise.all(files.map(async file => [file, await readFile(path.join(root, file), 'utf8')]))
  return NextResponse.json(Object.fromEntries(types), { headers: { 'cache-control': 'private, max-age=3600' } })
}
