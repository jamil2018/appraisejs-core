# M06 native source assembly

> Retired on 2026-12-25. Appraise removed the native Codex qualification code this record describes. The last
> version is in Git history at commit `5681b6d1`. For current behavior see the
> [operator guide](../../../docs/quality-journey-operator-guide.md).

The [completion receipt](../../codex-app-server-journeys/m06-evidence/repository-completion-2026-10-23.json)
closes repository work only. Overall M06, runtime and provider qualification and release authorization remained
open. For detailed checks and stop outcomes see the [continuation record](../../codex-app-server-journeys/m06-evidence/repository-continuation-2026-10-23.json).

## Source requirements

The Node assembly tests for bundles 10, 11, 12, 13, 15 and 21 require `APPRAISE_M06_UPSTREAM_SOURCE` set
to an absolute path to a separately accepted, clean Git checkout at commit
`4ebc485ca321243727539187169425fcf972f2c4`, tree `0cab0734fd471b47b59ecc4d7b257ab5034aad77`.
Use fresh output and receipt paths. The assemblers do not acquire source or authorize provider launches.
Keep the original patch directories intact. Their READMEs describe what was known when each bundle was created.

- The early bundles preserve recovered inputs. Bundle 13 has a reconstructed combined manifest.
- [Artifact 15](../../codex-app-server-journeys/m06-native-patch-15/manifest.json) contains the owned
  WebSocket close correction. Keep this predecessor frozen.
- [Artifact 21](../../codex-app-server-journeys/m06-native-patch-21/manifest.json) is the additive successor.
  Its 9,184 entries include the inherited root `.npmrc` metadata. Only 9,183 payloads were measured.

## Historical receipt clarification

The [provenance correction](../../codex-app-server-journeys/m06-evidence/native-source21-provenance-clarification.json)
explains the mislabeled source 19 change. Inherited-owner retry handling changed in 18 → 19.
The two string conversions belong to 19 → 20. Keep the original receipts unchanged.

## Offline verification

The production check covered source 20. Source 21 changed a test helper. Eight library test targets
compiled and ten selected units passed. The full Rust suite and a standalone production check for 21
were not established. The fixed-wrapper assembly test verified the inventory, preserved artifact 15
and refused reuse of consumed output. See the [Analysis boundary](quality-journey-analysis-delivery.md)
and [execution fixtures](m06-execution.md) before interpreting those results.
