# Graph Report - packages  (2026-12-15)

## Corpus Check
- cluster-only mode — file stats not available

## Summary
- 2673 nodes · 5384 edges · 139 communities (132 shown, 7 thin omitted)
- Extraction: 99% EXTRACTED · 1% INFERRED · 0% AMBIGUOUS · INFERRED: 55 edges (avg confidence: 0.75)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `4060e4b8`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- CustomWorld
- install.ts
- session-file.ts
- trusted-managed-worker-offline-composition.ts
- quality-journey.ts
- package.json
- browser-handlers.ts
- paths.ts
- contracts.ts
- codex-compatibility.ts
- trusted-worker-offline-composition.ts
- shared.ts
- external-worker-gateway.ts
- contracts.ts
- prepare-template.ts
- trusted-worker-native-route.ts
- native-descriptor-capture.ts
- repository-collaboration.ts
- http-server.ts
- cli.ts
- external-worker-server.test.ts
- mcp-http-security.ts
- Human review and consent gates
- compilerOptions
- contract.ts
- quality-journey-triage.ts
- trusted-worker-bridge.ts
- registry.ts
- compilerOptions
- coordinator-client.ts
- StepDefinition
- quality-journey-execution.ts
- scaffold-gitignore.ts
- template-catalog.ts
- package.json
- prepare-template-utils.ts
- scripts
- response-projector.ts
- project-identity.ts
- package.json
- dispatcher.ts
- compilerOptions
- captcha-detector.ts
- package.json
- template-catalog.ts
- compilerOptions
- test-run-diagnose-cli.ts
- native-descriptor-capture.test.ts
- session-file.ts
- composition-validator.ts
- template-boundary.ts
- devDependencies
- builtins.ts
- template-check-agent-harness.mjs
- prepare-template-script.test.ts
- sync-templates-utils.ts
- Appraise Quality Journey
- dependencies
- createBaseTemplate
- repository
- allowScripts
- managed-journey-synthetic-mcp.mjs
- trusted-managed-worker-offline-composition.ts
- appraise-quality-journey-skill.test.ts
- AppraiseJS
- quality-journey.ts
- CustomWorld
- registry.ts
- mcp-http-security.ts
- browser-handlers.ts
- cli.ts
- contracts.ts
- paths.ts
- contracts.ts
- codex-compatibility.ts
- trusted-worker-offline-composition.ts
- shared.ts
- coordinator-client.ts
- external-worker-gateway.ts
- prepare-template.ts
- navigation.ts
- hooks.ts
- trusted-worker-bridge.ts
- native-descriptor-capture.ts
- dispatcher.ts
- index.ts
- trusted-worker-native-route.ts
- contract.ts
- index.ts
- external-worker-server.test.ts
- repository-collaboration.ts
- cli.ts
- copy-template.ts
- quality-journey-execution.ts
- create-project.ts
- prepare-template-utils.ts
- composition-validator.ts
- response-projector.ts
- scripts
- waitForRouteSettled
- waitForRouteSettled
- prompts.ts
- computeStepReferenceHash
- main
- native-descriptor-capture.test.ts
- test-run-diagnose-cli.ts
- mcp-transport-revocation.test.ts
- createBaseTemplate
- BrowserRuntimeDiagnostics
- BrowserRuntimeDiagnostics
- devDependencies
- scaffold-gitignore.ts
- isRepoOnlyTemplatePath
- hooks.ts
- keywords
- Appraise Quality Journey
- dependencies
- builtins.ts
- seedDatabaseForWorkspace
- keywords
- files
- template-check-agent-harness.mjs
- prepare-template-script.test.ts
- shouldExcludeBundledTemplatePath
- artifact-contract.ts
- repository
- allowScripts
- files
- managed-journey-synthetic-mcp.mjs
- startCli
- appraise-quality-journey-skill.test.ts
- seedDatabaseForWorkspace

## God Nodes (most connected - your core abstractions)
1. `CustomWorld` - 40 edges
2. `CustomWorld` - 40 edges
3. `resolveLocator()` - 25 edges
4. `BuiltinBrowserOperation` - 25 edges
5. `BuiltinBrowserOperation` - 25 edges
6. `resolveLocator()` - 23 edges
7. `McpRegistryContext` - 20 edges
8. `SelectorName` - 20 edges
9. `McpRegistryContext` - 20 edges
10. `SelectorName` - 20 edges

## Surprising Connections (you probably didn't know these)
- `fn()` --calls--> `retry()`  [INFERRED]
  appraisejs/src/mcp/native-descriptor-capture.test.ts → cucumber-runtime/src/locator.util.ts
- `Human review and consent gates` --semantically_similar_to--> `Human Journey decisions`  [INFERRED] [semantically similar]
  appraisejs/codex-marketplace/plugins/appraise-quality-journey/skills/appraise-quality-journey/SKILL.md → create-appraisejs/scaffold-README.md
- `Exact lost-reply reconciliation` --semantically_similar_to--> `Durable outcome reconciliation`  [INFERRED] [semantically similar]
  appraisejs/codex-marketplace/plugins/appraise-quality-journey/skills/appraise-quality-journey/SKILL.md → create-appraisejs/scaffold-README.md
