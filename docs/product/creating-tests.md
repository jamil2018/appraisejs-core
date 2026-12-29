# Creating tests

## Before you begin

Select the project and check the [target environment](quick-start.md). For the first run, use an empty
suite so no unrelated tests run.

In **Authoring**, **New scenario** saves a draft. Add steps and publish it to a suite before running it.
Use **New guided draft** for guided authoring. The manual editor below lets you build the scenario directly.

## Step-by-step procedure

1. Open **Modules** and create `Public pages`. In **Test Suites**, create `Home smoke` under that module.
2. Open **Test scenarios → New scenario → Create manually**. Start without a Case Template.
   Enter `Home shows Welcome` as the title and describe the expected heading. Select **Home smoke**
   in **Test Suites**. Use **Filter Tags** if you want to run this scenario by tag later.
3. Continue to the flow editor. Choose a published navigation step to open the site's home page.
   Use the environment base URL for a portable test. Add a locator for the heading, for example
   `h1` if there is exactly one. Confirm the locator matches the intended element on the target.
4. Add a text assertion on that locator with the expected heading, such as `Welcome`. Adapt the value
   to your site. Choose **Save** and reopen the scenario to check the order and inputs.

## Checkpoint

A saved test case should belong to the intended suite and have an assertion that can fail.
A draft alone is insufficient. Reuse [published Step Definitions](../reusable-playwright-step-definitions.md)
instead of editing generated automation files.

## Next step

[Run the suite](running-tests.md).
