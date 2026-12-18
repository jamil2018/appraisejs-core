import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { expect, it, vi } from 'vitest'

vi.mock('node:os', async importOriginal => ({
  ...(await importOriginal<typeof import('node:os')>()),
  platform: () => 'darwin',
  arch: () => 'arm64',
}))

vi.mock('./cursor-profile', async original => ({
  ...(await original<typeof import('./cursor-profile')>()),
  withEncryptedCursorProfile: async (run: (profile: string) => Promise<unknown>) => {
    const profile = await mkdtemp(path.join(tmpdir(), 'appraise-test-profile-'))
    try {
      return await run(profile)
    } finally {
      await rm(profile, { recursive: true, force: true })
    }
  },
}))
vi.mock('./claude-code-egress', () => ({
  openProviderLookupEgress: async () => ({ port: 12345, proxy: 'http://localhost:12345', close: vi.fn() }),
}))

vi.mock('./cursor-process', () => ({
  startCursorCommand: vi.fn(() => {
    const child = Object.assign(new EventEmitter(), {
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    })
    child.stdin.once('data', () => {
      queueMicrotask(() => child.stdout.write('{"jsonrpc":"2.0","id":1,"result":{"protocolVersion":1}}\n'))
    })
    return {
      child,
      stop: () => {
        child.stdout.end()
        child.emit('close')
      },
    }
  }),
}))

import { prepareCursorSignIn, resolveCursorCli, stageCursorRelease } from './cursor-cli'
import { startCursorCommand } from './cursor-process'

it('verifies once for concurrent callers, rejects a bad update, and adopts a compatible release after retry', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'appraise-cursor-upgrade-test-'))
  vi.stubEnv('HOME', root)
  vi.stubEnv('APPRAISE_CURSOR_CLI_ARCHIVE', undefined)
  vi.stubEnv('APPRAISE_CURSOR_CLI_SHA256', undefined)
  let now = Date.now()
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
  const stage = path.join(root, 'dist-package')
  const archivePath = path.join(root, 'cursor.tar.gz')

  async function createRelease(entry: string) {
    await writeFile(path.join(stage, 'index.js'), entry)
    execFileSync('/usr/bin/tar', ['-czf', archivePath, '-C', root, 'dist-package'])
    const bytes = await readFile(archivePath)
    return { bytes, digest: createHash('sha256').update(bytes).digest('hex') }
  }

  try {
    await mkdir(stage)
    await writeFile(path.join(stage, 'node'), 'test executable', { mode: 0o700 })
    let version = '2026.11.22-e9042b2'
    let release = await createRelease('test ACP v1')
    let checksum = release.digest
    const fetchRelease = vi.fn(async (url: string) => {
      if (url === 'https://cursor.com/install') {
        return new Response(
          `DOWNLOAD_URL="https://downloads.cursor.com/lab/${version}/\${OS}/\${ARCH}/agent-cli-package.tar.gz"\n`,
        )
      }
      if (url.endsWith('.sha256')) return new Response(`${checksum}  agent-cli-package.tar.gz\n`)
      return new Response(new Uint8Array(release.bytes))
    })
    vi.stubGlobal('fetch', fetchRelease)

    prepareCursorSignIn()
    expect(fetchRelease).toHaveBeenCalledOnce()
    const [first, concurrent] = await Promise.all([resolveCursorCli(), resolveCursorCli()])
    expect(first).toBeDefined()
    expect(concurrent).toBeDefined()
    prepareCursorSignIn()
    expect(await resolveCursorCli()).toBeDefined()
    expect(fetchRelease).toHaveBeenCalledTimes(3)
    expect(startCursorCommand).toHaveBeenCalledTimes(1)

    now += 6 * 60 * 60_000 + 1
    version = '2026.11.29-cf2ee38'
    release = await createRelease('compatible ACP upgrade')
    checksum = '0'.repeat(64)
    await expect(resolveCursorCli()).resolves.toBeUndefined()
    expect(startCursorCommand).toHaveBeenCalledTimes(1)

    checksum = release.digest
    now += 30_001
    await expect(resolveCursorCli()).resolves.toBeDefined()
    expect(startCursorCommand).toHaveBeenCalledTimes(2)
    await expect(first?.auth('status')).rejects.toThrow('CLI changed before the operation started')
    const current = await resolveCursorCli()
    const folders = new Set<string>()
    for (const options of [undefined, { journey: true as const }]) {
      await current!.lookup(
        async (_child, cwd) => {
          const [, exe, args, launch] = vi.mocked(startCursorCommand).mock.calls.at(-1)!
          expect(exe).toBe('/usr/bin/sandbox-exec')
          expect(launch.cwd).toBe(cwd)
          expect(path.basename(cwd)).toMatch(/^appraise-cursor-/)
          expect(cwd).not.toBe(process.cwd())
          folders.add(cwd)
          expect(args).toContain('SCRATCH=' + cwd)
          expect(args.slice(-4)).toEqual(['--trust', '--mode', 'ask', 'acp'])
          const policy = JSON.parse(await readFile(path.join(cwd, '.cursor', 'cli.json'), 'utf8'))
          expect(policy.permissions.allow).toEqual([])
          expect(policy.permissions.deny).toEqual(
            expect.arrayContaining(['Shell(*)', 'Read(**)', 'Write(**)', 'Mcp(*:*)']),
          )
        },
        new AbortController().signal,
        options,
      )
    }
    expect(folders.size).toBe(2)
    for (const folder of folders)
      await expect(readFile(path.join(folder, '.cursor', 'cli.json'))).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    clock.mockRestore()
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})

it('reuses verified archive bytes, repairs corruption and rejects an invalid replacement', async () => {
  const home = await mkdtemp(path.join(tmpdir(), 'grok-cache-'))
  const file = path.join(home, '.appraise-cursor-cli-cache', 'release.tar.gz')
  const bytes = 'synthetic vendor release'
  const digest = createHash('sha256').update(bytes).digest('hex')
  const fetchRelease = vi.fn(async () => new Response(bytes))
  vi.stubGlobal('fetch', fetchRelease)
  const stage = (dest: string, expected = digest) =>
    stageCursorRelease('https://downloads.cursor.com/test', expected, path.join(home, dest), home)
  try {
    await stage('first')
    await stage('second')
    expect(fetchRelease).toHaveBeenCalledOnce()
    expect(await readFile(path.join(home, 'second'), 'utf8')).toBe(bytes)
    await writeFile(file, 'corrupted')
    await stage('third')
    expect(fetchRelease).toHaveBeenCalledTimes(2)
    expect(await readFile(file, 'utf8')).toBe(bytes)
    await expect(stage('fourth', '0'.repeat(64))).rejects.toThrow('verification failed')
    expect(fetchRelease).toHaveBeenCalledTimes(3)
    expect(await readFile(file, 'utf8')).toBe(bytes)
  } finally {
    vi.unstubAllGlobals()
    await rm(home, { recursive: true, force: true })
  }
})
