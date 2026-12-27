# Creating tests

## Before you begin

Select the project and check the [target environment](quick-start.md). For the first run, use an empty
suite so no unrelated tests run.

## Step-by-step procedure

1. Open **Modules** and create `Public pages`. In **Test Suites**, create `Home smoke` under that module.
2. Open **Test scenarios → New test case → Manual test case**. Start without a Case Template.
   Enter `Home shows Welcome` as the title and describe the expected heading. Select **Home smoke**
   in **Test Suites**. Use **Filter Tags** if you want to run this scenario by tag later.
3. Continue to the flow editor. Choose a published navigation step to open the site's home page.
   Use the environment base URL for a portable test. Add a locator for the heading, for example
   `h1` if there is exactly one. Confirm the locator matches the intended element on the target.
   To pick it in Chromium, choose a saved environment or select **Direct URL** and enter the page URL.
   **Launch Chromium** stays disabled until you provide a target.
4. Add a text assertion on that locator with the expected heading, such as `Welcome`. Adapt the value
   to your site. Choose **Save** and reopen the scenario to check the order and inputs.

## Publish a saved scenario draft

In **Authoring**, open a suite and choose **New scenario**. Add the test steps and choose **Save draft**.
Open the saved draft, then choose **Review saved draft for publication**. Review the saved version, destination
suite and step inputs. Unsaved changes in the editor are not included.

Choose **Publish to suite** to create one test case using the same checks as a manual save. If the draft or
destination changed, choose **Refresh review** and inspect the new version before publishing. A published
draft is read-only. Choose **Open published scenario** to view or edit the test case. Publishing does not run
the test or approve a Journey.

## Reusing a Case Template

To group consecutive steps in the graph, zoom out until both cards are fully visible. Hold Shift and
drag a selection around them, then choose **Create flow block**, name it and select **Group selected nodes**.
When you start a case from that template, the step order and flow blocks carry over. Edit the inputs
in each new case and save it separately.

## Editing and saving

String inputs in the step editor accept multiple lines. Press Enter for a line break, then choose **Save step**
to keep your text. Reopening the step preserves line breaks, quotes and leading zeros.
The generated step description shows each line break as `↵`. The test uses the original text.
Optional fields containing only whitespace are treated as blank.

Press Escape in a step field to cancel unsaved edits and return to the control that opened the editor.
If a picker is open, press Escape once to close the picker and again to cancel the edit.

Choose **Enter immersive flow editing** to use the full window. Choose **Exit immersive flow editing**
or press Escape to return to the form. If a step dialog is open, close it first.

When you save a tag, Appraise trims spaces around its name and expression before checking for duplicates.
If the connection drops during a save, the form keeps your entries. Check the tag list before retrying.

## Review a proposed step

If a test needs behavior outside the current library, the coordinator can propose a new reusable step.
Open its review link or select **Resume** under **Your drafts** in the project's **Step Definitions**.
Check the sentence and inputs. For custom code, read the handler and examples, then choose
**Compile and run conformance**. Review the exact publication preview before choosing
**Publish immutable version**. The new version is available for new tests. Existing tests keep their saved versions.

## Checkpoint

A saved test case should belong to the intended suite and have an assertion that can fail.
After publishing a custom step such as `custom.visitor.greet`, add it to a scenario, save the case
and [run its suite](running-tests.md). The run uses the reviewed handler version saved with the step.

A draft alone is insufficient. Reuse [published Step Definitions](../reusable-playwright-step-definitions.md)
instead of editing generated automation files.

## Next step

[Run the suite](running-tests.md).
