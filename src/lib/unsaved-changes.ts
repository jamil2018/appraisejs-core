type Leave = () => void

let askFirst: ((leave: Leave) => void) | null = null

/** While an editor has unsaved changes, it decides whether the person may leave. */
export function holdNavigation(ask: (leave: Leave) => void) {
  askFirst = ask
  return () => {
    if (askFirst === ask) askFirst = null
  }
}

/** Use for navigation that doesn't start from a link, such as the command palette. */
export function leavePage(leave: Leave) {
  if (askFirst) askFirst(leave)
  else leave()
}
