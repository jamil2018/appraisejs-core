// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActionChatEvent, ActionChatRequest } from '@/lib/step-definition/action-chat'
import { createHumanStepDraft, reconcileNamedInputs } from '@/lib/step-definition/action-draft-definition'
import { StepDefinitionDraftEditor } from './step-definition-draft-editor'

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  create: vi.fn(),
  revise: vi.fn(),
  saveArtifact: vi.fn(),
  toast: vi.fn(),
}))
vi.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('project=project-a'),
  useRouter: () => ({ replace: vi.fn() }),
}))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('@/actions/conversation/chat-reply-catalog-actions', () => ({ readChatReplyCatalog: mocks.catalog }))
vi.mock('@/actions/step-definition/step-definition-actions', () => ({
  createStepDefinitionDraftAction: mocks.create,
  reviseStepDefinitionDraftAction: mocks.revise,
  saveStepDefinitionDraftArtifactAction: mocks.saveArtifact,
}))
vi.mock('./step-definition-code-editor', () => ({
  StepDefinitionCodeEditor: ({ readOnly, value }: { readOnly?: boolean; value: string }) => (
    <textarea aria-label="Action code" readOnly value={value} data-locked={Boolean(readOnly)} />
  ),
}))

const environments = [{ id: 'environment-1', name: 'Staging', baseUrl: 'https://staging.example' }]
const agent = {
  projectId: 'project-1',
  selection: { provider: 'CLAUDE_CODE' as const, model: 'sonnet' },
  setupNeeded: false,
}
const base = createHumanStepDraft()
const definition = reconcileNamedInputs(
  { ...base, intent: { ...base.intent, title: 'Check a price' } },
  'the price of {product} is shown',
)
const saved = (passed: boolean): ActionChatEvent => ({
  kind: 'draft',
  draft: { id: 'draft-1', revision: 2, definition },
  handlerSource: 'code from the agent',
  path: '/products',
  checks: {
    diagnostics: [],
    passed,
    tries: [{ name: 'Example 1', passed, durationMs: 1200, logs: [], ...(passed ? {} : { error: 'No price' }) }],
  },
})
const says = (text: string, extra = {}): ActionChatEvent => ({ kind: 'entry', entry: { who: 'agent', text, ...extra } })

/** Stands in for the server's reply, one event at a time. */
let server: { requests: ActionChatRequest[]; stopped: string[]; send: (...events: ActionChatEvent[]) => Promise<void> }

beforeEach(() => {
  vi.resetAllMocks()
  mocks.catalog.mockResolvedValue(undefined)
  let line: (event: ActionChatEvent) => void
  let close: () => void
  server = {
    requests: [],
    stopped: [],
    send: (...events) =>
      act(async () => {
        for (const event of events) {
          line(event)
          if (event.kind === 'done') close()
        }
      }),
  }
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit) => {
      if (init.method === 'DELETE') {
        server.stopped.push(url)
        return new Response(null, { status: 204 })
      }
      server.requests.push(JSON.parse(String(init.body)))
      return new Response(
        new ReadableStream({
          start(controller) {
            line = event => controller.enqueue(new TextEncoder().encode(`${JSON.stringify(event)}\n`))
            close = () => controller.close()
          },
        }),
      )
    }),
  )
})
afterEach(() => vi.unstubAllGlobals())

const button = (name: string | RegExp) => screen.getByRole('button', { name })
const message = () => screen.getByLabelText('Message the assistant')
async function say(text: string) {
  await userEvent.setup().type(message(), `${text}{Enter}`)
  await waitFor(() => expect(server.requests).not.toHaveLength(0))
}

