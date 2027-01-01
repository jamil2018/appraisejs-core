import type { PlaywrightNativeFunction } from './playwright-coverage'
import { nativeApiNetworkActions } from './native-api-network-contracts'
import { nativeApiNetworkRuntime } from './native-api-network-runtime'

const assertions: Record<string, string> = {
  apiAssertStatus: 'apiAssertResponseStatus',
  apiAssertJsonEquals: 'apiAssertResponseJsonEquals',
  apiAssertJsonExists: 'apiAssertResponseJsonExists',
  apiAssertHeaderEquals: 'apiAssertResponseHeader',
  apiExtractJsonPointer: 'apiExtractResponseJson',
  browserMockAssertHits: 'await apiAssertMockHits',
  browserMockRemove: 'await apiRemoveMock',
}
export const playwrightApiNetworkFunctions: Record<string, PlaywrightNativeFunction> = Object.fromEntries(
  nativeApiNetworkActions.map(action => [
    action.id,
    {
      name: action.name,
      mutates: action.mutates,
      body: action.id.startsWith('api.request.')
        ? `await nativePlaywrightApiRequest(baseURL, state, input, '${action.id.split('.').at(-1)!.toUpperCase()}')`
        : action.name === 'browserMockJson'
          ? 'await armNativePlaywrightMock(page,baseURL,state,input,false)'
          : action.name === 'browserMockFail'
            ? 'await armNativePlaywrightMock(page,baseURL,state,input,true)'
            : `${assertions[action.name]}(state,input)`,
    },
  ]),
)

export const playwrightApiNetworkSource =
  nativeApiNetworkRuntime +
  String.raw`
async function nativePlaywrightApiRequest(baseURL,state,input,method){
  const target=apiTarget(baseURL,input.path,input.queryJson)
  assertApiWrite(method);apiEnsureNewVariable(state,input.responseName)
  const headers={accept:'application/json','accept-encoding':'identity',...JSON.parse(input.headersJson)}
  const data=Object.hasOwn(input,'bodyJson')?Buffer.from(input.bodyJson,'utf8'):undefined
  if(data)headers['content-type']='application/json'
  const auth=typeof apiClientResourceModule==='undefined'?null:apiClientResourceModule.authorization(state,input,method,target)
  if(auth)headers.authorization=auth.authorization
  // No browser cookies, shared session, or ambient credential values enter this
  // isolated Playwright native APIRequestContext.
  const {request}=require('@playwright/test')
  let context,response
  try{
    context=await request.newContext({timeout:8000,ignoreHTTPSErrors:false})
    response=await context.fetch(target.href,{method,headers,maxRedirects:0,maxRetries:0,failOnStatusCode:false,timeout:8000,...(data?{data}:{})})
    const retrieved=response.headers()
    if(retrieved['content-encoding']&&retrieved['content-encoding'].toLowerCase()!=='identity')throw Error()
    if(retrieved['content-length']&&(!/^\d+$/.test(retrieved['content-length'])||Number(retrieved['content-length'])>apiResponseLimit)&&method!=='HEAD')throw Error()
    const bytes=method==='HEAD'?Buffer.alloc(0):await response.body()
    if(auth)apiClientResourceModule.ensureResponseDoesNotEcho(auth,retrieved,bytes)
    rememberApiResponse(state,input.responseName,response.status(),retrieved['content-type']??'',Object.entries(retrieved),bytes)
  } catch {throw Error('Reviewed native Playwright API request failed or exceeded its bounds.')}
  finally{try{if(response)await response.dispose()}finally{if(context)await context.dispose()}}
}
async function armNativePlaywrightMock(page,baseURL,state,input,fail){
  const url=apiTarget(baseURL,input.path,input.queryJson)
  if(new URL(page.url()).origin!==url.origin)throw Error('The selected browser page is outside the reviewed mock origin.')
  const mock=apiNewMock(state,input,url)
  const predicate=target=>target.href===url.href
  const handler=route=>{
    const work=(async()=>{
      const request=route.request()
      if(mock.closing||mock.hits>=mock.expected||request.method()!==mock.method||request.url()!==mock.url||request.isNavigationRequest()||!['xhr','fetch'].includes(request.resourceType())){
        mock.error=true
        await route.abort('failed');return
      }
      mock.hits++
      await apiWaitMockDelay(mock,input.delayMs)
      if(fail)await route.abort('failed')
      else await route.fulfill({status:input.status,contentType:'application/json',headers:{'cache-control':'no-store'},body:input.bodyJson})
    })().catch(async()=>{mock.error=true;try{await route.abort('failed')}catch{}})
    mock.pending.add(work);void work.finally(()=>mock.pending.delete(work))
    return work
  }
  mock.stop=async()=>{await page.unroute(predicate,handler)}
  try{await page.route(predicate,handler)}catch{apiMockRegistry(state).delete(input.mockName);throw Error('Native Playwright browser interception could not be installed.')}
}
`
