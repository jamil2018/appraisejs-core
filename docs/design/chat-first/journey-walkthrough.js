const storageKey = 'appraise-checkout-walkthrough-v1'
const exampleBrief = 'Check that a guest can buy one item and get an order number.'
const stages = [
  ['brief', 'Brief'],
  ['inspection', 'Inspection', 'Inspect'],
  ['question', 'Question', 'Ask'],
  ['facts', 'Facts'],
  ['scenarios', 'Scenarios', 'Plan'],
  ['execution', 'Execution', 'Run'],
  ['results', 'Results'],
]
const stageGroup = {
  signin: 'inspection',
  'saving-answer': 'question',
  revising: 'facts',
  preparing: 'execution',
  running: 'execution',
}
const messages = document.querySelector('#messages')
const laterMessages = document.querySelector('#later-messages')
const thread = document.querySelector('#thread-scroll')
const latestCue = document.querySelector('#latest-cue')
const activeView = document.querySelector('#active-view')
const savedBrief = document.querySelector('#saved-brief')
const briefPopover = document.querySelector('#brief-popover')
const journeyNav = document.querySelector('#journey-nav')
const workspaceNav = document.querySelector('#workspace-nav')
const railCollapse = document.querySelector('#rail-collapse')
const themeToggle = document.querySelector('#theme-toggle')
const narrowJourney = window.matchMedia('(max-width: 850px)')
const input = document.querySelector('#message')
const send = document.querySelector('#send')
const demoOptions = document.querySelector('#demo-options')
const settingsPicker = document.querySelector('#run-settings')
const settingsTrigger = document.querySelector('#settings-trigger')
const settingsPanel = document.querySelector('#settings-panel')
const fastToggle = document.querySelector('#fast-toggle')
const modelPicker = document.querySelector('#composer-model')
const modelMenu = document.querySelector('#model-menu')
const models = [
  { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol', provider: 'openai', fast: true },
  { id: 'sonnet', label: 'Claude Sonnet', provider: 'claude' },
  { id: 'haiku', label: 'Claude Haiku', provider: 'claude' },
  { id: 'opus', label: 'Claude Opus', provider: 'claude', fast: true },
]
const modelItems = models.map(model => {
  const item = document.createElement('button')
  item.type = 'button'
  item.className = 'model-menu-item'
  item.tabIndex = -1
  item.dataset.model = model.id
  item.dataset.provider = model.provider
  item.setAttribute('role', 'menuitemradio')

  const icon = document.createElement('img')
  icon.src = `journey-provider-icons/${model.provider}.svg`
  icon.alt = ''
  icon.width = 14
  icon.height = 14
  const label = document.createElement('span')
  label.textContent = model.label
  item.append(icon, label)
  modelMenu.append(item)
  return item
})
const effortPicker = document.querySelector('#composer-effort')
const effortTrack = document.querySelector('.effort-track')
const effortLabels = ['Low', 'Medium', 'High']
const attachmentInput = document.querySelector('#attachment')
const attachmentError = document.querySelector('#attachment-error')
const announcement = document.querySelector('#announcement')
let timer
let scrollIdleTimer
let attachmentRequest = 0
let readingAttachment = false
let projectsCollapsed = false

function freshState() {
  return {
    stage: 'brief',
    fixture: 'public',
    messages: [],
    attempt: null,
    queued: [],
    review: 1,
    corrections: {},
    accepted: [],
    answer: '',
    draft: '',
    cardAfter: 0,
  }
}

function readState() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey))
    return saved?.stage ? saved : freshState()
  } catch {
    return freshState()
  }
}

let state = readState()
let scenarioIndex = 0
let view = 'steps'
let selectedStep = 0
let fit = false
let expandedFlow = false
let technicalDetailsOpen = false

function save() {
  localStorage.setItem(storageKey, JSON.stringify(state))
}

