import { loader } from '@monaco-editor/react'

export async function prepareLocalEditor() {
  const monaco = await import('monaco-editor')
  globalThis.MonacoEnvironment ??= {
    getWorker(_id, label) {
      if (label === 'typescript' || label === 'javascript')
        return new Worker(new URL('monaco-editor/language/typescript/ts.worker.js', import.meta.url), {
          type: 'module',
        })
      return new Worker(new URL('monaco-editor/editor/editor.worker.js', import.meta.url), { type: 'module' })
    },
  }
  loader.config({ monaco })
}