- `Explicit credential rotation` --semantically_similar_to--> `Explicit access revocation and rotation`  [INFERRED] [semantically similar]
  appraisejs/codex-marketplace/plugins/appraise-quality-journey/skills/appraise-quality-journey/SKILL.md → create-appraisejs/scaffold-README.md
- `Config` --calls--> `bootstrap()`  [INFERRED]
  create-appraisejs/src/config.ts → cucumber-runtime/src/executor.ts

## Import Cycles
- 1-file cycle: `packages/appraisejs/src/agent-setup-capabilities.ts -> packages/appraisejs/src/agent-setup-capabilities.ts`
- 1-file cycle: `appraisejs/src/agent-setup-capabilities.ts -> appraisejs/src/agent-setup-capabilities.ts`

## Communities (139 total, 7 thin omitted)

### Community 0 - "CustomWorld"
Cohesion: 0.21
Nodes (9): BuiltinBrowserOperation, BuiltinOperationParameter, HumanVerificationRequiredEvent, resolveLocator(), reviewedSelectorResolvers, validateResolvedSelector(), SelectorName, CustomWorld (+1 more)

### Community 1 - "install.ts"
Cohesion: 0.20
Nodes (14): main(), formatBrowserInstallStep(), getSuccessMessageLines(), printSuccessMessage(), getInstallCommand(), getPlaywrightInstallCommand(), patchPackageJsonScripts(), RUN_PLAYWRIGHT_INSTALL_ARGS (+6 more)

### Community 2 - "session-file.ts"
Cohesion: 0.06
Nodes (45): CliOptions, main(), BrowserLaunchCandidate, LocatorPickerCompanion, parseArgs(), installLocatorPickerOverlay(), LocatorElementPreview, ensureLocatorPickerCompanionBuilt() (+37 more)

### Community 3 - "trusted-managed-worker-offline-composition.ts"
Cohesion: 0.05
Nodes (49): createManagedWorkerLoopbackServer(), Gateway, ManagedWorkerLoopbackOptions, ManagedWorkerLoopbackRequestContext, availablePort(), fixture(), initializeOriginal(), postOriginal() (+41 more)

### Community 4 - "quality-journey.ts"
Cohesion: 0.04
Nodes (41): analysisCharter, analysisCommand, artifactReference, automationLocator, automationMaterializationInput, automationParameter, automationStep, automationTestData (+33 more)

### Community 5 - "package.json"
Cohesion: 0.12
Nodes (15): author, bin, appraisejs, bugs, url, description, engines, node (+7 more)

### Community 6 - "browser-handlers.ts"
Cohesion: 0.09
Nodes (23): builtinBrowserOperations, BrowserOperationContext, BrowserOperationHandler, browserOperationHandlerDescriptors, BrowserOperationRef, builtinHandlers, canonicalInputAliases, enforceLocatorCardinality() (+15 more)

### Community 7 - "paths.ts"
Cohesion: 0.09
Nodes (24): LocatorCache, LocatorMapCache, toGlobPath(), buildJsonReportFormat(), extractReportPathFromFormat(), getAutomationConfigDir(), getAutomationFeaturesDir(), getAutomationLocatorMapPath() (+16 more)

### Community 8 - "contracts.ts"
Cohesion: 0.10
Nodes (27): boundedOperationValueSchema, operationValueSchema, computeStepDefinitionHashes(), computeStepExecutableReadiness(), STEP_DEFINITION_SCHEMA_VERSION, stepDefinitionContentHash(), StepDefinitionDraft, stepDefinitionDraftAuthoringSchema (+19 more)

### Community 9 - "codex-compatibility.ts"
Cohesion: 0.12
Nodes (26): command, actionResult(), appraisePluginMarketplaceRoot(), CODEX_MARKETPLACE_LIST_ARGS, CODEX_MCP_GET_ARGS, CODEX_PLUGIN_LIST_ARGS, CODEX_VERSION_ARGS, commandFailure() (+18 more)

### Community 10 - "trusted-worker-offline-composition.ts"
Cohesion: 0.11
Nodes (24): ExternalWorkerAcceptance, TrustedRouteInput, acceptanceSchema, boundedCopy(), BridgeOptions, buildOfflineComposition(), captureOptions(), captureRoute() (+16 more)

### Community 11 - "shared.ts"
Cohesion: 0.12
Nodes (22): registerResourcesOperations(), AgentPreflightObservation, buildAgentPreflight(), canonicalContractJson(), canonicalExpectedTargetWorkspacePath(), compactAgentPreflight(), compactMcpCapabilityMetadata, compactProjectDiagnostic() (+14 more)

### Community 12 - "external-worker-gateway.ts"
Cohesion: 0.10
Nodes (22): acceptanceSchema, assertSafeProjection(), bindingSchema, CapturedTool, createExternalWorkerGateway(), digest, ExternalWorkerBinding, ExternalWorkerCallError (+14 more)

### Community 13 - "contracts.ts"
Cohesion: 0.10
Nodes (23): agentOperationProjectionSchema, humanOperationProjectionSchema, identifierSchema, OPERATION_CONTRACT_VERSION, operationAliasSchema, operationContentHash(), OperationDefinition, operationDefinitionSchema (+15 more)