function escapeHtml(value) {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
  return String(value).replace(/[&<>"']/g, character => entities[character])
}

function announce(text) {
  announcement.textContent = text
}

function message(author, text) {
  state.messages.push({ author, text })
}

function button(label, action, classes = '', attributes = '') {
  return `<button type="button" data-action="${action}" class="${classes}" ${attributes}>${label}</button>`
}

function card(title, content, className = '') {
  return `<div class="stage-card ${className}"><h2 tabindex="-1">${title}</h2>${content}</div>`
}

function detailList(entries) {
  return `<dl class="detail-list">${entries.map(([label, content]) => `<dt>${label}</dt><dd>${escapeHtml(content)}</dd>`).join('')}</dl>`
}

function observation(address, heading, text) {
  return `<div class="observation">
    <div class="observation-address">${address}</div>
    <div class="observation-body"><strong>${heading}</strong><span>${text}</span></div>
  </div>`
}

function renderBrief() {
  return `<div class="brief-intro">
    <img class="brief-logo" src="../../../public/logo.svg" width="76" height="76" alt="AppraiseJS">
    <h1 class="brief-headline" tabindex="-1">What would you like to check?</h1>
  </div>`
}

function renderInspection() {
  return card(
    'Inspecting checkout',
    `<p>I’m opening the checkout page in Northstar Staging.</p>
    ${observation('staging.northstar.example/checkout', 'Guest checkout', 'Sample browser preview')}
    <ul class="activity-list"><li>Opening the page</li><li>Checking which controls are available</li></ul>`,
  )
}

function renderSignIn() {
  if (state.handoffOpen) {
    return card(
      'Test app browser',
      `<p>Complete the fixture sign-in and return to checkout.</p>
      ${observation('staging.northstar.example/sign-in', 'Northstar Store', 'Sample sign-in page')}
      <div>${button('Continue as a test shopper', 'complete-signin', 'primary')}</div>`,
    )
  }
  return card(
    'Sign in to the test app',
    `<p>Checkout redirected to the Northstar sign-in page. Continue in the test browser so I can return to checkout.</p>
    <div>${button('Sign in to the test app', 'open-signin', 'primary')}</div>`,
  )
}

function renderQuestion() {
  const saving = state.stage === 'saving-answer'
  return card(
    'Which item should I use?',
    `<p>I found two in-stock items in Northstar Staging. Choose one here, or tell me “Use the travel mug.”</p>
    <div class="actions">
      ${button('Canvas tote', 'answer', 'choice', `data-value="Canvas tote" ${saving ? 'disabled' : ''}`)}
      ${button('Travel mug', 'answer', 'choice', `data-value="Travel mug" ${saving ? 'disabled' : ''}`)}
    </div>
    <form id="question-form" class="inline-form">
      <label class="sr-only" for="answer">Your answer</label>
      <input id="answer" name="answer" placeholder="Or enter an item name" required ${saving ? 'disabled' : ''}>
      <button type="submit" ${saving ? 'disabled' : ''}>Send answer</button>
    </form>
    ${saving ? '<p class="note">Saving your answer…</p>' : ''}`,
  )
}

function facts() {
  return [
    ['target', 'Checkout page', 'Guest checkout · Northstar Staging'],
    ['item', 'Item', `One ${state.answer.toLowerCase()}`],
    ['confirmation', 'Order confirmation', 'An order number appears on the confirmation page.'],
  ].map(([id, label, text]) => [id, label, state.revisedFacts?.[id] ?? text])
}

function renderFacts() {
  const revising = state.stage === 'revising'
  const action = revising ? 'Revising…' : factAction()
  return card(
    'Review checkout facts',
    `<p class="note">Answer saved · ${escapeHtml(state.answer)}</p>
    <p>Check the facts I’ll use to design the test. Mark anything that needs a correction.</p>
    <form id="facts-form">
      <div class="fact-list">
        ${facts()
          .map(([id, label, text]) => {
            const marked = id in state.corrections
            const revised = state.revisedIds?.includes(id)
            const accepted = state.accepted.includes(id)
            return `<div class="fact ${revised ? 'revised' : ''}">
              <div class="fact-head">
                <h3>${label}</h3>
                ${revised ? '<span class="label-accent">Revised</span>' : ''}
                ${accepted ? '<span class="note">Accepted</span>' : ''}
              </div>
              <p>${escapeHtml(text)}</p>
              <div>
                <label class="fact-toggle">
                  <span class="fact-toggle-box">
                    <input type="checkbox" data-fact="${id}" aria-controls="correction-fields-${id}" ${marked ? 'checked' : ''} ${revising ? 'disabled' : ''}>
                    <svg viewBox="0 0 12 12" aria-hidden="true"><path d="m2.5 6 2.25 2.25L9.5 3.5" /></svg>
                  </span>
                  <span>Mark ${label.toLowerCase()} for correction</span>
                </label>
                <div class="correction" id="correction-fields-${id}" ${marked ? '' : 'inert'}>
                  <div class="correction-fields">
                    <label for="correction-${id}">Correct ${label.toLowerCase()}</label>
                    <textarea id="correction-${id}" rows="2" ${marked ? 'required' : ''} ${revising ? 'disabled' : ''}>${escapeHtml(state.corrections[id] ?? '')}</textarea>
                  </div>
                </div>
              </div>
            </div>`
          })
          .join('')}
      </div>
      <div class="facts-actions">
        <button type="submit" class="primary" ${action !== 'Approve all' ? 'data-revise' : ''} ${revising ? 'disabled' : ''}>
          <svg class="facts-approve-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m3 8 3.2 3.2L13 4.5" />
          </svg>
          <svg class="facts-revise-icon" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
            <path d="m10.5 3.5 2 2M3 13l.6-2.6L11 3a1.4 1.4 0 0 1 2 2l-7.4 7.4L3 13Z" />
          </svg>
          <span class="facts-action-label">${action}</span>
        </button>
      </div>
    </form>`,
  )
}

function factAction() {
  return Object.keys(state.corrections).length ? 'Revise' : 'Approve all'
}

function stepTable(steps) {
  return `<table class="step-table" aria-label="Scenario steps">
    <thead><tr><th scope="col">#</th><th scope="col">Step</th><th scope="col">Expected outcome</th></tr></thead>
    <tbody>${steps
      .map(
        ({ description, expected }, index) => `<tr>
      <th scope="row">${index + 1}</th>
      <td><span class="step-label" aria-hidden="true">Step</span>${escapeHtml(description)}</td>
      <td><span class="step-label" aria-hidden="true">Expected outcome</span>${escapeHtml(expected)}</td>
    </tr>`,
      )
      .join('')}</tbody>
  </table>`
}

function renderFlowOperation({ label, operation, params }) {
  return `<li class="flow-operation">
    <strong>${escapeHtml(label)}</strong>
    <code class="flow-operation-id">${escapeHtml(operation)}</code>
    <dl class="flow-parameters">${Object.entries(params)
      .map(
        ([name, value]) =>
          `<dt><code>${escapeHtml(name)}</code></dt><dd><code>${escapeHtml(JSON.stringify(value))}</code></dd>`,
      )
      .join('')}</dl>
  </li>`
}

function renderFlowStep(step, index) {
  return `<section class="flow-step">
    <h4>Step ${index + 1} · ${escapeHtml(step.title)}</h4>
    <p>${escapeHtml(step.description)}</p>
    <ol class="flow-operations" role="list">${step.actions.map(renderFlowOperation).join('')}</ol>
    <p class="flow-expected"><strong>Expected outcome</strong> ${escapeHtml(step.expected)}</p>
  </section>`
}

function flowView(steps) {
  return `<div class="flow" aria-label="Scenario flow">
    <div class="nodes ${fit ? 'fit' : ''}">
      ${steps
        .map((step, index) =>
          button(
            `${index + 1}. ${escapeHtml(step.title)}`,
            'node',
            'node',
            `aria-pressed="${selectedStep === index}" data-index="${index}"`,
          ),
        )
        .join('<span class="connector" aria-hidden="true"></span>')}
    </div>
  </div>
  <div class="actions flow-tools">
    ${button(fit ? 'Actual size' : 'Fit to view', 'fit')}
    ${button(expandedFlow ? 'Collapse flow' : 'Expand flow', 'expand-flow', '', `aria-expanded="${expandedFlow}" aria-controls="flow-details"`)}
  </div>
  <div id="flow-details" class="flow-details">
    ${expandedFlow ? steps.map(renderFlowStep).join('') : renderFlowStep(steps[selectedStep], selectedStep)}
  </div>`
}

function renderScenarios() {
  const items = checkoutScenarios(state)
  const scenario = items[scenarioIndex]
  return card(
    'Review scenarios',
    `<div class="actions" aria-label="Choose scenario">
      ${items.map(({ title }, index) => button(escapeHtml(title), 'scenario', 'scenario-choice', `aria-pressed="${scenarioIndex === index}" data-index="${index}"`)).join('')}
    </div>
    <section class="scenario-objective" aria-label="${escapeHtml(scenario.title)}"><h3>Objective</h3><p>${escapeHtml(scenario.objective)}</p></section>
    <section class="scenario-plan" aria-label="Scenario plan">
      <div class="actions" aria-label="Scenario view">
        ${button('Steps', 'steps', 'scenario-choice', `aria-pressed="${view === 'steps'}"`)}
        ${button('Flow', 'flow', 'scenario-choice', `aria-pressed="${view === 'flow'}"`)}
      </div>
      ${view === 'flow' ? flowView(scenario.steps) : stepTable(scenario.steps)}
    </section>
    <div>
      ${button('<svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="m4.5 2.5 3.5 3.5-3.5 3.5"/></svg>Technical details', 'scenario-technical', 'scenario-disclosure', `aria-expanded="${technicalDetailsOpen}" aria-controls="scenario-technical-details"`)}
      <div class="scenario-technical-details" id="scenario-technical-details" ${technicalDetailsOpen ? '' : 'inert'}>
        <div class="scenario-technical-body">
          <p>The preview runs the displayed actions and inputs against a local checkout fixture. Each scenario starts with a fresh fixture session, test inventory, and simulated payment.</p>
        </div>
      </div>
    </div>
    <div class="scenario-review-footer">${button('<svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8 3.2 3.2L13 4.5"/></svg>Approve scenarios', 'approve-scenarios', 'primary scenario-approve')}</div>`,
    'scenario-review',
  )
}

function renderExecution() {
  return card(
    'Ready to run',
    `<div class="run-scope">
      <p>Run these three scenarios once against the <strong>Northstar Staging</strong> checkout fixture.</p>
      <ul class="activity-list">${(state.approvedScenarios ?? checkoutScenarios(state))
        .map(({ title }) => `<li>${title}</li>`)
        .join('')}</ul>
      <p class="note">The fixture creates test orders.</p>
      ${state.queued.length ? '<p class="report-note">Feedback is queued for a new review. This run uses the three scenarios shown here.</p>' : ''}
    </div>
    <div>${button('Approve and run', 'run', 'primary')}</div>`,
  )
}

function renderRunning() {
  return card(
    'Running checkout checks',
    `<p>Appraise is running the approved actions against the checkout fixture.</p>
    <p class="note">Attempt ${state.attempt}. Reload this page to resume the walkthrough.</p>`,
  )
}

function renderResults() {
  const plans = state.approvedScenarios ?? checkoutScenarios(state)
  const { description: action, expected } = plans[1].steps[2]
  const results = state.runResults ?? [
    { status: 'passed' },
    { status: 'failed', observed: 'The page displayed “Thanks for your order” without an order number.' },
    {
      status: 'incomplete',
      observed: 'The test browser timed out opening guest checkout. The totals were never compared.',
    },
  ]
  const resultLabels = { passed: 'Passed', failed: 'Failed', incomplete: 'Stopped in setup' }
  const count = status => results.filter(result => result.status === status).length
  const failedAction = results[1].trace?.at(-1)
  return card(
    'Checkout results',
    `<p>The guest order went through. The confirmation page was missing an order number.</p>
    <div class="outcome-bar" aria-hidden="true"><span class="passed"></span><span class="failed"></span><span class="incomplete"></span></div>
    <ul class="outcome-counts"><li class="passed">${count('passed')} passed</li><li class="failed">${count('failed')} failed</li><li class="incomplete">${count('incomplete')} incomplete</li></ul>
    <table class="result-table" aria-label="Scenario outcomes">
      <thead><tr><th scope="col">Scenario</th><th scope="col">Outcome</th></tr></thead>
      <tbody>
        <tr><th scope="row">${escapeHtml(plans[0].title)}</th><td class="${results[0].status}">${resultLabels[results[0].status]}</td></tr>
        <tr><th scope="row">${escapeHtml(plans[1].title)}</th><td class="${results[1].status}">${resultLabels[results[1].status]}</td></tr>
        <tr><td colspan="2"><details id="failed-step">
          <summary>Show failed step</summary>
          ${detailList([
            ['Step 3', action],
            ['Expected', expected],
            ['Observed', results[1].observed],
          ])}
          ${failedAction ? `<ol class="flow-operations" aria-label="Executed action">${renderFlowOperation(failedAction)}</ol>` : ''}
          ${button('Open captured evidence', 'evidence', 'quiet', 'aria-controls="captured-evidence" aria-expanded="false"')}
          <div id="captured-evidence" hidden>${observation('staging.northstar.example/order/confirmation', 'Thanks for your order', 'Your confirmation email is on its way.')}</div>
        </details></td></tr>
        <tr><th scope="row">${escapeHtml(plans[2].title)}</th><td class="${results[2].status}">${resultLabels[results[2].status]}</td></tr>
        <tr><td colspan="2"><details><summary>Show setup issue</summary><p>${escapeHtml(results[2].observed)}</p></details></td></tr>
      </tbody>
    </table>
    <p class="report-note">The report could not be published. These outcomes come from the saved run.</p>
    <details><summary>Assistant findings, logs and sealed evidence</summary>
      <p>The missing order number was observed at the assertion. The price check stopped before reaching its assertion.</p>
      <p>Attempt ${state.attempt} · Chromium · Northstar Staging</p>
    </details>`,
  )
}

const renderView = {
  brief: renderBrief,
  inspection: renderInspection,
  signin: renderSignIn,
  question: renderQuestion,
  'saving-answer': renderQuestion,
  facts: renderFacts,
  revising: renderFacts,
  scenarios: renderScenarios,
  preparing: () => card('Preparing the run', '<p>I’m preparing the approved checkout steps for Chromium.</p>'),
  execution: renderExecution,
  running: renderRunning,
  results: renderResults,
}

function renderMessages() {
  const format = ({ author, text }) =>
    `<li class="${author === 'You' ? 'user-turn user-bubble' : ''}"><span class="sr-only">${escapeHtml(author)}</span><p>${escapeHtml(text)}</p></li>`
  const cardAfter = Math.min(state.cardAfter ?? state.messages.length, state.messages.length)
  messages.innerHTML = state.messages.slice(0, cardAfter).map(format).join('')
  laterMessages.innerHTML = state.messages.slice(cardAfter).map(format).join('')
  laterMessages.hidden = cardAfter === state.messages.length
  document.querySelector('#queued-feedback').hidden = state.queued.length === 0
  document.querySelector('#queue-label').textContent = `Queued for a new review (${state.queued.length})`
  document.querySelector('#queue-items').innerHTML = state.queued.map(text => `<li>${escapeHtml(text)}</li>`).join('')
}

function renderActiveView() {
  activeView.innerHTML = renderView[state.stage]()
}

function activeHeading() {
  return activeView.querySelector('h1, h2')
}

function resizeMessage() {
  const scrollTop = input.scrollTop
  input.style.height = 'auto'
  input.style.height = `${input.scrollHeight}px`
  input.scrollTop = scrollTop
}

function updateSend() {
  resizeMessage()
  const hasDraft = Boolean(input.value.trim())
  send.dataset.hasDraft = String(hasDraft)
  send.disabled = !hasDraft || readingAttachment
}

function selectedModel() {
  return models.find(model => model.id === state.model) ?? models[0]
}

function renderSettings() {
  effortPicker.value = effortLabels.indexOf(state.effort ?? 'Medium')
  const { id, label: model, provider, fast: fastAvailable = false } = selectedModel()
  const fast = fastAvailable && state.fastMode === true
  settingsPanel.dataset.fastAvailable = String(fastAvailable)
  fastToggle.hidden = !fastAvailable
  fastToggle.setAttribute('aria-pressed', String(fast))
  settingsPicker.querySelectorAll('.model-identity').forEach(identity => {
    identity.dataset.provider = provider
    identity.querySelector('img').src = `journey-provider-icons/${provider}.svg`
  })
  document.querySelector('#composer-model-label').textContent = model
  modelPicker.setAttribute('aria-label', `Model, ${model}`)
  modelItems.forEach(item => {
    item.setAttribute('aria-checked', String(item.dataset.model === id))
  })
  const effort = effortLabels[Number(effortPicker.value)]
  effortPicker.setAttribute('aria-valuetext', effort)
  effortTrack.style.setProperty('--effort-progress', `${Number(effortPicker.value) * 50}%`)
  document.querySelector('#effort-value').value = effort
  document.querySelector('#trigger-model').textContent = model
  document.querySelector('#trigger-effort').textContent = fast ? `${effort} · Fast` : effort
  settingsTrigger.setAttribute('aria-label', `Model and effort, ${model}, ${effort}${fast ? ', Fast' : ''}`)
}

function setSettingsOpen(open) {
  if (!open) setModelMenuOpen(false)
  settingsTrigger.setAttribute('aria-expanded', String(open))
  settingsPanel.toggleAttribute('inert', !open)
}

function setModelMenuOpen(open, focus = false) {
  modelPicker.setAttribute('aria-expanded', String(open))
  if (!open && focus) modelPicker.focus()
  modelMenu.toggleAttribute('inert', !open)
  if (open) modelItems.find(item => item.dataset.model === selectedModel().id).focus()
}

function renderComposer() {
  const isBrief = state.stage === 'brief'
  demoOptions.hidden = !isBrief
  if (!isBrief) showAttachmentError()
  demoOptions.querySelectorAll('input[name="fixture"]').forEach(choice => {
    choice.checked = choice.value === state.fixture
  })
  document.querySelector('#attach').hidden = !isBrief
  settingsPicker.hidden = !isBrief
  if (!isBrief) setSettingsOpen(false)
  renderSettings()
  document.querySelector('#attachment-chip').hidden = !isBrief || !state.attachment
  document.querySelector('#attachment-name').textContent = state.attachment?.name ?? ''
  const label = isBrief ? 'Start journey' : 'Send'
  input.placeholder = isBrief ? 'Evaluate anything' : 'Message the assistant'
  send.setAttribute('aria-label', label)
  send.querySelector('.send-label').textContent = label
  updateSend()
}

function updateLatestCue() {
  latestCue.toggleAttribute('inert', thread.scrollHeight - thread.clientHeight - thread.scrollTop < 90)
}

function render({ focus = false } = {}) {
  const shouldFocus = focus || activeView.contains(document.activeElement)
  const nearEnd = thread.scrollHeight - thread.clientHeight - thread.scrollTop < 90
  const title = state.title ?? (state.brief ? 'Checkout journey' : 'New journey')
  document.querySelector('#journey').dataset.stage = state.stage
  document.querySelector('#journey-title').textContent = title
  document.querySelector('#saved-journey').textContent = title
  savedBrief.hidden = !state.brief
  document.querySelector('#brief-text').textContent = state.brief ?? ''
  const briefModel = document.querySelector('#brief-model')
  const briefEffort = document.querySelector('#brief-effort')
  const briefSpeed = document.querySelector('#brief-speed')
  const briefAttachment = document.querySelector('#brief-attachment')
  briefModel.hidden = !state.briefModel
  briefModel.textContent = state.briefModel ? `Model · ${state.briefModel}` : ''
  briefEffort.hidden = !state.briefEffort
  briefEffort.textContent = state.briefEffort ? `Effort · ${state.briefEffort}` : ''
  briefSpeed.hidden = !state.briefSpeed
  briefSpeed.textContent = state.briefSpeed ? `Speed · ${state.briefSpeed}` : ''
  briefAttachment.hidden = !state.attachment
  briefAttachment.textContent = state.attachment ? `Attachment · ${state.attachment.name}` : ''
  renderComposer()

  const stage = stageGroup[state.stage] ?? state.stage
  const currentIndex = stages.findIndex(([id]) => id === stage)
  document.querySelector('#stage-label').textContent = stages[currentIndex][1]
  document.querySelector('#stage-track').innerHTML = stages
    .map(
      (
        [, label, shortLabel = label],
        index,
      ) => `<li ${index === currentIndex ? 'aria-current="step"' : index < currentIndex ? 'data-past' : ''}>
        <span class="stage-marker" aria-hidden="true"></span>
        <span class="stage-name">${label}</span>
        <span class="stage-short-name" aria-hidden="true">${shortLabel}</span>
        ${index < currentIndex ? '<span class="sr-only"> complete</span>' : ''}
      </li>`,
    )
    .join('')
  renderMessages()
  renderActiveView()
  if (shouldFocus) activeHeading().focus()
  else if (nearEnd && state.stage !== 'brief') thread.scrollTop = thread.scrollHeight
  updateLatestCue()
}

function transition(stage, notice, { duration, focus = false } = {}) {
  state.stage = stage
  state.deadline = duration ? Date.now() + duration : null
  if (notice) message('Appraise', notice)
  state.cardAfter = state.messages.length
  save()
  render({ focus })
  announce(activeHeading().textContent + (notice ? '. ' + notice : ''))
  schedule()
}

function showQuestion(focus = false) {
  transition('question', 'I found guest checkout and two in-stock items.', { focus })
}

function applyCorrections() {
  const current = facts()
  state.pendingCorrections = Object.fromEntries(
    current
      .filter(([id, , text]) => id in state.corrections && state.corrections[id].trim() !== text)
      .map(([id]) => [id, state.corrections[id].trim()]),
  )
  state.accepted = current.filter(([id]) => !(id in state.pendingCorrections)).map(([id]) => id)
  state.corrections = {}
  transition('revising', 'I saved the facts you accepted. I’ll bring the changed facts back for review.', {
    duration: 1100,
  })
}

function nextStage() {
  switch (state.stage) {
    case 'inspection':
      state.title = 'Check guest checkout'
      if (state.fixture === 'signin') {
        transition('signin', 'The test app requires sign-in before I can inspect checkout.')
      } else {
        showQuestion()
      }
      break
    case 'saving-answer':
      transition('facts', 'Your answer is saved. These are the facts I’ll use to design the tests.')
      break
    case 'revising':
      state.revisedIds = Object.keys(state.pendingCorrections)
      state.revisedFacts = { ...state.revisedFacts, ...state.pendingCorrections }
      delete state.pendingCorrections
      state.review += 1
      transition('facts', 'The revised facts are ready. Previously accepted facts are marked.')
      break
    case 'preparing':
      transition('execution', 'The approved scenarios are ready for one run.')
      break
    case 'running':
      state.runResults = runCheckoutFixture(state.approvedScenarios ?? checkoutScenarios(state))
      transition('results', 'The order went through, but the confirmation was missing an order number.')
      break
  }
}

function schedule() {
  clearTimeout(timer)
  if (state.deadline) timer = setTimeout(nextStage, Math.max(0, state.deadline - Date.now()))
}

function saveAnswer(answer, originalMessage = answer) {
  if (state.stage !== 'question' || !answer) return
  state.answer = answer
  message('You', originalMessage)
  transition('saving-answer', '', { duration: 500 })
}

function approveFacts(fromCard = false) {
  if (fromCard) message('You', Object.keys(state.corrections).length ? 'Revised marked facts' : 'Approved all facts')
  if (Object.keys(state.corrections).length) {
    applyCorrections()
    return
  }
  state.accepted = facts().map(([id]) => id)
  state.approvedReview = state.review
  transition('scenarios', 'The facts are approved. Here are the scenarios they produced.')
}

function approveScenarios(fromCard = false) {
  state.approvedScenarios = checkoutScenarios(state)
  if (fromCard) message('You', 'Approved the displayed scenarios')
  transition(
    'preparing',
    'The scenarios are approved. I’ll prepare the run, then show its scope for separate approval.',
    {
      duration: 1600,
      focus: fromCard,
    },
  )
}

function reply(text) {
  message('Appraise', text)
  save()
  renderMessages()
  thread.scrollTop = thread.scrollHeight
  updateLatestCue()
  announce(text)
}

function chooseScenario(index) {
  scenarioIndex = index
  selectedStep = 0
  renderActiveView()
  save()
  updateLatestCue()
}

function chooseView(nextView, step = selectedStep) {
  view = nextView
  selectedStep = step
  renderActiveView()
  save()
  updateLatestCue()
}

function runScopeVisible() {
  const viewport = thread.getBoundingClientRect()
  const scope = activeView.querySelector('.run-scope').getBoundingClientRect()
  return scope.top >= viewport.top && scope.bottom <= viewport.bottom
}

function submitMessage() {
  const text = input.value.trim()
  if (!text || readingAttachment) return
  input.value = ''
  state.draft = ''
  updateSend()
  const intent = text
    .toLowerCase()
    .replace(/[.!?]+$/, '')
    .replace(/^please\s+/, '')
  if (state.stage === 'question') {
    const choice = intent.match(/^(?:(?:use|select|pick|choose) (?:the )?)?(canvas tote|travel mug)$/)?.[1]
    const freeText = text.match(/^answer\s*:\s*(.+)$/i)?.[1]?.trim()
    if (choice || freeText) {
      saveAnswer(freeText ?? (choice === 'canvas tote' ? 'Canvas tote' : 'Travel mug'), text)
      return
    }
  }
  message('You', text)
  if (state.stage === 'brief') {
    state.brief = text
    state.briefModel = selectedModel().label
    state.briefEffort = effortLabels[Number(effortPicker.value)]
    if (state.fastMode) state.briefSpeed = 'Fast'
    transition('inspection', 'I’ll look at checkout before proposing any tests.', { duration: 2600 })
    return
  }
  if (state.stage === 'inspection' && /^(what did you find|show (?:me )?(?:the )?inspection)$/.test(intent)) {
    reply(
      'I’m checking the visible checkout page and its available controls. The observation remains provisional until the target is reviewed.',
    )
    return
  }
  if (state.stage === 'signin' && /^(open (the )?sign[ -]?in|sign in to the test app)$/.test(intent)) {
    state.handoffOpen = true
    state.cardAfter = state.messages.length
    save()
    render()
    return
  }
  if (state.stage === 'facts') {
    if (/^(approve all(?: facts)?|the facts (?:look good|are correct))$/.test(intent)) {
      if (Object.keys(state.corrections).length) {
        reply('This review has marked corrections. Revise them first, or clear their marks to approve all.')
      } else {
        approveFacts()
      }
      return
    }
    const correction = text.match(
      /^(?:(?:change|correct) (?:the )?)?(checkout page|item|order confirmation|confirmation) (?:fact )?(?:so |to |should (?:say|be) )(.+)$/i,
    )
    if (correction) {
      const name = correction[1].toLowerCase() === 'confirmation' ? 'order confirmation' : correction[1].toLowerCase()
      const fact = facts().find(([, label]) => label.toLowerCase() === name)
      state.corrections[fact[0]] = correction[2].trim()
      applyCorrections()
      return
    }
  }
  if (state.stage === 'scenarios') {
    const requestedScenario = intent.match(/^(?:show (?:me )?|open |select )(?:the )?(.+?)(?: scenario)?$/)?.[1]
    const scenario = checkoutScenarios(state).findIndex(({ title, selection }) =>
      [title.toLowerCase(), selection].includes(requestedScenario),
    )
    const step = intent.match(/^show step ([1-3])(?: in (?:the )?flow)?$/)
    if (scenario >= 0) {
      chooseScenario(scenario)
      reply(`Showing ${checkoutScenarios(state)[scenario].title}.`)
      return
    }
    if (/^(show (?:me )?(?:the )?flow|open (?:the )?flow)$/.test(intent)) {
      chooseView('flow')
      reply('Showing the step flow.')
      return
    }
    const expand = intent.match(/^(expand|collapse) (?:the )?flow$/)
    if (expand) {
      expandedFlow = expand[1] === 'expand'
      chooseView('flow')
      reply(expandedFlow ? 'Showing the actions and parameters for every step.' : 'Showing the selected flow step.')
      return
    }
    if (step) {
      chooseView('flow', Number(step[1]) - 1)
      reply(`Showing step ${step[1]} in the flow.`)
      return
    }
    if (/^approve (?:these |the )?scenarios(?: and run (?:them|these))?$/.test(intent)) {
      approveScenarios()
      return
    }
  }
  if (
    state.stage === 'execution' &&
    /^(approve and run|run (?:these |the )?(?:three )?scenarios(?: once)?|run the displayed scenarios)$/.test(intent)
  ) {
    if (!runScopeVisible() || (state.queued.length && intent !== 'run the displayed scenarios')) {
      reply('Review this scope. Choose Approve and run, or say “Run the displayed scenarios” to use it.')
      activeView.querySelector('.run-scope').scrollIntoView({ block: 'nearest', behavior: 'instant' })
      updateLatestCue()
      return
    }
    startRun()
    return
  }
  if (state.stage === 'execution' && /^(run|start run|approve these and run them)$/.test(intent)) {
    reply(
      'Which scope do you want to run? Review the scenario names, Northstar Staging, and test-order effects on the current card.',
    )
    activeView.scrollIntoView({ block: 'start', behavior: 'instant' })
    updateLatestCue()
    return
  }
  if (state.attempt && /^(approve and run|run (?:these |the )?(?:three )?scenarios(?: once)?)$/.test(intent)) {
    reply(`Attempt ${state.attempt} is already recorded. Reopening it will not start another run.`)
    return
  }
  if (state.stage === 'results' && /evidence|where|fail|observ/i.test(text)) {
    reply('The order-number assertion failed at step 3. Here is what the page showed.')
    showEvidence()
    document.querySelector('#failed-step summary').focus()
    return
  }
  state.queued.push(text)
  reply('I’ve queued that feedback for a new review.')
}

function showEvidence() {
  const details = document.querySelector('#failed-step')
  details.open = true
  details.querySelector('#captured-evidence').hidden = false
  details.querySelector('[data-action="evidence"]').setAttribute('aria-expanded', 'true')
  details.querySelector('[data-action="evidence"]').textContent = 'Hide captured evidence'
}

function refreshScenario(control) {
  const index = control.dataset.index
  renderActiveView()
  activeView
    .querySelector(`[data-action="${control.dataset.action}"]${index === undefined ? '' : `[data-index="${index}"]`}`)
    .focus()
}

function startRun(fromCard = false) {
  const saved = readState()
  if (saved.attempt) {
    state = saved
    render({ focus: true })
    schedule()
    return
  }
  if (fromCard) message('You', 'Approved and ran the three displayed scenarios')
  state.approvedScenarios ??= checkoutScenarios(state)
  state.attempt = '01'
  transition('running', 'I’ve started the approved run.', { duration: 7200, focus: true })
}

function renderTheme() {
  document.documentElement.dataset.theme = state.theme ?? 'dark'
  const light = state.theme === 'light'
  const label = light ? 'Dark theme' : 'Light theme'
  themeToggle.setAttribute('aria-label', label)
  themeToggle.title = label
  themeToggle.querySelector('[data-theme-icon="sun"]').toggleAttribute('hidden', light)
  themeToggle.querySelector('[data-theme-icon="moon"]').toggleAttribute('hidden', !light)
}

function positionBriefPopover() {
  const anchor = savedBrief.getBoundingClientRect()
  const right = Math.max(12, window.innerWidth - anchor.right)
  briefPopover.style.setProperty('--brief-top', `${anchor.bottom + 10}px`)
  briefPopover.style.setProperty('--brief-right', `${right}px`)
  briefPopover.style.setProperty(
    '--brief-arrow-right',
    `${window.innerWidth - right - (anchor.left + anchor.width / 2)}px`,
  )
}

function syncJourneyNav() {
  workspaceNav.toggleAttribute('popover', narrowJourney.matches)
  syncProjectsPane()
}

function syncProjectsPane() {
  journeyNav.hidden = projectsCollapsed && !narrowJourney.matches
  const label = journeyNav.hidden ? 'Expand sidebar' : 'Collapse sidebar'
  railCollapse.setAttribute('aria-expanded', String(!journeyNav.hidden))
  railCollapse.setAttribute('aria-label', label)
  railCollapse.title = label
}

function dismissJourneyNav() {
  if (workspaceNav.matches(':popover-open')) workspaceNav.hidePopover()
}

function showAttachmentError(text = '') {
  attachmentError.textContent = text
  attachmentError.hidden = !text
}

async function attachFile(file) {
  const request = ++attachmentRequest
  readingAttachment = true
  showAttachmentError()
  updateSend()
  try {
    if (!/\.(txt|md|json)$/i.test(file.name)) throw new Error('Choose a .txt, .md, or .json file.')
    if (!file.size || file.size > 6000 || file.name.length > 128)
      throw new Error('Choose a text file up to 6 KB with a short name.')
    const content = await file.text()
    if (request !== attachmentRequest) return
    if (!content.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(content))
      throw new Error('Choose a readable text file up to 6 KB.')
    state.attachment = { name: file.name, content }
    save()
    announce(`Attached ${file.name}.`)
  } catch (error) {
    if (request === attachmentRequest) showAttachmentError(error.message || 'The selected file could not be read.')
  } finally {
    if (request === attachmentRequest) {
      readingAttachment = false
      renderComposer()
    }
  }
}

document.querySelector('#composer').addEventListener('submit', event => {
  event.preventDefault()
  submitMessage()
})

input.value = state.draft
briefPopover.addEventListener('beforetoggle', event => {
  if (event.newState === 'open') positionBriefPopover()
})
narrowJourney.addEventListener('change', syncJourneyNav)
railCollapse.addEventListener('click', () => {
  projectsCollapsed = !projectsCollapsed
  syncProjectsPane()
})
document.querySelector('#rail-chats').addEventListener('click', () => {
  if (narrowJourney.matches) {
    dismissJourneyNav()
    activeHeading().focus()
    return
  }
  projectsCollapsed = false
  syncProjectsPane()
  journeyNav.querySelector('.project-name').focus()
})
document.querySelector('#saved-journey').addEventListener('click', dismissJourneyNav)

input.addEventListener('input', () => {
  state.draft = input.value
  save()
  updateSend()
})
input.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    document.querySelector('#composer').requestSubmit()
  }
})

