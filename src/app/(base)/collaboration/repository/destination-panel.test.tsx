// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { DestinationPanel } from './destination-panel'

vi.mock('@/actions/automation-repository/actions', () => ({
  githubProjects: async () => ({ success: true, data: { login: 'other', repositories: [] } }),
}))
it('checks the saved repository against the account returning from GitHub', async () => {
  render(
    <DestinationPanel
      projectId="one"
      projectName="Example"
      githubResult="connected"
      connection={{
        revision: '1',
        destination: { kind: 'github', repository: 'team/selected', branch: 'main', directory: '' },
      }}
    />,
  )
  expect(await screen.findByText(/cannot see the connected repository/)).toBeTruthy()
  expect(screen.queryByText(/GitHub · Connected/)).toBeNull()
})
