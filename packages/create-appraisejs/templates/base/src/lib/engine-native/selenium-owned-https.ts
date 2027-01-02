/** Only the explicitly owned HTTPS qualification relay, never a general TLS MITM.
 * Browser trust is configured independently by the operator of the disposable
 * fixture. Neither key material nor trust settings are embedded in an artifact. */
export const seleniumOwnedHttpsSource = `// APPRAISE_NATIVE_SELENIUM_HTTPS_OWNED_RELAY_V1
const fs=require('node:fs')
const path=require('node:path')
const https=require('node:https')
const net=require('node:net')
const tls=require('node:tls')
const {X509Certificate,createPrivateKey,createHash}=require('node:crypto')
const sha256=bytes=>createHash('sha256').update(bytes).digest()
const failure=()=>Error('Owned HTTPS relay trust material or transport unavailable')
function readOwnedFile(directory,name){
  const file=path.join(directory,name)
  let fd
  try{
    fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW)
    const info=fs.fstatSync(fd)
    if(!info.isFile()||info.uid!==process.getuid()||info.nlink!==1||(info.mode&0o077)!==0||info.size<1||info.size>65536)throw failure()
    return fs.readFileSync(fd)
  }catch{throw failure()}finally{if(fd!==undefined)fs.closeSync(fd)}
}
function ownedHttpsConfiguration(target){
  if(process.platform!=='linux'||typeof process.getuid!=='function'||process.env.APPRAISE_NATIVE_HTTPS_POLICY!=='owned-loopback-ca-v1'||
    process.env.SELENIUM_REMOTE_URL||!process.env.CHROME_BIN||!process.env.CHROMEDRIVER_PATH||
    target.protocol!=='https:'||target.hostname!=='127.0.0.1'||!target.port||target.username||target.password||target.hash)
    throw failure()
  const directory=process.env.APPRAISE_NATIVE_HTTPS_DIRECTORY
  try{
    if(typeof directory!=='string'||!path.isAbsolute(directory)||directory.length>512||[...directory].some(c=>c.charCodeAt(0)<32)||fs.realpathSync(directory)!==directory)throw failure()
    const info=fs.lstatSync(directory)
    if(!info.isDirectory()||info.uid!==process.getuid()||(info.mode&0o077)!==0)throw failure()
    const ca=readOwnedFile(directory,'ca.pem'),cert=readOwnedFile(directory,'certificate.pem'),key=readOwnedFile(directory,'private-key.pem')
    const authority=new X509Certificate(ca),leaf=new X509Certificate(cert)
    const actualTrustHash='sha256:'+sha256(Buffer.concat([Buffer.from('appraise-native-https-trust-v1\\n','utf8'),sha256(authority.raw),sha256(leaf.raw)])).toString('hex')
    if(process.env.APPRAISE_NATIVE_HTTPS_TRUST_HASH!==actualTrustHash)throw failure()
    if(!authority.ca||leaf.ca||!leaf.checkIP('127.0.0.1')||!leaf.checkIssued(authority)||!leaf.verify(authority.publicKey)||!leaf.checkPrivateKey(createPrivateKey(key)))throw failure()
    const checkServerIdentity=(host,peer)=>{
      const invalid=tls.checkServerIdentity(host,peer)
      if(invalid||peer.fingerprint256!==leaf.fingerprint256)return failure()
    }
    return {ca,cert,key,checkServerIdentity,trustHash:actualTrustHash}
  }catch{throw failure()}
}
async function createOwnedHttpsRelay(target,configuration,handle,deny,violate){
  const sockets=new Set()
  const register=socket=>{sockets.add(socket);socket.once('close',()=>sockets.delete(socket));socket.on('error',()=>socket.destroy())}
  const server=https.createServer({
    key:configuration.key,cert:configuration.cert,minVersion:'TLSv1.2',ALPNProtocols:['http/1.1'],
    maxHeaderSize:16384,headersTimeout:5000,requestTimeout:20000
  },handle)
  server.on('connection',register)
  server.on('tlsClientError',(_error,socket)=>socket.destroy())
  server.on('clientError',(_error,socket)=>socket.destroy())
  const denyInner=(request,socket)=>{violate('Owned HTTPS relay denied nested CONNECT or WebSocket');deny(request,socket)}
  server.on('connect',denyInner);server.on('upgrade',denyInner)
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve)})
  return {
    connect(request,socket,head){
      if(request.method!=='CONNECT'||request.url!==target.host){deny(request,socket);return}
      register(socket)
      const next=net.createConnection({host:'127.0.0.1',port:server.address().port})
      register(next)
      socket.on('close',()=>next.destroy());next.on('close',()=>socket.destroy())
      next.once('error',()=>socket.destroy())
      next.once('connect',()=>{
        if(socket.destroyed)return next.destroy()
        // The only CONNECT destination is our owned TLS terminator, never a
        // general upstream tunnel. Browser TLS validates the exact leaf.
        socket.write('HTTP/1.1 200 Connection Established\\r\\n\\r\\n')
        if(head.length)next.write(head)
        socket.pipe(next);next.pipe(socket)
      })
    },
    request(options,callback){
      return https.request({...options,ca:configuration.ca,rejectUnauthorized:true,minVersion:'TLSv1.2',checkServerIdentity:configuration.checkServerIdentity},callback)
    },
    async close(){
      for(const socket of sockets)socket.destroy()
      server.closeAllConnections()
      await new Promise(resolve=>server.close(()=>resolve()))
    },
  }
}
module.exports={ownedHttpsConfiguration,createOwnedHttpsRelay}
`
