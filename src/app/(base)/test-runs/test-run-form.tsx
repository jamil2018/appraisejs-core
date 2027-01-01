'use client'
import { NativeSessionIdentityApproval, type NativeSessionReview } from './native-session-identity-grant'
import type { NativeSessionIdentityGrant } from '@/lib/engine-native/native-session-artifact-support'

import { Button } from '@/components/ui/button'
import ErrorMessage from '@/components/form/error-message'
import TestSuitePicker from '@/components/test-suite/test-suite-picker'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { MultiSelect } from '@/components/ui/multi-select'
import { testRunSchema, testRunFormOpts, type TestRun } from '@/constants/form-opts/test-run-form-opts'
import { toast } from '@/hooks/use-toast'
import { BrowserEngine, Environment, Tag } from '@prisma/client'
import { useForm } from '@tanstack/react-form'
import { TanStackForm } from '@/lib/form/tanstack-form'
import { moduleExecutionHref } from '@/lib/module-execution-location'
import { withProjectScope } from '@/lib/project-scope'
import { useRouter } from 'next/navigation'
import Link from 'next/link'
import { TestAutomationAccount } from './test-automation-account'
import { NativeApiClientIdentityApproval, type NativeApiClientReview } from './native-api-client-identity-grant'
import type { NativeApiClientGrant } from '@/lib/engine-native/native-api-client-contract'
import { selectedCredentialCase } from '@/lib/test-automation-account'
import { useRef, useState } from 'react'
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Info, Play, RefreshCw } from 'lucide-react'
import type { TestSuitePickerRow } from '@/types/test-suite-picker'
import {
  buildTestRunSubmitValue,
  getActionErrorMessage,
  getBrowserEngineOptions,
  getFieldErrorMessage,
  getInitialTestSelectionType,
  getTestRunSuccessPath,
  testRunFieldValidators,
  testRunQuickTips,
  testSelectionTypes,
  type TestRunFormSubmitAction,
  type TestSelectionType,
  validateTagSelections,
  validateTestSuiteSelections,
} from './test-run-form-helpers'
import { useTestRunNameValidation } from './use-test-run-name-validation'
import { prepareNativeTestRunAction, createNativeTestRunAction } from '@/actions/test-run/test-run-actions'

type TestRunFormProps = {
  projectId: string
  nativeReview?: boolean
  independentTargetReview?: boolean
  moduleId?: string
  defaultValues?: TestRun
  initialSelection?: TestSelectionType
  successTitle: string
  successMessage: string
  testSuites: TestSuitePickerRow[]
  environments: Environment[]
  tags: Tag[]
  id?: string
  onSubmitAction: TestRunFormSubmitAction
}

type TestRunFieldErrorsProps = {
  errors: unknown[]
  isTouched: boolean
}

function TestRunFieldErrors({ errors, isTouched }: TestRunFieldErrorsProps) {
  if (!isTouched) {
    return null
  }

  return (
    <div className="flex min-w-0 flex-col gap-1" aria-live="polite">
      {errors.map(error => (
        <ErrorMessage key={getFieldErrorMessage(error)} message={getFieldErrorMessage(error)} visible={true} />
      ))}
    </div>
  )
}

