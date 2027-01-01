import { z } from 'zod'
import { seleniumStockSelector } from './selenium-selector'
import { seleniumFixtureReference } from './selenium-artifact-staging'

export const seleniumStructuredLocatorId = 'browser.structured.operations.run.structured.locator.operation'
export const seleniumStructuredPageId = 'browser.structured.operations.run.structured.page.operation'
const json = z.string().max(20000)
const operation = z.string().min(1).max(100)
const base = { operation, argumentsJson: json, optionsJson: json }
export const seleniumStructuredOperations = [
  [
    seleniumStructuredLocatorId,
    z.object({ ...base, elementName: seleniumStockSelector }).strict(),
    'structuredLocator',
    true,
  ],
  [seleniumStructuredPageId, z.object(base).strict(), 'structuredPage', true],
] as const
const literalText = z
  .string()
  .max(2000)
  .refine(value => !/[\r\n\t\uE000-\uF8FF]/.test(value))
const storedReference = z.object({ $stored: z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,100}$/) }).strict()
const text = z.union([literalText, storedReference])
const timeout = z.number().int().min(1).max(30000).optional()
const force = z.boolean().optional()
const delay = z.number().int().min(0).max(500).optional()
const position = z
  .object({ x: z.number().int().min(0).max(10000), y: z.number().int().min(0).max(10000) })
  .strict()
  .optional()
const modifiers = z
  .array(z.enum(['Alt', 'Control', 'Meta', 'Shift']))
  .max(4)
  .refine(v => new Set(v).size === v.length)
  .optional()
const button = z.enum(['left', 'middle', 'right']).optional()
const path = z
  .string()
  .max(2000)
  .regex(/^\/(?![/\\])[^\\\r\n\t]*$/)