demoOptions.addEventListener('change', event => {
  if (event.target.name !== 'fixture') return
  state.fixture = event.target.value
  save()
  demoOptions.open = false
  demoOptions.querySelector('summary').focus()
})

modelPicker.addEventListener('click', () => setModelMenuOpen(modelMenu.hasAttribute('inert')))
modelPicker.addEventListener('keydown', event => {
  if (!['ArrowDown', 'ArrowUp'].includes(event.key)) return
  event.preventDefault()
  setModelMenuOpen(true)
})

modelMenu.addEventListener('click', event => {
  const item = event.target.closest('[data-model]')
  if (!item) return
  if (item.dataset.model !== selectedModel().id) {
    state.model = item.dataset.model
    delete state.fastMode
    save()
    renderSettings()
  }
  setModelMenuOpen(false, true)
})

modelMenu.addEventListener('keydown', event => {
  const index = modelItems.indexOf(event.target)
  const last = modelItems.length - 1
  const next = { ArrowUp: index <= 0 ? last : index - 1, ArrowDown: index === last ? 0 : index + 1, Home: 0, End: last }
  if (event.key === 'Tab') {
    setModelMenuOpen(false, true)
  } else if (Object.hasOwn(next, event.key)) {
    event.preventDefault()
    modelItems[next[event.key]].focus()
  } else if (/^[a-z0-9]$/i.test(event.key) && !event.altKey && !event.ctrlKey && !event.metaKey) {
    const ordered = [...modelItems.slice(index + 1), ...modelItems.slice(0, index + 1)]
    ordered.find(item => item.textContent.toLowerCase().startsWith(event.key.toLowerCase()))?.focus()
  }
})

