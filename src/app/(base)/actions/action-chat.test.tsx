// @vitest-environment jsdom

import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ActionChatEvent, ActionChatRequest } from '@/lib/step-definition/action-chat'
import { createHumanStepDraft, reconcileNamedInputs } from '@/lib/step-definition/action-draft-definition'
import { StepDefinitionDraftEditor } from './step-definition-draft-editor'

const mocks = vi.hoisted(() => ({ create: vi.fn(), revise: vi.fn(), saveArtifact: vi.fn(), toast: vi.fn() }))
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }))
vi.mock('@/hooks/use-toast', () => ({ toast: mocks.toast }))
vi.mock('@/actions/conversation/chat-reply-catalog-actions', () => ({ readChatReplyCatalog: vi.fn() }))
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
const message = () => screen.getByLabelText('Message the agent')
async function say(text: string) {
  await userEvent.setup().type(message(), `${text}{Enter}`)
  await waitFor(() => expect(server.requests).not.toHaveLength(0))
}

describe('making an action in Chat', () => {
  it('starts with the chat, shows what the agent does and leaves its result ready to review', async () => {
    const onCreated = vi.fn()
    render(<StepDefinitionDraftEditor agent={agent} environments={environments} onCreated={onCreated} />)
    expect(screen.getByRole('heading', { name: 'What should this action do?' })).toBeInTheDocument()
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
    fireEvent.click(button('Products'))
    await waitFor(() => expect(server.requests).toHaveLength(2))
    await server.send(
      { kind: 'step', step: { text: 'Wrote the code', ok: true } },
      saved(false),
      { kind: 'step', step: { text: 'Tried it. Example 1 failed', ok: false } },
      { kind: 'doing', text: 'Trying it on Staging…' },
    )
    expect(screen.getByText('Trying it on Staging…')).toBeInTheDocument()
    expect(button('Review and publish')).toBeDisabled()
    fireEvent.click(button('Code'))
    expect(screen.getByLabelText('Action code')).toHaveAttribute('data-locked', 'true')
    fireEvent.click(button('Chat'))

    await server.send(saved(true), says('It checks the price.'), { kind: 'done' })
    expect(screen.getAllByRole('listitem').map(item => item.textContent)).toEqual(
      expect.arrayContaining(['Wrote the code', 'Tried it. Example 1 failed']),
    )
    const card = screen.getByRole('region', { name: 'The action' })
    expect(within(card).getByText('Ready to publish')).toBeInTheDocument()
    expect(onCreated).toHaveBeenCalledExactlyOnceWith('draft-1')
    expect(button('Review and publish')).toBeEnabled()
    fireEvent.click(within(card).getByRole('button', { name: 'Read the code' }))
    expect(screen.getByLabelText('Action code')).toHaveValue('code from the agent')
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

  it('opens a draft written by hand in Code, saves it before the agent works on it, and can hand over a failure', async () => {
    mocks.revise.mockResolvedValue({ success: true, data: { id: 'draft-1', revision: 4 } })
    mocks.saveArtifact.mockResolvedValue({ success: true, data: { handlerSource: 'my code' } })
    render(
      <StepDefinitionDraftEditor
        agent={agent}
        environments={environments}
        initialDraft={{ id: 'draft-1', revision: 3, definition, artifact: { handlerSource: 'my code' } }}
      />,
    )
    expect(screen.getByLabelText('Action code')).toHaveValue('my code')
    fireEvent.change(screen.getByLabelText('Action name'), { target: { value: 'Check the price' } })
    fireEvent.click(button('Chat'))
    expect(screen.getByRole('heading', { name: 'What should I change?' })).toBeInTheDocument()
    await say('Ignore spaces')
    expect(mocks.saveArtifact).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 4 }))
    expect(server.requests[0]).toMatchObject({ draftId: 'draft-1' })
    await server.send(saved(false), says('It still fails.'), { kind: 'done' })

    fireEvent.click(button('Code'))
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
    expect(screen.getByRole('link', { name: 'Set up an AI provider' })).toHaveAttribute(
      'href',
      expect.stringContaining('provider=claude-code'),
    )
    unmount()
    render(<StepDefinitionDraftEditor agent={agent} environments={[]} />)
    expect(screen.getByRole('link', { name: 'Add an environment' })).toBeInTheDocument()
  })
})
