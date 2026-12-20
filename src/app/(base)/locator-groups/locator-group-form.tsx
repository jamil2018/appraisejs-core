'use client'

import { FormSubmitButton } from '@/components/form/form-controls'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { locatorGroupFormOpts, locatorGroupSchema, LocatorGroup } from '@/constants/form-opts/locator-group-form-opts'
import { toast } from '@/hooks/use-toast'
import { ActionResponse } from '@/types/form/actionHandler'
import { useForm } from '@tanstack/react-form'
import { TanStackForm } from '@/lib/form/tanstack-form'
import React, { useCallback, useRef } from 'react'
import { z } from 'zod'
import { useRouter } from 'next/navigation'
import { withProjectScope } from '@/lib/project-scope'
import { Module } from '@prisma/client'
import { checkLocatorGroupNameUniqueAction } from '@/actions/locator-groups/locator-group-actions'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'

const LocatorGroupForm = ({
  defaultValues,
  successTitle,
  successMessage,
  id,
  expectedUpdatedAt,
  onSubmitAction,
  moduleList,
  projectId,
}: {
  defaultValues?: LocatorGroup
  successTitle: string
  successMessage: string
  moduleList: Module[]
  projectId?: string
  id?: string
  expectedUpdatedAt?: string
  onSubmitAction: (
    _prev: unknown,
    value: LocatorGroup,
    id?: string,
    expectedUpdatedAt?: string,
  ) => Promise<ActionResponse>
}) => {
  const { push } = useRouter()
  const [saveError, setSaveError] = React.useState<string>()
  const debounceTimeoutRef = useRef<NodeJS.Timeout | null>(null)

  // Debounced function to check name uniqueness
  const checkNameUniqueness = useCallback(
    async (name: string) => {
      if (!name || name.length < 1) return true

      try {
        const response = await checkLocatorGroupNameUniqueAction(name, id)
        return response.status === 200 && (response.data as { isUnique: boolean })?.isUnique
      } catch (error) {
        console.error('Error checking name uniqueness:', error)
        return true // Allow submission if check fails
      }
    },
    [id],
  )

  // Debounced validation function
  const debouncedNameValidation = useCallback(
    (name: string): Promise<boolean> => {
      return new Promise(resolve => {
        if (debounceTimeoutRef.current) {
          clearTimeout(debounceTimeoutRef.current)
        }

        debounceTimeoutRef.current = setTimeout(async () => {
          const isValid = await checkNameUniqueness(name)
          resolve(isValid)
        }, 500) // 500ms debounce
      })
    },
    [checkNameUniqueness],
  )

  const form = useForm({
    defaultValues: defaultValues ?? locatorGroupFormOpts.defaultValues,
    validators: locatorGroupFormOpts.validators,
    onSubmit: async ({ value }) => {
      setSaveError(undefined)
      const res =
        expectedUpdatedAt === undefined
          ? await onSubmitAction(undefined, value, id)
          : await onSubmitAction(undefined, value, id, expectedUpdatedAt)
      if (res.status === 200) {
        toast({
          title: successTitle,
          description: successMessage,
        })
        push(projectId ? withProjectScope('/locator-groups', projectId) : '/locator-groups')
      } else {
        setSaveError(
          res.details?.reason === 'DOMAIN_COVERAGE_INCOMPLETE_OR_CORRUPT'
            ? 'The locator group was not saved because Appraise could not verify its coverage and associations.'
            : (res.status < 500 && (res.error || res.message)) ||
                'The locator group could not be saved. Check your changes and try again.',
        )
      }
    },
  })
  return (
    <TanStackForm
      className="app-surface grid w-full min-w-0 gap-4 rounded-xl border border-border bg-card p-4 lg:grid-cols-2"
      onSubmit={() => form.handleSubmit()}
    >
      <form.Field
        name="name"
        validators={{
          onChange: z.string().min(1, { message: 'Name is required' }),
          onChangeAsync: async ({ value }) => {
            if (!value || value.length < 1) return undefined
            const isValid = await debouncedNameValidation(value)
            return isValid
              ? undefined
              : 'A locator group with this name already exists. Please choose a different name.'
          },
        }}
      >
        {field => {
          return (
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={field.name}>Name</Label>
              <Input
                id={field.name}
                value={field.state.value}
                onChange={e => field.handleChange(e.target.value)}
                placeholder="Enter locator group name"
              />
              {field.state.meta.isTouched &&
                field.state.meta.errors.map(error => (
                  <p
                    key={typeof error === 'string' ? error : error?.message || String(error)}
                    className="text-xs text-danger"
                  >
                    {typeof error === 'string' ? error : error?.message || String(error)}
                  </p>
                ))}
              {field.state.meta.isTouched && field.state.meta.errors.length === 0 && field.state.meta.isValidating && (
                <p className="text-xs text-info">Checking name availability...</p>
              )}
            </div>
          )
        }}
      </form.Field>
      <form.Field
        name="moduleId"
        validators={{
          onChange: z.string().min(1, { message: 'Module is required' }),
        }}
      >
        {field => {
          return (
            <div className="flex min-w-0 flex-col gap-2">
              <Label htmlFor={field.name}>Module</Label>
              <Select
                items={moduleList.map(module => ({ value: module.id, label: module.name }))}
                value={field.state.value || null}
                onValueChange={value => field.handleChange(value)}
              >
                <SelectTrigger id={field.name}>
                  <SelectValue placeholder="Select a module" />
                </SelectTrigger>
                <SelectContent isEmpty={moduleList.length === 0}>
                  {moduleList.map(moduleData => (
                    <SelectItem key={moduleData.id} value={moduleData.id}>
                      {moduleData.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {field.state.meta.isTouched &&
                field.state.meta.errors.map(error => (
                  <p
                    key={typeof error === 'string' ? error : error?.message || String(error)}
                    className="text-xs text-danger"
                  >
                    {typeof error === 'string' ? error : error?.message || String(error)}
                  </p>
                ))}
            </div>
          )
        }}
      </form.Field>
      <form.Field
        name="route"
        validators={{
          onChange: locatorGroupSchema.shape.route,
        }}
      >
        {field => {
          return (
            <div className="flex min-w-0 flex-col gap-2 lg:col-span-2">
              <Label htmlFor={field.name}>Route</Label>
              <Input
                id={field.name}
                value={field.state.value}
                onChange={e => field.handleChange(e.target.value)}
                placeholder="Enter / for the root page or /login"
              />
              {field.state.meta.isTouched &&
                field.state.meta.errors.map(error => (
                  <p
                    key={typeof error === 'string' ? error : error?.message || String(error)}
                    className="text-xs text-danger"
                  >
                    {typeof error === 'string' ? error : error?.message || String(error)}
                  </p>
                ))}
            </div>
          )
        }}
      </form.Field>

      {saveError && (
        <p role="alert" className="text-sm text-destructive lg:col-span-2">
          {saveError}
        </p>
      )}
      <div className="flex border-t border-border pt-4 lg:col-span-2">
        <form.Subscribe selector={formState => [formState.canSubmit, formState.isSubmitting]}>
          {([canSubmit, isSubmitting]) => <FormSubmitButton canSubmit={canSubmit} isSubmitting={isSubmitting} />}
        </form.Subscribe>
      </div>
    </TanStackForm>
  )
}

export default LocatorGroupForm
