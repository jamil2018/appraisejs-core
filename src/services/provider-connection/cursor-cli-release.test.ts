import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

import { downloadCursorRelease, maxCursorArchiveBytes, resolveCursorRelease } from './cursor-cli-release'

const installer =
  'DOWNLOAD_URL="https://downloads.cursor.com/lab/2026.11.22-e9042b2/${OS}/${ARCH}/agent-cli-package.tar.gz"'
const releaseUrl = 'https://downloads.cursor.com/lab/2026.11.22-e9042b2/darwin/arm64/agent-cli-package.tar.gz'
const digest = 'a'.repeat(64)

afterEach(() => vi.unstubAllGlobals())

it('derives the architecture-specific archive and verifies the vendor checksum format', async () => {
  const fetchRelease = vi
    .fn()
    .mockResolvedValueOnce(new Response(installer))
    .mockResolvedValueOnce(new Response(`${digest}  agent-cli-package.tar.gz\n`))
  vi.stubGlobal('fetch', fetchRelease)
  await expect(resolveCursorRelease('arm64')).resolves.toEqual({ url: releaseUrl, digest })
  expect(fetchRelease.mock.calls.map(([url]) => url)).toEqual(['https://cursor.com/install', `${releaseUrl}.sha256`])
  for (const [, options] of fetchRelease.mock.calls) {
    expect(options).toMatchObject({ redirect: 'error', credentials: 'omit', cache: 'no-store' })
  }
})

it.each([
  installer.replace('downloads.cursor.com', 'downloads.cursor.com.example.com'),
  installer.replace('agent-cli-package.tar.gz', '../../agent-cli-package.tar.gz'),
  installer.replace('e9042b2', 'latest'),
  `${installer}\n${installer}`,
  '<html>not an installer</html>',
])('refuses unsupported installer metadata before fetching a checksum', async body => {
  const fetchRelease = vi.fn(async () => new Response(body))
  vi.stubGlobal('fetch', fetchRelease)
  await expect(resolveCursorRelease('arm64')).rejects.toThrow('metadata is incompatible')
  expect(fetchRelease).toHaveBeenCalledTimes(1)
})

it.each([new Response('missing', { status: 404 }), new Response(`${digest}  another-file\n`)])(
  'requires the checksum for the exact release archive',
  async checksum => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(new Response(installer)).mockResolvedValueOnce(checksum))
    await expect(resolveCursorRelease('arm64')).rejects.toThrow(/release (data|checksum)/)
  },
)

it('downloads to a new private file and rejects an oversized archive', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-cursor-release-test-'))
  const destination = path.join(root, 'archive')
  try {
    const fetchRelease = vi
      .fn()
      .mockResolvedValueOnce(new Response('archive'))
      .mockResolvedValueOnce(new Response('replacement'))
      .mockResolvedValueOnce(
        new Response('too large', { headers: { 'content-length': `${maxCursorArchiveBytes + 1}` } }),
      )
    vi.stubGlobal('fetch', fetchRelease)
    await downloadCursorRelease(releaseUrl, destination)
    await expect(downloadCursorRelease(releaseUrl, destination)).rejects.toThrow('EEXIST')
    await expect(readFile(destination, 'utf8')).resolves.toBe('archive')
    await expect(downloadCursorRelease(releaseUrl, path.join(root, 'large'))).rejects.toThrow('data is unavailable')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
