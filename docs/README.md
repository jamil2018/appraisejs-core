# AppraiseJS documentation

## Use AppraiseJS

Start with the [product guides](product/README.md) for this revision.

- **First run** — [Install locally](product/installation.md) and [run a smoke test](product/quick-start.md).
- **Manual testing** — [Create a scenario](product/creating-tests.md), [run a suite](product/running-tests.md)
  and [read the saved evidence](product/viewing-reports.md).
- **Assisted testing** — [Set up Chat and providers](product/chat.md) and [review Journey approvals](product/journey.md).
  Live provider qualification is pending.

## Contribute or work with an agent

Use the [contributor guide](../CONTRIBUTING.md) and [repository instructions](../AGENTS.md).
Review [docs impact](../AGENTS.md#product-docs-impact) before submitting a change.

- [Harness map](agent-harness.md) · [Task recipes](agent-task-recipes.md) · [Validation matrix](agent-validation-matrix.md)
- [Development harness](development-harness.md) · [Generated files](agent-generated-artifacts.md) · [Scaffold sync](scaffold-template-sync.md)
- [Release checks](release-readiness.md) · [Docs site handoff](product-site-handoff.md)

## Operate and troubleshoot

| Question                                | Reference                                                                                                                                         |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| Where is a control or integration?      | [Navigation and help](desktop-navigation-and-help.md) · [Repository collaboration](repository-collaboration.md)                                   |
| What can Chat read?                     | [Project tools](chat-project-tools.md) · [Project isolation](project-ownership-boundary.md)                                                       |
| Is a Journey blocked or being upgraded? | [Operator guide](quality-journey-operator-guide.md) · [Recovery](quality-journey-recovery.md) · [Compatibility](quality-journey-compatibility.md) |
| How was a result produced?              | [Test run runtime](test-run-runtime.md) · [Repository export](repository-export-runtime.md)                                                       |
| How do external agents connect?         | [MCP setup](agent-mcp-setup.md) · [CLI recovery](cli-skills-and-recovery.md) · [Lifecycle flow](agent-lifecycle-flow.md)                          |

## Understand a design decision

- [Step Definition identity](decisions/0002-unified-step-definition-authority.md) explains the
  [operation contract](operation-catalog-contract.md) shared by manual and agent authoring.
- [Appraise-owned sessions](decisions/0003-appraise-owned-lifecycle-sessions.md) and
  [Journey contracts](quality-journey-contracts.md) explain who can advance work.
  [Hosting decisions](decisions/0005-codex-app-server-journeys.md) and
  [qualification boundaries](decisions/0006-trusted-local-codex-journey-agent.md) record narrower milestones.
- [Chat and Journey design review](design/chat-first/README.md) includes a simulated checkout and open checks.

For work in progress, consult the [provider runtime checklist](../tasks/agent-runtime/todo.md)
and [Journey knowledge proposal](../tasks/journey-design-and-product-knowledge.md).
Treat proposed extensions and unqualified providers as future work. Use the operator guide for current behavior.
