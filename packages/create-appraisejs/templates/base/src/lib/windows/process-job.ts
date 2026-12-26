import { spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createRequire } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'

// Windows has no process groups. A job object is the equivalent: descendants join it when they
// are created, it can be stopped as one unit, and the kernel reports how many members are left.
// The handle is unnamed and not inheritable, so only this process can stop the job. If this
// process dies, the kernel closes the handle and stops every member.
type Native = ReturnType<typeof loadNative>
let native: Native | undefined

function loadNative() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const kernel = koffi.load('kernel32.dll')
  const security = koffi.load('advapi32.dll')
  const label = koffi.struct({ sid: 'void *', attributes: 'uint32_t' })
  return {
    pointerSize: koffi.sizeof('void *'),
    create: kernel.func('void * __stdcall CreateJobObjectW(void *, void *)'),
    limit: kernel.func('int __stdcall SetInformationJobObject(void *, int, void *, uint32_t)'),
    query: kernel.func('int __stdcall QueryInformationJobObject(void *, int, _Out_ uint8_t *, uint32_t, void *)'),
    assign: kernel.func('int __stdcall AssignProcessToJobObject(void *, void *)'),
    terminate: kernel.func('int __stdcall TerminateJobObject(void *, uint32_t)'),
    open: kernel.func('void * __stdcall OpenProcess(uint32_t, int, uint32_t)'),
    close: kernel.func('int __stdcall CloseHandle(void *)'),
    free: kernel.func('void * __stdcall LocalFree(void *)'),
    openToken: security.func('int __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)'),
    parseSid: security.func('int __stdcall ConvertStringSidToSidW(str16, _Out_ void **)'),
    labelSize: koffi.sizeof(label),
    setLabel: security.func('__stdcall', 'SetTokenInformation', 'int', [
      'void *',
      'int',
      koffi.pointer(label),
      'uint32_t',
    ]),
  }
}

export type WindowsJob = {
  /** Stops every member before returning. Safe to repeat. */
  terminate(): void
  /** Kernel accounting, never a saved PID, decides whether anything is still running. */
  drained(timeoutMs: number): Promise<boolean>
}

function loadedNative(): Native {
  if (process.platform !== 'win32') throw new Error('Windows jobs are unavailable on this host.')
  native ??= loadNative()
  if (native.pointerSize !== 8) throw new Error('Windows jobs require a 64-bit host.')
  return native
}

function limitJob({ limit }: Native, job: unknown, maxProcesses?: number) {
  // JobObjectExtendedLimitInformation with KILL_ON_JOB_CLOSE, and ACTIVE_PROCESS when the caller
  // sets a maximum. Breakaway is never permitted.
  const limits = Buffer.alloc(144)
  limits.writeUInt32LE(maxProcesses ? 0x2008 : 0x2000, 16)
  if (maxProcesses) limits.writeUInt32LE(maxProcesses, 40)
  if (!limit(job, 9, limits, limits.length)) throw new Error('The Windows job could not be limited.')
}

function assignMember({ open, assign, close }: Native, job: unknown, member: ChildProcess) {
  // PROCESS_SET_QUOTA | PROCESS_TERMINATE. Node still holds the live child, so its PID cannot be reused.
  const handle = member.pid && member.exitCode === null ? open(0x0101, 0, member.pid) : null
  if (!handle) throw new Error('The Windows job member is unavailable.')
  try {
    if (!assign(job, handle)) throw new Error('The Windows job member could not be assigned.')
  } finally {
    close(handle)
  }
}

// Windows refuses writes from a low integrity process to anything not labelled for it, whatever the
// access list says. The gate has started nothing yet, and everything it starts inherits the level.
function lowerIntegrity({ open, openToken, parseSid, setLabel, labelSize, close, free }: Native, member: ChildProcess) {
  // PROCESS_QUERY_INFORMATION, then TOKEN_QUERY | TOKEN_ADJUST_DEFAULT.
  const handle = member.pid && member.exitCode === null ? open(0x0400, 0, member.pid) : null
  if (!handle) throw new Error('The Windows job member is unavailable.')
  const token: unknown[] = [null]
  const sid: unknown[] = [null]
  try {
    // TokenIntegrityLevel with SE_GROUP_INTEGRITY and the well-known low label.
    if (
      !openToken(handle, 0x88, token) ||
      !parseSid('S-1-16-4096', sid) ||
      !setLabel(token[0], 25, { sid: sid[0], attributes: 0x20 }, labelSize)
    )
      throw new Error('The Windows job member could not be restricted.')
  } finally {
    if (sid[0]) free(sid[0])
    if (token[0]) close(token[0])
    close(handle)
  }
}

