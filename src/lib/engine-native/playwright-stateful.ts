import { artifactReference, artifactStagingFunctions, portableFixtureName } from './playwright-artifact-staging'
import { statefulParityFunctions } from './playwright-parity'
import { validateNativeCatalogInputs, type PlaywrightNativeFunction } from './playwright-coverage'

const action = (name: string, body: string, mutates = false): PlaywrightNativeFunction => ({
  name,
  body,
  ...(mutates ? { mutates: true } : {}),
})
const named = 'page.locator(input.elementName)'
const sensitive =
  /pass(?:word|code)?|secret|token|credential|authorization|api[_-]?key|session[_-]?id|(?:^|[^a-z])(?:otp|pin)(?:$|[^a-z])/i
const variableName = /^[a-zA-Z_][\w.-]{0,99}$/

export const passwordGenerationId = 'browser.random.data.generate.random.password.and.save.in.variable'
export const variableDiagnosticId = 'browser.data.diagnostics.log.stored.variable'
const storedFillId = 'browser.input.fill.input.with.stored.value'
export const statefulPlaywrightFunctions: Record<string, PlaywrightNativeFunction> = {
  [passwordGenerationId]: action(
    'generateRandomPassword',
    "putVariable(state,input.variableName,require('node:crypto').randomBytes(24).toString('base64url')+'Aa1!','sensitive')",
  ),
  [variableDiagnosticId]: action('logStoredVariable', 'recordVariableDiagnostic(state,input.variableName,stepId)'),

  'browser.store.store.element.text': action(
    'storeElementText',
    `putVariable(state,input.variableName,await readSafeField(${named},'text'))`,
  ),
  'browser.store.store.text.input.text': action(
    'storeInputText',
    `putVariable(state,input.variableName,await readSafeField(${named},'value'))`,
  ),
  'browser.store.store.textarea.text': action(
    'storeTextareaText',
    `putVariable(state,input.variableName,await readSafeField(${named},'value'))`,
  ),
  'browser.data.diagnostics.store.element.attribute': action(
    'storeAttribute',
    `putVariable(state,input.variableName,await readSafeField(${named},'attribute',input.attribute))`,
  ),
  'browser.data.diagnostics.store.current.url': action(
    'storeCurrentURL',
    "const url = new URL(page.url()); if (url.origin !== new URL(baseURL).origin || url.username || url.password || url.search || url.hash) throw Error('Only a same-origin URL without query or hash may be stored.'); putVariable(state,input.variableName,url.href,'url')",
  ),
  'browser.data.diagnostics.store.page.title': action(
    'storePageTitle',
    'putVariable(state,input.variableName,await page.title())',
  ),
  'browser.input.fill.input.with.stored.value': action(
    'fillWithStoredValue',
    "const target = await page.locator(input.fieldName).elementHandle(); if (!target) throw Error('Stored-value target is unavailable.'); try { const variable=state.variables.get(input.variableName); if(variable?.type==='sensitive'){ if(new URL(page.url()).origin!==new URL(baseURL).origin || !await target.evaluate(el=>el instanceof HTMLInputElement&&el.type==='password'&&window===window.top))throw Error('Generated password requires a same-origin password field.'); await target.fill(variable.value) } else { await readSafeField(target,'value'); await target.fill(readVariable(state,input.variableName)) } } finally { await target.dispose() }",
    true,
  ),
  'browser.text.assertion.assert.element.contains.stored.variable.text': action(
    'checkStoredText',
    `const text = (await ${named}.textContent()) ?? ''; expect(text.includes(readVariable(state,input.variableName))).toBe(true)`,
  ),
  'browser.browser.state.navigate.to.stored.url': action(
    'navigateToStoredURL',
    "const url = new URL(readVariable(state,input.variableName,'url')); if (url.origin !== new URL(baseURL).origin) throw Error('Stored URL is outside the selected environment.'); await page.goto(url.href,{waitUntil:'domcontentloaded'})",
  ),
  'browser.browser.state.set.storage.from.variable': action(
    'setStorageFromVariable',
    "if (new URL(page.url()).origin !== new URL(baseURL).origin) throw Error('Current page is outside the selected environment.'); await page.evaluate(([key,value])=>localStorage.setItem(key,value),[input.key,readVariable(state,input.variableName)])",
    true,
  ),
  'browser.tabs.frames.dialogs.accept.next.dialog': action(
    'acceptNextDialog',
    "armDialog(page,state,stepId,'accept')",
    true,
  ),
  'browser.tabs.frames.dialogs.dismiss.next.dialog': action(
    'dismissNextDialog',
    "armDialog(page,state,stepId,'dismiss')",
    true,
  ),
  'browser.tabs.frames.dialogs.answer.next.prompt.dialog': action(
    'answerNextPrompt',
    "armDialog(page,state,stepId,'prompt',input.value)",
    true,
  ),
  'browser.synchronization.wait.for.dialog': action(
    'storeNextDialogMessage',
    'await receiveDialog(page,state,stepId,input.variableName)',
    true,
  ),
}

