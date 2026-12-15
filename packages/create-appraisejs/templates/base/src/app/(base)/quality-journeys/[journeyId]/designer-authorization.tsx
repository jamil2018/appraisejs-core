'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import type { DesignerCommand, DesignerView, DesignProbe } from '@/lib/quality-journey/designer'

const searchChecks: DesignProbe[] = [
  { id: 'header', kind: 'fill', region: 'header', route: '', requirementIds: [] },
  { id: 'known', kind: 'detail', region: 'main', route: '', requirementIds: [] },
  { id: 'empty', kind: 'empty', region: 'main', route: '', requirementIds: [] },
  { id: 'blank', kind: 'blank', region: 'main', route: '', requirementIds: [] },
]
const inspect: DesignProbe = { id: 'inspect', kind: 'inspect', region: 'main', route: '', requirementIds: [] }

export const probeNames = {
  inspect: 'Visible control',
  fill: 'Header search',
  detail: 'Known match',
  search: 'Search results',
  empty: 'No matches',
  blank: 'Blank input',
}

function text(data: FormData, field: string) {
  return String(data.get(field) ?? '').trim()
}

export function readProbe(data: FormData, probe: DesignProbe, route: string): DesignProbe {
  const key = (name: string) => text(data, probe.id + '-' + name)
  const region = key('region')
  return {
    ...probe,
    route,
    region: region === 'header' ? 'header' : 'main',
    ...(!['blank', 'inspect'].includes(probe.kind) && { query: key('query') }),
    ...(probe.kind !== 'fill' && { expected: key('expected') }),
    ...(probe.kind === 'detail' && { detailRoute: probe.detailRoute ?? key('detailRoute') }),
  }
}

