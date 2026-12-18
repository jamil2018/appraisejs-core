# Chat and Journey design review

For the running app, see [Chat](../../../../docs/product/chat.md), [Journey approvals](../../../../docs/product/journey.md)
and [desktop navigation](../../../../docs/desktop-navigation-and-help.md). The material here supports design review.

## Journey conversation redesign

Read the [approved design direction](journey-design-direction.md) for interaction choices, accessibility
targets and comparison criteria. Use the [checkout walkthrough](journey-walkthrough.html) with its embedded
scripts and styles and the adjacent licensed icons. In **Demo options**, choose a public or sign-in fixture. Compare a typed
answer with a clicked decision, inspect the run permission and reopen a result. The fixture simulates
execution, model choices and Fast mode. It provides no live provider or browser qualification.

The chat renders the local review card from a validated [AG-UI tool-call event](https://docs.ag-ui.com/concepts/events).
Appraise checks the tool name, conversation, project, Journey, revision and review hash before rendering.
Partial, malformed and mismatched events cannot display an approval action. The existing chat composer
submits approvals and the server verifies the review identity again.

## Review evidence

- The [action inventory](action-inventory.md) maps chat requests to manual actions and evidence gaps.
- [Provider proof](provider-proof.md) records platform prerequisites and scoped experiments. Use the
  [operator guide](../../../../docs/quality-journey-operator-guide.md) for current setup and recovery.
- The [redesign register](planning/TASK_REGISTER.md)
  tracks open acceptance work. Its linked status file records earlier build results.
