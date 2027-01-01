import { z } from 'zod'
import { seleniumStockSelector } from './selenium-selector'

const text = z.string().max(2000)
const selector = seleniumStockSelector
const index = z.number().int().min(0).max(10000)
const inputText = text.refine(value => !/[\r\n\t\uE000-\uF8FF]/.test(value))
const route = text.regex(/^\/(?![/\\])/)
const element = z.object({ elementName: selector }).strict()
const expected = z.object({ elementName: selector, expected: z.boolean() }).strict()
const op = <T extends z.ZodType>(id: string, schema: T, fn: string, changesData = false) =>
  [id, schema, fn, changesData] as const

/** Stock operation IDs and exact named input packets. No driver-dialect fallback. */
export const extendedSeleniumOperations = [
  op('browser.forms.choose.radio.control', element, 'chooseRadio', true),
  op('browser.input.check', element, 'check', true),
  op('browser.input.uncheck', element, 'uncheck', true),
  op(
    'browser.forms.select.dropdown.option.by.label',
    z.object({ elementName: selector, label: text }).strict(),
    'selectLabel',
    true,
  ),
  op(
    'browser.forms.select.dropdown.option.by.value',
    z.object({ elementName: selector, value: text }).strict(),
    'selectValue',
    true,
  ),
  op(
    'browser.forms.select.dropdown.option.by.index',
    z.object({ elementName: selector, index }).strict(),
    'selectIndex',
    true,
  ),
  op(
    'browser.input.select.dropdown.option',
    z.object({ elementName: selector, optionName: text }).strict(),
    'selectName',
    true,
  ),
  op('browser.assertions.checked', z.object({ target: selector, checked: z.boolean() }).strict(), 'assertChecked'),
  op('browser.assertions.visible', z.object({ target: selector }).strict(), 'assertVisible'),
  op('browser.assertions.hidden', z.object({ target: selector }).strict(), 'assertHidden'),
  op(
    'browser.assertions.visibility',
    z.object({ elementName: selector, isVisible: z.boolean() }).strict(),
    'assertVisibility',
  ),
  op('browser.element.state.assertion.assert.element.attached', expected, 'assertAttached'),
  op('browser.element.state.assertion.assert.element.enabled', expected, 'assertEnabled'),
  op(
    'browser.active.state.assertion.assert.element.active',
    z.object({ elementName: selector, isActive: z.boolean() }).strict(),
    'assertActive',
  ),
  op('browser.element.state.assertion.assert.element.editable', expected, 'assertEditable'),
  op('browser.element.state.assertion.assert.element.focused', expected, 'assertFocused'),
  op('browser.element.state.assertion.assert.element.empty', expected, 'assertEmpty'),
  op(
    'browser.element.property.assertion.assert.element.attribute',
    z.object({ elementName: selector, attribute: text, expected: text }).strict(),
    'assertAttribute',
  ),
  op(
    'browser.element.property.assertion.assert.element.class',
    z.object({ elementName: selector, className: text, shouldHave: z.boolean() }).strict(),
    'assertClass',
  ),
  op(
    'browser.element.property.assertion.assert.element.css.property',
    z.object({ elementName: selector, property: text, expected: text }).strict(),
    'assertCss',
  ),
  op(
    'browser.element.property.assertion.assert.element.count',
    z.object({ elementName: selector, expected: index }).strict(),
    'assertCount',
  ),
  op(
    'browser.assertions.ordered.texts',
    z.object({ target: selector, expectedTexts: z.array(text).max(200) }).strict(),
    'assertOrderedTexts',
  ),
  op('browser.navigation.assertion.assert.url.route.equals', z.object({ route }).strict(), 'assertRoute'),
  op('browser.navigation.go.back', z.object({}).strict(), 'goBack'),
  op('browser.browser.state.go.forward', z.object({}).strict(), 'goForward'),
  op('browser.synchronization.wait.for.url', z.object({ expected: text }).strict(), 'waitUrl'),
  op('browser.wait.wait.for.url.route', z.object({ route }).strict(), 'waitRoute'),
  op(
    'browser.synchronization.wait.for.load.state',
    z.object({ state: z.enum(['load', 'domcontentloaded', 'networkidle']) }).strict(),
    'waitLoad',
  ),
  op('browser.waits.page-ready', z.object({}).strict(), 'waitPageReady'),
  op(
    'browser.synchronization.wait.for.element.state',
    z.object({ elementName: selector, state: z.enum(['attached', 'detached', 'visible', 'hidden']) }).strict(),
    'waitElementState',
  ),
  op('browser.wait.wait.for.element', element, 'waitVisible'),
  op('browser.wait.wait.for.element.to.disappear', element, 'waitHidden'),
  op(
    'browser.synchronization.wait.for.element.text',
    z.object({ elementName: selector, expectedText: text }).strict(),
    'waitText',
  ),
  op(
    'browser.synchronization.wait.for.input.value',
    z.object({ elementName: selector, expectedValue: text }).strict(),
    'waitValue',
  ),
  op('browser.tabs.frames.dialogs.click.and.switch.to.popup', element, 'clickPopup', true),
  op('browser.tabs.frames.dialogs.switch.browser.tab', z.object({ index }).strict(), 'switchTab', true),
  op('browser.tabs.frames.dialogs.close.current.browser.tab', z.object({}).strict(), 'closeTab', true),
  op(
    'browser.tabs.frames.dialogs.click.element.inside.frame',
    z.object({ elementName: selector, frameName: selector }).strict(),
    'clickInsideFrame',
    true,
  ),
  op(
    'browser.tabs.frames.dialogs.fill.element.inside.frame',
    z.object({ elementName: selector, frameName: selector, value: inputText }).strict(),
    'fillInsideFrame',
    true,
  ),
] as const

