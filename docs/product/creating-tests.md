# Creating tests

## Organizing modules

When editing a module, choose a parent outside its own branch. To review a bulk deletion, select the
modules and open **Delete selected item(s)**. The preview counts each affected module, suite, locator
group and locator once, including descendants of overlapping selections. Linked cases are kept.
Appraise checks the current records again when you confirm. Protected history or ownership can block deletion.

## Case templates

Give the template a title of at least three characters after trimming spaces at both ends.
Add at least one step. Choose active locators from the same project for all template steps.
If the editor highlights a missing field, correct it and save again.

## Before you begin

Select the project and check the [target environment](quick-start.md). For the first run, use an empty
suite so no unrelated tests run.

If Appraise reports an invalid entry, check the form fields before saving again. If the selected project
has changed, reopen the record from the intended project and check the current values before retrying.

For a first manual save, choose one suite in a local project. Existing local projects can qualify during
upgrade when Appraise can verify the original resource records and their complete relationships. This also
allows editing modules, suites and membership, locator groups and locators in the forms. To move a case, edit its suite selection and save. Reload the editor
if someone changed the record or its membership since you opened it.

This limited path is unavailable for imported or collaborative data, projects with Journey history or
unfinished runs, and projects with missing or inconsistent records. Retained Journey or collaboration evidence elsewhere in the same database can also block the save.

When you delete a module, suite, case, locator group or locator in an eligible local project,
Appraise verifies the affected records before and after removal. A saved draft can protect its suite,
and a referenced locator can block deletion of its parent group or module. If deletion is refused,
check the linked drafts, steps and run history before trying again. For templates, check both the
saved locator defaults and the locators selected in each step. Replace those references and save
the template before removing the locator.
Keep your draft if Appraise refuses a change. Re-registering a project cannot restore eligibility.
Projects with verified coverage continue to use their normal checks.

## Step-by-step procedure

1. Open **Modules** and create `Public pages`. In **Test Suites**, create `Home smoke` under that module.
2. Open **Test scenarios → New test case → Manual test case**. Start without a Case Template.
   Enter `Home shows Welcome` as the title and describe the expected heading. Select **Home smoke**
   in **Test Suites**. Use **Filter Tags** if you want to run this scenario by tag later.
   Tag names and expressions are trimmed when saved and must be unique within the project.
   In an eligible local project, you can rename a filter tag linked to saved cases, suites and completed independent runs while keeping its `@expression`. Reopen the tag before saving if its details changed. Historical run links stay attached to the same tag; deleting a tag linked to a run is blocked.
3. Continue to the flow editor. Choose a published navigation step to open the site's home page.
   Use the environment base URL for a portable test. Add a locator for the heading, for example
   `h1` if there is exactly one. Confirm the locator matches the intended element on the target.
4. Add a text assertion on that locator with the expected heading, such as `Welcome`. Adapt the value
   to your site. Choose **Save** and reopen the scenario to check the order and inputs.

## Checkpoint

A saved test case should belong to the intended suite and have an assertion that can fail.
A reopened scenario graph shows known locator names in its step text. Open Step details to inspect the selected locator.
A draft alone is insufficient. Reuse [published Step Definitions](../reusable-playwright-step-definitions.md)
instead of editing generated automation files.

If Save reports that coverage for the selected suite is unverified, your entries remain in the form. Keep the form open and check the project and suite. Repeated saves cannot establish missing coverage. For a first-run walkthrough, use a separate clean installation. Preserve existing project history.

## Next step

[Run the suite](running-tests.md).