describe('building an action with AI assistance', () => {
  it('keeps example prompts editable while editing the function and waits for provider setup', async () => {
    const user = userEvent.setup()
    const unavailable = { models: [], state: 'sign_in' }
    const catalog = { CHATGPT: unavailable, CLAUDE_CODE: unavailable, CURSOR: unavailable, refreshing: false }
    mocks.catalog.mockResolvedValue(catalog)
    render(<StepDefinitionDraftEditor agent={{ ...agent, setupNeeded: true }} environments={environments} />)
    expect(screen.queryByText('Check a price')).toBeNull()
    await user.click(button('Example prompts'))
    await user.click(await screen.findByRole('menuitem', { name: 'Check a price' }))
    expect((message() as HTMLTextAreaElement).value).toContain('Desk lamp')
    await user.type(message(), ' Check the currency too.{Enter}')
    expect(server.requests).toHaveLength(0)
    expect(button('Send message')).toBeDisabled()
    expect(screen.getByRole('link', { name: 'Open AI providers (new tab)' })).toHaveAttribute('target', '_blank')
    expect(screen.queryByLabelText('Function name')).toBeNull()
    await user.click(button('Start with a blank function'))
    await user.type(screen.getByLabelText('Function name'), 'checkPrice')
    await user.click(button('Implementation'))
    await user.click(button('Implementation'))
    expect(screen.getByLabelText('Function name')).toHaveValue('checkPrice')
    expect((message() as HTMLTextAreaElement).value).toContain('Check the currency too.')
    mocks.catalog.mockResolvedValue({
      ...catalog,
      CLAUDE_CODE: { models: [{ value: 'sonnet', label: 'Sonnet' }], state: 'available' },
    })
    fireEvent.focus(window)
    await waitFor(() => expect(button('Send message')).toBeEnabled())
    expect(server.requests).toHaveLength(0)
  })

  it('keeps the short composer and adds an example to an unsent message without sending', async () => {
    const user = userEvent.setup()
    render(<StepDefinitionDraftEditor agent={agent} environments={[]} />)
    expect(screen.getByRole('heading', { level: 1, name: 'What should your action do?' })).toBeVisible()
    expect(message()).toHaveAttribute('placeholder', 'Describe what you want the action to do')
    await user.type(message(), 'Please use numbers.')
    await user.click(button('Example prompts'))
    expect(screen.queryByRole('menuitem', { name: 'Check a price' })).toBeNull()
    await user.click(await screen.findByRole('menuitem', { name: 'Calculate a discount' }))
    expect((message() as HTMLTextAreaElement).value).toMatch(/^Please use numbers\.\nCreate calculateDiscount/)
    expect(server.requests).toHaveLength(0)
  })

  it('keeps questions and intermediate attempts in chat, then presents the final draft for review', async () => {
    const onCreated = vi.fn()
    render(<StepDefinitionDraftEditor agent={agent} environments={environments} onCreated={onCreated} />)
    expect(screen.getByRole('heading', { name: 'What should your action do?' })).toBeVisible()
    expect(screen.queryByLabelText('Function name')).toBeNull()
    expect(screen.queryByText('Test run')).toBeNull()
    expect(screen.queryByRole('button', { name: /^(Manual|AI assistant)$/ })).toBeNull()
    expect(screen.queryByRole('tab')).toBeNull()
    expect(screen.queryByLabelText('Action code')).toBeNull()
    await say('Check a price')
    expect(server.requests[0]).toMatchObject({
      projectId: 'project-1',
      draftId: null,
      environmentId: 'environment-1',
      selection: agent.selection,
      entries: [{ who: 'you', text: 'Check a price' }],
      allowChanges: false,
      unsaved: null,
    })
    expect(message()).toHaveValue('')

    await server.send(says('Which page?', { choices: ['Products', 'Basket'] }), { kind: 'done' })
    expect(screen.queryByRole('region', { name: 'Action review' })).toBeNull()
    fireEvent.click(button('Products'))
    await waitFor(() => expect(server.requests).toHaveLength(2))
    await server.send(
      { kind: 'step', step: { text: 'Wrote the code', ok: true } },
      saved(false),
      { kind: 'step', step: { text: 'Tried it. Example 1 failed', ok: false } },
      { kind: 'doing', text: 'Trying it on Staging…' },
    )
    expect(screen.getByText('Trying it on Staging…')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Review and publish' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Implementation' })).toBeNull()
    expect(message()).toBeVisible()

    await server.send(saved(true), says('It checks the price.'), { kind: 'done' })
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(
      expect.arrayContaining(['Wrote the code', 'Tried it. Example 1 failed']),
    )
    expect(screen.getByRole('link', { name: 'View test results (1/1 passed)' })).toHaveAttribute(
      'href',
      '#action-tests',
    )
    expect(screen.getByRole('region', { name: 'Action review' })).toHaveTextContent('Check a price')
    expect(screen.getByRole('heading', { name: 'Review action' })).toBeVisible()
    expect(button('Implementation')).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button('Edit definition'))
    expect(screen.getByLabelText('Function name')).toHaveValue('Check a price')
    fireEvent.click(button('Done editing'))
    fireEvent.click(button('Implementation'))
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('draft-1')
    expect(button('Review and publish')).toBeEnabled()
    expect(screen.getByLabelText('Action code')).toHaveAttribute('data-locked', 'false')
    expect(screen.getByLabelText('Action code')).toHaveValue('code from the agent')
  })

  it('shows generated comparisons and keeps the unit tests editable without a browser environment', async () => {
    render(<StepDefinitionDraftEditor agent={agent} environments={[]} />)
    await say('Write a double function and run its tests')
    expect(server.requests[0]?.environmentId).toBe('')
    const action = createHumanStepDraft()
    if (action.execution.kind !== 'reviewed-extension') throw new Error('Missing handler')
    action.execution.runtime = 'node'
    action.intent.title = 'double'
    action.human.signature = 'double v1 {n}'
    action.inputs = [
      { name: 'n', label: 'n', type: 'number', description: 'Input', required: true, aliases: [], examples: [] },
    ]
    action.outputs = [{ name: 'result', type: 'number', description: 'Double', storable: false }]
    action.agent.examples = [{ intent: 'double', inputs: { n: 4 }, expected: { result: 8 } }]
    await server.send(
      {
        kind: 'draft',
        draft: { id: 'draft-1', revision: 3, definition: action },
        path: '/',
        handlerSource: 'generated code',
        checks: {
          passed: false,
          diagnostics: [],
          tries: [
            {
              name: 'Test case 1',
              durationMs: 12,
              logs: [],
              passed: false,
              comparisons: [{ name: 'result', expected: '8', actual: '7', passed: false }],
            },
          ],
        },
      },
      says('The test failed.'),
      { kind: 'done' },
    )
    const results = within(screen.getByRole('region', { name: 'Result of Test case 1' }))
    expect(results.getByText('4')).toBeVisible()
    expect(screen.queryByRole('spinbutton', { name: 'n' })).toBeNull()
    fireEvent.click(button('Edit tests'))
    expect(screen.getByRole('spinbutton', { name: 'n' })).toHaveValue(4)
    expect(results.getByText('8')).toBeVisible()
    expect(results.getByText('7')).toBeVisible()
    expect(button('Review and publish')).toBeDisabled()
    fireEvent.click(button('Implementation'))
    expect(screen.getByRole('spinbutton', { name: 'Expected result' })).toHaveValue(8)
    expect(screen.getByText('Contract types only')).toBeInTheDocument()
    expect(button('Ask the agent to fix it')).toBeVisible()
    fireEvent.change(screen.getByRole('spinbutton', { name: 'Expected result' }), { target: { value: '10' } })
    expect(screen.queryByRole('region', { name: 'Result of Test case 1' })).toBeNull()
    expect(screen.getByText('Needs a test run')).toBeVisible()
  })

  it('keeps the review available and locks changes during a follow-up', async () => {
    render(<StepDefinitionDraftEditor agent={agent} environments={environments} />)
    await say('Build a price check')
    await server.send(saved(true), says('Ready.'), { kind: 'done' })
    fireEvent.click(button('Implementation'))
    fireEvent.click(button('Edit definition'))
    await userEvent.setup().type(message(), 'Add a second case{Enter}')
    await waitFor(() => expect(server.requests).toHaveLength(2))
    expect(screen.getByLabelText('Function name')).toBeDisabled()
    expect(screen.getByLabelText('Action code')).toHaveAttribute('data-locked', 'true')
    expect(button('Review and publish')).toBeDisabled()
    await server.send(says('Which price?'), { kind: 'done' })
    expect(screen.getByLabelText('Function name')).toBeEnabled()
    expect(screen.getByLabelText('Action code')).toHaveAttribute('data-locked', 'false')
  })

  it('lets a try change the site only for the reply the person allowed it in', async () => {
    render(<StepDefinitionDraftEditor agent={agent} environments={environments} />)
    await say('Place an order')
    await server.send(saved(false), says('Can it go ahead?', { asksToChange: true }), { kind: 'done' })
    fireEvent.click(button('Let it change Staging'))
    await waitFor(() => expect(server.requests).toHaveLength(2))
    expect(server.requests[1]).toMatchObject({ allowChanges: true, draftId: 'draft-1' })
    await server.send(saved(true), says('Done'), { kind: 'done' })
    await userEvent.setup().type(message(), 'Order two{Enter}')
    await waitFor(() => expect(server.requests).toHaveLength(3))
    expect(server.requests[2]!.allowChanges).toBe(false)
  })

  it('stops the agent, and says so when AppraiseJS is gone', async () => {
    render(<StepDefinitionDraftEditor agent={agent} environments={environments} />)
    await say('Check a price')
    fireEvent.click(await screen.findByRole('button', { name: 'Stop the agent' }))
    expect(server.stopped).toEqual([`/api/actions/agent?reply=${server.requests[0]!.replyId}`])
    await server.send(says('Stopped.'), { kind: 'done' })
    expect(screen.getByText('Stopped.')).toBeInTheDocument()

    vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    await userEvent.setup().type(message(), 'Again{Enter}')
    expect(await screen.findByText(/connection to AppraiseJS was lost/)).toBeInTheDocument()
    expect(message()).toBeEnabled()
  })

  it('saves a hand-edited draft before generation and can hand over a failure', async () => {
    mocks.revise.mockResolvedValue({ success: true, data: { id: 'draft-1', revision: 4 } })
    mocks.saveArtifact.mockResolvedValue({ success: true, data: { handlerSource: 'my code' } })
    render(
      <StepDefinitionDraftEditor
        agent={agent}
        environments={environments}
        initialDraft={{ id: 'draft-1', revision: 3, definition, artifact: { handlerSource: 'my code' } }}
      />,
    )
    expect(button('Implementation')).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(button('Implementation'))
    expect(screen.getByLabelText('Action code')).toHaveValue('my code')
    fireEvent.change(screen.getByLabelText('Function name'), { target: { value: 'checkPrice' } })
    fireEvent.click(button('Generate and test'))
    await waitFor(() => expect(server.requests).toHaveLength(1))
    expect(server.requests[0]!.entries.at(-1)).toMatchObject({
      who: 'you',
      text: expect.stringContaining('Implement the current function definition'),
    })
    expect(mocks.saveArtifact).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 4 }))
    expect(server.requests[0]).toMatchObject({ draftId: 'draft-1' })
    await server.send(saved(false), says('It still fails.'), { kind: 'done' })

    fireEvent.click(button('Ask the agent to fix it'))
    await waitFor(() => expect(server.requests).toHaveLength(2))
    expect(server.requests[1]!.entries.at(-1)).toEqual({ who: 'you', text: 'Fix the failing try' })
  })

  it('reopens the chat a draft was made in, and says what is missing when the agent can’t work', () => {
    const { unmount } = render(
      <StepDefinitionDraftEditor
        agent={{ ...agent, setupNeeded: true }}
        environments={environments}
        initialChat={[{ who: 'you', text: 'Check a price' }]}
        initialDraft={{ id: 'draft-1', revision: 3, definition, artifact: { handlerSource: 'x' } }}
      />,
    )
    expect(screen.getByText('Check a price', { selector: 'p' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Review action' })).toBeVisible()
    expect(screen.getByRole('link', { name: 'Open AI providers (new tab)' })).toHaveAttribute(
      'href',
      expect.stringContaining('provider=claude-code'),
    )
    unmount()
    render(<StepDefinitionDraftEditor agent={agent} environments={[]} />)
    expect(screen.getByRole('link', { name: 'Add an environment' })).toHaveAttribute(
      'href',
      '/environments?project=project-a',
    )
  })
})