### Community 14 - "prepare-template.ts"
Cohesion: 0.10
Nodes (29): baseTemplateDir, cleanupTempWorkspace(), composedVerifyDir, computeTemplateInputHash(), copyFallbackSeedDatabase(), __dirname, flavorsDir, getPackageFlavorDir() (+21 more)

### Community 15 - "trusted-worker-native-route.ts"
Cohesion: 0.14
Nodes (23): blocked(), ConstructedTrustedCall, ConstructedTrustedRejectionProbe, constructTrustedWorkerNativeCall(), constructTrustedWorkerRejectionProbe(), correlateTrustedWorkerNativeCalls(), hash(), isObject() (+15 more)

### Community 16 - "native-descriptor-capture.ts"
Cohesion: 0.16
Nodes (22): fixtureHash(), canonical(), CapturedCallable, CaptureError, DescriptorCapture, DescriptorCaptureFailure, DescriptorCaptureResult, DescriptorContainer (+14 more)

### Community 17 - "repository-collaboration.ts"
Cohesion: 0.09
Nodes (22): authorityReceipt, connectInput, decisionInput, executeInput, getInput, handoffRedeemInput, id, policyUpdateInput (+14 more)

### Community 18 - "http-server.ts"
Cohesion: 0.14
Nodes (15): AppraiseHttpMcpOptions, workspaces, workspaces, discoveryBase, workspaces, mcpContractForServer(), registerAppraiseOperations(), createAppraiseMcpServer() (+7 more)

### Community 19 - "cli.ts"
Cohesion: 0.10
Nodes (22): program, runAppraiseHttpMcp(), Action, expectedAgentCapabilities, addCollaborationJsonCommand(), addOnlineOptions(), agent, collaboration (+14 more)

### Community 20 - "external-worker-server.test.ts"
Cohesion: 0.13
Nodes (18): ExternalWorkerRole, externalWorkerTools, ExternalNativeRoute, hash(), prepareExternalWorkerNativeMapping(), Profile, stable(), context (+10 more)

### Community 21 - "mcp-http-security.ts"
Cohesion: 0.19
Nodes (15): localCoordinatorBaseUrl(), callLocalMcpTool(), assertLoopbackMcpEndpoint(), bearerToken(), hostHeaderIsAllowed(), HttpMcpRequestError, isLoopbackHostname(), LOOPBACK_HOSTS (+7 more)

### Community 22 - "Human review and consent gates"
Cohesion: 0.11
Nodes (21): Admitted role assignment, Canonical automation preparation, Project capability diagnostic, Scoped discovery browser receipts, Authoritative Journey reread, One-time handoff redemption, Human review and consent gates, Appraise lifecycle authority (+13 more)

### Community 23 - "compilerOptions"
Cohesion: 0.07
Nodes (26): compilerOptions, baseUrl, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, lib, module (+18 more)

### Community 24 - "contract.ts"
Cohesion: 0.12
Nodes (19): genericQualityJourneyCommandSchema, scenarioPortfolioSchema, canonicalMcpResourceAnnotations, canonicalMcpResourceNames, canonicalMcpResourceUris, canonicalMcpToolAnnotations, canonicalMcpToolNames, durableLifecycleMutation (+11 more)

### Community 25 - "quality-journey-triage.ts"
Cohesion: 0.13
Nodes (18): registerQualityJourneyOperations(), boundedText, coordinatorSession, externalTriageSubmitInput, finding, hash, id, ids (+10 more)

### Community 26 - "trusted-worker-bridge.ts"
Cohesion: 0.13
Nodes (17): canonicalJson(), createExternalWorkerMcpServer(), deepFreeze(), ExternalWorkerAdvertisedProfile, hash(), actions, canonicalJson(), copyBounded() (+9 more)

### Community 27 - "registry.ts"
Cohesion: 0.14
Nodes (20): registerDiagnosticOperations(), nullableOptionalPositiveInteger(), nullableOptionalString(), operationSearchInputSchema, registerProjectOperations(), identifier, registerQualityJourneyLibraryOperations(), scope (+12 more)

### Community 28 - "compilerOptions"
Cohesion: 0.09
Nodes (22): compilerOptions, declaration, declarationMap, esModuleInterop, forceConsistentCasingInFileNames, lib, module, moduleResolution (+14 more)

### Community 29 - "coordinator-client.ts"
Cohesion: 0.10
Nodes (20): createCoordinatorApiClient(), resourceError(), onlineClient(), coordinatorEndpointMismatch(), CoordinatorErrorEnvelope, coordinatorErrorEnvelopeSchema, coordinatorRequestError, createCoordinatorClient() (+12 more)

### Community 30 - "StepDefinition"
Cohesion: 0.18
Nodes (8): contractFields(), contractRuntime(), generateStepDefinitionContract(), StepContractValue, StepDefinition, StepInvocation, invocation(), reference()

### Community 31 - "quality-journey-execution.ts"
Cohesion: 0.14
Nodes (15): coordinatorSession, environment, executionCancelInput, executionReconcileInput, executionStartInput, hash, id, ids (+7 more)

