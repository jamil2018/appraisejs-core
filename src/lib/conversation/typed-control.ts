export const journeyBriefFormId = 'quality-journey-brief'
export const runRequestFormId = 'journey-run-request'

const controls = [
  {
    formId: journeyBriefFormId,
    words: /^(?:please\s+|yes,?\s+)?start\s+(?:(?:the\s+|a\s+|this\s+)?journey|it)[.!]?$/i,
    unavailable: 'The brief above needs something before it can start. Check it, then try again.',
  },
  {
    formId: runRequestFormId,
    words:
      /^(?:please\s+)?(?:review\s+(?:the\s+)?run\s+permission|run\s+(?:the|these)\s+tests|start\s+the\s+(?:run|tests))[.!]?$/i,
    unavailable: 'Run permission can’t be reviewed yet. Check the Run permission card, then try again.',
  },
]

/**
 * Finds the control on screen that a message names. Sending the message then works like pressing that control, with the
 * choices shown beside it. Without that control on screen, the message is an ordinary one.
 */
export function typedControl(message: string) {
  const named = controls.find(control => control.words.test(message.trim()))
  const form = named && document.getElementById(named.formId)
  if (!named || !(form instanceof HTMLFormElement)) return undefined
  const button = form.querySelector<HTMLButtonElement>('button[type="submit"]:not(:disabled)')
  return button && form.checkValidity()
    ? { press: () => form.requestSubmit(button) }
    : { unavailable: named.unavailable }
}
