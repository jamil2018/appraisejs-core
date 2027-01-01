# Creating tests

## Before you begin

Select the project and check the [target environment](quick-start.md). For the first run, use an empty
suite so no unrelated tests run.

In **Authoring**, **New scenario** saves a draft. Add steps and publish it to a suite before running it.
Use **New guided draft** for guided authoring. The manual editor below lets you build the scenario directly.

## Step-by-step procedure

1. Open **Modules** and create `Public pages`. In **Test Suites**, create `Home smoke` under that module.
2. Open **Test scenarios → New scenario → Create manually**. Start without a Scenario Template.
   Enter `Home shows Welcome` as the title and describe the expected heading. Select **Home smoke**
   in **Test Suites**. Use **Filter Tags** if you want to run this scenario by tag later.
3. Continue to the flow editor. Choose a navigation action to open the site's home page.
   Use the environment base URL for a portable test. Add a locator for the heading, for example
   `h1` if there is exactly one. Confirm the locator matches the intended element on the target.
   To pick it in Chromium, choose a saved environment or select **Direct URL** and enter the page URL.
   **Launch Chromium** stays disabled until you provide a target.
4. Add a text assertion on that locator with the expected heading, such as `Welcome`. Adapt the value
   to your site. Choose **Save** and reopen the scenario to check the order and inputs.

## Inspecting a saved scenario

From Authoring, Chat or Journey, open a saved scenario to see its module, suite and steps.
Use **View flow** to inspect the graph and switch to the list to read the steps in order.
Each bound step shows its Action function, version and safe inputs. Protected values stay hidden.
If an exact binding is unavailable, check the saved definition before running the test.
A locked scenario opens for inspection without changing its approval or creating a copy.

## Reusing a Scenario Template

To group consecutive steps in the graph, zoom out until both cards are fully visible. Hold Shift and
drag a selection around them, then choose **Create flow block**, name it and select **Group selected nodes**.
When you start a test scenario from that template, the step order and flow blocks carry over. Edit the inputs
in each new test scenario and save it separately.

## Using and making actions

Actions are the things AppraiseJS can do in your app, like clicking, typing or checking a price. Each step in a
test scenario uses one. Earlier versions called them Step Definitions, and old links to that page still work.

Open **Actions** in the side rail. Each card shows the function name, description, typed parameters,
return type and an illustrative call. Choose **Signature** to see the full typed definition or **Example** to see an illustrative call.
The copy button copies the selected snippet. Examples use synthetic values to keep saved trial values private.
For actions marked **Native runs**, select that label to check where they can run.
Search by function name, parameter or type, or filter by category. Choose **Made by you** for the ones
you added. Built-in actions can't be changed.

### Make your own

Choose **Create action** on the Actions page. In a Playwright project, describe what you want in the chat.
The agent can ask questions, write code and run tests. When the reply includes a draft, **Review action**
opens with the definition, test results and conversation. The final reply reports how many tests passed
and which errors the agent fixed during that request. The reply distinguishes the agent’s diagnosis from the
test results and shows a code change or the first edited line, even when the diagnosis is missing. If the change still fails,
the reply describes what the agent tried and lists the remaining errors. If the code fails to compile,
the reply explains that no tests ran. You decide whether to publish.

Choose **Start with a blank function** to write the function yourself. The blank editor opens directly
for Selenium projects and builds with AI disabled. Only browser actions need an environment.

1. In **Function details**, give the function a name such as `checkProductPrice` and describe what it does.
   Choose **Action** for an operation or **Assertion** for a check.
2. Choose **Add parameter** for each input. For example, add `product` as a string and `price` as a number.
   Clear **Required** for optional parameters.
3. Choose a **Return type**. Use `void` for no result and return `{}` from the handler. For a typed result, name
   each field and return an object containing those fields. Selenium browser actions support only `void`
   and do not accept JSON parameters. Native scenarios currently accept only void custom actions.
4. Check the signature and sample call in **Function preview**. Expand **Implementation** to write or
   inspect the TypeScript handler. On an empty Playwright draft, you can start with an example.
   Collapse the section to keep working on the definition and tests without losing code edits.
5. Use **Test run** to test your code before publishing. For browser actions, choose an environment
   and a starting page. For functions that only use their inputs, choose **Node.js** under **Runs in**.
   This skips browser setup. For functions without a return value, **Runs in** is in **Advanced settings**.
6. Choose **Review and publish**, confirm that you've read the code, and choose **Publish**.

### Test a function's return value

