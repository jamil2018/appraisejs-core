// Deterministic, in-memory checkout plans for the walkthrough. These operation
// IDs and input names mirror the Base browser operation catalog where possible;
// no browser operation is dispatched by this fixture.
const checkoutFixtureUrl = 'https://staging.northstar.example/checkout'

function checkoutScenarios(state) {
  const item = state.revisedFacts?.item?.trim() || state.answer || 'Canvas tote'
  const target = state.revisedFacts?.target?.trim() || 'guest checkout'
  const confirmation = state.revisedFacts?.confirmation?.trim()
  const action = (label, operation, params) => ({ label, operation, params })
  const visit = () => ({
    title: 'Open checkout',
    description: `Open ${target} at ${checkoutFixtureUrl} and wait for the guest checkout form.`,
    expected: 'The guest checkout form is visible.',
    actions: [
      action('Open checkout', 'browser.navigation.goto', { url: checkoutFixtureUrl }),
      action('Wait for checkout form', 'browser.synchronization.wait.for.element.state', {
        elementName: 'checkout.form',
        state: 'visible',
      }),
    ],
  })
  const place = () => ({
    title: 'Place order',
    description: `Add ${item} with quantity 1, then submit the simulated test order.`,
    expected: 'Checkout accepts the test order.',
    actions: [
      action('Enter item', 'browser.forms.fill', { target: 'checkout.item', value: item }),
      action('Enter quantity', 'browser.forms.fill', { target: 'checkout.quantity', value: '1' }),
      action('Add item', 'browser.mouse.click', { target: 'checkout.add-item' }),
      action('Save cart total', 'browser.store.store.element.text', {
        elementName: 'checkout.cart-total',
        variableName: 'cartTotal',
      }),
      action('Place test order', 'browser.mouse.click', { target: 'checkout.place-order' }),
      action('Check order accepted', 'browser.assertions.visible', { target: 'checkout.order-accepted' }),
    ],
  })

  return [
    {
      title: 'Place a guest order',
      selection: 'guest order',
      objective: 'A shopper can buy one item as a guest.',
      fixture: { checkoutAvailable: true, orderNumber: 'NS-1042', cartTotal: '$24.00', confirmationTotal: '$24.00' },
      steps: [
        visit(),
        place(),
        {
          title: 'Open confirmation',
          description: 'Open the confirmation page created by the simulated order.',
          expected: 'The order confirmation page is visible.',
          actions: [
            action('Open confirmation', 'browser.mouse.click', { target: 'checkout.open-confirmation' }),
            action('Check confirmation page', 'browser.assertions.visible', { target: 'confirmation.page' }),
          ],
        },
      ],
    },
    {
      title: 'Show an order number',
      selection: 'order number',
      objective: confirmation || 'The shopper can find their order number after payment.',
      fixture: { checkoutAvailable: true, orderNumber: '', cartTotal: '$24.00', confirmationTotal: '$24.00' },
      steps: [
        visit(),
        place(),
        {
          title: 'Read the order number',
          description: 'Open the confirmation page and inspect the order-number field.',
          expected: 'The confirmation page shows an order number.',
          actions: [
            action('Open confirmation', 'browser.mouse.click', { target: 'checkout.open-confirmation' }),
            action('Check order number', 'browser.assertions.visible', { target: 'confirmation.order-number' }),
          ],
        },
      ],
    },
    {
      title: 'Keep the price consistent',
      selection: 'price consistency',
      objective: 'The amount paid matches the cart total.',
      fixture: { checkoutAvailable: false, orderNumber: 'NS-1042', cartTotal: '$24.00', confirmationTotal: '$24.00' },
      steps: [
        visit(),
        place(),
        {
          title: 'Compare the totals',
          description: 'Compare the confirmation total with the cart total saved before placing the order.',
          expected: 'The confirmation total matches the cart total.',
          actions: [
            action('Open confirmation', 'browser.mouse.click', { target: 'checkout.open-confirmation' }),
            action('Compare exact totals', 'fixture.assert.element.text.equals.stored.variable', {
              elementName: 'confirmation.total',
              variableName: 'cartTotal',
            }),
          ],
        },
      ],
    },
  ]
}