### Community 32 - "scaffold-gitignore.ts"
Cohesion: 0.27
Nodes (8): preparePackagedGitignore(), resetAutomationEnvironments(), resetAutomationLocatorMap(), getEmptyEnvironmentsFileContent(), getEmptyLocatorMapFileContent(), SEEDED_TEMPLATE_PATHS, setSeededTemplateFilesTracked(), trimTrailingBlankLines()

### Community 33 - "template-catalog.ts"
Cohesion: 0.05
Nodes (63): CliOptions, getTemplateFlagValue(), parseCliArgs(), formatBrowserInstallStep(), getSuccessMessageLines(), main(), printSuccessMessage(), Config (+55 more)

### Community 34 - "package.json"
Cohesion: 0.12
Nodes (15): author, bin, create-appraisejs, bugs, url, description, engines, node (+7 more)

### Community 35 - "prepare-template-utils.ts"
Cohesion: 0.24
Nodes (9): assertSharedTemplateDatabaseInputs(), BLANK_TEMPLATE_PREP_SYNC_SCRIPTS, getTemplatePrepSyncScripts(), StepDefinitionDataCounts, TEMPLATE_PREP_SYNC_SCRIPTS, TemplateMetadata, createPreparedTemplateFixture(), createTempTemplateDir() (+1 more)

### Community 36 - "scripts"
Cohesion: 0.13
Nodes (15): scripts, build, bump:alpha, bump:beta, bump:major, bump:minor, bump:patch, bump:release (+7 more)

### Community 37 - "response-projector.ts"
Cohesion: 0.24
Nodes (9): applyCapsuleDiagnosticMode(), applyResponseMode(), commonJourneyResponse(), MCP_RESPONSE_TOKEN_BUDGETS, project(), record(), responseModeEnum, responseModeSchema (+1 more)

### Community 38 - "project-identity.ts"
Cohesion: 0.23
Nodes (11): deriveProjectIdentity(), DisabledProjectIdentity, disconnectLocalProjectIdentity(), ensureLocalProjectIdentity(), isLocalProjectIdentityCurrent(), ProjectIdentity, ProjectIdentityDetails, ProjectIdentityError (+3 more)

### Community 39 - "package.json"
Cohesion: 0.14
Nodes (13): exports, ./launcher, ./session-file, ./types, main, name, private, scripts (+5 more)

### Community 40 - "dispatcher.ts"
Cohesion: 0.22
Nodes (13): BrowserOperationWorld, executeHumanOperation(), computeStepReferenceHash(), stepInputValueMatchesType(), validateStepInvocationInputs(), definitionKey(), dispatchStepInvocation(), extensionKey() (+5 more)

### Community 41 - "compilerOptions"
Cohesion: 0.12
Nodes (16): compilerOptions, allowImportingTsExtensions, declaration, emitDeclarationOnly, lib, module, moduleResolution, noEmit (+8 more)

### Community 42 - "captcha-detector.ts"
Cohesion: 0.19
Nodes (9): assertNoHumanVerificationRequired(), CAPTCHA_DETECTOR_VERSION, CaptchaCheckpoint, CaptchaDetection, CaptchaProvider, detectVisibleCaptchaChallenge(), HUMAN_VERIFICATION_EVENT, HUMAN_VERIFICATION_REASON (+1 more)

### Community 43 - "package.json"
Cohesion: 0.15
Nodes (12): dependencies, zod, exports, zod, main, name, private, scripts (+4 more)

### Community 44 - "template-catalog.ts"
Cohesion: 0.24
Nodes (10): getTemplateFlagValue(), parseCliArgs(), __dirname, formatTemplateList(), isTemplateId(), packageDir, parseTemplateId(), TEMPLATE_CATALOG (+2 more)

### Community 45 - "compilerOptions"
Cohesion: 0.15
Nodes (12): compilerOptions, allowImportingTsExtensions, declaration, emitDeclarationOnly, noEmit, outDir, rewriteRelativeImportExtensions, rootDir (+4 more)

### Community 46 - "test-run-diagnose-cli.ts"
Cohesion: 0.29
Nodes (9): boundedText(), DiagnoseDependencies, diagnosticDto(), humanBlocker(), isBlocked(), runTestRunDiagnose(), ready, TestRunDiagnoseResult (+1 more)

### Community 47 - "native-descriptor-capture.test.ts"
Cohesion: 0.22
Nodes (8): NATIVE_DESCRIPTOR_LIMITS, capture(), context, custom, fn(), request(), schema, TrustedDescriptorContext

### Community 48 - "session-file.ts"
Cohesion: 0.07
Nodes (46): BrowserLaunchCandidate, CliOptions, LocatorPickerCompanion, main(), normalizeRoute(), parseArgs(), installLocatorPickerOverlay(), LocatorElementPreview (+38 more)

### Community 49 - "composition-validator.ts"
Cohesion: 0.16
Nodes (11): ExpressionKind, identityKey(), ResolvedStepDefinition, sortDiagnostics(), StepDefinitionCompositionDiagnostic, StepValueType, composition(), definition() (+3 more)

### Community 50 - "template-boundary.ts"
Cohesion: 0.42
Nodes (6): shouldExcludePreparedConfigPath(), isRepoOnlyTemplatePath(), REPO_ONLY_TEMPLATE_PATHS, REPO_ONLY_TEMPLATE_PREFIXES, REPO_ONLY_TEMPLATE_SCRIPT_NAMES, toPosixPath()

