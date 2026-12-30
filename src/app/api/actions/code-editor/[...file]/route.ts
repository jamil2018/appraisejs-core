import { readFile } from 'node:fs/promises'
import path from 'node:path'

const contentTypes: Record<string, string> = {
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ttf': 'font/ttf',
}

/** Serves the installed copy of the code editor, so it works offline and nothing is loaded from the internet. */
export async function GET(_request: Request, { params }: { params: Promise<{ file: string[] }> }) {
  const { file } = await params
  const root = path.join(process.cwd(), 'node_modules', 'monaco-editor', 'min', 'vs')
  const target = path.resolve(root, ...file)
  const contentType = contentTypes[path.extname(target)]
  if (!contentType || !target.startsWith(root + path.sep)) return new Response(null, { status: 404 })
  try {
    return new Response(new Uint8Array(await readFile(target)), {
      headers: { 'cache-control': 'private, max-age=86400', 'content-type': contentType },
    })
  } catch {
    return new Response(null, { status: 404 })
  }
}