function runCheckoutFixture(scenarios) {
  return scenarios.map(scenario => {
    const fixture = scenario.fixture
    const memory = { page: '', item: '', quantity: '', cart: [], variables: {}, orderPlaced: false }
    const trace = []
    const read = name => {
      if (name === 'checkout.cart-total') return memory.cart.length ? fixture.cartTotal : ''
      if (name === 'confirmation.total') return memory.page === 'confirmation' ? fixture.confirmationTotal : ''
      return ''
    }
    const visible = name => {
      if (name === 'checkout.form') return memory.page === 'checkout' && fixture.checkoutAvailable
      if (name === 'checkout.order-accepted') return memory.orderPlaced
      if (name === 'confirmation.page') return memory.page === 'confirmation'
      if (name === 'confirmation.order-number') return memory.page === 'confirmation' && Boolean(fixture.orderNumber)
      return false
    }
    let outcome = null

    for (let index = 0; index < scenario.steps.length && !outcome; index += 1) {
      for (const { label, operation, params } of scenario.steps[index].actions) {
        let status = 'passed'
        let observed = ''
        if (operation === 'browser.navigation.goto') {
          if (params.url !== checkoutFixtureUrl) throw new Error('Unknown fixture URL')
          memory.page = 'checkout'
          observed = 'Checkout route opened in fixture memory.'
        } else if (operation === 'browser.synchronization.wait.for.element.state') {
          if (params.elementName !== 'checkout.form' || params.state !== 'visible')
            throw new Error('Unknown fixture wait')
          if (!visible(params.elementName)) {
            status = 'incomplete'
            observed = 'Timed out waiting for the guest checkout form.'
          } else observed = 'Guest checkout form is visible.'
        } else if (operation === 'browser.forms.fill') {
          if (!visible('checkout.form')) throw new Error('Checkout form is unavailable')
          if (params.target === 'checkout.item') memory.item = params.value
          else if (params.target === 'checkout.quantity') memory.quantity = params.value
          else throw new Error('Unknown fixture field')
          observed = `${params.target} = ${params.value}`
        } else if (operation === 'browser.mouse.click') {
          if (params.target === 'checkout.add-item') {
            if (!memory.item || memory.quantity !== '1') throw new Error('Item and quantity must be entered first')
            memory.cart.push({ item: memory.item, quantity: Number(memory.quantity) })
            observed = `${memory.item} × ${memory.quantity} added to cart.`
          } else if (params.target === 'checkout.place-order') {
            if (memory.cart.length !== 1) throw new Error('Cart must contain one item')
            memory.orderPlaced = true
            observed = 'Simulated test order accepted.'
          } else if (params.target === 'checkout.open-confirmation') {
            if (!memory.orderPlaced) throw new Error('Order must be placed first')
            memory.page = 'confirmation'
            observed = 'Confirmation page opened in fixture memory.'
          } else throw new Error('Unknown fixture click target')
        } else if (operation === 'browser.store.store.element.text') {
          const value = read(params.elementName)
          if (!value) throw new Error('Fixture text is unavailable')
          memory.variables[params.variableName] = value
          observed = `${params.variableName} = ${value}`
        } else if (operation === 'browser.assertions.visible') {
          if (!visible(params.target)) {
            status = 'failed'
            observed =
              params.target === 'confirmation.order-number'
                ? 'Order number is missing on the confirmation page.'
                : `${params.target} is not visible.`
          } else observed = `${params.target} is visible.`
        } else if (operation === 'fixture.assert.element.text.equals.stored.variable') {
          const actual = read(params.elementName)
          const expected = memory.variables[params.variableName]
          if (!actual || !expected || actual !== expected) {
            status = 'failed'
            observed = `${params.elementName} (${actual || 'missing'}) does not equal ${params.variableName} (${expected || 'missing'}).`
          } else observed = `${params.elementName} equals ${params.variableName}: ${actual}.`
        } else throw new Error(`Unknown fixture operation: ${operation}`)

        trace.push({ step: index + 1, label, operation, params: { ...params }, status, observed })
        if (status !== 'passed') {
          outcome = { title: scenario.title, status, step: index + 1, observed, trace }
          break
        }
      }
    }
    return (
      outcome || {
        title: scenario.title,
        status: 'passed',
        step: scenario.steps.length,
        observed: 'The simulated guest order and its confirmation completed.',
        trace,
      }
    )
  })
}
