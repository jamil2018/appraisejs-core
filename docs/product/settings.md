# Set defaults for new work

Open **Settings**. Expand a group under **Personal defaults**, make your choices and select **Save personal defaults**.
These preferences belong to this local installation. For example, you can use Firefox and tag selection across projects.

To change that setup for just one project, check the project name on the second form, choose WebKit under
**Execution** and select **Save project defaults**. Leave the selection method empty to keep tags. The next independent run in
that project opens with WebKit and tags. Change either on the run form when you need a one-off exception.
To restore inheritance, clear the project field or select **Inherit personal default** and save again.

## AI and agents

- Choose [Chat](chat.md) and [Journey](journey.md) providers separately. Enter the model ID offered by your provider.
  Chat needs a specific model. A blank Journey model uses the provider default. Set reasoning effort where supported.
  Selecting a project provider replaces that entire personal provider setup, including its model, effort and routing.
- A secondary Chat model uses the same provider. Automatic routing and delegation are off initially.
  Enable either explicitly. Delegation supports one or two workers. Additional requests may consume provider quota.
  A local lookup stays local. Asking the agent a question with it can share a limited summary.
- **Ask at each step** is the initial autonomy level. **Ask before changes** can run tests automatically after you
  start a Journey. **Full autonomy** must be chosen for an individual Journey.
- Check the composer before starting. You can change a model or effort there. When switching between Chat and Journey,
  an explicit choice can travel with your draft. An unavailable selection may need to be replaced before continuing.
  Saving settings neither connects a provider nor starts a task.
- When Chat creates a new Journey brief, it uses the Journey provider, model and effort if configured.
  Choosing a model or effort yourself in Chat takes priority. The brief keeps the autonomy choice from Chat.
  Check the suggested exploration environment and change it before starting if needed. Changing Settings later
  leaves the saved brief intact. Saving a brief does not grant access to a browser or credentials.

## Execution and environments

- Set the browser, test suites or tags and an editable name for [independent runs](running-tests.md).
  Module-scoped runs use suites. The runner uses one test worker. A historical requested worker count may differ.
  The name can contain `{project}`, `{date}` and `{time}` in any order. For example,
  `{project} smoke {date} {time}` becomes `Store smoke 2027-01-02 14-30-00` using UTC.
- Choose a default environment in the project form. You can choose separate environments for Journey exploration,
  Journey execution, Action trials and the locator picker. Only active environments in this project are offered.
  Exploration needs a supported browser URL. Check the selected site before each operation.
- A preference cannot expand reviewed scope. A verified design still requires its exact environment and Chromium.
  Review the actual run permission. An environment preference grants no lasting access to credentials.
  Changing settings leaves earlier runs, evidence, approvals and saved work intact.

## Workspace and authoring

Choose the opening page, graph or list editor, working tree or staged review, file or scenario grouping and
[report opening](viewing-reports.md). Scenario grouping requires a verifiable scenario export. Explicit review links
keep their own revision and scope. **Report overview** puts charts first. **Detailed evidence** opens the run
configuration and puts check outcomes ahead of charts. Switch views on a report without changing your preference.

With native review enabled, **New project engine** offers Playwright and Selenium WebDriver. You can override
the choice when registering a project. For an existing project without an engine, select **Choose native engine**
and confirm the selection. A configured project keeps its engine. Native runs use Chromium and one worker.
When native review is off, registration supports Playwright only.
Use the Workspace links for provider connections, Git and base branch setup, CI destinations and environments.
