import { spawn, type ChildProcess } from 'node:child_process'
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
  return {
    pointerSize: koffi.sizeof('void *'),
    create: kernel.func('void * __stdcall CreateJobObjectW(void *, void *)'),
    limit: kernel.func('int __stdcall SetInformationJobObject(void *, int, void *, uint32_t)'),
    query: kernel.func('int __stdcall QueryInformationJobObject(void *, int, _Out_ uint8_t *, uint32_t, void *)'),
    assign: kernel.func('int __stdcall AssignProcessToJobObject(void *, void *)'),
    terminate: kernel.func('int __stdcall TerminateJobObject(void *, uint32_t)'),
    open: kernel.func('void * __stdcall OpenProcess(uint32_t, int, uint32_t)'),
    close: kernel.func('int __stdcall CloseHandle(void *)'),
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

function limitJob({ limit }: Native, job: unknown) {
  // JobObjectExtendedLimitInformation with KILL_ON_JOB_CLOSE only. Breakaway is never permitted.
  const limits = Buffer.alloc(144)
  limits.writeUInt32LE(0x2000, 16)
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

function createJob(member: ChildProcess): WindowsJob {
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
    limitJob(loaded, job)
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
// two private pipes through untouched and disappears with the target.
const gate = `
const { spawn } = require('node:child_process')
process.once('disconnect', () => process.exit(1))
process.once('message', ({ executable, args }) => {
  const child = spawn(executable, args, { stdio: ['ignore', 'ignore', 'ignore', 3, 4] })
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
    child.send({ executable, args }, () => undefined)
    return { child, job }
  } catch (error) {
    // The gate never received a command, so it is the only process to stop.
    child.kill('SIGKILL')
    throw error
  }
}
