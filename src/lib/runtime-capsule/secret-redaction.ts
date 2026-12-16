/** Redacts resolved credentials without recording them in any durable runtime evidence. */
export function redactResolvedCredentials(value: string, values: Array<string | undefined | null>): string {
  const secrets = [
    ...new Set(values.filter((item): item is string => typeof item === 'string' && item.length > 0)),
  ].sort((left, right) => right.length - left.length)
  return secrets.reduce((redacted, secret) => redacted.split(secret).join('[REDACTED]'), value)
}

export function credentialRedactor(values: Array<string | undefined | null>) {
  return (value: string) => redactResolvedCredentials(value, values)
}

// Credentials can contain JSON escapes or be a single digit. Only redact decoded
// display text. IDs, reserved tags, locations and attachment references bind evidence.
const displayFields = new Set(['name', 'description', 'error_message', 'content', 'cells', 'output', 'value', 'text'])

export function redactCucumberReport(report: string, redact: (text: string) => string) {
  let changed = false
  function scrub(text: string) {
    const result = redact(text)
    if (result !== text) changed = true
    return result
  }

  function displayText(value: string, field: string, tag: boolean) {
    if (tag && field === 'name' && /^@(appraise_validation|ts|tc)_/.test(value)) return value
    return displayFields.has(field) ? scrub(value) : value
  }

  function visit(value: unknown, field = '', tag = false): unknown {
    if (typeof value === 'string') return displayText(value, field, tag)
    if (Array.isArray(value)) return value.map(item => visit(item, field, field === 'tags'))
    if (!value || typeof value !== 'object') return value
    const record = value as Record<string, unknown>
    for (const [key, child] of Object.entries(record)) {
      record[key] = visit(child, key, tag)
    }
    return record
  }

  try {
    const features: unknown = JSON.parse(report)
    if (!Array.isArray(features)) return null
    visit(features)
    return changed ? JSON.stringify(features) : report
  } catch {
    // JSON parser diagnostics can include fragments of unredacted input.
    return null
  }
}