const urlRoute = path.refine(v => !/[?*#\[\]]/.test(v))
const loadState = z.enum(['load', 'domcontentloaded', 'networkidle'])
const selectValue = z.union([
  text,
  z.object({ value: text }).strict(),
  z.object({ label: text }).strict(),
  z.object({ index: z.number().int().min(0).max(10000) }).strict(),
])
const opts = (shape: Record<string, z.ZodType> = {}) => z.object(shape).strict()
type Contract = { args: z.ZodType; options: z.ZodType; name: string }
const contract = (name: string, args: z.ZodType = z.tuple([]), options: z.ZodType = opts({ timeout })): Contract => ({
  name,
  args,
  options,
})
const clickOptions = opts({
  timeout,
  force,
  delay,
  position,
  modifiers,
  button,
  clickCount: z.number().int().min(1).max(5).optional(),
})
const dblclickOptions = opts({ timeout, force, delay, position, modifiers, button })
const screenshotOptions = opts({ timeout, type: z.literal('png').optional(), scale: z.literal('device').optional() })
const locatorMethods: Record<string, Contract> = {
  blur: contract('structuredBlur'),
  check: contract('structuredCheck', z.tuple([]), opts({ timeout, force, position })),
  click: contract('structuredClick', z.tuple([]), clickOptions),
  dblclick: contract('structuredDoubleClick', z.tuple([]), dblclickOptions),
  dispatchEvent: contract(
    'structuredDispatchEvent',
    z.union([
      z.tuple([z.string().regex(/^[A-Za-z][A-Za-z0-9:_-]{0,63}$/)]),
      z.tuple([
        z.string().regex(/^[A-Za-z][A-Za-z0-9:_-]{0,63}$/),
        z
          .object({
            bubbles: z.boolean().optional(),
            cancelable: z.boolean().optional(),
            composed: z.boolean().optional(),
          })
          .strict(),
      ]),
    ]),
  ),
  fill: contract('structuredFill', z.tuple([text]), opts({ timeout, force: z.literal(false).optional() })),
  focus: contract('structuredFocus'),
  hover: contract('structuredHover', z.tuple([]), opts({ timeout, force, position, modifiers })),
  press: contract('structuredPress', z.tuple([text]), opts({ timeout, delay })),
  pressSequentially: contract('structuredPressSequentially', z.tuple([text]), opts({ timeout, delay })),
  screenshot: contract('structuredLocatorScreenshot', z.tuple([]), screenshotOptions),
  scrollIntoViewIfNeeded: contract('structuredScroll'),
  selectOption: contract(
    'structuredSelectOption',
    z.tuple([z.union([selectValue, z.array(selectValue).length(1)])]),
    opts({ timeout, force: z.literal(false).optional() }),
  ),
  selectText: contract('structuredSelectText', z.tuple([]), opts({ timeout, force: z.literal(false).optional() })),
  setInputFiles: contract(
    'structuredSetInputFiles',
    z.tuple([
      z.union([
        seleniumFixtureReference,
        z
          .array(seleniumFixtureReference)
          .max(16)
          .refine(v => new Set(v).size === v.length),
      ]),
    ]),
    opts({ timeout, noWaitAfter: z.literal(false).optional() }),
  ),
  tap: contract(
    'structuredTap',
    z.tuple([]),
    opts({ timeout, force, position, modifiers: z.array(z.never()).max(0).optional() }),
  ),
  uncheck: contract('structuredUncheck', z.tuple([]), opts({ timeout, force, position })),
}
const pageMethods: Record<string, Contract> = {
  goBack: contract('structuredGoBack', z.tuple([]), opts({ timeout, waitUntil: loadState.optional() })),
  goForward: contract('structuredGoForward', z.tuple([]), opts({ timeout, waitUntil: loadState.optional() })),
  goto: contract('structuredGoto', z.tuple([path]), opts({ timeout, waitUntil: loadState.optional() })),
  reload: contract('structuredReload', z.tuple([]), opts({ timeout, waitUntil: loadState.optional() })),
  screenshot: contract(
    'structuredPageScreenshot',
    z.tuple([]),
    opts({
      timeout,
      type: z.literal('png').optional(),
      scale: z.literal('device').optional(),
      fullPage: z.boolean().optional(),
    }),
  ),
  setViewportSize: contract(
    'structuredViewport',
    z.tuple([
      z.object({ width: z.number().int().min(1).max(7680), height: z.number().int().min(1).max(4320) }).strict(),
    ]),
    opts(),
  ),
  waitForLoadState: contract('structuredLoadState', z.union([z.tuple([]), z.tuple([loadState])])),
  waitForTimeout: contract('structuredWaitTimeout', z.tuple([z.number().int().min(0).max(120000)]), opts()),
  waitForURL: contract('structuredWaitUrl', z.tuple([urlRoute]), opts({ timeout, waitUntil: loadState.optional() })),
}
export const seleniumStructuredLocatorMethods = Object.freeze(Object.keys(locatorMethods).sort())
export const seleniumStructuredPageMethods = Object.freeze(Object.keys(pageMethods).sort())
export function prepareSeleniumStructuredOperation(id: string, raw: unknown) {
  const locator = id === seleniumStructuredLocatorId
  if (!locator && id !== seleniumStructuredPageId) throw Error('Unknown structured native Selenium Action')
  const schema = locator ? seleniumStructuredOperations[0][1] : seleniumStructuredOperations[1][1]
  const input = schema.parse(raw)
  const methods = locator ? locatorMethods : pageMethods
  if (!Object.hasOwn(methods, input.operation)) throw Error('Unsupported structured native Selenium method')
  const selected = methods[input.operation]
  let args: unknown, options: unknown
  try {
    args = JSON.parse(input.argumentsJson)
    options = JSON.parse(input.optionsJson)
  } catch {
    throw Error('Malformed structured native Selenium JSON')
  }
  const parsedArgs = selected.args.parse(args) as unknown[]
  const parsedOptions = selected.options.parse(options)
  const fixtureReferences =
    input.operation === 'setInputFiles'
      ? ((Array.isArray(parsedArgs[0]) ? parsedArgs[0] : [parsedArgs[0]]) as string[])
      : []
  return {
    name: selected.name,
    inputs: {
      ...('elementName' in input && { elementName: input.elementName }),
      args: parsedArgs,
      options: parsedOptions,
    },
    fixtureReferences,
  }
}

export const seleniumStructuredActionSource = `
// Native structured invocations have fixed method-specific entry points; no runtime method dispatcher.
function structuredText(context,value){
 const actual=typeof value==='string'?value:stored(context,value.$stored)
 if(typeof actual!=='string'||actual.length>2000||/[\\r\\n\\t\\uE000-\\uF8FF]/.test(actual))throw Error('Structured native text is not a bounded ordinary string')
 return actual
}
async function structuredOne(driver,selector,timeout=5000){
 return driver.wait(async()=>{
  const items=await findNativeElements(driver,selector)
  if(items.length>1)throw Error('Reviewed selector resolved to multiple elements')
  return items[0]||false
 },timeout,'Reviewed selector did not resolve to one element')
}
async function structuredPoint(driver,element,options){
 await scrollTo(driver,element)
 const point=await driver.executeScript((e,p,f)=>{
  const r=e.getBoundingClientRect(),left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom)
  if(!e.isConnected||right<=left||bottom<=top)return null
  const x=p?Math.round(r.left+e.clientLeft+p.x):Math.floor((left+right)/2),y=p?Math.round(r.top+e.clientTop+p.y):Math.floor((top+bottom)/2)
  if(x<left||x>=right||y<top||y>=bottom||(p&&(p.x>=e.clientWidth||p.y>=e.clientHeight)))return null
  const hit=document.elementFromPoint(x,y)
  return f||hit&&(hit===e||e.contains(hit))?{x,y}:null
 },element,options.position??null,options.force===true)
 if(!point)throw Error('Native structured pointer target outside in-view box or obstructed')
 return point
}
async function structuredPointer(context,elementName,options,count,hoverOnly=false){
 const {driver,heldKeys}=context
 const e=await structuredOne(driver,elementName,options.timeout),point=await structuredPoint(driver,e,options)
 if(heldKeys.size)throw Error('Release held keyboard modifiers before structured pointer action')
 const modifiers=(options.modifiers??[]).map(nativeKey)
 const a=driver.actions()
 for(const modifier of modifiers)a.keyDown(modifier)
 a.move({origin:Origin.VIEWPORT,x:point.x,y:point.y})
 if(!hoverOnly){
  const button={left:0,middle:1,right:2}[options.button??'left']
  for(let i=0;i<count;i++){
   a.press(button)
   if(options.delay)a.pause(options.delay)
   a.release(button)
  }
 }
 for(const modifier of modifiers.reverse())a.keyUp(modifier)
 await a.perform()
}
async function structuredBlur({driver},{elementName,options}){const e=await structuredOne(driver,elementName,options.timeout);await driver.executeScript(el=>el.blur(),e)}
async function structuredFocus({driver},{elementName,options}){
 const e=await structuredOne(driver,elementName,options.timeout)
 if(!await driver.executeScript(el=>{el.focus();return document.activeElement===el},e))throw Error('Element did not receive focus')
}
async function structuredClick(context,{elementName,options}){await structuredPointer(context,elementName,options,options.clickCount??1)}
async function structuredDoubleClick(context,{elementName,options}){await structuredPointer(context,elementName,options,2)}
async function structuredHover(context,{elementName,options}){await structuredPointer(context,elementName,options,0,true)}
async function structuredBinary(context,elementName,options,checked){
 const e=await structuredOne(context.driver,elementName,options.timeout)
 if(await e.getTagName()!=='input'||await e.getProperty('type')!=='checkbox')throw Error('Native structured check requires checkbox')
 if(await e.isSelected()!==checked)await structuredPointer(context,elementName,options,1)
 assert.equal(await e.isSelected(),checked,'Checkbox did not reach requested state')
}
async function structuredCheck(context,{elementName,options}){await structuredBinary(context,elementName,options,true)}
async function structuredUncheck(context,{elementName,options}){await structuredBinary(context,elementName,options,false)}
async function structuredDispatchEvent({driver},{elementName,args,options}){
 const e=await structuredOne(driver,elementName,options.timeout)
 // Fixed DOM Event construction; name and three event flags are data, never executable source.
 await driver.executeScript((el,name,flags)=>el.dispatchEvent(new Event(name,flags)),e,args[0],args[1]??{})
}
async function structuredFill(context,{elementName,args,options}){
 const value=structuredText(context,args[0]),e=await structuredOne(context.driver,elementName,options.timeout)
 if(await e.getProperty('type')==='password')throw Error('Structured text fill cannot target password input; use typed secret Action')
 await e.clear();if(value)await e.sendKeys(value)
}
async function structuredPress(context,{elementName,args,options}){
 const key=structuredText(context,args[0]),parts=key.split('+')
 if(!parts.length||parts.length>5||parts.some(p=>!Object.hasOwn(keyboardNames,p)&&!/^[A-Za-z0-9]$/.test(p))||parts.slice(0,-1).some(p=>!['Shift','Control','Alt','Meta'].includes(p))||new Set(parts).size!==parts.length)throw Error('Unsupported native structured key')
 await structuredFocus(context,{elementName,options})
 if(context.heldKeys.size)throw Error('Release held keys before structured press')
 const values=parts.map(nativeKey),main=values.pop(),a=context.driver.actions()
 for(const value of values)a.keyDown(value)
 a.keyDown(main)
 if(options.delay)a.pause(options.delay)
 a.keyUp(main)
 for(const value of values.reverse())a.keyUp(value)
 await a.perform()
}
async function structuredPressSequentially(context,{elementName,args,options}){
 const value=structuredText(context,args[0]),e=await structuredOne(context.driver,elementName,options.timeout)
 if(await e.getProperty('type')==='password')throw Error('Structured text fill cannot target password input; use typed secret Action')
 await structuredFocus(context,{elementName,options})
 if(context.heldKeys.size)throw Error('Release held keys before structured type')
 for(const ch of value){context.signal.throwIfAborted();await e.sendKeys(ch);if(options.delay)await sleep(options.delay,undefined,{signal:context.signal})}
}
async function structuredLocatorScreenshot({driver},{elementName,options}){
 const e=await structuredOne(driver,elementName,options.timeout)
 if(!await e.isDisplayed())throw Error('Screenshot target is not displayed')
 const r=await e.getRect(),ratio=await driver.executeScript(()=>devicePixelRatio)
 assertScreenshotPixels(r.width*r.height*ratio*ratio)
 decodeScreenshot(await e.takeScreenshot())
}
async function structuredScroll({driver},{elementName,options}){
 const e=await structuredOne(driver,elementName,options.timeout);await scrollTo(driver,e)
 if(!await driver.executeScript(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight},e))throw Error('Element is not in viewport')
}
async function structuredSelectOption(context,{elementName,args,options}){
 const e=await structuredOne(context.driver,elementName,options.timeout)
 if(await e.getTagName()!=='select'||await e.getProperty('multiple')||!await e.isEnabled())throw Error('Expected enabled single-select')
 const input=Array.isArray(args[0])?args[0][0]:args[0]
 const optionsList=await e.findElements(By.css('option')),matches=[]
 for(const option of optionsList){
  const match=typeof input==='string'||Object.hasOwn(input,'$stored')?
   await option.getProperty('value')===structuredText(context,input)||await option.getProperty('label')===structuredText(context,input):
   Object.hasOwn(input,'index')?await option.getProperty('index')===input.index:
   Object.hasOwn(input,'value')?await option.getProperty('value')===structuredText(context,input.value):
   await option.getProperty('label')===structuredText(context,input.label)
  if(match)matches.push(option)
 }
 if(matches.length!==1||!await matches[0].isEnabled())throw Error('Reviewed option did not identify one enabled option')
 if(!await matches[0].isSelected())await matches[0].click()
 assert.equal(await matches[0].isSelected(),true,'Reviewed option not selected')
}
async function structuredSelectText({driver},{elementName,options}){
 const el=await structuredOne(driver,elementName,options.timeout)
 if(!await driver.executeScript(e=>{
  if(e instanceof HTMLInputElement||e instanceof HTMLTextAreaElement){if(e.type==='password')return false;e.select();return e.selectionStart===0&&e.selectionEnd===e.value.length}
  const range=document.createRange();range.selectNodeContents(e);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);return selection.rangeCount===1
 },el))throw Error('Native structured text selection unavailable')
}
async function structuredSetInputFiles(context,{elementName,args,options}){
 // The schema admits one exact reviewed fixture (single string or one-entry array).
 await structuredOne(context.driver,elementName,options.timeout)
 await uploadReviewedFixtures(context,elementName,Array.isArray(args[0])?args[0]:[args[0]])
}
async function structuredTap(context,{elementName,options}){
 const {driver,heldKeys}=context
 if(heldKeys.size)throw Error('Release held keyboard modifiers before structured tap')
 if(options.modifiers?.length)throw Error('Native structured touch modifiers are not qualified')
 const selected=await driver.getWindowHandle()
 const {Emulation}=require('selenium-webdriver/bidi/generated/emulation')
 const emulation=await Emulation.create(driver)
 const needsTouch=await driver.executeScript(()=>navigator.maxTouchPoints===0)
 try{
  if(needsTouch){
   await emulation.setTouchOverride({contexts:[selected],maxTouchPoints:1})
   if(await driver.executeScript(()=>navigator.maxTouchPoints)<1)throw Error('Native touch context is not available')
  }
  const e=await structuredOne(driver,elementName,options.timeout),point=await structuredPoint(driver,e,options)
  // Pinned Chromium Selenium backend: send actual native touch input through
  // ChromeDriver's explicit DevTools command interface, never DOM dispatch.
  // Both BiDi and W3C touch sequences acknowledged without trusted events in
  // hosted Chrome; this fixed Chromium input contract is not a fallback.
  await driver.sendDevToolsCommand('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:point.x,y:point.y,id:1,radiusX:1,radiusY:1,force:0.5}]})
  await sleep(60,undefined,{signal:context.signal})
  await driver.sendDevToolsCommand('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
 }finally{
  if(needsTouch)await emulation.setTouchOverride({contexts:[selected],maxTouchPoints:null})
 }
}
async function structuredReady(context,state='load',timeout=10000){
 if(state==='networkidle')return waitNativeNetworkIdle(context,timeout)
 const {driver}=context
 await driver.wait(async()=>{const ready=await driver.executeScript('return document.readyState');return ready==='complete'||(state==='domcontentloaded'&&ready==='interactive')},timeout,'Document did not reach requested load state')
}
async function structuredNavigation(context,options,action){
 const {driver}=context
 const timeout=options.timeout??15000
 await driver.manage().setTimeouts({pageLoad:timeout,script:timeout,implicit:0})
 try{await action();await structuredReady(context,options.waitUntil??'load',timeout)}
 finally{await driver.manage().setTimeouts({pageLoad:15000,script:15000,implicit:0})}
}
async function structuredGoBack(context,{options}){await structuredNavigation(context,options,()=>goBack(context))}
async function structuredGoForward(context,{options}){await structuredNavigation(context,options,()=>goForward(context))}
async function structuredGoto(context,{args,options}){await structuredNavigation(context,options,()=>goToPath(context,{url:args[0]}))}
async function structuredReload(context,{options}){await structuredNavigation(context,options,()=>reload(context))}
async function structuredViewport(context,{args}){await setNativeViewport(context,args[0])}
async function structuredLoadState(context,{args,options}){await structuredReady(context,args[0]??'load',options.timeout)}
async function structuredWaitTimeout({signal},{args}){await sleep(args[0],undefined,{signal})}
async function structuredWaitUrl(context,{args,options}){
 const expected=new URL(args[0],context.baseURL)
 await context.driver.wait(async()=>{const url=new URL(await context.policy.currentUrl(context.driver));return url.origin===expected.origin&&url.pathname===expected.pathname},options.timeout??10000,'Expected exact URL route did not become available')
 await structuredReady(context,options.waitUntil??'load',options.timeout)
}
async function structuredPageScreenshot({driver},{options}){
 if(options.fullPage){
  assertScreenshotPixels(await driver.executeScript(()=>document.documentElement.scrollWidth*document.documentElement.scrollHeight*devicePixelRatio*devicePixelRatio))
  const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
  const domain=await BrowsingContext.create(driver)
  decodeScreenshot((await domain.captureScreenshot({context:await driver.getWindowHandle(),origin:'document',format:{type:'image/png'}})).data)
 }else{
  assertScreenshotPixels(await driver.executeScript(()=>innerWidth*innerHeight*devicePixelRatio*devicePixelRatio))
  decodeScreenshot(await driver.takeScreenshot())
 }
}
Object.assign(module.exports,{structuredBlur,structuredFocus,structuredClick,structuredDoubleClick,structuredHover,structuredCheck,structuredUncheck,structuredDispatchEvent,structuredFill,structuredPress,structuredPressSequentially,structuredLocatorScreenshot,structuredScroll,structuredSelectOption,structuredSelectText,structuredSetInputFiles,structuredTap,structuredGoBack,structuredGoForward,structuredGoto,structuredReload,structuredViewport,structuredLoadState,structuredWaitTimeout,structuredWaitUrl,structuredPageScreenshot})
`
