import { createHash, X509Certificate } from 'node:crypto'

/** Only an explicitly owned loopback CA/leaf, never a general-purpose MITM.
 * The target certificate and private key are runtime inputs, not artifact files.
 */
const trustDomain = 'appraise-native-https-trust-v1\n'
/** Deterministic public trust identity: domain, CA DER digest, leaf DER digest. */
export function playwrightHttpsTrustHash(ca: Buffer | string, leaf: Buffer | string) {
  const hash = (cert: Buffer | string) => createHash('sha256').update(new X509Certificate(cert).raw).digest()
  return 'sha256:' + createHash('sha256').update(trustDomain).update(hash(ca)).update(hash(leaf)).digest('hex')
}
export const playwrightHttpsPolicyMarker = '// appraise-native-managed-https-owned-ca: v1'
export const playwrightHttpsTransportSource = `function readOwnedHttpsMaterial(target) {
  const fs=require('node:fs'),path=require('node:path'),{X509Certificate,createHash}=require('node:crypto')
  if(process.env.APPRAISE_NATIVE_HTTPS_POLICY!=='owned-loopback-ca-v1'||process.platform==='win32'||target.protocol!=='https:')
    throw Error('Managed HTTPS requires explicit owned loopback CA scope.')
  try {
  const directory=process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY
  const stat=directory&&fs.lstatSync(directory)
  if(!directory||!path.isAbsolute(directory)||fs.realpathSync(directory)!==directory||
    !stat.isDirectory()||stat.isSymbolicLink()||stat.uid!==process.getuid()||(stat.mode&0o077)!==0)
    throw Error('Managed HTTPS material requires a private owned directory.')
  function read(name){
    const fd=fs.openSync(path.join(directory,name),fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
    try {
      const info=fs.fstatSync(fd)
      if(!info.isFile()||info.nlink!==1||info.uid!==process.getuid()||(info.mode&0o077)!==0||info.size<1||info.size>65536)
        throw Error('Managed HTTPS material requires bounded private regular files.')
      return fs.readFileSync(fd)
    }finally{fs.closeSync(fd)}
  }
    const material={ca:read('ca.pem'),cert:read('certificate.pem'),key:read('private-key.pem')}
    const oneCert=bytes=>/^-----BEGIN CERTIFICATE-----[A-Za-z0-9+/=\\s]+-----END CERTIFICATE-----$/.test(bytes.toString().trim())
    if(!oneCert(material.ca)||!oneCert(material.cert))throw Error('Invalid fixture certificate format.')
    const ca=new X509Certificate(material.ca),leaf=new X509Certificate(material.cert),now=Date.now()
    const active=cert=>Date.parse(cert.validFrom)<=now&&now<=Date.parse(cert.validTo)
    if(!ca.ca||!ca.verify(ca.publicKey)||leaf.ca||!leaf.verify(ca.publicKey)||
       !leaf.checkIP(target.hostname)||!active(ca)||!active(leaf))
      throw Error('Invalid fixture certificates.')
    const leafHash=createHash('sha256').update(leaf.raw).digest()
    const trustHash='sha256:'+createHash('sha256').update('appraise-native-https-trust-v1\\n').update(createHash('sha256').update(ca.raw).digest()).update(leafHash).digest('hex')
    if(!/^sha256:[a-f0-9]{64}$/.test(process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH||'')||process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH!==trustHash)
      throw Error('Owned fixture public trust identity changed.')
    require('node:tls').createSecureContext({cert:material.cert,key:material.key})
    return {...material,trustHash,leafHash:leafHash.toString('hex')}
  }catch{
    // Files, key bytes, certificate details and paths are never copied into diagnostics.
    throw Error('Managed HTTPS requires valid exact owned fixture trust material.')
  }
}`
