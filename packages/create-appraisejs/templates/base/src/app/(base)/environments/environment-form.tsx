'use client'

import { FormFieldErrors, FormSubmitButton, TextFormField } from '@/components/form/form-controls'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { environmentFormOpts, type Environment } from '@/constants/form-opts/environment-form-opts'
import { useForm } from '@tanstack/react-form'
import { TanStackForm } from '@/lib/form/tanstack-form'
import { handleStandardFormResult } from '@/lib/form/standard-form-result'
import { useRouter } from 'next/navigation'
import { withProjectScope } from '@/lib/project-scope'
import {
  environmentFieldValidators,
  getActionErrorMessage,
  type EnvironmentFormSubmitAction,
} from './environment-helpers'

type EnvironmentFormProps = {
  defaultValues?: Environment
  successTitle: string
  successMessage: string
  id?: string
  expectedScopeVersion?: number
  onSubmitAction: EnvironmentFormSubmitAction
  projectId?: string
}

const EnvironmentForm = ({
  defaultValues,
  successTitle,
  successMessage,
  id,
  expectedScopeVersion,
  onSubmitAction,
  projectId,
}: EnvironmentFormProps) => {
  const { push } = useRouter()
  const form = useForm({
    defaultValues: defaultValues ?? environmentFormOpts.defaultValues,
    validators: environmentFormOpts.validators,
    onSubmit: async ({ value }) => {
      const res = await onSubmitAction(undefined, value, id, expectedScopeVersion)
      handleStandardFormResult({
        status: res.status,
        successTitle,
        successMessage,
        errorMessage: getActionErrorMessage(res),
        onSuccess: () =>
          push(projectId ? withProjectScope('/settings/environments', projectId) : '/settings/environments'),
      })
    },
  })
  const submitButton = (
    <form.Subscribe selector={formState => [formState.canSubmit, formState.isSubmitting]}>
      {([canSubmit, isSubmitting]) => <FormSubmitButton canSubmit={canSubmit} isSubmitting={isSubmitting} />}
    </form.Subscribe>
  )
  return (
    <TanStackForm
      className="app-surface grid w-full min-w-0 gap-4 rounded-xl border border-border bg-card p-4 lg:grid-cols-2"
      onSubmit={() => form.handleSubmit()}
    >
      <form.Field
        name="name"
        validators={{
          onChange: environmentFieldValidators.name,
        }}
      >
        {field => <TextFormField field={field} label="Name" className="flex min-w-0 flex-col gap-2" />}
      </form.Field>
      <form.Field
        name="baseUrl"
        validators={{
          onChange: environmentFieldValidators.baseUrl,
        }}
      >
        {field => (
          <TextFormField
            field={field}
            label="Base URL"
            placeholder="https://example.com"
            className="flex min-w-0 flex-col gap-2"
          />
        )}
      </form.Field>
      <form.Field
        name="apiBaseUrl"
        validators={{
          onChange: environmentFieldValidators.apiBaseUrl,
        }}
      >
        {field => (
          <TextFormField
            field={field}
            label="API Base URL (Optional)"
            placeholder="https://api.example.com"
            className="flex min-w-0 flex-col gap-2"
          />
        )}
      </form.Field>
      <form.Field
        name="expectedPageTitle"
        validators={{
          onChange: environmentFieldValidators.expectedPageTitle,
        }}
      >
        {field => (
          <TextFormField
            field={field}
            label="Expected page title (Optional)"
            className="flex min-w-0 flex-col gap-2"
            placeholder="HomeChores"
            description="Before baseline execution, Appraise verifies that this title is served at the base URL."
          />
        )}
      </form.Field>
      <form.Field
        name="username"
        validators={{
          onChange: environmentFieldValidators.username,
        }}
      >
        {field => (
          <TextFormField
            field={field}
            label="Username (Optional)"
            placeholder="Enter username"
            className="flex min-w-0 flex-col gap-2"
          />
        )}
      </form.Field>
      <form.Field
        name="passwordEnvironmentVariable"
        validators={{
          onChange: environmentFieldValidators.passwordEnvironmentVariable,
        }}
      >
        {field => (
          <TextFormField
            field={field}
            label="Password environment variable (Optional)"
            className="flex min-w-0 flex-col gap-2"
            placeholder="APPRAISE_STAGING_PASSWORD"
            autoComplete="off"
            description="Store the secret in the named process environment variable. Appraise stores only this reference."
          />
        )}
      </form.Field>
      <form.Field
        name="discoveryAuthTransitPolicyJson"
        validators={{ onChange: environmentFieldValidators.discoveryAuthTransitPolicyJson }}
      >
        {field => (
          <div className="flex min-w-0 flex-col gap-2 lg:col-span-2">
            <Label htmlFor="discoveryAuthTransitPolicyJson">Discovery sign-in transit policy (Optional)</Label>
            <Textarea
              id="discoveryAuthTransitPolicyJson"
              name="discoveryAuthTransitPolicyJson"
              aria-invalid={field.state.meta.isTouched && field.state.meta.errors.length > 0}
              aria-describedby={
                field.state.meta.isTouched && field.state.meta.errors.length
                  ? 'policy-help policy-errors'
                  : 'policy-help'
              }
              value={field.state.value ?? ''}
              onChange={event => field.handleChange(event.target.value)}
              placeholder='{"schemaVersion":"appraise.discovery-auth-transit/v1","flows":[]}'
            />
            <p id="policy-help" className="max-w-prose text-sm text-muted-foreground">
              Versioned exact redirect rules for a human-operated IdP flow. No credential, cookie, or target content is
              stored.
            </p>
            <FormFieldErrors
              id="policy-errors"
              errors={field.state.meta.errors}
              isTouched={field.state.meta.isTouched}
            />
          </div>
        )}
      </form.Field>
      <div className="flex border-t border-border pt-4 lg:col-span-2">{submitButton}</div>
    </TanStackForm>
  )
}

export default EnvironmentForm
