import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod'

import type { ActionEditor } from '@/types/action-editor'

// A draft opened in VS Code or Cursor has this file beside its code. While it is there, handler.ts is the latest code.
const LINK_FILE = 'editor.json'
const linkSchema = z.object({ id: z.enum(['vscode', 'cursor']), name: z.string().min(1).max(100) })

// Lets the editor find Playwright's types and read the code the way AppraiseJS checks it.
const typeScriptSettings = {
  compilerOptions: {
    target: 'ES2022',
    module: 'ES2022',
    moduleResolution: 'Bundler',
    strict: true,
    noImplicitAny: false,
    noEmit: true,
    skipLibCheck: true,
    types: [],
  },
  files: ['handler.ts', 'contract.ts'],
}

// Only the code and the types it is written against are for the person to read.
const editorSettings = {
  'files.exclude': Object.fromEntries(
    [
      '.vscode',
      'chat.json',
      'definition.json',
      LINK_FILE,
      'examples.json',
      'handler.mjs',
      'manifest.json',
      'tsconfig.json',
    ].map(name => [name, true]),
  ),
}

async function readIfPresent(file: string) {
  try {
    return await readFile(file, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

export async function readEditorLink(directory: string): Promise<ActionEditor | null> {
  const text = await readIfPresent(path.join(directory, LINK_FILE))
  if (text === null) return null
  try {
    return linkSchema.parse(JSON.parse(text))
  } catch {
    return null
  }
}

export async function linkEditor(directory: string, { id, name }: ActionEditor) {
  await writeFile(path.join(directory, 'tsconfig.json'), `${JSON.stringify(typeScriptSettings, null, 2)}\n`)
  await mkdir(path.join(directory, '.vscode'), { recursive: true })
  await writeFile(path.join(directory, '.vscode', 'settings.json'), `${JSON.stringify(editorSettings, null, 2)}\n`)
  await writeFile(path.join(directory, LINK_FILE), JSON.stringify({ id, name }), { mode: 0o600 })
}

export function unlinkEditor(directory: string) {
  return rm(path.join(directory, LINK_FILE), { force: true })
}

/** The code as last saved in the linked editor. An empty file is one the editor is still writing. */
export async function readLinkedHandler(directory: string) {
  if (!(await readEditorLink(directory))) return null
  return (await readIfPresent(path.join(directory, 'handler.ts'))) || null
}