fastToggle.addEventListener('click', () => {
  if (fastToggle.hidden) return
  state.fastMode = !state.fastMode
  save()
  renderSettings()
})

effortPicker.addEventListener('input', () => {
  state.effort = effortLabels[Number(effortPicker.value)]
  save()
  renderSettings()
})

document.querySelector('#reset-effort').addEventListener('click', () => {
  delete state.effort
  save()
  renderSettings()
  effortPicker.focus()
})

settingsTrigger.addEventListener('click', () => setSettingsOpen(settingsPanel.hasAttribute('inert')))

settingsPicker.addEventListener('keydown', event => {
  if (event.key !== 'Escape' || settingsPanel.hasAttribute('inert')) return
  event.preventDefault()
  if (!modelMenu.hasAttribute('inert')) {
    setModelMenuOpen(false, true)
    return
  }
  setSettingsOpen(false)
  settingsTrigger.focus()
})

settingsPicker.addEventListener('focusout', event => {
  if (!event.relatedTarget) return
  if (!settingsPicker.contains(event.relatedTarget)) setSettingsOpen(false)
  else if (event.relatedTarget !== modelPicker && !modelMenu.contains(event.relatedTarget)) setModelMenuOpen(false)
})

document.querySelector('#attach').addEventListener('click', () => attachmentInput.click())
attachmentInput.addEventListener('change', () => {
  const file = attachmentInput.files[0]
  attachmentInput.value = ''
  if (file && state.stage === 'brief') void attachFile(file)
})

