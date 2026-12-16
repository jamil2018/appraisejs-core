// Only the supervisor holds this unnamed, non-inheritable job handle. Its children inherit
// membership. No caller can recover authority from a saved PID, including after a crash.
import koffi from 'koffi'

const basic = koffi.struct({
  perProcessTime: 'int64_t',
  perJobTime: 'int64_t',
  flags: 'uint32_t',
  minWorkingSet: 'size_t',
  maxWorkingSet: 'size_t',
  activeLimit: 'uint32_t',
  affinity: 'uintptr_t',
  priority: 'uint32_t',
  scheduling: 'uint32_t',
})
const limits = koffi.struct({
  basic,
  ioCounters: koffi.array('uint64_t', 6),
  memory: koffi.array('size_t', 4),
})
const accounting = koffi.struct({
  times: koffi.array('int64_t', 4),
  pageFaults: 'uint32_t',
  total: 'uint32_t',
  active: 'uint32_t',
  terminated: 'uint32_t',
})

export function ownWindowsJob(kernel = koffi.load('kernel32.dll')) {
  const create = kernel.func('void * __stdcall CreateJobObjectW(void *, void *)')
  const set = kernel.func('int __stdcall SetInformationJobObject(void *, int, void *, uint32_t)')
  const query = kernel.func('int __stdcall QueryInformationJobObject(void *, int, void *, uint32_t, void *)')
  const assign = kernel.func('int __stdcall AssignProcessToJobObject(void *, void *)')
  const self = kernel.func('void * __stdcall GetCurrentProcess()')
  const job = create(null, null)
  const info = Buffer.alloc(koffi.sizeof(limits))
  // JobObjectExtendedLimitInformation, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE. Never permit breakaway.
  info.writeUInt32LE(0x2000, koffi.offsetof(basic, 'flags'))
  if (!job || !set(job, 9, info, info.length) || !assign(job, self())) throw new Error('Job assignment failed.')
  function drained() {
    const state = Buffer.alloc(koffi.sizeof(accounting))
    if (!query(job, 1, state, state.length, null)) throw new Error('Job accounting failed.')
    const active = state.readUInt32LE(koffi.offsetof(accounting, 'active'))
    if (!active) throw new Error('Job lost its supervisor.')
    return active === 1
  }
  if (!drained()) throw new Error('Job was not empty before spawn.')
  return drained
}
