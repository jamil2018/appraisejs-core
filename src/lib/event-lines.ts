/** Reads a response that sends one JSON event a line, as they arrive. */
export async function* readEventLines<Event>(response: Response): AsyncGenerator<Event> {
  if (!response.ok || !response.body) throw new Error('The request was not accepted.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return
      pending += decoder.decode(value, { stream: true })
      const lines = pending.split('\n')
      pending = lines.pop() ?? ''
      for (const line of lines) yield JSON.parse(line) as Event
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}
