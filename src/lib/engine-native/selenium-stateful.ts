import { z } from 'zod'
import { seleniumStockSelector } from './selenium-selector'

const text = z.string().max(2000)
const selector = seleniumStockSelector
const element = z.object({ elementName: selector }).strict()
const coordinate = z.number().int().min(0).max(10000)
const variableName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_.-]{0,100}$/)
const variable = z.object({ variableName }).strict()
export const seleniumGeneratedPasswordId = 'browser.random.data.generate.random.password.and.save.in.variable'
export const seleniumLogVariableId = 'browser.data.diagnostics.log.stored.variable'
export const seleniumWaitPopupId = 'browser.synchronization.wait.for.popup'
const elementVariable = z.object({ elementName: selector, variableName }).strict()
const inputText = text.refine(value => !/[\r\n\t\uE000-\uF8FF]/.test(value))
const namedKeys = [
  'Enter',
  'Escape',
  'Tab',
  'Backspace',
  'Delete',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Space',
  'Shift',
  'Control',
  'Alt',
  'Meta',
  'F1',
  'F2',
  'F3',
  'F4',
  'F5',
  'F6',
  'F7',
  'F8',
  'F9',
  'F10',
  'F11',
  'F12',
]
const keyToken = (value: string) => namedKeys.includes(value) || /^[a-zA-Z0-9]$/.test(value)
const key = text.refine(value => {
  const parts = value.split('+')
  return (
    parts.length <= 5 &&
    parts.every(keyToken) &&
    parts.slice(0, -1).every(v => ['Shift', 'Control', 'Alt', 'Meta'].includes(v)) &&
    new Set(parts).size === parts.length
  )
})
const singleKey = text.refine(keyToken)
const op = <T extends z.ZodType>(id: string, schema: T, fn: string, mutating = false) =>
  [id, schema, fn, mutating] as const
