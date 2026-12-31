# dsh-apk-vm 0.17.1 — make the VM operator actually dispatch

Release date: 2027-01-01

## Fixed

- **`vm_operator` failed on a real DSH host** with
  `session event "subagent/descriptor" carries non-JSON-serializable data`.
  The call to `ctx.subagents.startActivation` omitted the required durable `label` (the
  built-in `subagent` tool passes its `description` there) and did not always pass a signal.
  The runtime persists `subagent/descriptor = { version, mode, provider, label }`; a missing
  label made that event unserializable.
  - The dispatch now passes `label = shortOperatorLabel(task, "<tool> task")` (first line of
    the task, max 80 chars) and always an `AbortSignal` (a fresh, never-aborted one when the
    tool call carries none).
  - `spike/vm-operator-test.mjs` now asserts that activations receive a short string label and
    a signal, closing the gap the 0.17.0 synthetic runtime test left open.

## Verification

- Real-host end-to-end on DSH Desktop 0.4.0-rc.2 (local 0.17.1 tarball installed in the profile):
  - A read-only `vm_operator` task without `instance` was dispatched; the `apk-vm-operator`
    subagent inherited the parent's VM binding, ran `apk_vm info`, and its report arrived as a
    normal subagent completion notice: `STATUS: success`, serial `emulator-5560`, root `true`,
    state `ready`, screen `720x1280`.
  - A first dispatch addressed `instance: "default"` while another session held it; the
    operator reported the `vm-bound` conflict instead of taking over.
- `npm run check` exit 0 (`check-version: ok (0.17.1)`), `npm test` exit 0 (vendor, operator,
  tool-core …), `node scripts/privacy-scan.mjs --untracked` clean (164 files).

## Upgrade notes

Upgrade from 0.17.0 in place; there are no config, API or preset changes. If you were on
0.17.0 and `vm_operator` returned the dispatch error, update to 0.17.1 and restart the host.
Direct `apk_vm` calls were not affected by this bug.