When you declare a return field, **Test run** builds a test case from the function signature.
Enter the input values and the expected value of each return field. Choose **Add test case** to test
other inputs. The expected values stay with the draft's test cases and are never passed to the function.

Choose **Try it** to run your code for every case. Compare **Expected** and **Actual** for each field.
Numbers, booleans and strings must match exactly. JSON object key order does not matter, but array order does.
All cases must pass before publishing. Changing a value or the code clears the previous result.
If another window saves the draft first, reopen it to review the latest code and tests before saving again.
For actions without return fields, check the effects inside your code with assertions.

### Create with AI

Describe the function, its parameters, what it should return and any boundary cases. Choose **+** for
example prompts. Selecting an example adds it to your message so you can edit it before sending.
Choose a browser site if needed. Press **Enter** to send or **Shift+Enter** for a new line.
You can also fill in **Function details** first and choose **Generate and test** with a connected model
and an empty message box before starting a conversation.
The assistant writes the handler and generates test cases with inputs and expected values.
It runs functions that only need their inputs in **Node.js** without opening a page.
For a browser action, select a project environment. The assistant can read the page and asks
before making changes to the site. Actions without return values use assertions in the handler.

If needed, choose **Open AI providers (new tab)** and sign in on the new tab. Return to the editor and
choose an available model. Unsent prompts stay in the editor as you edit the function.
The provider receives the chat, function definition, code, test values, failure details and text from pages it opens.

In **Review action**, check the signature and expand **Implementation** to inspect the code.
Compare each test’s inputs, **Expected** and **Actual** values. Use **Edit definition** or **Edit tests**
to adjust the draft, or ask for changes in **Refine with AI**. Changes require another test run.
The assistant can retry failed code
up to five attempts in a reply. It keeps existing expected values during repairs. If an expectation
is wrong, correct it in **Test run** and choose **Try it** again. Check that the cases cover what you meant
before you publish. A passing test only verifies the cases you ran.

### Code suggestions and imports

In **Implementation**, open **Allowed imports** for the current runtime. Press **Ctrl+Space** for
TypeScript suggestions. The editor uses the generated function contract and Playwright declarations.
The runner checks imports when you choose **Try it**. Suggestions alone do not guarantee an import will run.
Use types from `./contract.js` and define helpers in the handler file. Playwright functions can also
import `expect` and types from `@playwright/test`. Node.js, API and database functions cannot import
additional packages. Selenium trials support `node:assert/strict` and types from `selenium-webdriver`.

### Edit locally

If VS Code or Cursor is installed on the computer that runs AppraiseJS, **Open in VS Code** or **Open in Cursor**
opens the code there. New copies of Cursor are called Grok Build, and so is the button. Each time you save there, the
draft here updates and you need to try it again. Choose **Edit here instead** to go back to editing in AppraiseJS.

"Try it" acts on the real page, signed out, so anything it changes there stays changed.

Tests can't use an action until you publish it, and unfinished drafts stay under **Your drafts**.
A published version never changes. To change what it does, open its options and choose **Make a new
version**. **Retire** stops an action from being offered for new tests. Tests that already use it still work.

## Editing and saving

String inputs in the step editor accept multiple lines. Press Enter for a line break, then choose **Save step**
to keep your text. Reopening the step preserves line breaks, quotes and leading zeros.
The generated step description shows each line break as `↵`. The test uses the original text.
Optional fields containing only whitespace are treated as blank.

Press Escape in a step field to cancel unsaved edits and return to the control that opened the editor.
If a picker is open, press Escape once to close the picker and again to cancel the edit.

Choose **Enter immersive flow editing** to use the full window. Choose **Exit immersive flow editing**
or press Escape to return to the form. If a step dialog is open, close it first.

If you leave a scenario or scenario template with unsaved changes, Appraise asks first. Choose **Keep editing** to go
back to your work or **Leave without saving** to discard it.

When you save a tag, Appraise trims spaces around its name and expression before checking for duplicates.
If the connection drops during a save, the form keeps your entries. Check the tag list before retrying.

## Deleting

Deleting a scenario, suite or module that has run removes it from your lists. Its past runs and reports stay.
Deleting a suite keeps its scenarios. To run them again, add them to another suite.

Appraise won't delete a locator, a locator group or a module while a saved scenario or scenario template uses one of its
locators. The message names what uses it. Choose another locator in those steps, or delete that scenario or template
first.

## Checkpoint

A saved test scenario should belong to the intended suite and have an assertion that can fail.
A draft alone is insufficient. Reuse [published actions](../reusable-playwright-step-definitions.md)
instead of editing generated automation files.

## Next step

[Run the suite](running-tests.md).