/** Reusable native WebDriver action functions. Literal DOM queries supplement WebDriver where necessary. */
export const extendedSeleniumActionSource = `
async function binaryElement(driver, selector, kind) {
  const element = await one(driver,selector)
  const type = await element.getProperty('type')
  if (await element.getTagName() !== 'input' || !['checkbox','radio'].includes(type) || (kind && type !== kind))
    throw new Error('Native binary action requires the reviewed HTML '+(kind || 'checkbox/radio')+' input')
  return element
}
async function setChecked({driver}, {elementName}, checked, kind) {
  const element = await binaryElement(driver,elementName,kind)
  if ((await element.isSelected()) !== checked) await element.click()
  assert.equal(await element.isSelected(),checked,'Binary control did not reach requested state')
}
async function chooseRadio(context,inputs){ await setChecked(context,inputs,true,'radio') }
async function check(context,inputs){ await setChecked(context,inputs,true,'checkbox') }
async function uncheck(context,inputs){ await setChecked(context,inputs,false,'checkbox') }
async function assertChecked({driver},{target,checked}) {
  assert.equal(await (await binaryElement(driver,target)).isSelected(),checked)
}
async function selectOption({driver},{elementName}, property, expected) {
  const element = await one(driver, elementName)
  if (await element.getTagName() !== 'select' || await element.getProperty('multiple'))
    throw new Error('Native select requires a single-select HTML control')
  if (!await element.isEnabled()) throw new Error('Select control is disabled')
  const options = await element.findElements(By.css('option'))
  const matches = []
  for (const option of options) {
    const match = property === 'valueOrLabel'
      ? await option.getProperty('value') === expected || await option.getProperty('label') === expected
      : await option.getProperty(property) === expected
    if (match) matches.push(option)
  }
  if (matches.length !== 1) throw new Error('Reviewed option did not identify exactly one option')
  const option = matches[0]
  if (!await option.isEnabled()) throw new Error('Reviewed option is disabled')
  if (!await option.isSelected()) await option.click()
  assert.equal(await option.isSelected(),true,'Reviewed option not selected')
  assert.equal((await element.findElements(By.css('option:checked'))).length,1,'Unexpected selected option count')
}
async function selectLabel(context,inputs){await selectOption(context,inputs,'label',inputs.label)}
async function selectValue(context,inputs){await selectOption(context,inputs,'value',inputs.value)}
async function selectIndex(context,inputs){await selectOption(context,inputs,'index',inputs.index)}
async function selectName(context,inputs){await selectOption(context,inputs,'valueOrLabel',inputs.optionName)}

// Match layout visibility (including transparent boxes and display:contents) rather than WebDriver's
// displayedness heuristic. One read executes against one uniquely matched light DOM element.
async function visibility(driver, element) {
  return driver.executeScript(function(target) {
    function visible(node) {
      const style = getComputedStyle(node)
      if (style.display === 'contents') {
        for (const child of node.childNodes) {
          if (child.nodeType === Node.ELEMENT_NODE && visible(child)) return true
          if (child.nodeType === Node.TEXT_NODE) {
            const range = child.ownerDocument.createRange()
            range.selectNode(child)
            const box = range.getBoundingClientRect()
            if (box.width > 0 && box.height > 0) return true
          }
        }
        return false
      }
      if (!node.checkVisibility() || style.visibility !== 'visible') return false
      const box = node.getBoundingClientRect()
      return box.width > 0 && box.height > 0
    }
    return visible(target)
  },element)
}
async function optionalUnique(driver,selector) {
  const elements = await findNativeElements(driver,selector)
  if (elements.length > 1) throw new Error('Reviewed visibility/wait input matched multiple elements')
  return elements[0]
}
async function assertVisible({driver},{target}) {
  assert.equal(await visibility(driver,await one(driver,target)),true)
}
async function assertHidden({driver},{target}) {
  const element = await optionalUnique(driver,target)
  assert.equal(element ? await visibility(driver,element) : false,false)
}
async function assertVisibility(context,{elementName,isVisible}) {
  if(isVisible) await assertVisible(context,{target:elementName})
  else await assertHidden(context,{target:elementName})
}
async function assertAttached({driver},{elementName,expected}) {
  assert.equal((await findNativeElements(driver,elementName)).length > 0,expected)
}
async function nativeControlState(driver,element) {
  return driver.executeScript(function(target) {
    if (!['INPUT','TEXTAREA','SELECT','BUTTON','OPTION','OPTGROUP'].includes(target.tagName))
      throw new Error('Only native HTML control state is qualified')
    if (target.closest('[aria-disabled]')) throw new Error('Custom ARIA disabled semantics are not qualified')
    return {enabled:!target.matches(':disabled'),editable: ['INPUT','TEXTAREA','SELECT'].includes(target.tagName) && !target.matches(':disabled') && !target.readOnly,tag:target.tagName,type:target.type}
  },element)
}
async function assertEnabled({driver},{elementName,expected}) {
  assert.equal((await nativeControlState(driver,await one(driver,elementName))).enabled,expected)
}
async function assertActive(context,{elementName,isActive}) {await assertEnabled(context,{elementName,expected:isActive})}
async function assertEditable({driver},{elementName,expected}) {
  const state = await nativeControlState(driver,await one(driver,elementName))
  if (!['INPUT','TEXTAREA','SELECT'].includes(state.tag) || (state.tag === 'INPUT' && !['text','search','email','tel','url','number','password'].includes(state.type)))
    throw new Error('Unsupported native editable control type')
  assert.equal(state.editable,expected)
}
async function assertFocused({driver},{elementName,expected}) {
  const element = await one(driver,elementName)
  assert.equal(await driver.executeScript(target=>target===document.activeElement,element),expected)
}
async function assertEmpty({driver},{elementName,expected}) {
  const value = await driver.executeScript(target=>['INPUT','TEXTAREA','SELECT'].includes(target.tagName)?target.value:target.textContent??'',await one(driver,elementName))
  assert.equal(value.length===0,expected)
}
async function assertAttribute({driver},{elementName,attribute,expected}) {
  assert.equal((await driver.executeScript((target,name)=>target.getAttribute(name),await one(driver,elementName),attribute))??'',expected)
}
async function assertClass({driver},{elementName,className,shouldHave}) {
  const classes = ((await driver.executeScript(target=>target.getAttribute('class'),await one(driver,elementName)))??'').split(/\\s+/)
  assert.equal(classes.includes(className),shouldHave)
}
async function assertCss({driver},{elementName,property,expected}) {
  assert.equal(await driver.executeScript((target,name)=>getComputedStyle(target).getPropertyValue(name),await one(driver,elementName),property),expected)
}
async function assertCount({driver},{elementName,expected}) {
  assert.equal((await findNativeElements(driver,elementName)).length,expected)
}
async function assertOrderedTexts({driver},{target,expectedTexts}) {
  const elements = await findNativeElements(driver,target)
  const actual = await Promise.all(elements.map(element=>element.getProperty('textContent')))
  assert.deepEqual(actual,expectedTexts)
}

async function managedHistory(context,delta){
 const {driver,policy}=context
 const {BrowsingContext}=require('selenium-webdriver/bidi/generated/browsing_context')
 const domain=await BrowsingContext.create(driver),selected=await driver.getWindowHandle()
 let timer
 try{await Promise.race([domain.traverseHistory({context:selected,delta}),
  new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Managed native history navigation timed out')),15000)})])}
 finally{clearTimeout(timer)}
 await policy.check()
 await waitLoad(context,{state:'load'})
}
async function goBack(context) {if(process.env.APPRAISE_NATIVE_POLICY==='1')return managedHistory(context,-1);await context.driver.navigate().back()}
async function goForward(context) {if(process.env.APPRAISE_NATIVE_POLICY==='1')return managedHistory(context,1);await context.driver.navigate().forward()}
async function waitUrl({driver,policy},{expected}) {
  await driver.wait(async()=> (await policy.currentUrl(driver)).includes(expected),10000,'Expected URL substring did not become available')
}
async function waitRoute({driver,policy},{route}) {
  await driver.wait(async()=>{const pathname=new URL(await policy.currentUrl(driver)).pathname;return pathname===route||pathname.endsWith(route)},10000,'Expected route did not become available')
}
async function assertRoute({driver,policy},{route}) {
  const expected=route.toLowerCase()
  // A route assertion may wait; expiry is an assertion outcome only for an observed mismatching route.
  const matched=await driver.wait(async()=>new URL(await policy.currentUrl(driver)).pathname===expected,10000).catch(error=>{
    if(error.name==='TimeoutError') return false
    throw error
  })
  const actual = new URL(await driver.getCurrentUrl()).pathname
  assert.equal(actual,expected)
  assert.equal(matched,true)
}
async function waitLoad(context,{state}) {
  if(state==='networkidle')return waitNativeNetworkIdle(context)
  const {driver}=context
  await driver.wait(async()=>{const ready=await driver.executeScript('return document.readyState');return ready==='complete'||(state==='domcontentloaded'&&ready==='interactive')},10000,'Document did not reach expected state')
}
async function waitPageReady(context){await waitLoad(context,{state:'domcontentloaded'})}
async function waitElementState({driver},{elementName,state}) {
  await driver.wait(async()=>{
    const element = await optionalUnique(driver,elementName)
    if(state==='attached') return !!element
    if(state==='detached') return !element
    const visible=element?await visibility(driver,element):false
    return state==='visible'?visible:!visible
  },10000,'Reviewed element did not reach expected state')
}
async function waitVisible(context,{elementName}){await waitElementState(context,{elementName,state:'visible'})}
async function waitHidden(context,{elementName}){await waitElementState(context,{elementName,state:'hidden'})}
async function waitValue({driver},{elementName,expectedValue}) {
  const element=await one(driver,elementName)
  if(!['input','textarea','select'].includes(await element.getTagName())) throw new Error('Native waitValue requires an HTML form control')
  await driver.wait(async()=>await element.getProperty('value')===expectedValue,10000,'Input value did not become expected value')
}
async function waitText({driver},{elementName,expectedText}) {
  const normalize=value=>String(value).replace(/\\s+/g,' ').trim().toLowerCase()
  await driver.wait(async()=>{
    const element=await optionalUnique(driver,elementName)
    if(!element || !await visibility(driver,element)) return false
    const text=await driver.executeScript(target=>{
      const clone=target.cloneNode(true)
      for(const node of clone.querySelectorAll('script,style,noscript'))node.remove()
      return clone.textContent
    },element)
    return normalize(text).includes(normalize(expectedText))
  },10000,'Visible reviewed text did not become available')
}

// WebDriver handle order is unspecified. Maintain order only for tabs explicitly observed by this case.
async function knownTabs(context) {
  const current=await context.driver.getAllWindowHandles()
  if(!context.tabs) context.tabs=[await context.driver.getWindowHandle()]
  if(current.length!==context.tabs.length || current.some(handle=>!context.tabs.includes(handle)))
    throw new Error('Untracked or ambiguous browser tabs')
  return current
}
async function clickPopup(context,{elementName}) {
  const before=await knownTabs(context)
  await (await one(context.driver,elementName)).click()
  const popup=await context.driver.wait(async()=>{
    const handles=await context.driver.getAllWindowHandles()
    const created=handles.filter(handle=>!before.includes(handle))
    if(created.length>1||before.some(handle=>!handles.includes(handle)))throw new Error('Ambiguous popup creation')
    return created[0]||false
  },10000,'Expected popup did not open')
  context.tabs.push(popup)
  await context.driver.switchTo().window(popup)
  await waitPageReady(context)
  await knownTabs(context)
}
async function switchTab(context,{index}) {
  await knownTabs(context)
  const target=context.tabs[index]
  if(!target)throw new Error('Reviewed tab index does not exist')
  await context.driver.switchTo().window(target)
}
async function closeTab(context) {
  await knownTabs(context)
  if(context.tabs.length<2)throw new Error('Closing last browser tab is unsupported')
  const current=await context.driver.getWindowHandle()
  await context.driver.close()
  context.tabs=context.tabs.filter(handle=>handle!==current)
  await context.driver.switchTo().window(context.tabs[context.tabs.length-1])
  await knownTabs(context)
}
async function withFrame(context,frameName,action) {
  const frame=await one(context.driver,frameName)
  if(!['frame','iframe'].includes(await frame.getTagName()))throw new Error('Reviewed frame selector is not an HTML frame')
  await context.driver.switchTo().frame(frame)
  try {await action()} finally {await context.driver.switchTo().defaultContent()}
}
async function clickInsideFrame(context,{frameName,elementName}) {
  await withFrame(context,frameName,()=>click(context,{target:elementName}))
}
async function fillInsideFrame(context,{frameName,elementName,value}) {
  await withFrame(context,frameName,()=>fill(context,{target:elementName,value}))
}
Object.assign(module.exports,{chooseRadio,check,uncheck,selectLabel,selectValue,selectIndex,selectName,assertChecked,
 assertVisible,assertHidden,assertVisibility,assertAttached,assertEnabled,assertActive,assertEditable,assertFocused,assertEmpty,
 assertAttribute,assertClass,assertCss,assertCount,assertOrderedTexts,assertRoute,goBack,goForward,waitUrl,waitRoute,waitLoad,
 waitPageReady,waitElementState,waitVisible,waitHidden,waitText,waitValue,clickPopup,switchTab,closeTab,clickInsideFrame,fillInsideFrame})
`
