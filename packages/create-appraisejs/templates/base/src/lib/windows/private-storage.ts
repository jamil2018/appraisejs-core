import { createRequire } from 'node:module'
import path from 'node:path'

// Windows has no uid or mode bits. The equivalent of 0700/0600 is an access list whose only
// entry is the current user. Compare the whole security descriptor instead of looking for
// known bad entries, so an unexpected owner, group or inherited rule is always refused.
type Native = ReturnType<typeof loadNative>
type Kind = 'directory' | 'file'

const ownerAndDacl = 0x1 | 0x4
const administrators = 'S-1-5-32-544'

function loadNative() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const kernel = koffi.load('kernel32.dll')
  const security = koffi.load('advapi32.dll')
  const attributes = koffi.struct({ length: 'uint32_t', descriptor: 'void *', inherit: 'int' })
  return {
    koffi,
    attributesSize: koffi.sizeof(attributes),
    attributesPointer: koffi.pointer(attributes),
    lastError: kernel.func('uint32_t __stdcall GetLastError()'),
    localFree: kernel.func('void * __stdcall LocalFree(void *)'),
    closeHandle: kernel.func('int __stdcall CloseHandle(void *)'),
    currentProcess: kernel.func('void * __stdcall GetCurrentProcess()'),
    createDirectory: kernel.func('__stdcall', 'CreateDirectoryW', 'int', ['str16', koffi.pointer(attributes)]),
    openToken: security.func('int __stdcall OpenProcessToken(void *, uint32_t, _Out_ void **)'),
    tokenInformation: security.func(
      'int __stdcall GetTokenInformation(void *, int, _Out_ uint8_t *, uint32_t, _Out_ uint32_t *)',
    ),
    sidToString: security.func('int __stdcall ConvertSidToStringSidW(void *, _Out_ void **)'),
    namedSecurity: security.func(
      'uint32_t __stdcall GetNamedSecurityInfoW(str16, int, uint32_t, void *, void *, void *, void *, _Out_ void **)',
    ),
    toSddl: security.func(
      'int __stdcall ConvertSecurityDescriptorToStringSecurityDescriptorW(void *, uint32_t, uint32_t, _Out_ void **, void *)',
    ),
    fromSddl: security.func(
      'int __stdcall ConvertStringSecurityDescriptorToSecurityDescriptorW(str16, uint32_t, _Out_ void **, void *)',
    ),
  }
}

let native: Native | undefined
let userSid: string | undefined

function api() {
  if (process.platform !== 'win32') throw new Error('Windows access control is unavailable on this host.')
  return (native ??= loadNative())
}

function takeString(pointer: unknown) {
  const { koffi, localFree } = api()
  try {
    return koffi.decode(pointer, 'char16_t', -1) as string
  } finally {
    localFree(pointer)
  }
}

function currentUserSid() {
  if (userSid) return userSid
  const { koffi, openToken, currentProcess, tokenInformation, sidToString, closeHandle } = api()
  const token: unknown[] = [null]
  // TOKEN_QUERY, then TokenUser. The buffer starts with a pointer to the SID stored inside it.
  if (!openToken(currentProcess(), 0x8, token)) throw new Error('The Windows user could not be identified.')
  try {
    const user = Buffer.alloc(256)
    if (!tokenInformation(token[0], 1, user, user.length, [0]))
      throw new Error('The Windows user could not be identified.')
    const text: unknown[] = [null]
    if (!sidToString(koffi.decode(user, 'void *'), text)) throw new Error('The Windows user could not be identified.')
    return (userSid = takeString(text[0]))
  } finally {
    closeHandle(token[0])
  }
}

function withDescriptor<T>(sddl: string, run: (descriptor: unknown) => T) {
  const { fromSddl, localFree } = api()
  const descriptor: unknown[] = [null]
  if (!fromSddl(sddl, 1, descriptor, null)) throw new Error('The Windows access rule is invalid.')
  try {
    return run(descriptor[0])
  } finally {
    localFree(descriptor[0])
  }
}

function describe(descriptor: unknown) {
  const text: unknown[] = [null]
  if (!api().toSddl(descriptor, 1, ownerAndDacl, text, null))
    throw new Error('The Windows access rule could not be read.')
  return takeString(text[0])
}

const directoryRule = (sid: string) => `O:${sid}D:P(A;OICI;FA;;;${sid})`

// Windows abbreviates some SIDs, so round-trip the expected rule through the same conversion.
function acceptedRules(kind: Kind) {
  const sid = currentUserSid()
  const rules =
    kind === 'directory'
      ? [directoryRule(sid)]
      : // Files inherit the directory rule. An elevated process owns new files as Administrators,
        // which can already take ownership of any file, just as root can on Unix.
        [sid, administrators].flatMap(owner => [`O:${owner}D:(A;ID;FA;;;${sid})`, `O:${owner}D:AI(A;ID;FA;;;${sid})`])
  return new Set(rules.map(rule => withDescriptor(rule, describe)))
}

/** True only when the current user owns the entry and nobody else has access to it. */
export function isWindowsPrivate(filename: string, kind: Kind): boolean {
  const { namedSecurity, localFree } = api()
  if (!path.isAbsolute(filename)) return false
  const descriptor: unknown[] = [null]
  // SE_FILE_OBJECT. A missing entry or a volume without access control is never private.
  // The namespaced form also reaches paths beyond the 260 characters that Windows otherwise allows.
  if (namedSecurity(path.toNamespacedPath(filename), 1, ownerAndDacl, null, null, null, null, descriptor) !== 0)
    return false
  try {
    return acceptedRules(kind).has(describe(descriptor[0]))
  } finally {
    localFree(descriptor[0])
  }
}

// Lets a low integrity process of the same user write here. The access list still admits nobody else.
const lowIntegrity = 'S:(ML;OICI;NW;;;LW)'

/** Create a directory that is private from its first moment. Existing directories are never changed. */
export function createWindowsPrivateDirectory(
  directory: string,
  options: { writableAtLowIntegrity?: boolean } = {},
): 'created' | 'exists' {
  const { createDirectory, lastError, attributesSize } = api()
  if (!path.isAbsolute(directory)) throw new Error('A private Windows directory needs an absolute path.')
  const rule = directoryRule(currentUserSid()) + (options.writableAtLowIntegrity ? lowIntegrity : '')
  return withDescriptor(rule, descriptor => {
    if (createDirectory(path.toNamespacedPath(directory), { length: attributesSize, descriptor, inherit: 0 }))
      return 'created'
    // ERROR_ALREADY_EXISTS. The caller still has to verify what is there.
    if (lastError() === 183) return 'exists'
    throw new Error('The private Windows directory could not be created.')
  })
}
