import type { BriefFile } from './record-context'

export const briefFileAccept = '.txt,.md,.json'

export async function readBriefFile(file: File): Promise<BriefFile> {
  if (!/\.(txt|md|json)$/i.test(file.name)) throw new Error('Choose a .txt, .md, or .json file.')
  if (!file.size || file.size > 6_000 || file.name.length > 128)
    throw new Error('Choose a text file up to 6 KB with a short name.')
  const content = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('The selected file could not be read.'))
    reader.onabort = () => reject(new Error('The selected file could not be read.'))
    reader.readAsText(file, 'utf-8')
  })
  if (!content.trim() || content.length > 6_000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(content))
    throw new Error('Choose a readable text file up to 6 KB.')
  return { name: file.name, content }
}
