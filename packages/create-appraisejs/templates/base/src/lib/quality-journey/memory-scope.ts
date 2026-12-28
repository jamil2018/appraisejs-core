export type ReviewedPlan = { token: string; scope: string[]; sourceHref: string }
export const memoryRef = (line: string) => /^Memory \[(memory\.[a-f0-9]{64}\.\d)\] /.exec(line)?.[1]

// A single explicit environment page. Never infer a page from feature names.
export function planningPage(objective: string, baseUrl: string) {
  const origin = new URL(baseUrl).origin
  const addresses = objective.match(/https?:\/\/[^\s<>"')]+/gi) ?? []
  if (addresses.length !== 1) return
  const address = addresses[0].replace(/[.,;:]+$/, '')
  if (!address.startsWith(origin + '/')) return
  const route = address.slice(origin.length)
  const question = objective.replace(address, route)
  if (!/^\/(?!\/)[\w./-]*$/.test(route)) return
  return { route, question }
}
