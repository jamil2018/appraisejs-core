// Each capsule owns and hashes this support code with its existing hooks file.
export function generateRunProgressHooks(runtimeImport: string, guarded = false) {
  return [
    "import { createRequire } from 'node:module'",
    'const { BeforeStep, AfterStep } = createRequire(' + JSON.stringify(runtimeImport) + ")('@cucumber/cucumber')",
    String.raw`
function progressLabel(value) {
  return value
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '…')
    .replace(/https?:\/\/\S+/gi, '[URL]')
    .replace(/\s+/g, ' ')
    .slice(0, 240)
}

function reportStepProgress(step, status) {
  const tags = step.pickle.tags.map(tag => tag.name)
  const caseTags = tags.filter(tag => tag.startsWith('@tc_'))
  const suiteTags = tags.filter(tag => tag.startsWith('@ts_'))
  if (caseTags.length !== 1 || suiteTags.length !== 1) return
  const index = step.pickle.steps.findIndex(pickleStep => pickleStep.id === step.pickleStep.id)
  if (index < 0) return
  // The Cucumber progress formatter may have just written a dot without a newline.
  process.stdout.write('\n' + JSON.stringify({
    event: 'appraise.runtime.step/v1',
    data: {
      caseId: caseTags[0].slice(4), suiteId: suiteTags[0].slice(4), attemptId: step.testCaseStartedId,
      index, total: step.pickle.steps.length, label: ${guarded ? "'Approved step ' + (index + 1)" : 'progressLabel(step.pickleStep.text)'},
      title: ${guarded ? "'Verified Journey'" : 'progressLabel(step.pickle.name)'}, status,
    },
  }) + '\n')
}

BeforeStep(step => reportStepProgress(step, 'RUNNING'))
AfterStep(step => {
  if (step.result?.status) reportStepProgress(step, step.result.status)
})
`,
  ].join('\n')
}
