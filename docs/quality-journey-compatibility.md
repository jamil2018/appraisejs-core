# Quality Journey storage and client compatibility

The [Quality Journey operator guide](quality-journey-operator-guide.md) puts these storage and client boundaries in
the context of setup, lifecycle review, and recovery.

The supported stock-Codex path retains Journey IDs, immutable revisions, assignments, approvals, consents,
interruptions and sealed evidence. Compatibility checks never reset storage or transfer ownership. Historical
provider prototypes remain opt-in research paths; the generated default MCP contract excludes provider-native runs.

## M03 ownership preservation

The [host-neutral session migration](quality-journey-host-sessions.md) preserves legacy effective owners and immutable attempt lineage. It does not blanket-convert attempt admission modes into managed hosting. Missing/conflicting ownership and unknown dispatch remain recovery-required; active work is never transferred automatically. Provider availability never changes the persisted Journey hosting mode. Historical receipt reads remain available without granting present mutation authority.

## Storage upgrades and refusal

Existing databases must already include `20260906090000_quality_journey_authority`. Earlier history,
including published 0.4.0, requires a separate conversion. The guarded commands refuse before deploying
any SQL because legacy step tables would be dropped and some runs and resources have no project owner.
See [upgrade and recovery](product/installation.md#upgrading-an-existing-installation).

Use `npm run migrate-db` to initialize storage. The installer removes the temporary ownership placeholder
only for a new database. Upgrades keep existing projects, including legacy ownership records. The original
ownership migration and its checksum remain unchanged so existing installations can apply the December migrations.

`npm run migrate-db` inspects the configured SQLite database and committed migration history before Prisma deploy.
`npm run dev` performs that guarded upgrade before runtime readiness writes. `npm run start`, `npm run dev:web`
and `npm run init` require current storage before serving or readiness writes. A missing database is created only by
an explicit upgrade. Known pending migrations require backup and the matching application upgrade command.

Unknown migration names, changed checksums, unfinished migrations, duplicate completed entries, non-contiguous
history and populated databases without migration history refuse startup/upgrade. Refusal does not repair, reset,
roll back or adopt storage. Use the matching newer application and retain a backup; do not delete migration history
to bypass refusal. These guards cover the supported scripts in this version. Arbitrary older binaries, bare Prisma,
direct Next invocation and direct database writes are outside this guarantee. A matching migration ledger is not a
full physical-schema drift audit; Prisma failures still require diagnosis rather than reset.

Before reading storage, the installation must match `prisma/migration-inventory.json`: every canonical migration
name and SQL checksum is required. Missing SQL, a deleted directory, extra migrations, changed SQL or missing inventory
refuse startup and upgrade. Restore matching application files; never regenerate the inventory to hide damage.
This integrity reference is not a signed supply-chain attestation and cannot protect against coordinated replacement
of application code, SQL and inventory. Migration authors explicitly run `npm run migration:inventory:update` after
reviewed SQL changes, then `npm run migration:inventory:check`, migration rehearsal and template preparation.
Verification and preparation do not author the inventory.

The C3.1 migrations add nullable stop/output observations and an initially empty owned-browser ledger. Upgrade
cannot infer host cleanup from an empty new ledger. Persisted uncertain managed launch, lease expiry and assignment
ownership still require the existing Journey recovery/reconciliation paths. Existing active external assignments
retain their principal, generation, lease and input revisions; upgrade does not renew or take them over. Expired
assignments require authoritative reread and separately authorized replacement, retaining predecessor lineage.

### Published 0.4.0 workspaces

The published Starter stores a link from a report to its run, environment and cases. A case can
change after execution. The old records lack the target project identity and the immutable Step
Definition ID, version and definition hash required by the
[1.0 invocation contract](../packages/cucumber-runtime/src/step-definitions/invocation-contracts.ts).
A URL identifies where a test ran. It cannot establish which project owned the case or which
implementation was running at the time.

The migration sequence cannot recover those facts. The
[ownership staging migration](../prisma/migrations/20260713200000_stage_complete_project_ownership/migration.sql)
creates a common placeholder. The
[step cutover](../prisma/migrations/20260725194500_cut_over_authored_steps_to_step_invocations/migration.sql)
drops the old authored steps and parameters. The
[Journey migration](../prisma/migrations/20260906090000_quality_journey_authority/migration.sql)
requires project ownership on resources, runs and reports. The [host session migration](quality-journey-host-sessions.md)
applies to existing Journeys and cannot supply missing project history for these rows.

**Compatibility check.** A synthetic Starter created by the published `create-appraisejs@0.4.0`
(archive SHA-256 `60b210efd3804cb212fff7a6ac0f2b66bb1d9b61395e8ccec2aa701ec7a19974`)
had 21 completed migrations whose SQL checksums matched both versions. Its application services
ran a two-step Chromium test against loopback.
After editing the case, the report still recorded the passing assertion for `/` and the current
case expected `/next`. The report retained step text and source locations. Neither the report nor
the generated feature metadata tied the run to a versioned definition or a target project.

On an offline copy, both `npm run start` and `npm run migrate-db` from the packed 1.0 Starter at
`4f00a527986f8aac561459ca511f35218df305c8` refused before applying migrations. The original, the
refused copy and a separate backup restore had identical database and report bytes. The 0.4.0 report
service read the restored result with its original run, environment, case and suite links. Follow the
[side-by-side installation procedure](product/installation.md#upgrading-an-existing-installation).

## Disconnect, uninstall and reconnect

Use `appraisejs agent disconnect --cwd <hub> --json` to revoke access to that hub, or
`appraisejs agent plugin uninstall --cwd <hub> --json` to revoke first and then remove the skills-only plugin.
A tokenless disabled coordinator file prevents existing cached credentials and new clients from admitting hub
operations. Removal failure does not undo revocation. Journey storage and all assignment/evidence rows remain intact.
The separate Codex MCP registration may remain configured but its old credential is inert. Raw
`codex plugin remove` removes guidance only; it cannot revoke Appraise access.

Explicit `appraisejs agent reconnect --cwd <hub> --json` rotates the credential. Reconfigure HTTP authorization
through `agent setup --json`, reconnect the MCP transport/start a fresh task, then call `project_diagnostic` with
observed capabilities. Neither reconnect nor plugin reinstall changes assignment ownership or lifecycle approval.
Existing stdio clients must reconnect after rotation; they cannot silently acquire the new credential.

Revocation stops new mediated admissions after the file is read. Already admitted requests and owned execution
require local Journey pause and C3.1 reconciliation; revocation does not cancel them or attest external Codex stop.
Unknown owned processes remain blocked; never signal a persisted PID. Same-user filesystem credential replacement
is outside this boundary. The three earlier C3.1 lost-ownership fixtures remain unresolved; complete host cleanup is
not claimed.

The packaged guidance revision is `1.0.0+codex.c13-20261119`. Earlier 0.4.0 guidance requires explicit upgrade.
Plugin version checks detect old guidance without changing assignment or MCP authority.

## Client and host matrix

| Configuration                                                              | Behavior / assurance                                                                                                                                                                                                                                                                                                                                                          |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Historical macOS 27.0.1 arm64; CLI 0.159.0-alpha.12.1                      | Earlier observed configuration; retain its original evidence scope. CLI inventory is not desktop task/schema or liveness attestation.                                                                                                                                                                                                                                         |
| Historical Oct 5 desktop 26.930.31730 / build 12947; bundled CLI 0.160.0   | Fresh local launch selected the repository instead of the target; manual selection connected. Remote neutral launch connected. Overall installed-host qualification remains open.                                                                                                                                                                                             |
| Oct 12 desktop 26.1007.30912 / build 20156; bundled CLI 0.162.0-alpha.17.2 | [Bounded installed-host observations](../tasks/internal/qualification/desktop/stock-codex/evidence/C3.3.2-installed-host-20261012.md): native local/remote connection, human takeover, fencing, concurrent redemption and expiry refusal. Nested installation; repaired-panel live check and isolated adverse paths remain open. |
| Other, unknown or malformed Codex versions                                 | Unqualified; capability diagnostics and explicit reconnect/upgrade guidance required. No inferred compatible version range.                                                                                                                                                                                                                                                   |
| Current enabled plugin and expected marketplace                            | Eligible for fresh-task diagnostics; no automatic Journey connection or role admission.                                                                                                                                                                                                                                                                                       |
| Older recognized plugin                                                    | Explicit install upgrades guidance; current task must reconnect.                                                                                                                                                                                                                                                                                                              |
| Newer or unorderable plugin                                                | Install refuses replacement/downgrade; preserve installed plugin and use the matching package.                                                                                                                                                                                                                                                                                |
| Current observed MCP surface and contract hash                             | Preflight can report current; full server-side canonical argument and authority validation still applies.                                                                                                                                                                                                                                                                     |
| Stale observed MCP schema/hash                                             | Preflight reports stale and reconnect required; invalid/stale operations cannot bypass canonical validation.                                                                                                                                                                                                                                                                  |
| MCP schema not reported by task                                            | Unverified, never a claim that the model captured the exact schema.                                                                                                                                                                                                                                                                                                           |
| Plugin removed, MCP still configured                                       | Guidance absent; raw removal alone is not revocation. Appraise uninstall/disconnect supplies the credential boundary.                                                                                                                                                                                                                                                         |
| Reinstall/reconnect                                                        | Fresh credential and authoritative read required; no automatic takeover, approval reuse or launch replay.                                                                                                                                                                                                                                                                     |

The scoped qualification and deterministic/live distinctions are recorded in
[the C3.2 evidence](../tasks/internal/qualification/desktop/stock-codex/evidence/C3.2.md).
This compatibility matrix is not a clean-installation/release verdict. C3.3 and GC3 remain separate.

## M12 installed-artifact evidence

[M12 verification](../tasks/codex-app-server-journeys/M12-VERIFICATION.md) records disposable packed CLI and scaffold
observations separately from source-import tests. Installation checks, migration history and clean seeds never attest
provider readiness, effective host isolation or distribution/auth eligibility. The stock desktop compatibility pin
and the amended native exact-build experiment are separate contracts; neither grants fallback to the other.
Production provider launch remains refused. Missing capability or incompatible storage/configuration requires an
actionable refusal before work, without another executable, provider, model, transport or host selection.

Internal hosting rollback is a [human-approved quiescent session transfer](quality-journey-host-sessions.md), not a
storage downgrade. Existing guarded startup/upgrade refuses unknown newer migration history before readiness writes;
this does not claim protection against arbitrary historical binaries or direct database mutation. Preserve backups,
authored data, Journey history, approvals, consent, evidence, ownership lineage and consumed budgets.

For an explicit upgrade of genuinely new storage, the guarded script exclusively creates an empty SQLite file with
mode 0600 after installation/storage inspection, then rechecks compatibility before Prisma deploy. This handles
schema-engine refusal of a missing file. Existing files are never truncated or replaced, and Prisma applies the actual
SQL and writes the migration ledger. Read-only inspection and ordinary startup still refuse missing storage.

M12 establishes a genuine storage compatibility floor with the additive Journey `hostingContractVersion` migration.
Historical rows retain contract version 1; explicit hosting transfer records version 2. Canonical session and recovery
services reject absent or unknown contract versions before fresh effects. The migration inventory also causes the
exact M11 guarded application to refuse the genuinely upgraded database before startup or migration writes: M11's
external session rules are insufficient for M12's new ownership states. A synthetic future-version fixture alone
cannot qualify that downgrade boundary. The field itself never grants session, work or cleanup authority.

## M13 exact-candidate review

The [bounded M13 review](../tasks/codex-app-server-journeys/M13-VERIFICATION.md) binds repository checks, fresh local
packed artifacts and regenerated clean seeds to candidate `5727e209`. It concludes BLOCKED / NOT QUALIFIED for
managed release, public opt-in or default rollout. Local install/service/browser success does not qualify actual
provider/authentication, native required-MCP readiness, distribution eligibility or model spend/latency. Historical
UNKNOWNs remain preserved; the trusted-agent profile retains `hostIsolation=NOT_ATTESTED`.