### Community 51 - "devDependencies"
Cohesion: 0.13
Nodes (15): devDependencies, tsx, @types/cli-progress, @types/cross-spawn, @types/fs-extra, @types/node, typescript, vitest (+7 more)

### Community 52 - "builtins.ts"
Cohesion: 0.38
Nodes (3): builtInStepDefinitions, SourceOperation, stepDefinitionSchema

### Community 53 - "template-check-agent-harness.mjs"
Cohesion: 0.33
Nodes (5): forbiddenPaths, forbiddenScripts, packageJson, repoRoot, scriptsDir

### Community 54 - "prepare-template-script.test.ts"
Cohesion: 0.33
Nodes (4): declaration, filename, ProcessCall, source

### Community 55 - "sync-templates-utils.ts"
Cohesion: 0.32
Nodes (6): copyDirWithoutBundledExclusions(), copyStarterOverlayFiles(), EXCLUDED_TEMPLATE_FILENAMES, EXCLUDED_TEMPLATE_PATH_PREFIXES, shouldExcludeBundledTemplatePath(), toPosixPath()

### Community 56 - "Appraise Quality Journey"
Cohesion: 0.29
Nodes (6): Analysis and human waits, Appraise Quality Journey, Automation preparation, Retained assignment compatibility, Scenario review and revision, Scoped discovery and human sign-in

### Community 57 - "dependencies"
Cohesion: 0.22
Nodes (9): cli-progress, dependencies, cli-progress, cross-spawn, fs-extra, @inquirer/prompts, cross-spawn, fs-extra (+1 more)

### Community 58 - "createBaseTemplate"
Cohesion: 0.31
Nodes (9): composeTemplateForVerification(), copyDirWithFilter(), copyFile(), createBaseTemplate(), resetAutomationReports(), syncInternalPackage(), syncLegacyEnvironmentConfig(), writeTemplateHarnessCheck() (+1 more)

### Community 59 - "repository"
Cohesion: 0.50
Nodes (4): repository, directory, type, url

### Community 60 - "allowScripts"
Cohesion: 0.67
Nodes (3): allowScripts, esbuild@0.28.1, fsevents@2.3.3

### Community 62 - "trusted-managed-worker-offline-composition.ts"
Cohesion: 0.06
Nodes (43): definitions, profile, server, createManagedWorkerLoopbackServer(), Gateway, ManagedWorkerLoopbackOptions, ManagedWorkerLoopbackRequestContext, availablePort() (+35 more)

### Community 69 - "AppraiseJS"
Cohesion: 0.50
Nodes (3): AppraiseJS, Provider setup and Journey operation, Recovery and upgrades

### Community 70 - "quality-journey.ts"
Cohesion: 0.04
Nodes (41): analysisCharter, analysisCommand, artifactReference, automationLocator, automationMaterializationInput, automationParameter, automationStep, automationTestData (+33 more)

### Community 71 - "CustomWorld"
Cohesion: 0.19
Nodes (11): HumanVerificationRequiredEvent, resolveLocator(), reviewedSelectorResolvers, validateResolvedSelector(), BuiltinBrowserOperation, BuiltinOperationParameter, CSSSelector, SelectorName (+3 more)

### Community 72 - "registry.ts"
Cohesion: 0.08
Nodes (38): mcpResourceAnnotations, mcpToolAnnotations(), nullableOptionalPositiveInteger(), nullableOptionalString(), operationSearchInputSchema, registerProjectOperations(), identifier, registerQualityJourneyLibraryOperations() (+30 more)

### Community 73 - "mcp-http-security.ts"
Cohesion: 0.09
Nodes (31): iterations, startedAt, contract(), fixture, CoordinatorOptions, formatMcpBootstrapError(), definitions(), assertLoopbackMcpHost() (+23 more)

### Community 74 - "browser-handlers.ts"
Cohesion: 0.08
Nodes (30): withReviewedSelectorResolver(), BrowserOperationContext, BrowserOperationHandler, browserOperationHandlerDescriptors, BrowserOperationRef, BrowserOperationWorld, builtinHandlers, canonicalInputAliases (+22 more)

### Community 75 - "cli.ts"
Cohesion: 0.09
Nodes (31): addCollaborationJsonCommand(), addOnlineOptions(), agent, collaboration, locatorGraph, onlineClient(), OnlineOptions, plugin (+23 more)

### Community 76 - "contracts.ts"
Cohesion: 0.10
Nodes (28): boundedOperationValueSchema, operationValueSchema, computeStepDefinitionHashes(), computeStepExecutableReadiness(), isDeferredRuntimeReference(), STEP_DEFINITION_SCHEMA_VERSION, stepDefinitionContentHash(), StepDefinitionDraft (+20 more)

### Community 77 - "paths.ts"
Cohesion: 0.11
Nodes (21): LocatorCache, LocatorMapCache, toGlobPath(), getLocatorMapData(), buildJsonReportFormat(), extractReportPathFromFormat(), getAutomationConfigDir(), getAutomationFeaturesDir() (+13 more)

