// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { journeyBriefFormId, runRequestFormId, typedControl } from './typed-control'

function show(id: string, contents: string) {
  document.body.innerHTML = `<form id="${id}">${contents}</form>`
  const pressed = vi.fn((event: Event) => event.preventDefault())
  document.querySelector('form')!.addEventListener('submit', pressed)
  return pressed
}

afterEach(() => {
  document.body.innerHTML = ''
})

it('presses the control that is on screen when a message names it', () => {
  const started = show(journeyBriefFormId, '<button type="submit">Start journey</button>')
  for (const text of ['Start journey', 'start the journey.', 'Start it', 'Yes, start it']) typedControl(text)!.press!()
  expect(started).toHaveBeenCalledTimes(4)
  for (const text of ['Yes', 'Looks good', 'OK', 'Start a Journey for search', 'Run the tests'])
    expect(typedControl(text), text).toBeUndefined()

  const reviewed = show(runRequestFormId, '<button type="submit">Review run permission</button>')
  for (const text of ['Review run permission', 'Run the tests', 'Start the run']) typedControl(text)!.press!()
  expect(reviewed).toHaveBeenCalledTimes(3)
  expect(typedControl('Start journey')).toBeUndefined()
})

it('says what to do when the control needs a choice or a newer version first', () => {
  for (const contents of [
    '<button type="submit" disabled>Start journey</button>',
    '<input type="radio" name="environment" required><button type="submit">Start journey</button>',
    '<button type="button">Load latest Journey</button>',
  ]) {
    const started = show(journeyBriefFormId, contents)
    expect(typedControl('Start journey')).toMatchObject({ unavailable: expect.stringContaining('brief') })
    expect(started).not.toHaveBeenCalled()
  }
})