activeView.addEventListener('change', event => {
  const control = event.target
  if (control.dataset.fact) {
    const id = control.dataset.fact
    const correction = document.querySelector('#correction-' + id)
    if (control.checked) state.corrections[id] = correction.value
    else delete state.corrections[id]
    correction.required = control.checked
    correction.closest('.correction').toggleAttribute('inert', !control.checked)
    const action = factAction()
    const submit = document.querySelector('#facts-form button[type="submit"]')
    submit.toggleAttribute('data-revise', action === 'Revise')
    submit.querySelector('.facts-action-label').textContent = action
  }
  save()
})

activeView.addEventListener('input', event => {
  if (event.target.id.startsWith('correction-')) {
    state.corrections[event.target.id.slice('correction-'.length)] = event.target.value
    save()
  }
})

activeView.addEventListener('submit', event => {
  event.preventDefault()
  if (event.target.id === 'question-form') saveAnswer(new FormData(event.target).get('answer').trim())
  if (event.target.id === 'facts-form' && state.stage === 'facts') approveFacts(true)
})

const actions = {
  example() {
    input.value = exampleBrief
    state.draft = exampleBrief
    save()
    updateSend()
    demoOptions.open = false
    input.focus()
  },
  'remove-attachment'() {
    attachmentRequest += 1
    readingAttachment = false
    delete state.attachment
    showAttachmentError()
    save()
    renderComposer()
    document.querySelector('#attach').focus()
  },
  'open-signin'() {
    state.handoffOpen = true
    save()
    render({ focus: true })
  },
  'complete-signin'() {
    state.handoffOpen = false
    message('Appraise', 'The browser returned to the checkout page after sign-in.')
    showQuestion(true)
  },
  answer(control) {
    saveAnswer(control.dataset.value)
  },
  scenario(control) {
    chooseScenario(Number(control.dataset.index))
    refreshScenario(control)
  },
  steps(control) {
    chooseView('steps')
    refreshScenario(control)
  },
  flow(control) {
    chooseView('flow')
    refreshScenario(control)
  },
  node(control) {
    chooseView('flow', Number(control.dataset.index))
    refreshScenario(control)
  },
  fit(control) {
    fit = !fit
    refreshScenario(control)
  },
  'expand-flow'(control) {
    expandedFlow = !expandedFlow
    refreshScenario(control)
  },
  'scenario-technical'(control) {
    technicalDetailsOpen = !technicalDetailsOpen
    control.setAttribute('aria-expanded', String(technicalDetailsOpen))
    document.querySelector('#scenario-technical-details').toggleAttribute('inert', !technicalDetailsOpen)
  },
  'approve-scenarios'() {
    approveScenarios(true)
  },
  run() {
    startRun(true)
  },
  'jump-latest'() {
    thread.focus({ preventScroll: true })
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    thread.scrollTo({ top: thread.scrollHeight, behavior: reduceMotion ? 'instant' : 'smooth' })
  },
  evidence(control) {
    const evidence = document.querySelector('#captured-evidence')
    evidence.hidden = !evidence.hidden
    control.textContent = evidence.hidden ? 'Open captured evidence' : 'Hide captured evidence'
    control.setAttribute('aria-expanded', String(!evidence.hidden))
  },
  restart() {
    attachmentRequest += 1
    readingAttachment = false
    showAttachmentError()
    demoOptions.open = false
    setSettingsOpen(false)
    dismissJourneyNav()
    state = { ...freshState(), theme: state.theme }
    input.value = ''
    scenarioIndex = 0
    selectedStep = 0
    view = 'steps'
    fit = false
    expandedFlow = false
    technicalDetailsOpen = false
    transition('brief', '', { focus: true })
  },
}