### Community 78 - "contracts.ts"
Cohesion: 0.10
Nodes (27): routeInput(), canonicalOperationJson(), agentOperationProjectionSchema, humanOperationProjectionSchema, identifierSchema, OPERATION_CONTRACT_VERSION, operationAliasSchema, operationContentHash() (+19 more)

### Community 79 - "codex-compatibility.ts"
Cohesion: 0.13
Nodes (25): actionResult(), appraisePluginMarketplaceRoot(), CODEX_MARKETPLACE_LIST_ARGS, CODEX_MCP_GET_ARGS, CODEX_PLUGIN_LIST_ARGS, CODEX_VERSION_ARGS, commandFailure(), CompatibilityCheck (+17 more)

### Community 80 - "trusted-worker-offline-composition.ts"
Cohesion: 0.12
Nodes (24): acceptanceSchema, boundedCopy(), BridgeOptions, buildOfflineComposition(), captureOptions(), captureRoute(), createTrustedWorkerOfflineComposition(), Endpoint (+16 more)

### Community 81 - "shared.ts"
Cohesion: 0.13
Nodes (22): expectedAgentCapabilities, registerDiagnosticOperations(), registerResourcesOperations(), AgentPreflightObservation, buildAgentPreflight(), canonicalContractJson(), canonicalExpectedTargetWorkspacePath(), compactAgentPreflight() (+14 more)

### Community 82 - "coordinator-client.ts"
Cohesion: 0.12
Nodes (22): coordinatorEndpointMismatch(), CoordinatorErrorEnvelope, coordinatorErrorEnvelopeSchema, coordinatorRequestError, createCoordinatorClient(), createLocalCoordinatorFailure(), localCoordinatorBaseUrl(), ParsedResponseBody (+14 more)

### Community 83 - "external-worker-gateway.ts"
Cohesion: 0.11
Nodes (25): acceptanceSchema, assertSafeProjection(), bindingSchema, CapturedTool, createExternalWorkerGateway(), digest, ExternalWorkerBinding, ExternalWorkerCallError (+17 more)

### Community 84 - "prepare-template.ts"
Cohesion: 0.11
Nodes (26): baseTemplateDir, composedVerifyDir, computeTemplateInputHash(), copyFallbackSeedDatabase(), __dirname, flavorsDir, getPrismaCliPath(), getSeedDatabaseCandidates() (+18 more)

### Community 85 - "navigation.ts"
Cohesion: 0.11
Nodes (19): legacyEnvironmentBaseUrl(), CliOptions, program, normalizeBuiltinInput(), assertSealedPageOrigin(), gotoSealedOrigin(), resolveSealedNavigationUrl(), sealedOrigin() (+11 more)

### Community 86 - "hooks.ts"
Cohesion: 0.14
Nodes (19): closeBrowser(), reportBrowserState(), RuntimeBrowser, verified, runtimeTraceAllowed(), startRuntimeTrace(), stopRuntimeTrace(), boundedRead() (+11 more)

### Community 87 - "trusted-worker-bridge.ts"
Cohesion: 0.11
Nodes (22): ExternalWorkerAcceptance, publicBinding(), canonicalJson(), createExternalWorkerMcpServer(), deepFreeze(), ExternalWorkerAdvertisedProfile, hash(), Action (+14 more)

### Community 88 - "native-descriptor-capture.ts"
Cohesion: 0.16
Nodes (22): fixtureHash(), canonical(), CapturedCallable, CaptureError, DescriptorCapture, DescriptorCaptureFailure, DescriptorCaptureResult, DescriptorContainer (+14 more)

### Community 89 - "dispatcher.ts"
Cohesion: 0.13
Nodes (21): assertNoHumanVerificationRequired(), CAPTCHA_DETECTION_SCRIPT(), CAPTCHA_DETECTOR_VERSION, CaptchaCheckpoint, CaptchaDetection, CaptchaProvider, detectVisibleCaptchaChallenge(), HUMAN_VERIFICATION_EVENT (+13 more)

### Community 90 - "index.ts"
Cohesion: 0.17
Nodes (19): generateRandomData(), RandomDataType, asOptions(), assertAllowedOptions(), assertArgumentCount(), isPlainObject(), locatorOptionKeys, LocatorStepOperation (+11 more)

### Community 91 - "trusted-worker-native-route.ts"
Cohesion: 0.16
Nodes (22): blocked(), ConstructedTrustedCall, ConstructedTrustedRejectionProbe, constructTrustedWorkerNativeCall(), constructTrustedWorkerRejectionProbe(), correlateTrustedWorkerNativeCalls(), hash(), isObject() (+14 more)

### Community 92 - "contract.ts"
Cohesion: 0.12
Nodes (19): canonicalMcpResourceAnnotations, canonicalMcpResourceNames, canonicalMcpResourceUris, canonicalMcpToolAnnotations, canonicalMcpToolNames, durableLifecycleMutation, externalCollaborationMutation, externalExecution (+11 more)

### Community 93 - "index.ts"
Cohesion: 0.19
Nodes (17): generateRandomData(), RandomDataType, asOptions(), assertAllowedOptions(), assertArgumentCount(), isPlainObject(), locatorOptionKeys, LocatorStepOperation (+9 more)

