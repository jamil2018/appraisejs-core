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

Open **Actions** in the side rail to see them all. Search by name or sentence, or filter by category. Choose
**Made by you** for the ones you added. Built-in actions can't be changed.

### Make your own

**Create action** opens on **Chat**. Describe what the action should do or check, and the agent makes it with you:

1. Pick the environment to try it on and the AI provider in the message box. Then describe the action, such as
   "Check that a product shows the price I give it".
2. Answer its questions. It opens the page, writes the action, tries it and fixes what fails. You see each step.
3. If the action has to change something on the site, such as adding to a cart, the agent stops and asks first. The
   site is only changed after you choose **Let it change** and the environment's name.
4. Choose **Read the code**, ask for changes if you want any, then choose **Review and publish**. The agent can't
   publish.

The provider receives the chat, the action's code and the text of the pages the agent opens. The chat stays with the
draft, so you can close it and carry on later. Switch between **Chat** and **Code** at the top at any time. If a try
fails in Code, choose **Ask the agent to fix it**.

To write the action yourself:

1. Choose **Create action**, then **Code**, and give it a name. You can start from an example.
2. Open **Sentence and inputs** and write how it reads in a test. Put anything that changes in curly brackets, like
   `the price of {product} should be {price}`.
3. Open the **Code** tab and write what it does with [Playwright](https://playwright.dev/docs/api/class-page).
4. Under **Try it**, choose an environment, a page and example values. Then choose **Try it**. You see whether each
   example passed, the line that failed and a picture of the page.
5. Choose **Review and publish**, confirm that you've read the code, and choose **Publish**.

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