document.addEventListener('click', event => {
  if (!settingsPanel.hasAttribute('inert') && !settingsPicker.contains(event.target)) setSettingsOpen(false)
  else if (
    !modelPicker.contains(event.target) &&
    !modelMenu.contains(event.target) &&
    !modelMenu.hasAttribute('inert')
  ) {
    setModelMenuOpen(false)
  }
  const control = event.target.closest('button[data-action]')
  if (control) actions[control.dataset.action](control)
})

themeToggle.addEventListener('click', () => {
  state.theme = state.theme === 'light' ? 'dark' : 'light'
  save()
  renderTheme()
})

thread.addEventListener('scroll', () => {
  updateLatestCue()
  thread.setAttribute('data-scrolling', '')
  clearTimeout(scrollIdleTimer)
  scrollIdleTimer = setTimeout(() => thread.removeAttribute('data-scrolling'), 450)
})
const threadSizeObserver = new ResizeObserver(updateLatestCue)
threadSizeObserver.observe(thread)
threadSizeObserver.observe(thread.firstElementChild)
window.addEventListener('resize', resizeMessage)
window.addEventListener('resize', () => {
  if (briefPopover.matches(':popover-open')) positionBriefPopover()
})
syncJourneyNav()
renderTheme()
render()
schedule()