### Community 94 - "external-worker-server.test.ts"
Cohesion: 0.13
Nodes (17): externalWorkerTools, ExternalNativeRoute, hash(), prepareExternalWorkerNativeMapping(), Profile, stable(), context, hash() (+9 more)

### Community 95 - "repository-collaboration.ts"
Cohesion: 0.10
Nodes (20): authorityReceipt, connectInput, decisionInput, executeInput, getInput, handoffRedeemInput, id, policyUpdateInput (+12 more)

### Community 96 - "cli.ts"
Cohesion: 0.14
Nodes (15): BROWSER_CHOICES, CliOptions, environmentNames, HEADLESS_CHOICES, program, startCli(), EnvironmentConfig, getAllEnvironments() (+7 more)

### Community 97 - "copy-template.ts"
Cohesion: 0.15
Nodes (17): collectFiles(), copyTemplate(), EXCLUDED_DIRS, EXCLUDED_EXTENSIONS, EXCLUDED_FILES, getBaseTemplatePath(), getCollectedFilesForTest(), getDestinationRelativePath() (+9 more)

### Community 98 - "quality-journey-execution.ts"
Cohesion: 0.13
Nodes (16): command, coordinatorSession, environment, executionCancelInput, executionReconcileInput, executionStartInput, hash, id (+8 more)

### Community 99 - "create-project.ts"
Cohesion: 0.18
Nodes (12): CliOptions, Config, getConfig(), copyBundledTemplate(), createProject(), CreateProjectLogger, CreateProjectResult, defaultDependencies (+4 more)

### Community 100 - "prepare-template-utils.ts"
Cohesion: 0.20
Nodes (12): workspace(), assertSharedTemplateDatabaseInputs(), BLANK_TEMPLATE_PREP_SYNC_SCRIPTS, getTemplatePrepSyncScripts(), shouldAbortOnFallbackSeed(), StepDefinitionDataCounts, TEMPLATE_PREP_SYNC_SCRIPTS, TemplateMetadata (+4 more)

### Community 101 - "composition-validator.ts"
Cohesion: 0.19
Nodes (14): ExpressionKind, identityKey(), referenceTypesCompatible(), ResolvedStepDefinition, sortDiagnostics(), StepDefinitionCompositionDiagnostic, StepValueType, composition() (+6 more)

### Community 102 - "response-projector.ts"
Cohesion: 0.23
Nodes (11): diagnostic, toolError(), registerRuntimeOperations(), applyCapsuleDiagnosticMode(), applyResponseMode(), commonJourneyResponse(), MCP_RESPONSE_TOKEN_BUDGETS, project() (+3 more)

### Community 103 - "scripts"
Cohesion: 0.14
Nodes (14): scripts, benchmark:mcp-registry, build, build:mcp-contract, bump:alpha, bump:beta, bump:major, bump:minor (+6 more)

### Community 104 - "waitForRouteSettled"
Cohesion: 0.14
Nodes (6): retry(), routeKey(), sleep(), ContinuouslyMutatingObserver, QuietObserver, waitForRouteSettled()

### Community 105 - "waitForRouteSettled"
Cohesion: 0.14
Nodes (6): retry(), routeKey(), sleep(), ContinuouslyMutatingObserver, QuietObserver, waitForRouteSettled()

### Community 106 - "prompts.ts"
Cohesion: 0.48
Nodes (4): isDirEmpty(), runPrompts(), validateTargetDirectory(), getTemplateChoices()

### Community 107 - "computeStepReferenceHash"
Cohesion: 0.27
Nodes (7): executeHumanOperation(), computeStepReferenceHash(), StepDefinition, StepInvocation, dispatchStepInvocation(), invocation(), reference()

### Community 108 - "main"
Cohesion: 0.23
Nodes (12): cleanupTempWorkspace(), composeTemplateForVerification(), copyDirWithFilter(), copyDirWithoutBundledExclusions(), copyStarterOverlayFiles(), getPackageFlavorDir(), main(), readExistingTemplateMetadata() (+4 more)

### Community 109 - "native-descriptor-capture.test.ts"
Cohesion: 0.20
Nodes (8): NATIVE_DESCRIPTOR_LIMITS, capture(), context, custom, request(), schema, TrustedDescriptorContext, createLoopbackTrustedWorkerExchange()

### Community 110 - "test-run-diagnose-cli.ts"
Cohesion: 0.31
Nodes (9): boundedText(), DiagnoseDependencies, diagnosticDto(), humanBlocker(), isBlocked(), runTestRunDiagnose(), ready, TestRunDiagnoseResult (+1 more)

### Community 111 - "mcp-transport-revocation.test.ts"
Cohesion: 0.24
Nodes (5): cliArgs(), cliSource, localAction(), packageRoot, stdioClient()

### Community 112 - "createBaseTemplate"
Cohesion: 0.24
Nodes (10): copyFile(), createBaseTemplate(), RELEASE_ONLY_SCRIPTS, resetAutomationEnvironments(), resetAutomationReports(), syncInternalPackage(), syncLegacyEnvironmentConfig(), writeTemplateHarnessCheck() (+2 more)

