# Set defaults for new work

**Settings** opens **Personal defaults**. Choose **AI providers**, **Appearance**, **Project defaults**, **Workspace links** or
**Help** directly in the sidebar. On a small screen, reopen the navigation menu to choose a section.

In **Personal defaults**, expand a group, make your choices and select **Save personal defaults**.
These preferences apply across this installation. For example, you can choose tags for new runs.

To use suites for a particular project, open **Project defaults**, check the project name, choose test suites under
**Execution** and select **Save project defaults**. The next independent run in that project opens with suites
selected. You can change the selection for that run.
To restore inheritance, clear the project field or select **Inherit personal default** and save again.

## AI and agents

- Choose [Chat](chat.md) and [Journey](journey.md) providers separately. Enter the model ID offered by your provider.
  Chat needs a specific model. A blank Journey model uses the provider default. Set reasoning effort where supported.
  Selecting a project provider replaces that entire personal provider setup, including its model, effort and routing.
- A secondary Chat model uses the same provider. Automatic routing and delegation are off initially.
  Enable either explicitly. Delegation supports one or two workers. Additional requests may consume provider quota.
  A local lookup stays local. Asking the agent a question with it can share a limited summary.
- Native Journeys always **Ask at each step**. You approve scenarios and give separate run permission.
  In earlier compatibility workspaces, **Ask before changes** can start runs automatically and
  **Full autonomy** must be chosen for an individual Journey.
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
- Open **Workspace → Environments** to create or edit environments for the selected project. Switching projects
  shows the other project's environments. Each project keeps its own list.
- In **Settings → Project defaults**, expand **Project environments** and choose a default environment. You can choose separate environments for Journey exploration,
  Journey execution, Action trials and the locator picker. Only active environments in this project are offered.
  Exploration needs a supported browser URL. Check the selected site before each operation.
- A preference cannot expand reviewed scope. A verified design still requires its exact environment and Chromium.
  Review the actual run permission. An environment preference grants no lasting access to credentials.
  Changing settings leaves earlier runs, evidence, approvals and saved work intact.

## Repository

After connecting a repository, open **Settings → Project defaults → Repository** to include a
[GitHub Actions workflow](running-tests.md#run-them-in-github-actions). This is off by default for each new connection.
Saving the setting only changes the next review. Turning it off leaves existing workflow files and triggers intact.

## Workspace and authoring

Choose the opening page, graph or list editor, working tree or staged review, file or scenario grouping and
[report opening](viewing-reports.md). Scenario grouping requires a verifiable scenario export. Explicit review links
keep their own revision and scope. **Report overview** puts charts first. **Detailed evidence** opens the run
configuration and puts check outcomes ahead of charts. Switch views on a report without changing your preference.

With native review enabled, **New project engine** offers Playwright and Selenium WebDriver. You can override
the choice when registering a project. For an existing project without an engine, open **Project defaults**, select **Choose native engine**
and confirm the selection. A configured project keeps its engine. Native runs use Chromium and one worker.
When native review is off, registration supports Playwright only.
Use **Workspace links** to manage projects, provider connections, Git and base branch setup, and CI destinations.
