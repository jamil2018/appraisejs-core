import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { findActionEditors, openInEditor } from './action-editors'

// Folder layouts taken from the real downloads for each system.
let home: string

beforeEach(async () => {
  home = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'appraise-editors-')))
})
afterEach(() => fs.rm(home, { recursive: true, force: true }))

async function install(...files: string[]) {
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(home, file)), { recursive: true })
    await fs.writeFile(path.join(home, file), '#!/bin/sh\n', { mode: 0o755 })
  }
}

function found(platform: NodeJS.Platform, env: Record<string, string> = {}) {
  return findActionEditors({ platform, env: env as NodeJS.ProcessEnv, home, root: path.join(home, 'root') }).map(
    ({ command, name }) => [name, path.relative(home, command)],
  )
}

describe.skipIf(process.platform === 'win32')('findActionEditors', () => {
  const macBin = 'Contents/Resources/app/bin'

  it('finds apps on a Mac and calls a new copy of Cursor by its new name', async () => {
    const app = `Applications/Grok Build.app/${macBin}`
    await install(`Applications/Visual Studio Code.app/${macBin}/code`, `${app}/cursor`, `${app}/grok-build`)
    expect(found('darwin')).toEqual([
      ['VS Code', `Applications/Visual Studio Code.app/${macBin}/code`],
      ['Grok Build', `${app}/cursor`],
    ])
  })

  it('keeps the name Cursor for a copy that was updated in place on a Mac', async () => {
    const app = `Applications/Cursor.app/${macBin}`
    await install(`${app}/cursor`, `${app}/grok-build`)
    expect(found('darwin')).toEqual([['Cursor', `${app}/cursor`]])
  })

  it('does not take the code command that Cursor installs for VS Code', async () => {
    const app = `Applications/Cursor.app/${macBin}`
    await install(`${app}/code`, `${app}/cursor`)
    await fs.mkdir(path.join(home, 'bin'))
    await fs.symlink(path.join(home, app, 'code'), path.join(home, 'bin', 'code'))
    expect(found('darwin', { PATH: path.join(home, 'bin') })).toEqual([['Cursor', `${app}/cursor`]])
  })

  it('finds a Linux copy added to the app menu', async () => {
    await install('Apps/cursor.AppImage')
    await fs.mkdir(path.join(home, '.local/share/applications'), { recursive: true })
    await fs.writeFile(
      path.join(home, '.local/share/applications/cursor.desktop'),
      `[Desktop Entry]\nExec="${home}/Apps/cursor.AppImage" %F\n`,
    )
    expect(found('linux')).toEqual([['Cursor', 'Apps/cursor.AppImage']])
  })

  it('finds what a Linux package installs', async () => {
    await install('root/usr/share/code/bin/code')
    expect(found('linux')).toEqual([['VS Code', 'root/usr/share/code/bin/code']])
  })

  it('finds the programs Windows installs for one person', async () => {
    await install('Local/Programs/Microsoft VS Code/Code.exe', 'Local/Programs/cursor/Cursor.exe')
    expect(found('win32', { LOCALAPPDATA: path.join(home, 'Local') }).map(([, command]) => command)).toEqual([
      'Local/Programs/Microsoft VS Code/Code.exe',
      'Local/Programs/cursor/Cursor.exe',
    ])
  })
})

describe.skipIf(process.platform === 'win32')('openInEditor', () => {
  it('opens the folder with the file showing, and keeps AppraiseJS settings out of the editor', async () => {
    const command = path.join(home, 'code')
    await fs.writeFile(command, '#!/bin/sh\necho "$@" > opened\nenv > variables\n', { mode: 0o755 })
    process.env.APPRAISE_TEST_SECRET = 'hidden'
    try {
      const editor = { id: 'vscode' as const, name: 'VS Code', command }
      expect(await openInEditor(editor, home, `${home}/handler.ts`)).toBe(true)
    } finally {
      delete process.env.APPRAISE_TEST_SECRET
    }
    expect((await fs.readFile(path.join(home, 'opened'), 'utf8')).trim()).toBe(`${home} --goto ${home}/handler.ts`)
    expect(await fs.readFile(path.join(home, 'variables'), 'utf8')).not.toContain('hidden')
  })

  it('says so when the editor does not start', async () => {
    const editor = { id: 'vscode' as const, name: 'VS Code', command: path.join(home, 'missing') }
    expect(await openInEditor(editor, home, 'handler.ts')).toBe(false)
  })
})
