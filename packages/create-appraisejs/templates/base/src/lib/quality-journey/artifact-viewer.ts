export const journeyArtifactView = 'journey-artifact'

const localOrigin = 'http://appraise.local'
const detailPath =
  /^\/(?:quality-journeys\/[^/]+\/artifacts\/(?!export$)[^/]+|knowledge\/requirements\/[^/]+|test-cases\/(?!create$|modify$)[^/]+|test-runs\/(?!create$)[^/]+|reports\/(?!test-cases$|test-suites$)[^/]+)$/

function artifactDetailUrl(target: string) {
  if (!target.startsWith('/') || target.startsWith('//') || target.includes('\\')) return null
  const url = new URL(target, localOrigin)
  return url.origin === localOrigin && detailPath.test(url.pathname) && url.searchParams.get('project') ? url : null
}

export function journeyArtifactViewerHref(href: string, enabled = true) {
  const url = enabled ? artifactDetailUrl(href) : null
  if (!url) return href
  url.searchParams.set('view', journeyArtifactView)
  return `${url.pathname}${url.search}${url.hash}`
}

export function isJourneyArtifactViewerRequest(target: string) {
  return artifactDetailUrl(target)?.searchParams.get('view') === journeyArtifactView
}
