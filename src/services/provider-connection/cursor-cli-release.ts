import { createWriteStream } from 'node:fs'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const downloadOrigin = 'https://downloads.cursor.com'
const release = String.raw`https:\/\/downloads\.cursor\.com\/lab\/(\d{4}\.\d{2}\.\d{2}-[a-f0-9]{7,40})\/`

// Each platform has its own installer, which names the current version in its own syntax.
const distributions = {
  darwin: {
    installer: 'https://cursor.com/install',
    declaration: /^\s*DOWNLOAD_URL\s*=/gm,
    assignment: new RegExp(
      String.raw`^DOWNLOAD_URL="${release}\$\{OS\}\/\$\{ARCH\}\/agent-cli-package\.tar\.gz"\r?$`,
      'm',
    ),
    archive: 'agent-cli-package.tar.gz',
  },
  windows: {
    installer: 'https://cursor.com/install?win32=true',
    declaration: /^\s*\$downloadUrl\s*=/gim,
    assignment: new RegExp(String.raw`^\$downloadUrl = '${release}'\r?$`, 'm'),
    archive: 'agent-cli-package.zip',
  },
}
export type CursorPlatform = keyof typeof distributions

export const maxCursorArchiveBytes = 512 * 1024 * 1024

export function cursorReleaseArchitecture(arch: string): 'arm64' | 'x64' | undefined {
  if (arch === 'arm64') return 'arm64'
  if (arch === 'x64') return 'x64'
}

async function releaseBody(url: string, maxBytes: number, timeout: number) {
  const response = await fetch(url, {
    redirect: 'error',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
  })
  if (response.status !== 200 || !response.body || Number(response.headers.get('content-length')) > maxBytes) {
    await response.body?.cancel()
    throw new Error('Grok Build release data is unavailable.')
  }
  return response.body
}

async function* bodyChunks(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader()
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return
      yield value
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

async function releaseText(url: string, maxBytes: number) {
  const stream = await releaseBody(url, maxBytes, 8_000)
  const chunks: Uint8Array[] = []
  let bytes = 0
  for await (const chunk of bodyChunks(stream)) {
    bytes += chunk.byteLength
    if (bytes > maxBytes) throw new Error('Grok Build release metadata is too large.')
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

export async function resolveCursorRelease(platform: CursorPlatform, arch: 'arm64' | 'x64') {
  const { installer: installerUrl, declaration, assignment, archive } = distributions[platform]
  // The vendor installer is read as text. Use only its version and reconstruct the URL.
  const installer = await releaseText(installerUrl, 64 * 1024)
  const version = installer.match(assignment)?.[1]
  if (installer.match(declaration)?.length !== 1 || !version)
    throw new Error('Grok Build release metadata is incompatible.')
  const url = `${downloadOrigin}/lab/${version}/${platform}/${arch}/${archive}`
  const [digest, name, ...rest] = (await releaseText(`${url}.sha256`, 256)).trimEnd().split(/[ \t]+\*?/)
  if (!digest || !/^[a-f0-9]{64}$/.test(digest) || name !== archive || rest.length)
    throw new Error('Grok Build release checksum is incompatible.')
  return { url, digest }
}

export async function downloadCursorRelease(url: string, destination: string) {
  const stream = await releaseBody(url, maxCursorArchiveBytes, 90_000)
  let bytes = 0
  await pipeline(
    Readable.from(bodyChunks(stream), { objectMode: false }),
    new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        bytes += chunk.length
        if (bytes > maxCursorArchiveBytes) callback(new Error('Grok Build CLI archive is too large.'))
        else callback(null, chunk)
      },
    }),
    createWriteStream(destination, { flags: 'wx', mode: 0o600 }),
  )
}