const randomPrefix = 'browser.random.data.generate.random.'
export const seleniumRandomOperations = [
  op(randomPrefix + 'address.and.save.in.variable', variable, 'generateAddress'),
  op(randomPrefix + 'email.and.save.in.variable', variable, 'generateEmail'),
  op(randomPrefix + 'first.name.and.save.in.variable', variable, 'generateFirstName'),
  op(randomPrefix + 'full.name.and.save.in.variable', variable, 'generateFullName'),
  op(randomPrefix + 'last.name.and.save.in.variable', variable, 'generateLastName'),
  op(randomPrefix + 'phone.and.save.in.variable', variable, 'generatePhone'),
  op(randomPrefix + 'unique.text.and.save.in.variable', variable, 'generateUniqueText'),
] as const
export const statefulSeleniumOperations = [
  ...seleniumRandomOperations,
  op(seleniumGeneratedPasswordId, variable, 'generatePassword'),
  op(seleniumLogVariableId, variable, 'logStoredVariable'),
  op(seleniumWaitPopupId, variable, 'waitForPopup'),
  op('browser.pointer.force.click.element', element, 'forceClickElement', true),
  op(
    'browser.pointer.scroll.page.by.offset',
    z.object({ x: z.number().int().min(-10000).max(10000), y: z.number().int().min(-10000).max(10000) }).strict(),
    'scrollPage',
    true,
  ),
  op('browser.keyboard.press', z.object({ key }).strict(), 'pressKey', true),
  op('browser.keyboard.press.key.on.element', z.object({ key, elementName: selector }).strict(), 'pressKeyOn', true),
  op('browser.keyboard.hold.keyboard.key.down', z.object({ key: singleKey }).strict(), 'holdKey', true),
  op('browser.keyboard.release.keyboard.key', z.object({ key: singleKey }).strict(), 'releaseKey', true),
  op(
    'browser.keyboard.type.text.sequentially',
    z.object({ value: inputText, elementName: selector, delay: z.number().int().min(0).max(500) }).strict(),
    'typeSequentially',
    true,
  ),
  op('browser.keyboard.focus', z.object({ target: selector }).strict(), 'focusElement', true),
  op('browser.pointer.blur.element', element, 'blurElement', true),
  op('browser.click.double.click', element, 'doubleClick', true),
  op('browser.click.right.click', element, 'rightClick', true),
  op('browser.hover.hover', element, 'hoverElement', true),
  op(
    'browser.pointer.drag.element.to.element',
    z.object({ sourceName: selector, targetName: selector }).strict(),
    'dragElement',
    true,
  ),
  op('browser.pointer.scroll.element.into.view', element, 'scrollElement', true),
  op(
    'browser.pointer.click.page.coordinates',
    z.object({ x: coordinate, y: coordinate }).strict(),
    'clickCoordinates',
    true,
  ),
  op(
    'browser.pointer.click.element.coordinates',
    z.object({ elementName: selector, x: coordinate, y: coordinate }).strict(),
    'clickElementCoordinates',
    true,
  ),
  op(
    'browser.forms.fill.content.editable.element',
    z.object({ elementName: selector, value: inputText }).strict(),
    'fillEditable',
    true,
  ),
  op(
    'browser.forms.fill.date.input',
    z.object({ elementName: selector, value: z.string().regex(/^(?:\d{4}-\d{2}-\d{2})?$/) }).strict(),
    'fillDate',
    true,
  ),
  op(
    'browser.browser.state.set.local.storage.value',
    z.object({ key: text, value: text }).strict(),
    'setLocalStorage',
    true,
  ),
  op(
    'browser.browser.state.set.session.storage.value',
    z.object({ key: text, value: text }).strict(),
    'setSessionStorage',
    true,
  ),
  op('browser.browser.state.clear.web.storage', z.object({}).strict(), 'clearWebStorage', true),
  op(
    'browser.browser.assertion.assert.local.storage.value',
    z.object({ key: text, expected: text }).strict(),
    'assertLocalStorage',
  ),
  op(
    'browser.browser.assertion.assert.session.storage.value',
    z.object({ key: text, expected: text }).strict(),
    'assertSessionStorage',
  ),
  op('browser.store.store.element.text', elementVariable, 'storeElementText'),
  op('browser.store.store.text.input.text', elementVariable, 'storeInputText'),
  op('browser.store.store.textarea.text', elementVariable, 'storeTextAreaText'),
  op(
    'browser.data.diagnostics.store.element.attribute',
    z.object({ attribute: text, elementName: selector, variableName }).strict(),
    'storeElementAttribute',
  ),
  op('browser.data.diagnostics.store.current.url', variable, 'storeCurrentUrl'),
  op('browser.data.diagnostics.store.page.title', variable, 'storePageTitle'),
  op('browser.text.assertion.assert.element.contains.stored.variable.text', elementVariable, 'assertContainsStored'),
  op(
    'browser.input.fill.input.with.stored.value',
    z.object({ fieldName: selector, variableName }).strict(),
    'fillStored',
    true,
  ),
  op(
    'browser.browser.state.set.storage.from.variable',
    z.object({ key: text, variableName }).strict(),
    'setStorageFromStored',
    true,
  ),
  op('browser.browser.state.navigate.to.stored.url', variable, 'navigateStored'),
  op('browser.tabs.frames.dialogs.accept.next.dialog', z.object({}).strict(), 'acceptNextDialog', true),
  op('browser.tabs.frames.dialogs.dismiss.next.dialog', z.object({}).strict(), 'dismissNextDialog', true),
  op(
    'browser.tabs.frames.dialogs.answer.next.prompt.dialog',
    z.object({ value: text }).strict(),
    'answerNextPrompt',
    true,
  ),
  op('browser.synchronization.wait.for.dialog', variable, 'waitForDialog', true),
  op('browser.synchronization.wait.for.request', z.object({ urlPart: text }).strict(), 'waitForRequest'),
  op(
    'browser.synchronization.wait.for.response',
    z.object({ urlPart: text, status: z.number().int().min(100).max(599) }).strict(),
    'waitForResponse',
  ),
] as const
export const seleniumBidiOperationIds = new Set<string>(statefulSeleniumOperations.slice(-6).map(op => op[0]))