export function validateStatefulPlaywrightInputs(operationId: string, input: unknown) {
  if (
    !Object.hasOwn(statefulPlaywrightFunctions, operationId) &&
    !Object.hasOwn(statefulParityFunctions, operationId) &&
    !Object.hasOwn(artifactStagingFunctions, operationId)
  )
    throw Error('Unknown stateful action.')
  const validated = validateNativeCatalogInputs(operationId, input)
  for (const key of [
    'variableName',
    'filenameVariable',
    'pathVariable',
    'downloadVariable',
    'attribute',
    'key',
    'elementName',
    'fieldName',
  ]) {
    if (
      typeof validated[key] === 'string' &&
      sensitive.test(validated[key]) &&
      !(
        ([passwordGenerationId, variableDiagnosticId, storedFillId].includes(operationId) && key === 'variableName') ||
        (operationId === storedFillId && key === 'fieldName')
      )
    )
      throw Error('Sensitive source/variable identifiers are not supported by native variable storage.')
  }
  for (const key of ['variableName', 'filenameVariable', 'pathVariable', 'downloadVariable'])
    if (typeof validated[key] === 'string' && !variableName.test(validated[key]))
      throw Error('Invalid native variable name.')
  if (typeof validated.filenameVariable === 'string' && validated.filenameVariable === validated.pathVariable)
    throw Error('Download filename and path variables must differ.')
  if (operationId === 'browser.downloads.save.download.to.path') {
    const match = typeof validated.targetPath === 'string' && artifactReference.exec(validated.targetPath)
    if (!match || !portableFixtureName(match[1])) throw Error('Save download requires an owned artifact destination.')
  }
  return validated
}

