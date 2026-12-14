import { getAllModulesAction } from '@/actions/modules/module-actions'
import { getAllTagsAction } from '@/actions/tags/tag-actions'
import { getAllTestCasesAction } from '@/actions/test-case/test-case-actions'
import { testSuiteFormOpts } from '@/constants/form-opts/test-suite-form-opts'
import { readSuiteOffer, type SuiteOfferScope } from '@/services/conversation/suite-creation'
import { createReviewedSuiteAction } from '../test-suites/create/reviewed-suite-action'
import { TestSuiteForm } from '../test-suites/test-suite-form'
import { getModuleRows, getTagRows, getTestCasePickerRows } from '../test-suites/test-suite-helpers'

export async function ChatSuiteOffer({ scope }: { scope: SuiteOfferScope }) {
  const offer = await readSuiteOffer(scope).catch(() => null)
  if (!offer) return <p role="status">This suite offer is unavailable. Ask Chat for a new one.</p>
  if (offer.receipt) return <p className="text-sm text-muted-foreground">This suite was saved.</p>

  const [cases, modules, tags] = await Promise.all([getAllTestCasesAction(), getAllModulesAction(), getAllTagsAction()])
  if (!cases.success || !modules.success || !tags.success)
    return <p role="status">The suite editor could not load. Refresh this conversation and try again.</p>

  return (
    <details className="rounded-lg border p-3">
      <summary className="app-focus cursor-pointer rounded-md font-medium hover:underline">
        Would you like to review this new test suite?
      </summary>
      <div className="mt-3">
        <TestSuiteForm
          defaultValues={{ ...testSuiteFormOpts.defaultValues, name: offer.prefill.name ?? '' }}
          onSubmitAction={createReviewedSuiteAction.bind(null, scope)}
          redirectPath={null}
          successTitle="Suite created"
          successMessage="The new suite is linked in this conversation."
          testCases={getTestCasePickerRows(cases.data)}
          moduleList={getModuleRows(modules.data)}
          tags={getTagRows(tags.data)}
        />
      </div>
    </details>
  )
}
