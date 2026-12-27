import type { ConversationRecord } from '@/lib/conversation/workspace-records'
import { playwrightProjectFingerprint } from '@/lib/project-export/playwright-project'
import { previewPlaywrightProject, type PlaywrightExportIssue } from '@/services/coordinator/playwright-project-export'
import { ServiceError } from '@/services/shared/errors'

const listed = 5
const count = (total: number) => (total === 1 ? '1 test' : `${total} tests`)

function list(issues: readonly PlaywrightExportIssue[]) {
  const lines = issues.slice(0, listed).map(({ title, reason }) => `• ${title ? `“${title}”: ` : ''}${reason}`)
  if (issues.length > listed) lines.push(`• ${issues.length - listed} more in Export & CI.`)
  return lines.join('\n')
}

/** Read the same export as the Export & CI page. The download checks that nothing changed since this answer. */
export async function answerTestExport(
  targetProjectId: string,
  partial: boolean,
): Promise<{ content: string; records: ConversationRecord[] }> {
  const page: ConversationRecord = {
    kind: 'EXPORT_CI',
    id: targetProjectId,
    destination: 'list',
    title: 'Open Export & CI',
  }
  const preview = await previewPlaywrightProject(targetProjectId).catch((error: unknown) => {
    if (error instanceof ServiceError && error.code === 'CONFLICT') return error
    throw error
  })
  if (preview instanceof ServiceError) {
    const issues = Array.isArray(preview.details?.issues) ? (preview.details.issues as PlaywrightExportIssue[]) : []
    if (preview.details?.empty === true)
      return { content: 'This project has no tests to export yet. Save a test first, then ask again.', records: [page] }
    return {
      content: issues.length
        ? `Your tests can’t be exported until this is sorted out:\n${list(issues)}`
        : preview.message,
      records: [page],
    }
  }
  const { files, scenarios, leftOut } = preview
  const changing = scenarios.filter(scenario => scenario.changesData).length
  return {
    content: [
      `${count(scenarios.length)} ready to download as a standalone Playwright project.${partial ? ' An export always covers the whole project.' : ''}`,
      changing > 0 &&
        `${count(changing)} may change data on your site. GitHub Actions skips ${changing === 1 ? 'it' : 'them'} until you set the repository variable APPRAISE_ALLOW_CHANGES to “true”.`,
      leftOut.length > 0 && `Not included:\n${list(leftOut)}`,
    ]
      .filter(Boolean)
      .join('\n\n'),
    records: [{ ...page, exportReview: playwrightProjectFingerprint(files) }],
  }
}