export const statefulSeleniumActionSource = `
const {Key,Origin}=require('selenium-webdriver')
const keyboardNames={Enter:Key.ENTER,Escape:Key.ESCAPE,Tab:Key.TAB,Backspace:Key.BACK_SPACE,Delete:Key.DELETE,Insert:Key.INSERT,Home:Key.HOME,End:Key.END,PageUp:Key.PAGE_UP,PageDown:Key.PAGE_DOWN,ArrowUp:Key.ARROW_UP,ArrowDown:Key.ARROW_DOWN,ArrowLeft:Key.ARROW_LEFT,ArrowRight:Key.ARROW_RIGHT,Space:Key.SPACE,Shift:Key.SHIFT,Control:Key.CONTROL,Alt:Key.ALT,Meta:Key.META}
for(let i=1;i<=12;i++) keyboardNames['F'+i]=Key['F'+i]
const nativeKey=key=>Object.hasOwn(keyboardNames,key)?keyboardNames[key]:key
async function focusOn(driver,selector) {
  const element=await one(driver,selector)
  const focused=await driver.executeScript(e=>{e.focus();return document.activeElement===e},element)
  if(!focused)throw new Error('Element did not receive keyboard focus')
  return element
}
async function focusElement({driver},{target}) {await focusOn(driver,target)}
async function blurElement({driver},{elementName}) {const e=await one(driver,elementName);await driver.executeScript(e=>e.blur(),e)}
async function pressKey({driver,heldKeys},{key}) {
  const parts=key.split('+').map(nativeKey), main=parts.pop()
  if(heldKeys.has(main))throw new Error('Cannot release a held key during a separate key press')
  const modifiers=parts.filter(part=>!heldKeys.has(part))
  const actions=driver.actions()
  for(const part of modifiers)actions.keyDown(part)
  actions.keyDown(main).keyUp(main)
  for(const part of modifiers.reverse())actions.keyUp(part)
  await actions.perform()
}
async function pressKeyOn(context,{elementName,key}) {await focusOn(context.driver,elementName);await pressKey(context,{key})}
async function holdKey({driver,heldKeys},{key}) {
  const value=nativeKey(key)
  if(heldKeys.has(value))throw new Error('Key already held')
  await driver.actions().keyDown(value).perform();heldKeys.add(value)
}
async function releaseKey({driver,heldKeys},{key}) {
  const value=nativeKey(key)
  if(!heldKeys.has(value))throw new Error('Key not held')
  await driver.actions().keyUp(value).perform();heldKeys.delete(value)
}
async function typeSequentially(context,{elementName,value,delay}) {
  const e=await focusOn(context.driver,elementName)
  if(context.heldKeys.size)throw new Error('Release all held keys before typing text')
  for(const char of value){context.signal.throwIfAborted();await e.sendKeys(char);if(delay)await sleep(delay,undefined,{signal:context.signal})}
}
async function scrollTo(driver,element) {await driver.executeScript(e=>{const r=e.getBoundingClientRect();if(r.left<0||r.top<0||r.right>innerWidth||r.bottom>innerHeight)e.scrollIntoView({block:'center',inline:'center',behavior:'instant'})},element)}
async function pointerCenter(driver,name) {
  const e=await one(driver,name);await scrollTo(driver,e)
  const ok=await driver.executeScript(e=>{
    const rect=e.getBoundingClientRect(),x=(Math.max(0,rect.left)+Math.min(innerWidth,rect.right))/2,y=(Math.max(0,rect.top)+Math.min(innerHeight,rect.bottom))/2
    const hit=document.elementFromPoint(x,y)
    return rect.width>0&&rect.height>0&&hit&&(hit===e||e.contains(hit))
  },e)
  if(!ok)throw new Error('Element pointer target is not visible and unobstructed')
  return e
}
async function doubleClick({driver},{elementName}) {await driver.actions().doubleClick(await pointerCenter(driver,elementName)).perform()}
async function rightClick({driver},{elementName}) {await driver.actions().contextClick(await pointerCenter(driver,elementName)).perform()}
async function hoverElement({driver},{elementName}) {await driver.actions().move({origin:await pointerCenter(driver,elementName)}).perform()}
async function dragElement({driver},{sourceName,targetName}) {
  const from=await pointerCenter(driver,sourceName),to=await pointerCenter(driver,targetName)
  await driver.actions().dragAndDrop(from,to).perform()
}
async function scrollElement({driver},{elementName}) {
  const e=await one(driver,elementName);await scrollTo(driver,e)
  if(!await driver.executeScript(e=>{const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&r.right>0&&r.bottom>0&&r.left<innerWidth&&r.top<innerHeight},e))
    throw new Error('Element is not in the viewport')
}
async function clickCoordinates({driver},{x,y}) {
  if(!await driver.executeScript((x,y)=>x<innerWidth&&y<innerHeight,x,y))throw new Error('Pointer coordinates outside viewport')
  await driver.actions().move({origin:Origin.VIEWPORT,x,y}).click().perform()
}
async function clickElementCoordinates({driver},{elementName,x,y}) {
  const element=await one(driver,elementName);await scrollTo(driver,element)
  const point=await driver.executeScript((e,x,y)=>{
    const r=e.getBoundingClientRect(),px=r.left+e.clientLeft+x,py=r.top+e.clientTop+y
    const hit=document.elementFromPoint(px,py)
    if(x>=e.clientWidth||y>=e.clientHeight||!hit||!(hit===e||e.contains(hit)))return null
    return {x:Math.round(px),y:Math.round(py)}
  },element,x,y)
  if(!point)throw new Error('Element pointer coordinate is outside the unobstructed padding box')
  await clickCoordinates({driver},point)
}
async function fillEditable({driver},{elementName,value}) {
  const e=await one(driver,elementName)
  if(!await driver.executeScript(e=>e.isContentEditable&&e.getAttribute('contenteditable')!==null,e))
    throw new Error('Expected contenteditable root')
  await e.clear();if(value)await e.sendKeys(value)
  assert.equal(await e.getProperty('textContent'),value)
}
async function fillDate({driver},{elementName,value}) {
  const e=await one(driver,elementName)
  const actual=await driver.executeScript((e,v)=>{
    if(e.tagName!=='INPUT'||e.type!=='date'||e.disabled||e.readOnly)throw new Error('Expected editable date input')
    const probe=document.createElement('input');probe.type='date';probe.value=v
    if(probe.value!==v)throw new Error('Invalid ISO date value')
    e.focus();e.value=v;e.dispatchEvent(new Event('input',{bubbles:true,composed:true}));e.dispatchEvent(new Event('change',{bubbles:true}))
    return e.value
  },e,value)
  assert.equal(actual,value)
}
async function setLocalStorage({driver},{key,value}) {await driver.executeScript((k,v)=>localStorage.setItem(k,v),key,value)}
async function setSessionStorage({driver},{key,value}) {await driver.executeScript((k,v)=>sessionStorage.setItem(k,v),key,value)}
async function clearWebStorage({driver}) {await driver.executeScript(()=>{localStorage.clear();sessionStorage.clear()})}
async function assertLocalStorage({driver},{key,expected}) {assert.equal(await driver.executeScript(k=>localStorage.getItem(k)??'',key),expected)}
async function assertSessionStorage({driver},{key,expected}) {assert.equal(await driver.executeScript(k=>sessionStorage.getItem(k)??'',key),expected)}
function store({variables},name,value) {
  if(typeof value!=='string'||value.length>65536)throw new Error('Stored value is not a bounded string')
  for(const item of variables.values())if(item?.type==='sensitive'&&typeof item.value==='string'&&value.includes(item.value))
    throw Error('Sensitive generated value cannot enter ordinary runtime storage')
  if(!variables.has(name)&&variables.size>=200)throw new Error('Too many stored variables')
  if(variables.get(name)?.type==='sensitive')throw new Error('Sensitive runtime value cannot be overwritten')
  variables.set(name,value)
}
const generatedSecretMarker=Symbol('selenium-generated-password')
const syntheticValueMarker=Symbol('selenium-generated-synthetic-value')
function storeSynthetic(context,name,value){
 if(typeof value!=='string'||value.length>1024)throw Error('Synthetic value outside bounded diagnostic contract')
 store(context,name,value)
 context.variables.set(name,{type:'synthetic',marker:syntheticValueMarker,value})
}
const {randomBytes:passwordRandomBytes}=require('node:crypto')
async function generatePassword(context,{variableName}){
  if(context.variables.has(variableName)||context.variables.size>=200)throw Error('Generated password requires a new runtime variable')
  // A cryptographically random, bounded synthetic secret. Never emit the value.
  const value='Aa1!'+passwordRandomBytes(24).toString('base64url')
  context.variables.set(variableName,{type:'sensitive',marker:generatedSecretMarker,value})
}
function logStoredVariable(context,{variableName}){
  if(!context.variables.has(variableName))throw Error('Stored variable unavailable')
  const item=context.variables.get(variableName)
  if(item?.type==='synthetic'&&item.marker===syntheticValueMarker){
    context.stepDiagnostic={type:'synthetic',value:item.value}
    return
  }
  const type=typeof item==='string'?'string':item?.type
  if(!['string','sensitive','download','artifactPath','screenshot','popup'].includes(type))throw Error('Invalid stored runtime value')
  context.stepDiagnostic={type,value:'[REDACTED]'}
}
async function forceClickElement({driver},{elementName}){
  const element=await one(driver,elementName)
  // Deliberately skip the hit-target check, but use a genuine WebDriver pointer.
  // A covering element may receive the event, exactly as with a forced pointer.
  await scrollTo(driver,element)
  const point=await driver.executeScript(e=>{
    const r=e.getBoundingClientRect(),left=Math.max(0,r.left),right=Math.min(innerWidth,r.right),top=Math.max(0,r.top),bottom=Math.min(innerHeight,r.bottom)
    if(!e.isConnected||right<=left||bottom<=top)return null
    return {x:Math.floor((left+right)/2),y:Math.floor((top+bottom)/2)}
  },element)
  if(!point)throw Error('Forced pointer requires a nonempty in-view element box')
  await clickCoordinates({driver},point)
}
async function waitForPopup(context,{variableName}){
  if(context.variables.has(variableName)||context.variables.size>=200)throw Error('Popup variable must be new')
  const {driver,signal}=context
  const before=await knownTabs(context),original=await driver.getWindowHandle()
  const deadline=Date.now()+10000
  while(Date.now()<deadline){
    signal.throwIfAborted()
    const handles=await driver.getAllWindowHandles()
    const created=handles.filter(handle=>!before.includes(handle))
    if(created.length>1||before.some(handle=>!handles.includes(handle)))throw Error('Ambiguous future popup')
    if(created.length===1){
      if(await driver.getWindowHandle()!==original)throw Error('Current tab changed during popup wait')
      context.tabs.push(created[0])
      context.variables.set(variableName,{type:'popup',handle:created[0]})
      return
    }
    await sleep(50,undefined,{signal})
  }
  throw Error('Native future popup timed out')
}
async function generateAddress(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.location.streetAddress())}
async function generateEmail(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.internet.email())}
async function generateFirstName(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.person.firstName())}
async function generateFullName(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.person.fullName())}
async function generateLastName(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.person.lastName())}
async function generatePhone(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.phone.number())}
async function generateUniqueText(context,{variableName}) {const {faker}=await import('@faker-js/faker');storeSynthetic(context,variableName,faker.string.uuid())}
async function scrollPage({driver},{x,y}) {await driver.actions({async:true}).scroll(0,0,x,y,'viewport',100).perform()}
function stored({variables},name) {
 const value=variables.get(name)
 if(typeof value==='string')return value
 if(value?.type==='synthetic'&&value.marker===syntheticValueMarker)return value.value
 if(value?.type==='string'&&value.sensitivity==='observed'&&typeof value.value==='string'&&value.value.length<=4096)return value.value
 throw new Error('Missing stored string '+name)
}
async function storeElementText(context,{elementName,variableName}) {store(context,variableName,(await (await one(context.driver,elementName)).getProperty('textContent'))??'')}
async function storeInputText(context,{elementName,variableName}) {
  const e=await one(context.driver,elementName);if((await e.getTagName())!=='input')throw new Error('Expected input element')
  store(context,variableName,await e.getProperty('value'))
}
async function storeTextAreaText(context,{elementName,variableName}) {
  const e=await one(context.driver,elementName);if((await e.getTagName())!=='textarea')throw new Error('Expected textarea element')
  store(context,variableName,await e.getProperty('value'))
}
async function storeElementAttribute(context,{elementName,variableName,attribute}) {
  const e=await one(context.driver,elementName)
  store(context,variableName,await context.driver.executeScript((e,a)=>e.getAttribute(a)??'',e,attribute))
}
async function storeCurrentUrl(context,{variableName}) {store(context,variableName,await context.driver.getCurrentUrl())}
async function storePageTitle(context,{variableName}) {store(context,variableName,await context.driver.getTitle())}
async function assertContainsStored(context,{elementName,variableName}) {
  const actual=(await (await one(context.driver,elementName)).getProperty('textContent'))??''
  assert.ok(actual.includes(stored(context,variableName)),'Expected element to contain stored string '+variableName)
}
async function fillStored(context,{fieldName,variableName}) {
  const item=context.variables.get(variableName)
  if(item?.type==='sensitive'){
    if(item.marker!==generatedSecretMarker)throw Error('Invalid sensitive runtime value')
    const {driver}=context, selected=new URL(context.baseURL).origin
    const element=await one(driver,fieldName)
    if(new URL(await driver.getCurrentUrl()).origin!==selected||
      !await driver.executeScript((e,origin)=>e instanceof HTMLInputElement&&e.type==='password'&&window===window.top&&location.origin===origin&&e.isConnected&&!e.disabled&&!e.readOnly,element,selected)||
      !await element.isDisplayed()||!await element.isEnabled())throw Error('Generated password requires a selected-origin editable password field')
    await element.clear();await element.sendKeys(item.value)
    return
  }
  const value=stored(context,variableName)
  if(/[\\r\\n\\t\\uE000-\\uF8FF]/.test(value))throw new Error('Stored value not eligible for native text field fill')
  await fill(context,{target:fieldName,value})
}
async function setStorageFromStored(context,{key,variableName}) {await setLocalStorage(context,{key,value:stored(context,variableName)})}
async function navigateStored(context,{variableName}) {
  const url=new URL(stored(context,variableName))
  if(url.origin!==new URL(context.baseURL).origin||url.username||url.password)throw new Error('Stored URL is not on selected deployment')
  await context.driver.get(url.href)
}
async function bidiDomain(context,kind) {
  if(kind==='dialog') {
    const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
    return {domain:await BrowsingContext.create(context.driver),event:BrowsingContext.USER_PROMPT_OPENED,closeEvent:BrowsingContext.USER_PROMPT_CLOSED}
  }
  const {Network}=require('selenium-webdriver/bidi/generated/network')
  return {domain:await Network.create(context.driver),event:kind==='request'?Network.BEFORE_REQUEST_SENT:Network.RESPONSE_STARTED}
}
async function waitEvent(context,kind,predicate,handle) {
  context.signal.throwIfAborted()
  const browsingContext=await context.driver.getWindowHandle()
  const {domain,event,closeEvent}=await bidiDomain(context,kind)
  let resolve,reject,subscription,timer,settled=false
  const promise=new Promise((r,j)=>{resolve=r;reject=j})
  promise.catch(()=>undefined)
  const stop=()=>{if(!settled){settled=true;reject(context.signal.reason??new Error('Native event wait cancelled'))}}
  context.signal.addEventListener('abort',stop,{once:true})
  try {
    subscription=await domain.addCallback(event,data=>{
      if(settled||data.context!==browsingContext||!predicate(data))return
      settled=true
      Promise.resolve().then(()=>handle?handle(domain,data,closeEvent):data).then(resolve,reject)
    })
    if(context.signal.aborted)stop()
    timer=setTimeout(()=>{if(!settled){settled=true;reject(new Error('Native browser event timed out'))}},10000)
    return await promise
  } finally {
    clearTimeout(timer);context.signal.removeEventListener('abort',stop)
    if(subscription)await subscription.unsubscribe()
  }
}
// The BiDi command may return just before ChromeDriver observes the prompt
// disappearing. Wait for the actual corresponding native close event as well.
async function handlePrompt(domain,closeEvent,data,accept,userText) {
  let resolve,reject,timer
  const closed=new Promise((r,j)=>{resolve=r;reject=j})
  closed.catch(()=>undefined)
  const subscription=await domain.addCallback(closeEvent,event=>{
    if(event.context!==data.context)return
    if(data.type!=='alert'&&event.accepted!==accept)reject(new Error('Native dialog closed with unexpected acceptance'))
    else resolve()
  })
  try{
    timer=setTimeout(()=>reject(new Error('Native dialog close was not observed')),5000)
    await domain.handleUserPrompt({context:data.context,accept,...(userText===undefined?{}:{userText})})
    await closed
  } finally {clearTimeout(timer);await subscription.unsubscribe()}
}
async function registerDialog(context,accept,userText) {
  if(context.pendingDialog)throw new Error('Previous next-dialog handler is still pending')
  const handle=await context.driver.getWindowHandle()
  const {domain,event,closeEvent}=await bidiDomain(context,'dialog')
  let resolve,reject
  const promise=new Promise((r,j)=>{resolve=r;reject=j})
  promise.catch(()=>undefined)
  const pending={promise,started:false,error:null,subscription:null}
  context.pendingDialog=pending
  pending.subscription=await domain.addCallback(event,data=>{
    if(data.context!==handle||pending.started)return
    pending.started=true
    Promise.resolve().then(async()=>{
      if(userText!==undefined&&data.type!=='prompt'){
        await handlePrompt(domain,closeEvent,data,false)
        throw new Error('Expected a native prompt dialog')
      }
      await handlePrompt(domain,closeEvent,data,accept,userText)
    }).then(resolve,error=>{pending.error=error;reject(error)})
  })
}
async function flushDialog(context,final=false,afterAction=false) {
  const pending=context.pendingDialog
  if(!pending)return
  if(!pending.started&&afterAction){
    // Registration is nonblocking; following native actions can produce the
    // prompt just before their HTTP acknowledgement. Do not replay the action.
    await Promise.race([pending.promise,sleep(750,undefined,{signal:context.signal})])
  }
  if(!pending.started) {if(final)throw new Error('Expected native next dialog was never observed');return}
  try {await pending.promise}
  finally {await pending.subscription.unsubscribe();context.pendingDialog=null}
}
async function acceptNextDialog(context){await registerDialog(context,true)}
async function dismissNextDialog(context){await registerDialog(context,false)}
async function answerNextPrompt(context,{value}){await registerDialog(context,true,value)}
async function waitForDialog(context,{variableName}) {
  if(context.pendingDialog)throw new Error('Cannot wait while a next-dialog handler is pending')
  const message=await waitEvent(context,'dialog',()=>true,async(domain,data,closeEvent)=>{
    await handlePrompt(domain,closeEvent,data,false);return data.message
  })
  store(context,variableName,message)
}
async function waitForRequest(context,{urlPart}) {await waitEvent(context,'request',data=>data.request.url.includes(urlPart))}
async function waitForResponse(context,{urlPart,status}) {await waitEvent(context,'response',data=>data.response.url.includes(urlPart)&&data.response.status===status)}
Object.assign(module.exports,{generatePassword,logStoredVariable,forceClickElement,waitForPopup,generateAddress,generateEmail,generateFirstName,generateFullName,generateLastName,generatePhone,generateUniqueText,scrollPage,pressKey,pressKeyOn,holdKey,releaseKey,typeSequentially,focusElement,blurElement,doubleClick,rightClick,hoverElement,dragElement,scrollElement,clickCoordinates,clickElementCoordinates,fillEditable,fillDate,setLocalStorage,setSessionStorage,clearWebStorage,assertLocalStorage,assertSessionStorage,storeElementText,storeInputText,storeTextAreaText,storeElementAttribute,storeCurrentUrl,storePageTitle,assertContainsStored,fillStored,setStorageFromStored,navigateStored,acceptNextDialog,dismissNextDialog,answerNextPrompt,waitForDialog,waitForRequest,waitForResponse,flushDialog})
`