### Community 115 - "devDependencies"
Cohesion: 0.22
Nodes (9): devDependencies, tsx, @types/node, typescript, vitest, tsx, @types/node, typescript (+1 more)

### Community 116 - "scaffold-gitignore.ts"
Cohesion: 0.33
Nodes (7): preparePackagedGitignore(), resetAutomationLocatorMap(), getEmptyEnvironmentsFileContent(), getEmptyLocatorMapFileContent(), SEEDED_TEMPLATE_PATHS, setSeededTemplateFilesTracked(), trimTrailingBlankLines()

### Community 117 - "isRepoOnlyTemplatePath"
Cohesion: 0.47
Nodes (6): shouldExcludePreparedConfigPath(), isRepoOnlyTemplatePath(), REPO_ONLY_TEMPLATE_PATHS, REPO_ONLY_TEMPLATE_PREFIXES, REPO_ONLY_TEMPLATE_SCRIPT_NAMES, toPosixPath()

### Community 118 - "hooks.ts"
Cohesion: 0.39
Nodes (4): RuntimeBrowser, runtimeTraceAllowed(), startRuntimeTrace(), stopRuntimeTrace()

### Community 119 - "keywords"
Cohesion: 0.25
Nodes (8): appraisejs, qa, testing, keywords, appraisejs-core, cucumber, nextjs, scaffold

### Community 120 - "Appraise Quality Journey"
Cohesion: 0.29
Nodes (6): Analysis and human waits, Appraise Quality Journey, Automation preparation, Retained assignment compatibility, Scenario review and revision, Scoped discovery and human sign-in

### Community 121 - "dependencies"
Cohesion: 0.29
Nodes (7): dependencies, commander, @modelcontextprotocol/sdk, zod, zod, commander, @modelcontextprotocol/sdk

### Community 122 - "builtins.ts"
Cohesion: 0.43
Nodes (5): builtInStepDefinitions, outputType(), projectBuiltIn(), SourceOperation, stepDefinitionSchema

### Community 123 - "seedDatabaseForWorkspace"
Cohesion: 0.39
Nodes (6): getPackageManagerProfile(), PACKAGE_MANAGER_PROFILES, PackageManagerProfile, rewriteScriptsForPackageManager(), TEMPLATE_SCRIPTS, PackageManager

### Community 124 - "keywords"
Cohesion: 0.33
Nodes (6): appraisejs, qa, testing, keywords, cli, steps

### Community 125 - "files"
Cohesion: 0.33
Nodes (6): files, dist, templates, templates/base/automation/config/environments/environments.json, templates/flavors/blank/prisma/dev.db, templates/flavors/starter/prisma/dev.db

### Community 126 - "template-check-agent-harness.mjs"
Cohesion: 0.33
Nodes (5): forbiddenPaths, forbiddenScripts, packageJson, repoRoot, scriptsDir

### Community 127 - "prepare-template-script.test.ts"
Cohesion: 0.33
Nodes (4): declaration, filename, ProcessCall, source

### Community 128 - "shouldExcludeBundledTemplatePath"
Cohesion: 0.60
Nodes (4): EXCLUDED_TEMPLATE_FILENAMES, EXCLUDED_TEMPLATE_PATH_PREFIXES, shouldExcludeBundledTemplatePath(), toPosixPath()

### Community 129 - "artifact-contract.ts"
Cohesion: 0.53
Nodes (5): contractFields(), contractRuntime(), contractType(), generateStepDefinitionContract(), StepContractValue

### Community 130 - "repository"
Cohesion: 0.50
Nodes (4): repository, directory, type, url

### Community 131 - "allowScripts"
Cohesion: 0.67
Nodes (3): allowScripts, esbuild@0.28.1, fsevents@2.3.3

### Community 132 - "files"
Cohesion: 0.67
Nodes (3): files, dist, codex-marketplace

### Community 138 - "seedDatabaseForWorkspace"
Cohesion: 0.33
Nodes (7): getPrismaCliPath(), getTsxCliPath(), runPrismaMigrateDeploy(), runProcess(), runTemplateSyncScripts(), runTypeScriptScript(), seedDatabaseForWorkspace()

## Knowledge Gaps
- **835 isolated node(s):** `name`, `version`, `description`, `license`, `author` (+830 more)
  These have ≤1 connection - possible missing edges or undocumented components.
- **7 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `workspace()` connect `prepare-template-utils.ts` to `codex-compatibility.ts`?**
  _High betweenness centrality (0.073) - this node is a cross-community bridge._
- **Why does `runAppraiseHttpMcp()` connect `mcp-http-security.ts` to `session-file.ts`, `cli.ts`?**
  _High betweenness centrality (0.046) - this node is a cross-community bridge._
- **What connects `name`, `version`, `description` to the rest of the system?**
  _835 weakly-connected nodes found - possible documentation gaps or missing edges._
- **Should `session-file.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.05955734406438632 - nodes in this community are weakly interconnected._
- **Should `trusted-managed-worker-offline-composition.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.05009920634920635 - nodes in this community are weakly interconnected._
- **Should `quality-journey.ts` be split into smaller, more focused modules?**
  _Cohesion score 0.04336734693877551 - nodes in this community are weakly interconnected._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.125 - nodes in this community are weakly interconnected._