import { expect, it } from 'vitest'
import { parseAttachedTestRun, parseSavedTestRun, parseTestExport } from './saved-test-request'

it.each([
  ['Run the checkout suite', { scope: 'suite', name: 'checkout' }],
  [
    'Please run the “Checkout smoke” suite on “Staging”.',
    { scope: 'suite', name: 'Checkout smoke', environmentName: 'Staging' },
  ],
  [
    'run test suite named Checkout smoke against staging environment',
    { scope: 'suite', name: 'Checkout smoke', environmentName: 'staging' },
  ],
  ['Can you rerun the login test on Staging?', { scope: 'test', name: 'login', environmentName: 'Staging' }],
  ['Run the log on test', { scope: 'test', name: 'log on' }],
  ['Run “/ shows “Welcome”” on “Staging”', { scope: 'any', name: '/ shows “Welcome”', environmentName: 'Staging' }],
  ['Run "/late shows “Your orders”"', { scope: 'any', name: '/late shows “Your orders”' }],
  ['Run my checkout tests', { scope: 'any', name: 'checkout' }],
  ['Run all tests in the checkout suite', { scope: 'suite', name: 'checkout' }],
  ['Run the checkout suite again', { scope: 'suite', name: 'checkout' }],
  ['Run all my tests', { scope: 'all', name: '' }],
  ['Run my tests on Staging', { scope: 'all', name: '', environmentName: 'Staging' }],
  ['Run every saved test', { scope: 'all', name: '' }],
])('reads “%s”', (body, expected) => {
  expect(parseSavedTestRun(body)).toEqual(expected)
})

it.each([
  'Run the test',
  'Run it on staging',
  'Rerun the last test',
  'Rerun the existing check',
  'Rerun checkout or login',
  'Run a Journey for the checkout test',
  'Run the checkout suite or the login suite',
  'Should I run the checkout suite?',
  'How do I run the checkout suite?',
  'Don’t run the checkout suite',
  'Allow and run these tests',
  'Run “Checkout” and “Login”',
])('leaves “%s” to other requests', body => {
  expect(parseSavedTestRun(body)).toBeUndefined()
})

it('runs an attached test only when the message says so', () => {
  expect(parseAttachedTestRun('Run this test on “Staging”')).toEqual({ environmentName: 'Staging' })
  expect(parseAttachedTestRun('Run this')).toEqual({})
  expect(parseAttachedTestRun('Why does this test run slowly?')).toBeUndefined()
})

it('tells a project export from one suite and from other downloads', () => {
  expect(parseTestExport('Export my saved tests as a Playwright project')).toEqual({ partial: false })
  expect(parseTestExport('Can you export all tests to GitHub Actions?')).toEqual({ partial: false })
  expect(parseTestExport('Export the checkout suite')).toEqual({ partial: true })
  for (const body of ['Export the latest report', 'Download test results', 'Export Journey tests to Selenium'])
    expect(parseTestExport(body)).toBeUndefined()
})
