import { randomUUID } from 'node:crypto'
import { copyFile, open, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'

import { windowsSignerOrganization } from './signature'

it.skipIf(process.platform !== 'win32')('names the signer only while the signed file is intact', async () => {
  expect(windowsSignerOrganization(process.execPath)).toBe('OpenJS Foundation')
  const changed = path.join(tmpdir(), `appraise-signature-${randomUUID()}.exe`)
  try {
    await copyFile(process.execPath, changed)
    const file = await open(changed, 'r+')
    await file.write(Buffer.from('changed'), 0, 7, 4096)
    await file.close()
    expect(windowsSignerOrganization(changed)).toBeUndefined()
    expect(windowsSignerOrganization(path.resolve('package.json'))).toBeUndefined()
  } finally {
    await rm(changed, { force: true })
  }
})
