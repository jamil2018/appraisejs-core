import { promises as fs } from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { expect, it } from 'vitest'
import { isRuntimePath } from './command-receipt-contract'
import { checkWindowsCapsuleAccess } from './windows-storage'

it('seals only normalized paths from the runtime host', () => {
  const local = 'C:\\Program Files\\nodejs\\node.exe'
  expect(isRuntimePath(local, 'win32')).toBe(true)
  expect(isRuntimePath(local, 'darwin')).toBe(false)
  for (const invalid of [
    '/usr/bin/node',
    'C:/node.exe',
    'C:node.exe',
    'C:\\..\\node.exe',
    'C:\\con.exe',
    'C:\\node:zone',
    '\\\\host\\share\\node.exe',
    'C:\\bin.\\node.exe',
  ])
    expect(isRuntimePath(invalid, 'win32')).toBe(false)
})
it.skipIf(process.platform !== 'win32')('inherits a private DACL for Windows run files', async () => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-test-'))
  try {
    const root = path.join(parent, 'run with spaces 天')
    await checkWindowsCapsuleAccess(root)
    // Run folders sit deep enough to pass the 260 characters that Windows allows by default.
    const nested = path.join(root, 'a'.repeat(120), 'b'.repeat(120))
    await fs.mkdir(nested, { recursive: true })
    const file = path.join(nested, 'run.json')
    await fs.writeFile(file, '{}')
    await checkWindowsCapsuleAccess(root, [file])
    await expect(checkWindowsCapsuleAccess(root, [path.join(root, 'missing')])).rejects.toThrow()
    // An ordinary folder admits other accounts, such as administrators.
    await expect(checkWindowsCapsuleAccess(parent)).rejects.toThrow('ACL required')
  } finally {
    await fs.rm(parent, { recursive: true, force: true })
  }
})
