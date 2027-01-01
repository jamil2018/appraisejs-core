/** First, deliberately narrow session custody. Both independently generated workers
 * use this identical retained CJS source. No browser storage, account credentials,
 * domain cookies, rotation, persistence or redirect support. */
export const DIRECT_SESSION_POLICY = 'ephemeral-exact-origin-cookie-v1'
export const directSessionSource = String.raw`// appraise-native-direct-session: ephemeral-exact-origin-cookie-v1
const POLICY='ephemeral-exact-origin-cookie-v1'
const invalid=()=>Error('Managed direct session custody denied.')
const tokenName=/^[A-Za-z0-9_!#$%&'*+.^\x60|~-]{1,64}$/
const opaqueValue=/^[A-Za-z0-9._~-]{16,256}$/
function createDirectSession({origin}){
  const base=new URL(origin)
  if(base.protocol!=='https:'||base.origin!==origin||base.username||base.password)throw invalid()
  let closed=false,pending=null,cookie=null,accepted=0,forwarded=0,stripped=0,rejected=0
  const refuse=()=>{rejected++;closed=true;cookie=null;pending=null;throw invalid()}
  const exact=value=>{
    let u
    try{u=new URL(value)}catch{refuse()}
    if(u.origin!==origin||u.protocol!=='https:'||u.username||u.password||u.hash||u.href.length>4096)refuse()
    return u.href
  }
  const assertNoValue=(value,secret)=>{
    if(!secret)return
    const text=Buffer.isBuffer(value)?value.toString('utf8'):String(value??'')
    // Cookie-octet subset deliberately excludes non-ASCII and separators.
    // Decode valid %-encoded bytes once, without treating an unrelated literal % as malformed.
    if(text.includes(secret)||text.replace(/%([0-9a-f]{2})/gi,(_,x)=>String.fromCharCode(parseInt(x,16))).includes(secret))refuse()
  }
  const assertSafeHeaders=(headers,secret)=>{
    const entries=Array.isArray(headers)?headers: Object.entries(headers??{}).flat()
    if(entries.length>256||entries.length%2)refuse()
    let bytes=0
    for(let i=0;i<entries.length;i+=2){
      const name=String(entries[i]),value=String(entries[i+1])
      bytes+=name.length+value.length
      if(bytes>16384||/[\r\n\0]/.test(name+value)||/^(?:cookie|set-cookie2?|authorization|proxy-authorization)$/i.test(name))refuse()
      assertNoValue(name,secret);assertNoValue(value,secret)
    }
  }
  const parse=value=>{
    if(typeof value!=='string'||value.length>512||/[\x00-\x1f\x7f]/.test(value))refuse()
    const [pair,...attributes]=value.split(';')
    const equal=pair.indexOf('=')
    if(equal<1)refuse()
    const name=pair.slice(0,equal).trim(),secret=pair.slice(equal+1).trim()
    if(!tokenName.test(name)||!opaqueValue.test(secret))refuse()
    const seen=new Map()
    for(const attribute of attributes){
      const item=attribute.trim(),i=item.indexOf('='),key=(i<0?item:item.slice(0,i)).trim().toLowerCase(),v=i<0?null:item.slice(i+1).trim()
      if(seen.has(key)||!['secure','httponly','path','samesite'].includes(key))refuse()
      if((key==='secure'||key==='httponly')&&v!==null||key==='path'&&v!=='/'||key==='samesite'&&!/^(?:strict|lax)$/i.test(v??''))refuse()
      seen.set(key,v)
    }
    if(!seen.has('secure')||!seen.has('httponly')||seen.get('path')!=='/')refuse()
    return {name,secret}
  }
  const prepareRequest=(url,{headers,body}={})=>{
    if(closed||pending)refuse()
    const href=exact(url),secret=cookie?.secret
    assertNoValue(href,secret);assertSafeHeaders(headers,secret);assertNoValue(body,secret)
    pending={href,responsePrepared:false,headers,body}
    if(!cookie)return undefined
    forwarded++
    return cookie.name+'='+cookie.secret
  }
  const prepareResponse=({url,statusCode,rawHeaders,body})=>{
    if(closed||!pending||pending.responsePrepared||exact(url)!==pending.href||
       !Number.isSafeInteger(statusCode)||statusCode<200||statusCode>=600||statusCode>=300&&statusCode<400||
       !Array.isArray(rawHeaders)||rawHeaders.length>256||rawHeaders.length%2||
       !(typeof body==='string'||Buffer.isBuffer(body))||Buffer.byteLength(body)>4*1024*1024)refuse()
    pending.responsePrepared=true
    const filtered=[]
    let candidate=null,bytes=0
    for(let i=0;i<rawHeaders.length;i+=2){
      const name=rawHeaders[i],value=rawHeaders[i+1]
      if(typeof name!=='string'||typeof value!=='string'||(/[\r\n\0]/.test(name+value)))refuse()
      bytes+=name.length+value.length
      if(bytes>16384)refuse()
      if(/^set-cookie2$/i.test(name))refuse()
      if(/^set-cookie$/i.test(name)){
        if(cookie||candidate||accepted||statusCode>=300)refuse()
        candidate=parse(value)
      }else filtered.push(name,value)
    }
    const secret=candidate?.secret??cookie?.secret
    assertNoValue(url,secret);assertSafeHeaders(filtered,secret);assertNoValue(body,secret)
    assertSafeHeaders(pending.headers,secret);assertNoValue(pending.body,secret)
    const request=pending
    return {rawHeaders:filtered,commit(){
      if(closed||pending!==request||!request.responsePrepared)refuse()
      if(candidate){cookie=candidate;candidate=null;accepted++;stripped++}
      pending=null
    }}
  }
  const assertNoExposedCookie=value=>{
    if(closed||!(typeof value==='string'||Buffer.isBuffer(value)))refuse()
    assertNoValue(value,cookie?.secret)
  }
  return {prepareRequest,prepareResponse,assertNoExposedCookie,receipt:()=>({
    directSessionPolicy:POLICY,directSessionAcceptedCookies:accepted,directSessionCookieRequests:forwarded,
    directSessionStrippedCookieResponses:stripped,directSessionRejectedCookies:rejected
  }),close(){closed=true;cookie=null;pending=null}}
}
module.exports={createDirectSession}
`
