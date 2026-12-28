import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GET, HEAD } from '../../src/app/api/launcher/route'
import { probeWorkspace, workspaceBinding } from './launcher.mjs'
import { macScript, windowsCommand } from './shortcut.mjs'

const fixtures: string[] = []
function project() {
  const parent = mkdtempSync(path.join(tmpdir(), 'appraise-'))
  fixtures.push(parent)
  const root = path.join(parent, "Sam's Hub & $HOME")
  mkdirSync(path.join(root, 'prisma'), { recursive: true })
  writeFileSync(path.join(root, '.env'), 'DATABASE_URL="file:./dev.db"')
  writeFileSync(path.join(root, 'prisma/dev.db'), 'fixture')
  return root
}

afterEach(() => {
  vi.unstubAllEnvs()
  for (const folder of fixtures.splice(0)) rmSync(folder, { recursive: true, force: true })
})

describe('project launcher', () => {
  it('separates same-name hubs and refuses missing or replaced storage', () => {
    const root = project()
    const original = workspaceBinding(root, {}).workspace
    expect(workspaceBinding(project(), {}).workspace).not.toBe(original)
    const db = path.join(root, 'prisma/dev.db')
    renameSync(db, db + '.bak')
    expect(() => workspaceBinding(root, {})).toThrow()
    writeFileSync(db, 'replacement')
    expect(workspaceBinding(root, {}).workspace).not.toBe(original)
  })

  it('binds the exact SQLite path selected by the preflight independently of ambient settings', () => {
    const root = project()
    vi.stubEnv('DATABASE_URL', 'file:./other.db')
    writeFileSync(path.join(root, 'prisma/other.db'), 'different fixture')
    const expected = workspaceBinding(root, {})
    expect(expected.url).toBe('file:' + path.join(root, 'prisma/dev.db'))
    expect(workspaceBinding(root, process.env).workspace).not.toBe(expected.workspace)
  })

  it('uses a passive HEAD, rejects a different listener and rechecks the browser handoff', async () => {
    vi.stubEnv('APPRAISE_LAUNCH_WORKSPACE', 'ours')
    const requests: string[] = []
    const server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`)
      const response = HEAD()
      res.writeHead(response.status, Object.fromEntries(response.headers)).end()
    }).listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')
    try {
      await expect(probeWorkspace('ours', address.port)).resolves.toBe(true)
      await expect(probeWorkspace('other', address.port)).rejects.toThrow('Cannot verify')
      expect(requests).toEqual(['HEAD /api/launcher', 'HEAD /api/launcher'])
      const request = new Request('http://127.0.0.1/api/launcher?workspace=ours')
      expect(GET(request).headers.get('location')).toBe('/')
      vi.stubEnv('APPRAISE_LAUNCH_WORKSPACE', 'other')
      expect(GET(request).status).toBe(409)
    } finally {
      server.close()
    }
  })

  it('treats a silent occupied port as unavailable, never as permission to start', async () => {
    const server = createServer().listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test port')
    try {
      await expect(probeWorkspace('ours', address.port, 100)).rejects.toThrow('Cannot verify')
    } finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it.skipIf(process.platform === 'win32')(
    'checks the marker before executing the Mac shell payload and fails closed after a move',
    () => {
      const root = project()
      mkdirSync(path.join(root, '.appraisejs'))
      const marker = path.join(root, '.appraisejs/launcher.id')
      writeFileSync(marker, 'original')
      const script = macScript(root, '/bin/echo', 'original', 'binding')
      expect(script).toContain('display alert')
      const command = JSON.parse(script.split('do shell script ')[1].split('\n')[0])
      const run = () => spawnSync('/bin/sh', ['-c', command], { encoding: 'utf8' })
      expect(run().stdout.trim()).toBe('scripts/launcher.mjs open binding')
      writeFileSync(marker, 'different')
      expect(run().status).not.toBe(0)
      renameSync(root, root + '.moved')
      expect(run().status).not.toBe(0)
    },
  )

  it('quotes Windows paths as literal data and gives GUI recovery guidance', () => {
    const command = windowsCommand("C:\\Sam's $hub [1]", 'C:\\Program Files\\node.exe', 'id', 'binding')
    expect(command).toContain("Set-Location -LiteralPath 'C:\\Sam''s $hub [1]'")
    expect(command.indexOf('launcher.id')).toBeLessThan(command.indexOf('scripts/launcher.mjs'))
    expect(command).toContain("& 'C:\\Program Files\\node.exe' scripts/launcher.mjs open binding")
    expect(command).toContain('Popup(')
    expect(command).toContain('npm run launcher -- install')
  })
})