const TestRunForm = ({
  projectId,
  nativeReview = false,
  independentTargetReview = false,
  moduleId,
  defaultValues,
  initialSelection,
  successTitle,
  successMessage,
  testSuites,
  environments,
  tags,
  id,
  onSubmitAction,
}: TestRunFormProps) => {
  const { push, refresh } = useRouter()
  const { debouncedNameValidation } = useTestRunNameValidation(id)
  const [testSelectionType, setTestSelectionType] = useState<TestSelectionType>(() =>
    moduleId ? testSelectionTypes.TEST_SUITES : (initialSelection ?? getInitialTestSelectionType(defaultValues)),
  )
  const testSelectionTypeRef = useRef<TestSelectionType>(testSelectionType)

  const [readyAccount, setReadyAccount] = useState('')
  type NativePrepared = {
    fingerprint: string
    requestId: string
    artifactHash: string
    engine: 'playwright' | 'selenium'
    executableHash: string
    files: { path: string; source: string }[]
    caseCount: number
    targetReview?: { hash: string; baseUrl: string; changesData: boolean }
    credentialReview?: { hash: string; baseUrl: string; scopeVersion: number }
    sessionReview?: NativeSessionReview
    apiClientReview?: NativeApiClientReview
  }
  const [nativePrepared, setNativePrepared] = useState<NativePrepared | null>(null)
  const [nativeFile, setNativeFile] = useState('')
  const [approvedNativeChanges, setApprovedNativeChanges] = useState<string | null>(null)
  const [sessionGrant, setSessionGrant] = useState<NativeSessionIdentityGrant | null>(null)
  const [apiClientIdentities, setApiClientIdentities] = useState<NativeApiClientGrant | null>(null)

  function requiredAccount(values: TestRun) {
    if (nativeReview) return
    const env = environments.find(e => e.id === values.environmentId)
    if (!env || env.username || env.credentialState !== 'NONE') return
    const { testSuites: chosen, tags } = buildTestRunSubmitValue(values, testSelectionType)
    const caseId = selectedCredentialCase(testSuites, chosen, tags)
    if (caseId)
      return {
        caseId,
        environmentId: env.id,
        scopeVersion: env.scopeVersion,
        identity: JSON.stringify([projectId, caseId, env.id, env.scopeVersion]),
      }
  }
  const form = useForm({
    defaultValues: defaultValues ?? testRunFormOpts.defaultValues,
    validators: testRunFormOpts.validators,
    onSubmit: async ({ value }) => {
      const account = requiredAccount(value)
      if (account && account.identity !== readyAccount) return
      const submitValue = buildTestRunSubmitValue(value, testSelectionTypeRef.current)
      // A pending asynchronous name check must not allow a stale invalid selection through.
      if (
        !testRunSchema.safeParse(submitValue).success ||
        validateTagSelections(submitValue.tags, testSelectionTypeRef.current) ||
        validateTestSuiteSelections(submitValue.testSuites, testSelectionTypeRef.current)
      )
        return
      const fingerprint = JSON.stringify(submitValue)
      if (nativeReview && (!nativePrepared || nativePrepared.fingerprint !== fingerprint)) {
        setNativePrepared(null)
        setApprovedNativeChanges(null)
        setSessionGrant(null)
        setApiClientIdentities(null)
        const prepared = await prepareNativeTestRunAction(submitValue, {
          projectId,
          moduleId,
          independentTarget: independentTargetReview,
        })
        if (prepared.status !== 200 || !prepared.data) {
          toast({
            title: 'Native source review failed',
            description: getActionErrorMessage(prepared),
            variant: 'destructive',
          })
          return
        }
        const data = prepared.data as Omit<NativePrepared, 'fingerprint' | 'requestId'>
        setNativePrepared({ ...data, fingerprint, requestId: crypto.randomUUID() })
        setNativeFile(data.files.find(f => f.path.startsWith('tests/'))?.path ?? data.files[0]?.path ?? '')
        return
      }
      if (nativePrepared?.targetReview?.changesData && approvedNativeChanges !== nativePrepared.targetReview.hash)
        return
      if (nativePrepared?.sessionReview && sessionGrant?.approvalHash !== nativePrepared.sessionReview.hash) return
      if (nativePrepared?.apiClientReview && nativePrepared.apiClientReview.hash !== apiClientIdentities?.approvalHash)
        return
      const res =
        nativeReview && nativePrepared
          ? await createNativeTestRunAction(submitValue, nativePrepared.artifactHash, nativePrepared.requestId, {
              projectId,
              moduleId,
              independentTargetHash: nativePrepared.targetReview?.hash,
              credentialTargetHash: nativePrepared.credentialReview?.hash,
              sessionIdentities: nativePrepared.sessionReview ? (sessionGrant ?? undefined) : undefined,
              apiClientIdentities: nativePrepared.apiClientReview ? (apiClientIdentities ?? undefined) : undefined,
              approveDataChanges:
                !!nativePrepared.targetReview?.changesData &&
                approvedNativeChanges === nativePrepared.targetReview.hash,
            })
          : await onSubmitAction(undefined, submitValue, id)
      setSessionGrant(null)
      if (nativePrepared?.apiClientReview) setApiClientIdentities(null)
      if (res.status === 200) {
        toast({
          title: successTitle,
          description: successMessage,
        })
        push(moduleExecutionHref(getTestRunSuccessPath(res.data), projectId, moduleId))
      }
      if (res.status !== 200) {
        if (nativeReview) setNativePrepared(null)
        toast({ title: 'Error', description: getActionErrorMessage(res), variant: 'destructive' })
      }
    },
  })

  const handleSelectionTypeChange = (nextType: TestSelectionType) => {
    testSelectionTypeRef.current = nextType
    setTestSelectionType(nextType)

    if (nextType === testSelectionTypes.TAGS) {
      form.setFieldValue('testSuites', [])
    } else {
      form.setFieldValue('tags', [])
    }

    // validateField marks both fields touched. Changing modes isn't an attempted selection.
    for (const field of ['tags', 'testSuites'] as const) {
      form.validateField(field, 'change')
      form.setFieldMeta(field, meta => ({ ...meta, isTouched: false }))
    }
  }

  return (
    <TanStackForm onSubmit={() => form.handleSubmit()} className="flex min-w-0 flex-col gap-4">
      {testSuites.every(suite => suite.testCases.length === 0) ? (
        <Card className="border-warning-border bg-warning-surface">
          <CardHeader className="p-4">
            <CardTitle>Prepare tests before creating an independent run</CardTitle>
            <CardDescription>
              A manual run needs a project-owned test scenario in a suite. Create missing prerequisites in a new tab so
              the values entered here stay intact, then refresh the choices.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2 p-4 pt-0">
            <Button
              size="sm"
              variant="outline"
              render={<Link href={withProjectScope('/test-cases/create', projectId)} target="_blank" />}
              nativeButton={false}
            >
              Create test scenario
            </Button>
            <Button
              size="sm"
              variant="outline"
              render={<Link href={withProjectScope('/test-suites/create', projectId)} target="_blank" />}
              nativeButton={false}
            >
              Create test suite
            </Button>
            <Button onClick={() => refresh()} size="sm" type="button" variant="ghost">
              <RefreshCw aria-hidden="true" className="mr-2 size-4" /> Refresh choices
            </Button>
          </CardContent>
        </Card>
      ) : null}
      <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="min-w-0">
            <CardHeader className="p-4">
              <CardTitle className="text-base">Choose tests</CardTitle>
              <CardDescription>Select the tests this run will execute.</CardDescription>
            </CardHeader>
            <CardContent className="p-4 pt-0">
              {!moduleId && (
                <RadioGroup
                  value={testSelectionType}
                  onValueChange={value => handleSelectionTypeChange(value as TestSelectionType)}
                  className="mb-4 flex flex-wrap gap-x-6 gap-y-3"
                >
                  <div className="flex items-center gap-2">
                    <RadioGroupItem value={testSelectionTypes.TAGS} id={testSelectionTypes.TAGS} />
                    <Label htmlFor={testSelectionTypes.TAGS}>By Tags</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <RadioGroupItem value={testSelectionTypes.TEST_SUITES} id={testSelectionTypes.TEST_SUITES} />
                    <Label htmlFor={testSelectionTypes.TEST_SUITES}>By Test Suites</Label>
                  </div>
                </RadioGroup>
              )}

              <form.Field
                name="tags"
                validators={{
                  onChange: ({ value }) => validateTagSelections(value, testSelectionTypeRef.current),
                }}
              >
                {field => {
                  return (
                    <div
                      className={`flex min-w-0 flex-col gap-2 ${testSelectionType === testSelectionTypes.TAGS ? 'block' : 'hidden'}`}
                    >
                      <MultiSelect
                        options={tags.map(tag => ({ label: tag.name, value: tag.id }))}
                        selected={field.state.value}
                        onChange={field.handleChange}
                        placeholder="Select tags"
                        emptyMessage="No tags available"
                        label="Test tags"
                      />
                      {/* Once any field is touched, a missing selection disables Start, so show why. Same for suites, name and environment. */}
                      <form.Subscribe selector={state => state.isTouched}>
                        {isTouched => <TestRunFieldErrors errors={field.state.meta.errors} isTouched={isTouched} />}
                      </form.Subscribe>
                    </div>
                  )
                }}
              </form.Field>

              <form.Field
                name="testSuites"
                validators={{
                  onChange: ({ value }) => validateTestSuiteSelections(value, testSelectionTypeRef.current),
                }}
              >
                {field => {
                  return (
                    <div
                      className={`flex min-w-0 flex-col gap-2 ${testSelectionType === testSelectionTypes.TEST_SUITES ? 'block' : 'hidden'}`}
                    >
                      <TestSuitePicker
                        testSuites={testSuites}
                        selectedSuites={field.state.value}
                        onSave={value => field.handleChange(value)}
                        triggerPlaceholder="Select test suite(s)"
                        dialogTitle="Select Test Suites"
                        dialogDescription="Browse suites, expand child test scenarios, and save the suite-scoped selection for this test run."
                        selectedLabel="Selected test suite(s)"
                        emptyActionHref={
                          moduleId
                            ? moduleExecutionHref('/test-suites/create', projectId, moduleId)
                            : '/test-suites/create'
                        }
                        onRefresh={() => refresh()}
                      />
                      <form.Subscribe selector={state => state.isTouched}>
                        {isTouched => <TestRunFieldErrors errors={field.state.meta.errors} isTouched={isTouched} />}
                      </form.Subscribe>
                    </div>
                  )
                }}
              </form.Field>
            </CardContent>
          </Card>

          <Card className="min-w-0">
            <CardHeader className="p-4">
              <CardTitle className="text-base">Run configuration</CardTitle>
              <CardDescription>Name the run and choose where and how it executes.</CardDescription>
            </CardHeader>
            <CardContent className="grid gap-4 p-4 pt-0 md:grid-cols-2">
              <form.Field
                name="name"
                validators={{
                  onChange: testRunFieldValidators.name,
                  onChangeAsync: async ({ value }) => {
                    if (!value || value.length < 1) return undefined
                    const result = await debouncedNameValidation(value)
                    if (!result.isValid && result.error) {
                      return result.error
                    }
                    return undefined
                  },
                }}
              >
                {field => {
                  return (
                    <div className="flex min-w-0 flex-col gap-2">
                      <Label htmlFor={field.name}>Name</Label>
                      <form.Subscribe selector={state => state.isTouched}>
                        {isTouched => (
                          <>
                            <Input
                              id={field.name}
                              value={field.state.value}
                              onChange={e => field.handleChange(e.target.value)}
                              aria-invalid={isTouched && field.state.meta.errors.length > 0}
                              aria-describedby="test-run-name-errors"
                              placeholder="Enter name for your test run"
                            />
                            <div id="test-run-name-errors" className="empty:hidden">
                              <TestRunFieldErrors errors={field.state.meta.errors} isTouched={isTouched} />
                            </div>
                          </>
                        )}
                      </form.Subscribe>
                    </div>
                  )
                }}
              </form.Field>
              <form.Field
                name="environmentId"
                validators={{
                  onChange: testRunFieldValidators.environmentId,
                }}
              >
                {field => {
                  return (
                    <div className="flex min-w-0 flex-col gap-2">
                      <Label htmlFor={field.name}>Environment</Label>
                      <Select
                        items={environments.map(environment => ({ value: environment.id, label: environment.name }))}
                        value={field.state.value}
                        onValueChange={value => field.handleChange(value)}
                      >
                        <SelectTrigger id={field.name}>
                          <SelectValue placeholder="Select an environment" />
                        </SelectTrigger>
                        <SelectContent isEmpty={environments.length === 0} emptyMessage="No environments available">
                          {environments.map(environment => (
                            <SelectItem key={environment.id} value={environment.id}>
                              {environment.name}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div>
                        <Button
                          variant="ghost"
                          size="sm"
                          nativeButton={false}
                          render={<Link href={withProjectScope('/settings/environments', projectId)} />}
                        >
                          Manage environments
                        </Button>
                      </div>
                      <form.Subscribe selector={state => state.isTouched}>
                        {isTouched => <TestRunFieldErrors errors={field.state.meta.errors} isTouched={isTouched} />}
                      </form.Subscribe>
                    </div>
                  )
                }}
              </form.Field>

              <form.Field name="testWorkersCount" validators={{ onChange: testRunFieldValidators.testWorkersCount }}>
                {field => {
                  return (
                    <div className="flex min-w-0 flex-col gap-2">
                      <Label htmlFor={field.name}>{id ? 'Requested workers' : 'Worker count'}</Label>
                      <Input id={field.name} type="number" value={field.state.value} readOnly />
                      <p className="text-xs text-muted-foreground">This runner uses one test worker.</p>
                      <TestRunFieldErrors errors={field.state.meta.errors} isTouched={field.state.meta.isTouched} />
                    </div>
                  )
                }}
              </form.Field>
              <form.Field name="browserEngine" validators={{ onChange: testRunFieldValidators.browserEngine }}>
                {field => {
                  return (
                    <div className="flex min-w-0 flex-col gap-2">
                      <Label htmlFor={field.name}>Browser Engine</Label>
                      <Select
                        disabled={nativeReview}
                        items={getBrowserEngineOptions()}
                        value={field.state.value}
                        onValueChange={value => field.handleChange(value as BrowserEngine)}
                      >
                        <SelectTrigger id={field.name}>
                          <SelectValue placeholder="Select a browser engine" />
                        </SelectTrigger>
                        <SelectContent>
                          {getBrowserEngineOptions().map(option => (
                            <SelectItem key={option.value} value={option.value}>
                              {option.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <TestRunFieldErrors errors={field.state.meta.errors} isTouched={field.state.meta.isTouched} />
                    </div>
                  )
                }}
              </form.Field>
            </CardContent>
          </Card>
          <form.Subscribe selector={s => ({ values: s.values, canSubmit: s.canSubmit, isSubmitting: s.isSubmitting })}>
            {({ values, canSubmit, isSubmitting }) => {
              const account = requiredAccount(values)
              const currentNative =
                nativeReview &&
                nativePrepared?.fingerprint === JSON.stringify(buildTestRunSubmitValue(values, testSelectionType))
                  ? nativePrepared
                  : null
              return (
                <>
                  {account && (
                    <TestAutomationAccount
                      key={account.identity}
                      projectId={projectId}
                      {...account}
                      onReady={setReadyAccount}
                    />
                  )}
                  {nativeReview && (
                    <Card>
                      <CardHeader className="p-4 pb-2">
                        <CardTitle className="text-sm">Native source review</CardTitle>
                      </CardHeader>
                      <CardContent className="space-y-3 p-4 pt-0">
                        <p className="text-sm text-muted-foreground">
                          {independentTargetReview
                            ? 'Review the exact source and anonymous target. This standard independent native engine run is not the managed Journey network sandbox. Only use an environment you are authorized to test.'
                            : "Review the selected engine's exact source before starting. Fixture preview requires one anonymous configured Chromium environment and one worker."}
                        </p>
                        {currentNative && (
                          <>
                            {currentNative.targetReview && (
                              <p className="text-sm">
                                Reviewed target: <code className="break-all">{currentNative.targetReview.baseUrl}</code>
                              </p>
                            )}
                            {currentNative.targetReview?.changesData && (
                              <label className="flex items-start gap-2 rounded border border-warning-border p-3 text-sm">
                                <input
                                  type="checkbox"
                                  checked={approvedNativeChanges === currentNative.targetReview.hash}
                                  onChange={event => {
                                    setApprovedNativeChanges(
                                      event.target.checked ? currentNative.targetReview!.hash : null,
                                    )
                                    if (!event.target.checked) setSessionGrant(null)
                                  }}
                                />
                                <span>
                                  Allow these reviewed tests to change data on this exact environment. Independent
                                  native runs do not stop for each browser request.
                                </span>
                              </label>
                            )}
                            {currentNative.sessionReview && (
                              <NativeSessionIdentityApproval
                                key={currentNative.sessionReview.hash}
                                review={currentNative.sessionReview}
                                approved={sessionGrant?.approvalHash === currentNative.sessionReview.hash}
                                onGrant={setSessionGrant}
                              />
                            )}
                            {currentNative.apiClientReview && (
                              <NativeApiClientIdentityApproval
                                key={currentNative.apiClientReview.hash}
                                review={currentNative.apiClientReview}
                                onGrant={setApiClientIdentities}
                                approved={apiClientIdentities?.approvalHash === currentNative.apiClientReview.hash}
                              />
                            )}
                            <p className="text-xs text-muted-foreground">
                              {currentNative.engine} · {currentNative.caseCount} scenarios ·{' '}
                              {currentNative.executableHash.slice(0, 19)}
                            </p>
                            {currentNative.credentialReview && (
                              <p className="text-xs text-muted-foreground">
                                Reviewed credential environment: {currentNative.credentialReview.baseUrl} · version{' '}
                                {currentNative.credentialReview.scopeVersion}
                              </p>
                            )}
                            {currentNative.files.some(
                              f =>
                                f.path === 'credential-reporter.cjs' ||
                                (f.path === 'actions.cjs' &&
                                  f.source.includes('// appraise-native-credential-custody: v1')),
                            ) && (
                              <p className="rounded border bg-muted p-3 text-sm" role="note">
                                {currentNative.files.some(
                                  f =>
                                    f.path.startsWith('tests/') &&
                                    (f.source.includes('"id":"browser.mouse.click"') ||
                                      f.source.includes('credentialSubmissionPath:"/login"')),
                                )
                                  ? 'Managed credential login preview: one reviewed POST /login on the owned fixture requires your explicit permission. No redirect or second write is allowed.'
                                  : 'Managed credential preview: fill the configured credential only on the owned fixture. The credential is resolved privately at runtime. Network writes are refused.'}
                              </p>
                            )}
                            <Label htmlFor="native-source-file">Review executable file</Label>
                            <select
                              id="native-source-file"
                              className="w-full rounded border bg-background p-2 text-sm"
                              value={nativeFile}
                              onChange={e => setNativeFile(e.target.value)}
                            >
                              {currentNative.files.map(f => (
                                <option key={f.path} value={f.path}>
                                  {f.path}
                                </option>
                              ))}
                            </select>
                            <pre className="max-h-96 overflow-auto rounded border bg-muted p-3 text-xs">
                              {currentNative.files.find(f => f.path === nativeFile)?.source}
                            </pre>
                            <Button
                              nativeButton={false}
                              variant="outline"
                              size="sm"
                              render={
                                <a
                                  href={
                                    '/api/authoring/native-export?' +
                                    new URLSearchParams({ project: projectId, artifact: currentNative.artifactHash })
                                  }
                                />
                              }
                            >
                              Download exact source
                            </Button>
                          </>
                        )}
                      </CardContent>
                    </Card>
                  )}
                  <div>
                    <Button
                      type="submit"
                      disabled={
                        !canSubmit ||
                        (!!account && readyAccount !== account.identity) ||
                        (!!currentNative?.apiClientReview &&
                          apiClientIdentities?.approvalHash !== currentNative.apiClientReview.hash) ||
                        (!!currentNative?.targetReview?.changesData &&
                          approvedNativeChanges !== currentNative.targetReview.hash) ||
                        (!!currentNative?.sessionReview &&
                          sessionGrant?.approvalHash !== currentNative.sessionReview.hash)
                      }
                    >
                      <Play className="size-4" />
                      <span className="font-medium">
                        {nativeReview
                          ? isSubmitting
                            ? currentNative
                              ? 'Starting native run…'
                              : 'Preparing source…'
                            : currentNative
                              ? 'Start reviewed native run'
                              : 'Review native source'
                          : isSubmitting
                            ? 'Starting…'
                            : 'Start'}
                      </span>
                    </Button>
                  </div>
                </>
              )
            }}
          </form.Subscribe>
        </div>
        <aside className="min-w-0 xl:sticky xl:top-4">
          <Card className="app-subtle-surface">
            <CardHeader className="p-4">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Info aria-hidden="true" className="size-4 text-muted-foreground" />
                <span>Before you start</span>
              </CardTitle>
            </CardHeader>
            <CardContent className="flex flex-col gap-3 p-4 pt-0">
              {testRunQuickTips.map((tip, index) => (
                <div key={tip.title} className="flex items-start gap-3">
                  <span className="flex size-5 shrink-0 items-center justify-center rounded-md border border-border text-xs text-muted-foreground">
                    {index + 1}
                  </span>
                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium">{tip.title}</span>
                    <span className="text-sm text-muted-foreground">{tip.description}</span>
                  </div>
                </div>
              ))}
            </CardContent>
          </Card>
        </aside>
      </div>
    </TanStackForm>
  )
}

export default TestRunForm
