import { nativeApiNetworkActions } from './native-api-network-contracts'
import { nativeApiNetworkRuntime } from './native-api-network-runtime'

export const seleniumApiNetworkOperations = nativeApiNetworkActions.map(
  a => [a.id, a.schema, a.name, a.mutates] as const,
)
export const seleniumApiNetworkMockIds = new Set(
  nativeApiNetworkActions.filter(a => a.id.startsWith('browser.network.mock.')).map(a => a.id),
)
const helpers: Record<string, string> = {
  apiAssertStatus: 'apiAssertResponseStatus',
  apiAssertJsonEquals: 'apiAssertResponseJsonEquals',
  apiAssertJsonExists: 'apiAssertResponseJsonExists',
  apiAssertHeaderEquals: 'apiAssertResponseHeader',
  apiExtractJsonPointer: 'apiExtractResponseJson',
  browserMockAssertHits: 'await apiAssertMockHits',
  browserMockRemove: 'await apiRemoveMock',
}
const actions = nativeApiNetworkActions
  .map(action => {
    const body = action.id.startsWith('api.request.')
      ? `await seleniumNativeApiRequest(context,input,'${action.id.split('.').at(-1)!.toUpperCase()}')`
      : action.name === 'browserMockJson'
        ? 'await armSeleniumNativeMock(context,input,false)'
        : action.name === 'browserMockFail'
          ? 'await armSeleniumNativeMock(context,input,true)'
          : `${helpers[action.name]}(context,input)`
    return `async function ${action.name}(context,input){${body}}`
  })
  .join('\n')

export const seleniumApiNetworkSource =
  nativeApiNetworkRuntime +
  String.raw`
const nativeApiHttp=require('node:http')
const nativeApiHttps=require('node:https')
async function seleniumNativeApiRequest(context,input,method){
  const url=apiTarget(context.baseURL,input.path,input.queryJson)
  assertApiWrite(method);apiEnsureNewVariable(context,input.responseName)
  context.signal?.throwIfAborted()
  const data=Object.hasOwn(input,'bodyJson')?Buffer.from(input.bodyJson,'utf8'):undefined
  const headers={accept:'application/json','accept-encoding':'identity',...JSON.parse(input.headersJson)}
  if(data){headers['content-type']='application/json';headers['content-length']=String(data.length)}
  const auth=typeof apiClientResourceModule==='undefined'?null:apiClientResourceModule.authorization(context,input,method,url)
  if(auth)headers.authorization=auth.authorization
  let raw
  try{
    raw=await new Promise((resolve,reject)=>{
      const transport=url.protocol==='https:'?nativeApiHttps:nativeApiHttp
      const req=transport.request(url,{method,headers,agent:false,signal:context.signal},res=>{
        const chunks=[];let total=0
        if((res.headers['content-encoding']&&String(res.headers['content-encoding']).toLowerCase()!=='identity')||
           (method!=='HEAD'&&res.headers['content-length']&&(!/^\d+$/.test(String(res.headers['content-length']))||Number(res.headers['content-length'])>apiResponseLimit))){
          res.destroy();reject(Error());return
        }
        res.on('data',chunk=>{total+=chunk.length;if(total>apiResponseLimit){res.destroy();reject(Error())}else chunks.push(chunk)})
        res.once('aborted',()=>reject(Error()));res.once('error',reject)
        res.once('end',()=>resolve({status:res.statusCode,contentType:typeof res.headers['content-type']==='string'?res.headers['content-type']:'',headers:Object.entries(res.headers),bytes:Buffer.concat(chunks)}))
      })
      const timer=setTimeout(()=>req.destroy(Error('Native API deadline elapsed')),8000)
      req.once('close',()=>clearTimeout(timer))
      req.once('error',reject)
      req.end(data)
    })
    if(auth)apiClientResourceModule.ensureResponseDoesNotEcho(auth,Object.fromEntries(raw.headers),raw.bytes)
    rememberApiResponse(context,input.responseName,raw.status,raw.contentType,raw.headers,raw.bytes)
  }catch{throw Error('Reviewed native Selenium API request failed or exceeded its bounds.')}
}
async function armSeleniumNativeMock(context,input,fail){
  const url=apiTarget(context.baseURL,input.path,input.queryJson)
  const driver=context.driver
  if(new URL(await driver.getCurrentUrl()).origin!==url.origin)throw Error('The selected browser page is outside the reviewed mock origin.')
  const top=await driver.getWindowHandle()
  const {Network}=require('selenium-webdriver/bidi/generated/network')
  const domain=await Network.create(driver)
  const mock=apiNewMock(context,input,url)
  let intercept,subscription
  const callback=event=>{
    if(!event?.isBlocked||!intercept||!Array.isArray(event.intercepts)||!event.intercepts.includes(intercept))return
    const req=event.request
    const work=(async()=>{
      if(!req||typeof req.request!=='string'||mock.closing||mock.hits>=mock.expected||
        event.context!==top||event.redirectCount!==0||event.navigation!==null||
        req.url!==mock.url||req.method!==mock.method){
        mock.error=true
        if(typeof req?.request==='string')await domain.failRequest({request:req.request});return
      }
      mock.hits++
      await apiWaitMockDelay(mock,input.delayMs,context.signal)
      if(fail)await domain.failRequest({request:req.request})
      else await domain.provideResponse({request:req.request,statusCode:input.status,
        headers:[{name:'content-type',value:{type:'string',value:'application/json'}},{name:'cache-control',value:{type:'string',value:'no-store'}}],
        body:{type:'string',value:input.bodyJson}})
    })().catch(async()=>{mock.error=true;if(typeof req?.request==='string')try{await domain.failRequest({request:req.request})}catch{}})
    mock.pending.add(work);void work.finally(()=>mock.pending.delete(work))
  }
  mock.stop=async()=>{
    try{if(intercept){await domain.removeIntercept({intercept});intercept=undefined}}
    finally{if(subscription){await subscription.unsubscribe();subscription=undefined}}
  }
  try{
    subscription=await domain.addCallback({method:'network.beforeRequestSent'},callback)
    const result=await domain.addIntercept({phases:['beforeRequestSent'],contexts:[top],urlPatterns:[{type:'string',pattern:url.href}]})
    intercept=result.intercept
    if(typeof intercept!=='string'||!intercept)throw Error()
  }catch{try{await mock.stop()}catch{};apiMockRegistry(context).delete(input.mockName);throw Error('Native Selenium browser interception could not be installed.')}
}
` +
  '\n' +
  actions +
  '\nObject.assign(module.exports, { finishNativeApiNetwork, assertApiNetworkRuntimeScope, ' +
  nativeApiNetworkActions.map(a => a.name).join(', ') +
  ' })\n'
