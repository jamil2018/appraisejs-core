import { spawn, execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import os from 'node:os'
const require = createRequire(import.meta.url)
const { Entry } = require('@napi-rs/keyring')
const exe = path.resolve('node_modules/@anthropic-ai/claude-code-win32-x64/claude.exe')
const koffiPath = require.resolve('koffi'), keyringPath = require.resolve('@napi-rs/keyring')
const root = mkdtempSync(path.join(os.homedir(), 'probe-'))
const log = (...a) => console.log(...a)

const gate = `
const { spawn } = require('node:child_process')
process.once('message', ({ executable, args, limit, low, koffi: kp }) => {
  const koffi = require(kp), k = koffi.load('kernel32.dll'), a = koffi.load('advapi32.dll')
  if (low) {
    const cur = k.func('void * __stdcall GetCurrentProcess()'), open = a.func('int __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)')
    const from = a.func('int __stdcall ConvertStringSidToSidW(str16, _Out_ void **)')
    const label = koffi.struct({ sid: 'void *', attributes: 'uint32_t' })
    const set = a.func('__stdcall', 'SetTokenInformation', 'int', ['void *', 'int', koffi.pointer(label), 'uint32_t'])
    const t = [null], s = [null]
    if (!open(cur(), 0x88, t) || !from('S-1-16-4096', s)) { console.error('low open failed'); process.exit(90) }
    if (!set(t[0], 25, { sid: s[0], attributes: 0x20 }, koffi.sizeof(label))) { console.error('low set failed'); process.exit(91) }
  }
  if (limit) {
    const job = k.func('void * __stdcall CreateJobObjectW(void *, void *)')(null, null)
    const b = Buffer.alloc(144); b.writeUInt32LE(0x2000 | 0x8, 16); b.writeUInt32LE(limit, 40)
    if (!k.func('int __stdcall SetInformationJobObject(void *, int, void *, uint32_t)')(job, 9, b, 144)) process.exit(92)
    if (!k.func('int __stdcall AssignProcessToJobObject(void *, void *)')(job, k.func('void * __stdcall GetCurrentProcess()')())) process.exit(93)
  }
  const c = spawn(executable, args, { stdio: ['inherit', 'inherit', 'inherit'], windowsHide: true })
  c.once('error', e => { console.error('SPAWN ' + e.code); process.exit(1) })
  c.once('exit', code => { process.disconnect(); process.exit(code ?? 1) })
})`
function run(name, executable, args, { limit = 0, low = false, env = {}, input = '', timeout = 40000, show = 700 } = {}) {
  return new Promise(resolve => {
    const start = Date.now()
    const c = spawn(process.execPath, ['-e', gate], { cwd: root, env, stdio: ['pipe', 'pipe', 'pipe', 'ipc'], windowsHide: true })
    let out = '', err = ''
    c.stdout.on('data', d => (out += d)); c.stderr.on('data', d => (err += d)); c.stdin.on('error', () => {})
    c.send({ executable, args, limit, low, koffi: koffiPath }); c.stdin.end(input)
    const t = setTimeout(() => { log('TIMEOUT'); execFileSync('taskkill', ['/PID', String(c.pid), '/T', '/F']) }, timeout)
    c.once('close', code => { clearTimeout(t); log(`\n### ${name} exit=${code} ${Date.now() - start}ms\nOUT ${out.slice(0, show)}\nERR ${err.slice(0, 500)}`); resolve({ code, out }) })
  })
}
const label = (d, l) => log(execFileSync('icacls', [d, '/setintegritylevel', l]).toString().split('\n')[0])

log(execFileSync('powershell.exe', ['-NoProfile', '-Command', `Get-AuthenticodeSignature '${exe}' | Format-List Status,StatusMessage; (Get-AuthenticodeSignature '${exe}').SignerCertificate | Format-List Subject,Issuer; (Get-AuthenticodeSignature '${path.resolve('node_modules/@anthropic-ai/claude-code-win32-x64/package.json')}').Status`], { env: { SystemRoot: process.env.SystemRoot, PSModulePath: process.env.SystemRoot + '\\System32\\WindowsPowerShell\\v1.0\\Modules' } }).toString())

const profile = path.join(root, 'profile'), scratch = path.join(root, 'scratch')
mkdirSync(profile); mkdirSync(scratch)
const seen = []
const relay = createServer((_, r) => { seen.push('HTTP'); r.writeHead(405).end() })
relay.on('connect', (q, s) => { seen.push(q.url); s.on('error', () => {}); s.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n') })
await new Promise(r => relay.listen(0, '127.0.0.1', r))
const base = { SystemRoot: process.env.SystemRoot, USERPROFILE: root, LOCALAPPDATA: scratch, APPDATA: scratch, TEMP: scratch, TMP: scratch, USERNAME: process.env.USERNAME, CLAUDE_CONFIG_DIR: profile, CLAUDE_CODE_TMPDIR: scratch, DISABLE_AUTOUPDATER: '1', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', PATH: `${process.env.SystemRoot}\\System32` }
const cred = { ...base, CLAUDE_CODE_FORCE_WINDOWS_CREDMAN: '1' }
const net = { HTTPS_PROXY: `http://127.0.0.1:${relay.address().port}` }

// Vault and child behaviour per containment level
const vault = `const {Entry}=require(${JSON.stringify(keyringPath)});const e=new Entry('appraise-probe','x');try{e.setPassword('v');console.log('set+get',e.getPassword());e.deletePassword()}catch(x){console.log('VAULT ERR '+x.message)};const cp=require('child_process').spawnSync('cmd.exe',['/c','echo child']);console.log('child',cp.error?cp.error.code:String(cp.stdout));try{require('fs').writeFileSync(${JSON.stringify(path.join(root, 'outside.txt'))},'x');console.log('outside write OK')}catch(x){console.log('outside write',x.code)}`
await run('vault plain', process.execPath, ['-e', vault], { env: base })
await run('vault limit2', process.execPath, ['-e', vault], { env: base, limit: 2 })
await run('vault low limit2', process.execPath, ['-e', vault], { env: base, limit: 2, low: true })

const { limit } = { limit: 2 }
await run('version limit', exe, ['--version'], { env: cred, limit })
await run('status none, file mode', exe, ['auth', 'status'], { env: base, limit })
await run('status none, credman', exe, ['auth', 'status'], { env: cred, limit })
const fake = { claudeAiOauth: { accessToken: 'sk-ant-oat01-probe', refreshToken: 'sk-ant-ort01-probe', expiresAt: Date.now() + 3600e3, scopes: ['user:inference', 'user:profile'], subscriptionType: 'max' } }
writeFileSync(path.join(profile, '.credentials.json'), JSON.stringify(fake))
await run('status fake file, credman on', exe, ['auth', 'status'], { env: cred, limit })
log('profile', readdirSync(profile), execFileSync('cmdkey', ['/list']).toString().match(/Claude.*/g))
rmSync(path.join(profile, '.credentials.json'), { recursive: true, force: true })
mkdirSync(path.join(profile, '.credentials.json'))
await run('status blocked by directory', exe, ['auth', 'status'], { env: cred, limit })
const suffix = createHash('sha256').update(profile).digest('hex').slice(0, 8)
const service = `Claude Code-credentials-${suffix}`
for (const [n, make] of [['set', () => new Entry(service, 'claude-code-user').setPassword(JSON.stringify(fake))], ['target', () => Entry.withTarget(`${service}/claude-code-user`, service, 'claude-code-user').setSecret(Buffer.from(JSON.stringify(fake)))]]) {
  try { make() } catch (e) { log(n, e.message) }
  log(n, execFileSync('cmdkey', ['/list']).toString().match(/.*Claude.*/g))
  await run('status credman seeded ' + n, exe, ['auth', 'status'], { env: cred, limit })
  await run('status credman seeded, flag off ' + n, exe, ['auth', 'status'], { env: base, limit })
}
label(profile, '(OI)(CI)L'); label(scratch, '(OI)(CI)L')
await run('status low', exe, ['auth', 'status'], { env: cred, limit, low: true })
const iso = ['--safe-mode', '--tools', '', '--disallowedTools', 'mcp__*', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--permission-mode', 'dontAsk', '--no-chrome']
for (const low of [false, true]) {
  await run('models low=' + low, exe, ['--print', '--verbose', '--input-format', 'stream-json', '--output-format', 'stream-json', ...iso, '--no-session-persistence'], { env: { ...cred, ...net }, limit, low, input: JSON.stringify({ type: 'control_request', request_id: 'appraise-models', request: { subtype: 'initialize' } }) + '\n' })
  log('relay', seen.splice(0))
  await run('print low=' + low, exe, ['--print', '--output-format', 'json', ...iso, '--session-id', crypto.randomUUID()], { env: { ...cred, ...net }, limit, low, input: 'hello', timeout: 90000 })
  log('relay', seen.splice(0))
}
await run('logout', exe, ['auth', 'logout'], { env: cred, limit })
log(readdirSync(profile), execFileSync('cmdkey', ['/list']).toString().match(/.*Claude.*/g))
process.exit(0)
