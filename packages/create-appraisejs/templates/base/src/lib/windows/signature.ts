import { createRequire } from 'node:module'

// Asks Windows itself whether a file carries a trusted, intact Authenticode signature, then reads the
// organization from the certificate that signed it.
type Native = ReturnType<typeof loadNative>
let native: Native | undefined

const verifyFile = {
  Data1: 0x00aac56b,
  Data2: 0xcd44,
  Data3: 0x11d0,
  Data4: [0x8c, 0xc2, 0x00, 0xc0, 0x4f, 0xc2, 0x95, 0xee],
}
const organizationName = '2.5.4.10'

function loadNative() {
  const koffi = createRequire(import.meta.url)('koffi') as typeof import('koffi')
  const trust = koffi.load('wintrust.dll')
  const crypt = koffi.load('crypt32.dll')
  const guid = koffi.struct({ Data1: 'uint32_t', Data2: 'uint16_t', Data3: 'uint16_t', Data4: 'uint8_t [8]' })
  const file = koffi.struct({ size: 'uint32_t', path: 'str16', handle: 'void *', subject: 'void *' })
  const data = koffi.struct({
    size: 'uint32_t',
    policy: 'void *',
    sip: 'void *',
    interface: 'uint32_t',
    revocation: 'uint32_t',
    union: 'uint32_t',
    file: koffi.pointer(file),
    action: 'uint32_t',
    state: 'void *',
    url: 'void *',
    flags: 'uint32_t',
    context: 'uint32_t',
    settings: 'void *',
  })
  const certificate = koffi.struct({ size: 'uint32_t', context: 'void *' })
  return {
    koffi,
    certificate,
    fileSize: koffi.sizeof(file),
    dataSize: koffi.sizeof(data),
    verify: trust.func('__stdcall', 'WinVerifyTrust', 'int32_t', [
      'void *',
      koffi.pointer(guid),
      koffi.inout(koffi.pointer(data)),
    ]),
    provider: trust.func('void * __stdcall WTHelperProvDataFromStateData(void *)'),
    signer: trust.func('void * __stdcall WTHelperGetProvSignerFromChain(void *, uint32_t, int, uint32_t)'),
    chainCertificate: trust.func('void * __stdcall WTHelperGetProvCertFromChain(void *, uint32_t)'),
    certificateName: crypt.func(
      'uint32_t __stdcall CertGetNameStringW(void *, uint32_t, uint32_t, str, _Out_ uint16_t *, uint32_t)',
    ),
  }
}

function signerOrganization(
  { koffi, certificate, provider, signer, chainCertificate, certificateName }: Native,
  state: unknown,
) {
  const signature = signer(provider(state), 0, 0, 0)
  const leaf = signature && chainCertificate(signature, 0)
  if (!leaf) return undefined
  // CERT_NAME_ATTR_TYPE. The returned length counts the terminator.
  const name = new Uint16Array(256)
  const { context } = koffi.decode(leaf, certificate) as { context: unknown }
  const length = certificateName(context, 3, 0, organizationName, name, name.length)
  return length > 1 ? String.fromCharCode(...name.subarray(0, length - 1)) : undefined
}

/** The organization that signed the file, or undefined when Windows does not trust the signature. */
export function windowsSignerOrganization(filename: string): string | undefined {
  if (process.platform !== 'win32') throw new Error('Windows signatures are unavailable on this host.')
  native ??= loadNative()
  const data = {
    size: native.dataSize,
    policy: null,
    sip: null,
    interface: 2, // WTD_UI_NONE
    revocation: 0,
    union: 1, // WTD_CHOICE_FILE
    file: { size: native.fileSize, path: filename, handle: null, subject: null },
    action: 1, // WTD_STATEACTION_VERIFY
    state: null as unknown,
    url: null,
    flags: 0,
    context: 0,
    settings: null,
  }
  const trusted = native.verify(null, verifyFile, data) === 0
  try {
    return trusted ? signerOrganization(native, data.state) : undefined
  } finally {
    // WTD_STATEACTION_CLOSE releases what the verification allocated.
    native.verify(null, verifyFile, { ...data, file: null, action: 2 })
  }
}