// All state and pending receipts are created anew per test. Nothing is written
// to disk or printed by the variable helpers. Runtime values cannot be used as
// a file path, module specifier, executable code or cross-origin navigation.
export const playwrightStatefulSource = `function createActionState(annotations,page,outputPath) {
  const state = { variables: new Map(), sensitiveValues: new Set(), dialogs: [], annotations }
  if (page) attachDiagnostics(state,page)
  if (outputPath) initializeArtifactStaging(state,outputPath)
  return state
}

async function readSafeField(locator, kind, attribute) {
  return locator.evaluate((element, spec) => {
    const names = [element.getAttribute('type'), element.getAttribute('name'), element.id, element.getAttribute('autocomplete')].join(' ')
    if (/pass(?:word|code)?|secret|token|credential|authorization|api[_-]?key|session[_-]?id|(?:^|[^a-z])(?:otp|pin)(?:$|[^a-z])/i.test(names))
      throw Error('Sensitive fields cannot be used with native variable storage.')
    if (spec.kind === 'text') return element.textContent ?? ''
    if (spec.kind === 'attribute') return element.getAttribute(spec.attribute) ?? ''
    if (!(element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement))
      throw Error('Native input-value storage requires a form control.')
    return element.value
  }, {kind,attribute})
}

function putVariable(state, name, value, type = 'string') {
  if (typeof value !== 'string' || value.length > 16384)
    throw Error('Stored native variable is not a bounded string.')
  if(type==='sensitive')state.sensitiveValues.add(value)
  else if([...state.sensitiveValues].some(secret=>value.includes(secret)))
    throw Error('Generated sensitive runtime value cannot be derived into ordinary storage.')
  state.variables.set(name, {type,value})
}

function recordVariableDiagnostic(state,name,stepId) {
  const item=state.variables.get(name)
  const type=item?.type==='url'?'string':item?.type==='page'?'popup':item?.type
  if(!['string','synthetic','sensitive','download','artifactPath','screenshot','popup'].includes(type))
    throw Error('Required typed diagnostic variable is unavailable.')
  if(type==='synthetic'&&(typeof item.value!=='string'||item.value.length>1000))throw Error('Synthetic diagnostic value exceeds its bound.')
  const cases=state.annotations.filter(a=>a.type==='appraise.caseId')
  if(cases.length!==1||typeof cases[0].description!=='string')throw Error('Missing native diagnostic case identity.')
  state.annotations.push({type:'appraise.variableDiagnostic',description:JSON.stringify({caseId:cases[0].description,stepId,diagnostic:{type,value:type==='synthetic'?item.value:'[REDACTED]'}})})
}

function readVariable(state, name, type) {
  const variable = state.variables.get(name)
  if (!variable || typeof variable.value !== 'string' || (type ? variable.type !== type : !['string','url','synthetic'].includes(variable.type)))
    throw Error('Required typed native variable is unavailable.')
  return variable.value
}

function newDialogReceipt(page, state, stepId) {
  if (state.dialogs.some(receipt => !receipt.done)) throw Error('An earlier dialog intent is still pending.')
  const receipt = { page, stepId, done:false, handled:false, listener:undefined, settle:undefined, completion:undefined }
  receipt.completion = new Promise(resolve => { receipt.settle = resolve })
  state.dialogs.push(receipt)
  state.annotations.push({type:'appraise.dialogIntent',description:stepId})
  return receipt
}
function completeDialog(state, receipt, handled) {
  receipt.done = true
  receipt.handled = handled
  if (handled) state.annotations.push({type:'appraise.dialogHandled',description:receipt.stepId})
  receipt.settle()
}
function armDialog(page, state, stepId, kind, value) {
  const receipt = newDialogReceipt(page,state,stepId)
  receipt.listener = async dialog => {
    try {
      if (kind === 'prompt' && dialog.type() !== 'prompt') {
        await dialog.dismiss()
        throw Error('Expected a prompt dialog.')
      }
      if (kind === 'dismiss') await dialog.dismiss()
      else await dialog.accept(kind === 'prompt' ? value : undefined)
      completeDialog(state,receipt,true)
    } catch {
      completeDialog(state,receipt,false)
    }
  }
  page.once('dialog',receipt.listener)
}
async function receiveDialog(page,state,stepId,name) {
  const receipt = newDialogReceipt(page,state,stepId)
  try {
    const dialog = await page.waitForEvent('dialog',{timeout:10000})
    const text = dialog.message()
    await dialog.dismiss()
    putVariable(state,name,text)
    completeDialog(state,receipt,true)
  } catch (error) {
    completeDialog(state,receipt,false)
    throw error
  }
}

async function finishActionState(state) {
  try {
    for (const receipt of state.dialogs) {
      if (!receipt.done) {
        let timer
        try { await Promise.race([receipt.completion,new Promise(resolve => { timer = setTimeout(resolve,1500) })]) }
        finally { clearTimeout(timer) }
      }
      if (!receipt.handled) throw Error('A reviewed dialog intent has no successful handling receipt.')
    }
  } finally {
    for (const receipt of state.dialogs) if (receipt.listener) receipt.page.off('dialog',receipt.listener)
    state.detachDiagnostics?.()
    state.variables.clear()
    state.sensitiveValues.clear()
  }
}
`
