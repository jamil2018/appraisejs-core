import { expect, it, vi } from 'vitest'

import { playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import { GET } from './route'

const { activeProject, exportProject } = vi.hoisted(() => ({
  activeProject: vi.fn(),
  exportProject: vi.fn(),
}))

vi.mock('@/lib/active-project', () => ({ requireActiveProject: activeProject }))
vi.mock('@/services/coordinator/playwright-project-export', () => ({ exportPlaywrightProject: exportProject }))

it('downloads a reviewed ZIP using only project scope and rejects a changed fingerprint', async () => {
  const files = new Map([['appraise-playwright/package.json', '{}']])
  const fingerprint = playwrightProjectFingerprint(files)
  activeProject.mockResolvedValue({ id: 'project-a' })
  exportProject.mockResolvedValue(files)
  const url = 'http://appraise.local/api/authoring/playwright-export?project=project-a&review='

  const response = await GET(new Request(url + fingerprint))
  expect(response.status).toBe(200)
  expect(response.headers.get('Content-Type')).toBe('application/zip')
  expect(
    Buffer.from(await response.arrayBuffer())
      .subarray(0, 4)
      .toString('hex'),
  ).toBe('504b0304')
  expect(exportProject).toHaveBeenCalledWith('project-a')
  expect((await GET(new Request(url + '0'.repeat(64)))).status).toBe(409)
  expect((await GET(new Request(url + fingerprint + '&project=project-b'))).status).toBe(400)
})
