// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { expect, it } from 'vitest'

import { personalDefaultsSchema } from '@/lib/workspace-defaults/defaults'
import { AiDefaults, readAiDefaults } from './ai-defaults'

function readPreferences() {
  const form = new FormData(screen.getByRole<HTMLFormElement>('form'))
  return personalDefaultsSchema.parse(readAiDefaults(name => String(form.get(name) ?? '').trim() || undefined))
}

it('gates secondary work behind an explicit choice and resets dependent fields on provider change', async () => {
  const user = userEvent.setup()
  render(
    <form aria-label="Preferences">
      <AiDefaults value={{}} project={false} />
    </form>,
  )
  const provider = screen.getByLabelText('Chat provider')
  await user.selectOptions(provider, 'CHATGPT')
  expect(readPreferences).toThrow('Enter a Chat model ID')
  await user.type(screen.getByLabelText('Chat model'), 'gpt-6.2-sol')
  await user.selectOptions(screen.getByLabelText('Chat reasoning effort'), 'high')
  const secondary = screen.getByLabelText('Secondary Chat model')
  await user.type(secondary, 'gpt-6.2-sol')
  expect(readPreferences).toThrow('different secondary')
  await user.clear(secondary)
  await user.type(secondary, 'gpt-6.1-sol')
  const delegate = screen.getByRole('checkbox', { name: /Delegate read-only/ })
  const route = screen.getByRole('checkbox', { name: /Automatically route/ })
  expect(route).not.toBeChecked()
  expect(delegate).not.toBeChecked()
  await user.click(route)
  await user.click(delegate)
  await user.selectOptions(screen.getByLabelText('Maximum Chat workers'), '2')
  await user.selectOptions(screen.getByLabelText('Journey provider'), 'CODEX')
  await user.selectOptions(screen.getByLabelText('Journey reasoning effort'), 'low')
  await user.selectOptions(screen.getByLabelText('Journey autonomy'), 'BALANCED')
  expect(readPreferences()).toEqual({
    chat: {
      provider: 'CHATGPT',
      model: 'gpt-6.2-sol',
      effort: 'high',
      routing: { secondaryModel: 'gpt-6.1-sol', autoRoute: true, delegate: true, maxWorkers: 2 },
    },
    journey: { provider: 'CODEX', effort: 'low' },
    autonomy: 'BALANCED',
  })
  await user.selectOptions(provider, 'CURSOR')
  expect(screen.queryByLabelText('Chat reasoning effort')).toBeNull()
  expect(screen.queryByRole('checkbox')).toBeNull()
  expect(screen.getByLabelText('Secondary Chat model')).toHaveValue('')
  expect(screen.getByLabelText('Chat model')).toHaveValue('')
  await user.type(screen.getByLabelText('Chat model'), 'fixture')
  expect(readPreferences().chat).toEqual({ provider: 'CURSOR', model: 'fixture' })
})

it('clears project AI overrides without carrying a prior model or permission into personal defaults', async () => {
  const user = userEvent.setup()
  render(
    <form aria-label="Preferences">
      <AiDefaults
        project
        value={{
          chat: {
            provider: 'CLAUDE_CODE',
            model: 'opus',
            routing: { secondaryModel: 'sonnet', autoRoute: true, delegate: true, maxWorkers: 2 },
          },
          journey: { provider: 'CHATGPT', model: 'gpt-6.1-sol' },
          autonomy: 'BALANCED',
        }}
      />
    </form>,
  )
  expect(readPreferences().chat?.routing).toMatchObject({ maxWorkers: 2, autoRoute: true, delegate: true })
  for (const label of ['Chat provider', 'Journey provider', 'Journey autonomy']) {
    await user.selectOptions(screen.getByLabelText(label), '')
  }
  expect(JSON.stringify(readPreferences())).toEqual('{}')
})