function createJob(member: ChildProcess, maxProcesses?: number): WindowsJob {
  const loaded = loadedNative()
  const { create, query, terminate, close } = loaded
  let job = create(null, null)
  if (!job) throw new Error('The Windows job could not be created.')
  const release = () => {
    if (job) close(job)
    job = null
  }
  const active = () => {
    // JobObjectBasicAccountingInformation. ActiveProcesses is the third of four trailing counters.
    const accounting = Buffer.alloc(48)
    if (!query(job, 1, accounting, accounting.length, null)) throw new Error('The Windows job could not be read.')
    return accounting.readUInt32LE(40)
  }
  try {
    limitJob(loaded, job, maxProcesses)
    assignMember(loaded, job, member)
  } catch (error) {
    release()
    throw error
  }
  return {
    terminate() {
      if (job && !terminate(job, 1)) throw new Error('The Windows job could not be stopped.')
    },
    async drained(timeoutMs) {
      const deadline = Date.now() + timeoutMs
      while (job && active() > 0) {
        if (Date.now() >= deadline) return false
        await delay(25)
      }
      release()
      return true
    },
  }
}

// The gate holds no children until it is in the job, so nothing it starts can escape. It passes the
// target's pipes through untouched and disappears with it.
const gate = `
const { spawn } = require('node:child_process')
process.once('disconnect', () => process.exit(1))
process.once('message', ({ executable, args, options }) => {
  const child = spawn(executable, args, options)
  child.once('error', () => process.exit(1))
  child.once('exit', code => process.exit(code ?? 1))
})
`

/** Start an executable inside a new job, with private pipes on file descriptors 3 and 4. */
export function spawnInWindowsJob(executable: string, args: string[]): { child: ChildProcess; job: WindowsJob } {
  const child = spawn(process.execPath, ['-e', gate], {
    stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe', 'ipc'],
    windowsHide: true,
  })
  child.on('error', () => undefined)
  try {
    const job = createJob(child)
    child.send({ executable, args, options: { stdio: ['ignore', 'ignore', 'ignore', 3, 4] } }, () => undefined)
    return { child, job }
  } catch (error) {
    // The gate never received a command, so it is the only process to stop.
    child.kill('SIGKILL')
    throw error
  }
}

/**
 * Start an executable that cannot start other programs or write outside directories labelled for low
 * integrity. Standard input, output and error are pipes. A caller whose executable needs a helper
 * program raises the limit with maxHelpers, and everything it starts stays confined.
 */
export function spawnConfinedWindowsProcess(
  executable: string,
  args: string[],
  { maxHelpers = 0, ...options }: { cwd: string; env: NodeJS.ProcessEnv; maxHelpers?: number },
): { child: ChildProcessWithoutNullStreams; job: WindowsJob } {
  // Detached means no console. Otherwise Windows can start a console host inside the job, which
  // takes the target's place under the limit whenever it loses the race with the assignment below.
  const noConsole = { detached: true, windowsHide: true }
  const child = spawn(process.execPath, ['-e', gate], {
    ...options,
    ...noConsole,
    stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
  })
  child.on('error', () => undefined)
  try {
    // One for the gate and one for the target. The kernel refuses any more.
    const job = createJob(child, 2 + maxHelpers)
    lowerIntegrity(loadedNative(), child)
    child.send({ executable, args, options: { ...noConsole, stdio: 'inherit' } }, () => undefined)
    return { child: child as ChildProcess as ChildProcessWithoutNullStreams, job }
  } catch (error) {
    child.kill('SIGKILL')
    throw error
  }
}