type ProbeFieldsProps = { probe: DesignProbe; requirements?: DesignerView['requirements'] }
export function ProbeFields({ probe, requirements }: ProbeFieldsProps) {
  const { kind, id } = probe
  const field = (name: 'expected' | 'query' | 'detailRoute', label: string, hint?: string) => (
    <div className="min-w-0 space-y-1">
      <label className="block text-sm font-medium">
        {label}
        <Input
          autoComplete="off"
          required
          name={id + '-' + name}
          defaultValue={probe[name]}
          readOnly={name === 'detailRoute' && !requirements}
          maxLength={name === 'detailRoute' ? 300 : name === 'query' ? 80 : 120}
          className="mt-1"
        />
      </label>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
  return (
    <fieldset className="min-w-0 space-y-3 rounded-xl border p-3">
      <legend className="px-1 text-sm font-medium">{probeNames[kind]}</legend>
      <div role="group" aria-label="Control location" className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        {(['header', 'main'] as const).map(region => (
          <label key={region} className="flex items-center gap-2">
            <input
              type="radio"
              name={id + '-region'}
              required
              defaultChecked={(probe.region ?? 'main') === region}
              value={region}
            />
            {region === 'header' ? 'Header' : 'Page body'}
          </label>
        ))}
      </div>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        {kind === 'inspect' && field('expected', 'Visible name', 'Use the exact label or heading.')}
        {kind === 'fill' && field('query', 'Probe text', 'Appraise types this without submitting.')}
        {kind === 'detail' && (
          <>
            {field('query', 'Known query', 'Use a word in the published title.')}
            {field('expected', 'Known title', 'Match the link and detail heading exactly.')}
            {field('detailRoute', 'Detail path', 'Use a path on this site, without a query.')}
          </>
        )}
        {kind === 'search' && (
          <>
            {field('query', 'Search query')}
            {field('expected', 'Result text')}
          </>
        )}
        {kind === 'empty' && (
          <>
            {field('query', 'No-match query')}
            {field('expected', 'Empty state', 'What exact message should appear?')}
          </>
        )}
        {kind === 'blank' &&
          field(
            'expected',
            'Blank input behavior',
            'What exact heading or message should appear after clearing and submitting? The field must stay usable.',
          )}
      </div>
      {requirements && (
        <fieldset className="min-w-0 space-y-1 text-sm">
          <legend className="mb-1 text-xs text-muted-foreground">
            Which approved requirements does this check cover?
          </legend>
          {requirements.map(item => (
            <label key={item.id} className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-1 shrink-0"
                name={id + '-requirements'}
                value={item.id}
                defaultChecked={requirements.length === 1}
              />
              <span>{item.label}</span>
            </label>
          ))}
        </fieldset>
      )}
    </fieldset>
  )
}

type AuthorizationProps = {
  view: DesignerView
  disabled: boolean
  save: (command: DesignerCommand) => void
}

export function DesignerAuthorization({ view, disabled, save }: AuthorizationProps) {
  const [authorized, setAuthorized] = useState(false)
  const [search, setSearch] = useState(false)
  const observed =
    view.environments.length === 1 && view.routes.length === 1
      ? view.preview?.find(page => page.observed && page.path === view.routes[0])
      : undefined
  const useStartGrant = Boolean(observed && view.recheckApproved && !search)
  const names =
    observed?.controls.filter(c => c.enabled && c.name && ['button', 'heading', 'link'].includes(c.role)) ?? []
  const candidate = names.length === 1 ? names[0] : undefined
  const [controls, setControls] = useState([
    candidate
      ? {
          ...inspect,
          expected: candidate.name,
          region: candidate.region === 'header' ? ('header' as const) : ('main' as const),
        }
      : inspect,
  ])
  const [error, setError] = useState('')
  const probes = search ? searchChecks : controls
  if (!view.routes.length || !view.environments.length || !view.requirements.length)
    return <p role="alert">Design needs an approved route, environment and requirement. Check the current charter.</p>
  function authorize(data: FormData) {
    const route = text(data, 'route')
    const checks = probes.map(probe => ({
      ...readProbe(data, probe, route),
      requirementIds: data.getAll(probe.id + '-requirements').map(String),
    }))
    const missing = checks.find(check => !check.requirementIds.length)
    if (missing) return setError('Select a requirement for ' + probeNames[missing.kind] + '.')
    const gap = view.requirements.find(item => !checks.some(check => check.requirementIds.includes(item.id)))
    if (gap) return setError('Add a check for the uncovered requirement “' + gap.label + '”.')
    if (!useStartGrant && !data.has('grant')) return
    setError('')
    save({
      type: 'authorize',
      environmentId: text(data, 'environment'),
      probes: checks,
      allowSearch: search,
      loadResources: true,
      ...(useStartGrant && { useStartGrant: true as const }),
    })
  }
  return (
    <form
      aria-label="Design scope"
      onChange={event => {
        if (event.target instanceof HTMLInputElement && event.target.name !== 'grant') {
          setAuthorized(false)
          setError('')
        }
      }}
      autoComplete="off"
      onSubmit={event => {
        event.preventDefault()
        authorize(new FormData(event.currentTarget))
      }}
    >
      <fieldset disabled={disabled} className="min-w-0 space-y-4 rounded-xl border bg-card p-4 text-sm">
        <h3 className="font-semibold">What can the designer check?</h3>
        <p className="max-w-prose text-muted-foreground">
          Use public examples from the approved requirements. Leave out personal information, secrets and sign-in
          details.
        </p>
        {observed && observed.controls.length > 0 && (
          <aside aria-label="Browser observations" className="rounded-lg border bg-muted/40 p-3">
            <p className="font-medium">Seen during analysis on {observed.path}</p>
            <ul className="my-1 list-disc pl-5">
              {observed.controls.map((control, i) => (
                <li key={i}>
                  {control.region === 'header' ? 'Header' : 'Page body'} · {control.role} {control.name}{' '}
                  {control.enabled ? '' : '(unavailable)'}
                </li>
              ))}
            </ul>
            <p className="text-xs text-muted-foreground">
              Check the examples below. The designer will verify them on the live page.
            </p>
          </aside>
        )}
        {view.routes.length === 1 && view.environments.length === 1 && Boolean(view.candidates?.length) && (
          <aside aria-label="Unverified suggestions" className="space-y-1 rounded-lg border bg-muted p-3">
            <p className="font-medium">Earlier Journeys · Unverified suggestions</p>
            <p className="text-xs text-muted-foreground">
              Choose your own examples below. The designer will check the current site before using any earlier
              observation.
            </p>
            <ul className="list-disc pl-5">
              {view.candidates?.map((candidate, index) => (
                <li key={index}>
                  {candidate.subject} · {candidate.signal}
                </li>
              ))}
            </ul>
          </aside>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <fieldset className="min-w-0 space-y-1">
            <legend className="mb-1 font-medium">Environment</legend>
            {view.environments.map(env => (
              <label key={env.id} className="flex items-center gap-2">
                <input
                  type="radio"
                  name="environment"
                  value={env.id}
                  defaultChecked={view.environments.length === 1}
                  required
                />
                <span>
                  {env.origin}
                  {view.environments.filter(item => item.origin === env.origin).length > 1 && ' · ' + env.id}
                </span>
              </label>
            ))}
          </fieldset>
          <fieldset className="min-w-0 space-y-1">
            <legend className="mb-1 font-medium">Starting path</legend>
            {view.routes.map(route => (
              <label key={route} className="flex items-center gap-2">
                <input type="radio" name="route" value={route} defaultChecked={view.routes.length === 1} required />
                <span>{route}</span>
              </label>
            ))}
          </fieldset>
        </div>
        <fieldset className="flex flex-wrap gap-x-4 gap-y-2">
          <legend className="mb-1 font-medium">Behavior to verify</legend>
          <label className="flex items-center gap-2">
            <input type="radio" name="kind" checked={!search} onChange={() => setSearch(false)} />
            Visible control
          </label>
          <label className="flex items-center gap-2">
            <input type="radio" name="kind" checked={search} onChange={() => setSearch(true)} />
            Search
          </label>
        </fieldset>
        {probes.map(probe => (
          <ProbeFields key={probe.id} probe={probe} requirements={view.requirements} />
        ))}
        {!search && (
          <div className="flex flex-wrap gap-2">
            {controls.length < 16 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setAuthorized(false)
                  setControls([...controls, { ...inspect, id: 'inspect' + controls.length }])
                }}
              >
                Add control
              </Button>
            )}
            {controls.length > 1 && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => {
                  setAuthorized(false)
                  setControls(controls.slice(0, -1))
                }}
              >
                Remove last control
              </Button>
            )}
          </div>
        )}
        {useStartGrant ? (
          <p className="rounded-lg bg-muted p-3 text-sm">
            You allowed read-only checks on this page at Journey start. Running tests requires separate permission.
          </p>
        ) : (
          <label className="flex items-start gap-2 rounded-lg bg-muted p-3">
            <input
              type="checkbox"
              name="grant"
              checked={authorized}
              onChange={event => setAuthorized(event.currentTarget.checked)}
              required
              className="mt-1 shrink-0"
            />
            <span>
              I authorize anonymous{' '}
              {search
                ? 'read-only search, including typing, submitting these examples and a blank query, and opening the specified detail path'
                : 'viewing of the selected page'}{' '}
              for design and a fresh read-only recheck before test preparation. Pages can load assets and read API data
              from this site. Running tests requires separate permission.
            </span>
          </label>
        )}
        {error && (
          <p role="alert" className="text-danger">
            {error}
          </p>
        )}
        <Button type="submit" disabled={disabled}>
          Start design
        </Button>
      </fieldset>
    </form>
  )
}
