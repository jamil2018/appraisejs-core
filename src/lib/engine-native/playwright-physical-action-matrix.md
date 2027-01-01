# Playwright native physical stock Action evidence matrix

This matrix maps every stock Action ID to the real-browser scenario that exercises it, not the syntax-only preparation inventory. It is a planned evidence map until the exact commit’s hosted workflow passes. Each test resolves actual Chromium browser outcomes against owned synthetic fixtures, checks step status and source identity, and qualifying suites include changed/negative conditions. Runtime/parameter policies are still distinct from stock ID coverage.

| Stock Action ID | Physical test file(s) |
|---|---|
| `browser.active.state.assertion.assert.element.active` | `playwright-coverage.test.ts` |
| `browser.assertions.accessible` | `playwright-parity.test.ts` |
| `browser.assertions.checked` | `playwright-coverage.test.ts` |
| `browser.assertions.hidden` | `playwright-coverage.test.ts` |
| `browser.assertions.no-console-errors` | `playwright-parity.test.ts` |
| `browser.assertions.no-failed-network-requests` | `playwright-parity.test.ts` |
| `browser.assertions.no-horizontal-overflow` | `playwright-coverage.test.ts` |
| `browser.assertions.persisted` | `playwright-parity.test.ts` |
| `browser.assertions.text` | `playwright-physical-inventory.test.ts` |
| `browser.assertions.ordered.texts` | `playwright-physical-inventory.test.ts` |
| `browser.assertions.text-contains` | `playwright-physical-inventory.test.ts` |
| `browser.assertions.value` | `playwright-coverage.test.ts`, `playwright-stateful.test.ts`, `playwright-structured.test.ts` |
| `browser.assertions.visibility` | `playwright-coverage.test.ts` |
| `browser.assertions.visible` | `playwright-physical-inventory.test.ts` |
| `browser.browser.assertion.assert.browser.cookie` | `playwright-coverage.test.ts` |
| `browser.browser.assertion.assert.full.url` | `playwright-physical-inventory.test.ts` |
| `browser.browser.assertion.assert.local.storage.value` | `playwright-coverage.test.ts`, `playwright-stateful.test.ts` |
| `browser.browser.assertion.assert.page.title` | `playwright-coverage.test.ts` |
| `browser.browser.assertion.assert.session.storage.value` | `playwright-coverage.test.ts` |
| `browser.browser.assertion.assert.url.contains` | `playwright-coverage.test.ts`, `playwright-stateful.test.ts` |
| `browser.browser.state.clear.browser.cookies` | `playwright-coverage.test.ts` |
| `browser.browser.state.clear.web.storage` | `playwright-coverage.test.ts` |
| `browser.browser.state.go.forward` | `playwright-coverage.test.ts` |
| `browser.browser.state.navigate.to.stored.url` | `playwright-stateful.test.ts` |
| `browser.browser.state.set.browser.cookie` | `playwright-coverage.test.ts` |
| `browser.browser.state.set.local.storage.value` | `playwright-coverage.test.ts` |
| `browser.browser.state.set.session.storage.value` | `playwright-coverage.test.ts` |
| `browser.browser.state.set.storage.from.variable` | `playwright-stateful.test.ts` |
| `browser.click.double.click` | `playwright-physical-inventory.test.ts` |
| `browser.click.right.click` | `playwright-physical-inventory.test.ts` |
| `browser.data.diagnostics.capture.page.screenshot` | `playwright-artifact-staging.test.ts` |
| `browser.data.diagnostics.log.stored.variable` | `playwright-stateful.test.ts`, `playwright-full-parity.test.ts` |
| `browser.data.diagnostics.store.current.url` | `playwright-stateful.test.ts` |
| `browser.data.diagnostics.store.element.attribute` | `playwright-stateful.test.ts` |
| `browser.data.diagnostics.store.page.title` | `playwright-stateful.test.ts` |
| `browser.download.assertion.assert.download.path.available` | `playwright-artifact-staging.test.ts` |
| `browser.download.assertion.assert.downloaded.filename` | `playwright-artifact-staging.test.ts` |
| `browser.download.assertion.assert.stored.download.filename` | `playwright-artifact-staging.test.ts` |
| `browser.downloads.click.and.store.download` | `playwright-artifact-staging.test.ts`, `playwright-full-parity.test.ts` |
| `browser.downloads.click.and.wait.for.download` | `playwright-artifact-staging.test.ts` |
| `browser.downloads.save.download.to.path` | `playwright-full-parity.test.ts` |
| `browser.downloads.wait.for.download.event` | `playwright-artifact-staging.test.ts` |
| `browser.element.property.assertion.assert.element.attribute` | `playwright-coverage.test.ts` |
| `browser.element.property.assertion.assert.element.bounding.box` | `playwright-physical-inventory.test.ts` |
| `browser.element.property.assertion.assert.element.class` | `playwright-coverage.test.ts` |
| `browser.element.property.assertion.assert.element.count` | `playwright-physical-inventory.test.ts` |
| `browser.element.property.assertion.assert.element.css.property` | `playwright-coverage.test.ts` |
| `browser.element.state.assertion.assert.element.attached` | `playwright-coverage.test.ts` |
| `browser.element.state.assertion.assert.element.editable` | `playwright-coverage.test.ts` |
| `browser.element.state.assertion.assert.element.empty` | `playwright-coverage.test.ts` |
| `browser.element.state.assertion.assert.element.enabled` | `playwright-physical-inventory.test.ts` |
| `browser.element.state.assertion.assert.element.focused` | `playwright-coverage.test.ts` |
| `browser.forms.choose.radio.control` | `playwright-coverage.test.ts` |
| `browser.forms.fill` | `playwright-physical-inventory.test.ts` |
| `browser.forms.fill.configured.credential` | `playwright-credential.test.ts` |
| `browser.forms.fill.content.editable.element` | `playwright-coverage.test.ts` |
| `browser.forms.fill.date.input` | `playwright-coverage.test.ts` |
| `browser.forms.select.dropdown.option.by.index` | `playwright-coverage.test.ts` |
| `browser.forms.select.dropdown.option.by.label` | `playwright-coverage.test.ts` |
| `browser.forms.select.dropdown.option.by.value` | `playwright-coverage.test.ts` |
| `browser.forms.upload.file` | `playwright-full-parity.test.ts` |
| `browser.forms.upload.stored.file` | `playwright-artifact-staging.test.ts` |
| `browser.hover.hover` | `playwright-physical-inventory.test.ts` |
| `browser.input.check` | `playwright-coverage.test.ts` |
| `browser.input.clear` | `playwright-coverage.test.ts` |
| `browser.input.fill.input.with.stored.value` | `playwright-stateful.test.ts`, `playwright-parity.test.ts`, `playwright-full-parity.test.ts` |
| `browser.input.select.dropdown.option` | `playwright-coverage.test.ts` |
| `browser.input.uncheck` | `playwright-coverage.test.ts` |
| `browser.keyboard.focus` | `playwright-coverage.test.ts`, `playwright-physical-inventory.test.ts` |
| `browser.keyboard.hold.keyboard.key.down` | `playwright-physical-inventory.test.ts` |
| `browser.keyboard.press` | `playwright-physical-inventory.test.ts` |
| `browser.keyboard.press.key.on.element` | `playwright-physical-inventory.test.ts` |
| `browser.keyboard.release.keyboard.key` | `playwright-physical-inventory.test.ts` |
| `browser.keyboard.type.text.sequentially` | `playwright-coverage.test.ts` |
| `browser.mouse.click` | `playwright-stateful.test.ts`, `playwright-parity.test.ts`, `playwright-artifact-staging.test.ts`, `playwright-physical-inventory.test.ts` |
| `browser.navigation.assertion.assert.url.route.equals` | `playwright-physical-inventory.test.ts` |
| `browser.navigation.go.back` | `playwright-coverage.test.ts` |
| `browser.navigation.goto` | `playwright-coverage.test.ts`, `playwright-stateful.test.ts`, `playwright-parity.test.ts`, `playwright-artifact-staging.test.ts`, `playwright-full-parity.test.ts` |
| `browser.navigation.navigate.to.environment.base.url` | `playwright-physical-inventory.test.ts` |
| `browser.navigation.reload` | `playwright-physical-inventory.test.ts` |
| `browser.pointer.blur.element` | `playwright-coverage.test.ts` |
| `browser.pointer.capture.element.screenshot` | `playwright-artifact-staging.test.ts` |
| `browser.pointer.click.element.coordinates` | `playwright-physical-inventory.test.ts` |
| `browser.pointer.click.page.coordinates` | `playwright-physical-inventory.test.ts` |
| `browser.pointer.drag.element.to.element` | `playwright-physical-inventory.test.ts` |
| `browser.pointer.force.click.element` | `playwright-physical-inventory.test.ts` |
| `browser.pointer.scroll.element.into.view` | `playwright-physical-inventory.test.ts` |
| `browser.pointer.scroll.page.by.offset` | `playwright-physical-inventory.test.ts` |
| `browser.random.data.generate.random.address.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.random.data.generate.random.email.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.random.data.generate.random.first.name.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.random.data.generate.random.full.name.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.random.data.generate.random.last.name.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.random.data.generate.random.password.and.save.in.variable` | `playwright-full-parity.test.ts` |
| `browser.random.data.generate.random.phone.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.random.data.generate.random.unique.text.and.save.in.variable` | `playwright-parity.test.ts` |
| `browser.store.store.element.text` | `playwright-stateful.test.ts` |
| `browser.store.store.text.input.text` | `playwright-stateful.test.ts`, `playwright-structured.test.ts` |
| `browser.store.store.textarea.text` | `playwright-stateful.test.ts` |
| `browser.structured.operations.run.structured.locator.operation` | `playwright-structured.test.ts` |
| `browser.structured.operations.run.structured.page.operation` | `playwright-structured.test.ts` |
| `browser.synchronization.wait.for.dialog` | `playwright-stateful.test.ts` |
| `browser.synchronization.wait.for.element.state` | `playwright-physical-inventory.test.ts` |
| `browser.synchronization.wait.for.element.text` | `playwright-coverage.test.ts`, `playwright-physical-inventory.test.ts` |
| `browser.synchronization.wait.for.input.value` | `playwright-coverage.test.ts` |
| `browser.synchronization.wait.for.load.state` | `playwright-coverage.test.ts` |
| `browser.synchronization.wait.for.popup` | `playwright-parity.test.ts` |
| `browser.synchronization.wait.for.request` | `playwright-physical-inventory.test.ts` |
| `browser.synchronization.wait.for.response` | `playwright-physical-inventory.test.ts` |
| `browser.synchronization.wait.for.url` | `playwright-coverage.test.ts` |
| `browser.tabs.frames.dialogs.accept.next.dialog` | `playwright-stateful.test.ts` |
| `browser.tabs.frames.dialogs.answer.next.prompt.dialog` | `playwright-stateful.test.ts` |
| `browser.tabs.frames.dialogs.click.and.switch.to.popup` | `playwright-coverage.test.ts` |
| `browser.tabs.frames.dialogs.click.element.inside.frame` | `playwright-coverage.test.ts` |
| `browser.tabs.frames.dialogs.close.current.browser.tab` | `playwright-coverage.test.ts` |
| `browser.tabs.frames.dialogs.dismiss.next.dialog` | `playwright-stateful.test.ts` |
| `browser.tabs.frames.dialogs.fill.element.inside.frame` | `playwright-coverage.test.ts` |
| `browser.tabs.frames.dialogs.switch.browser.tab` | `playwright-coverage.test.ts`, `playwright-parity.test.ts` |
| `browser.text.assertion.assert.element.contains.stored.variable.text` | `playwright-stateful.test.ts`, `playwright-parity.test.ts` |
| `browser.text.assertion.assert.element.equals.text` | `playwright-coverage.test.ts`, `playwright-stateful.test.ts`, `playwright-parity.test.ts`, `playwright-artifact-staging.test.ts`, `playwright-full-parity.test.ts`, `playwright-structured.test.ts` |
| `browser.viewport.set` | `playwright-coverage.test.ts` |
| `browser.wait.wait.for.element` | `playwright-physical-inventory.test.ts` |
| `browser.wait.wait.for.element.to.disappear` | `playwright-physical-inventory.test.ts` |
| `browser.wait.wait.for.url.route` | `playwright-coverage.test.ts` |
| `browser.waits.duration` | `playwright-coverage.test.ts` |
| `browser.waits.page-ready` | `playwright-coverage.test.ts` |
| `browser.waits.timeout` | `playwright-coverage.test.ts` |

Structured locator/page Action IDs additionally exercise each named native method, with bounded JSON arguments and options; stored-value references are limited to the typed supported string argument contracts, and arbitrary executable/code/filesystem arguments are refused. The exact fixture-byte hash is reviewed before preparation; upload does not read arbitrary OS paths. Generated-password artifacts protect reporter, logs, trace/media and typed variable consumers; custom/structured/media mixtures are not claimed.
