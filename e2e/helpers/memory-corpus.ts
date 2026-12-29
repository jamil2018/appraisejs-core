// Scripted *input* to the optional capture tool. This double has no lookup data.
// Independent expected rows and retrieval probes live in memory-workflow.browser.ts.
export const prompts = [
  'On /harbor, the boarding pass expires at sunset. Night crossings might require a guide. Children travel free.',
  'At /field, the boarding pass lasts until sunrise. Trail maps are printed in Welsh.',
  'On /studio, digital asset management supports SVG uploads. Drafts are never indexed. I checked on Tuesday.',
  'For /museum: Café reservations open on Fridays. Audio guides may need a deposit.',
  'On /studio, which formats should we test?',
  'Revising /harbor, the boarding pass now expires at noon.',
]
function fact(route: string, subject: string, property: string, value: string, kind = 'ASSERTION') {
  return { subject, property, value, kind, route, relation: 'NEW', anchor: '' }
}
const ticket = fact('/harbor', 'Boarding pass', 'Expiry', 'the boarding pass expires at sunset')
const batches = [
  [
    ticket,
    { ...ticket, subject: 'BOARDING pass' },
    fact('/harbor', 'Night crossings', 'Guide', 'Night crossings might require a guide', 'INFERENCE'),
    // The double missed the child fare.
  ],
  [
    fact('/field', 'Boarding pass', 'Expiry', 'the boarding pass lasts until sunrise'),
    fact('/field', 'Trail maps', 'Language', 'Trail maps are printed in Welsh'),
    fact('/field', 'Facilities', 'Hours', 'Open all day'),
  ],
  [
    fact('/studio', 'Digital asset management', 'Formats', 'supports SVG uploads'),
    fact('/studio', 'Drafts', 'Search', 'Drafts are never indexed'),
    fact('/studio', 'Check', 'Schedule', 'I checked on Tuesday', 'INFERENCE'),
  ],
  [
    fact('/museum', 'Café reservations', 'Opening', 'Café reservations open on Fridays'),
    fact('/museum', 'Audio guides', 'Deposit', 'Audio guides may need a deposit', 'INFERENCE'),
  ],
  [],
  [
    {
      ...fact('/harbor', 'Tickets', 'Cutoff', 'the boarding pass now expires at noon'),
      relation: 'CORRECTION',
      anchor: 'boarding pass',
    },
  ],
]
export const scriptedCapture = (message: string) => batches[prompts.indexOf(message)]
