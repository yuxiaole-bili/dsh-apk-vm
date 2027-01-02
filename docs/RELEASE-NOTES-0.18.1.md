# dsh-apk-vm 0.18.1 — VM operator delivery contract

Release date: 2027-01-02

This release turns the 2027-01-01 VM operator usage feedback (one real 26-minute
`ui-visual-audit` delegation) into optional `vm_operator` arguments and host-only helper
actions. Existing `vm_operator` / `apk_vm` calls keep working unchanged.

## What the feedback asked for → 0.18.1

| Feedback item | 0.18.1 |
| --- | --- |
| report + 29 screenshots only landed in host Temp, with a shared prefix | `vm_operator {artifactDir}` (default `.apk-vm/operator/<stamp>-<label>`): outputs land in the workspace; `artifact_manifest {dir}` writes `manifest.json` with `path / bytes / sha256`; the brief requires report names to match the files exactly |
| 26m44s of silence, could not course-correct | `apk_vm {action: "operator_progress", summary, phase?, done?, total?}` sends `[vm_operator progress] 3/5 (60%) · audit — …` to the parent conversation; the parent steers the running operator with `send_message` |
| no way to pass reference images / documents | `vm_operator {attachments: [...]}`: text inlined (12k chars each / 30k total), images copied to `<artifactDir>/attachments/` + temp path for `push` |
| no per-item must-check coverage | `vm_operator {checklist: [...]}`: operator answers every item in `CHECKLIST:` (covered / partially / blocked + evidence) and puts blocked items first (`BLOCKED: ...`) |
| report format / artifact names varied | preset persona requests `STATUS / DID / EVIDENCE / CHECKLIST / NOT_DONE / ARTIFACTS / NEXT` and exact relative paths |

## New / changed tool surface

- `vm_operator` arguments (all optional except `task`): `artifactDir`, `attachments`, `checklist`.
- `apk_vm` actions: `save_artifact {saveTo, content}`, `artifact_manifest {dir}`,
  `operator_progress {summary, phase?, done?, total?}` — host-only; they never resolve a VM
  handle or take a binding (work without readiness).
- Result of `vm_operator` adds `artifactDir`, `artifactDirAbs`, `checklist` and
  `attachments` (name / kind / bytes / sha256).
- No new configuration keys. The operator preset/persona is still generated from
  `lib/vm-operator.js` via `scripts/sync-operator-preset.mjs`.

## Verification

- `npm run check` and full `npm test` pass; `spike/vm-operator-test.mjs` gains checks for
  artifact defaults, attachments (text + image), checklist, save_artifact, manifest,
  operator_progress and invalid-input guards.
- `scripts/privacy-scan.mjs` clean.

## Upgrade

```bash
dsh plugin --profile web add dsh-apk-vm@0.18.1
# DSH Desktop: Plugins → add/install, or update from the plugin page
```
