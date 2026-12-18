# Quality Journey and approvals

## Before you begin

Treat this workflow as a preview. [Connect a provider](chat.md) first. Leaving the composer can discard
unsubmitted edits. Choose an active environment on an owned, disposable site where page reads are safe.

## Review the work

1. Open a new Journey or review a proposed brief in Chat. Try “As a signed-out visitor I can open the
   catalog and see the Products heading. Do not change data.” Check the project, environment, provider,
   model and brief. **Start journey** confirms that brief and enables browser exploration.
2. In **Requirements**, inspect **Browser exploration**, answer open questions and approve the revised
   criteria only if they describe success. Sign-in for exploration does not sign tests in.
   Ask questions in **Message the assistant**. Discussion leaves approval pending. Expand **Review criteria**
   below the reply and use **Request change** for edits or **Approve criteria** to accept that revision.
3. In **Scenario design**, compare each proposed action and assertion with the criteria. Resolve unclear
   questions and check exclusions. Approve only the scenarios you intend. **Allow once** covers the exact
   request during that check. Run permission remains separate.
   For a changing catalog, specify how to pick a record and what should match it. For example, search for
   the first visible product name and verify the same product appears. Supported searches and text filters
   with this rule read the current page on each run. Missing records block the check. Older preparations
   with literal examples keep those values.
4. After preparation, open **Review run permission**. Verify the environment, effects and prepared tests.
   If a binding changed, request a fresh review. Consent only to the reviewed selection.
5. In **Results**, expand each test and compare its [recorded evidence](viewing-reports.md) with the
   requirement. Review uncovered behavior and the assessment before deciding whether to close.

## If progress stops

Reopen the same Journey and read its blocker. If the local runtime changed before discovery started,
use **Refresh and continue** when offered to recheck the public search plan under the existing permissions.
If a discussion message has no reply, **Use last message** restores it for editing. Check the saved
conversation before resending.

Reconnect the original account if required. Keep uncertain
effects paused. A chat reply or independent run cannot advance the Journey. Follow the operator guide for
[design limits](../quality-journey-operator-guide.md#verified-design) and
[safe recovery](../quality-journey-operator-guide.md#pause-cancellation-and-manual-recovery).
