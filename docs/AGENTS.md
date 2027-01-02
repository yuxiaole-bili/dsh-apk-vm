# Agent guide — driving the APK VM

This is the playbook for an AI agent using the `apk_vm` tool (or the `/apk-vm/*` HTTP API).
It is shipped inside the plugin package as `docs/AGENTS.md`.

**Read it in-context:** call the tool with `{ "action": "guide" }` (returns this file's Markdown),
or `GET /apk-vm/guide`. The tool description also points here.

## TL;DR

1. Call `{ "action": "info" }` first; only act when the VM state is `ready`.
2. Locate controls with `ui_dump` / `find_ui` / `assert_text`, and click them with
   `tap_text` or `tap_selector`; avoid blind device-pixel coordinates.
3. Wait with `wait_for`; verify with `assert_text`; take a `screenshot` or `record` for evidence.
4. Pass `instance` when a task targets a specific VM; never take over another session's binding
   without explicit approval.
5. The guest is a rooted `userdebug` image — never type real credentials or private data into it.

## Three entry points

| Entry | Audience | Notes |
| --- | --- | --- |
| `apk_vm` tool | **Agents (first choice)** | Registered globally through `ctx.tools`; every DSH agent can call it. Params: `action`, `instance`, selectors, coordinates, paths. |
| HTTP API `/apk-vm/*` | Scripts / CI | Same-origin, loopback-only by default. See the route table in `README.md`. |
| Panel UI | Humans | Environment card, APK list, H.264 preview, debug card, media card, remote sessions, activity timeline. Agents don't need to click it. |

## Mental model

- The VM is a **bound device**. A binding names the DSH session driving a VM (or `shared` for the
  resident default VM) and is persisted to `<profile>/.apk-vm/bindings.json`. A VM bound to another
  session returns `vm-bound` (an explicit `ownerForce: true` / alias `force: true` takeover is
  allowed); `vm-locked` is a hard lock and cannot be taken over; `vm-expired` means the binding aged
  out, so bind again. Bindings last 30 minutes and are renewed by use; an unbound extra VM becomes
  an orphan and is reclaimed after 2 h by default.
- **Only `ready` VMs accept input.** `info` returns `state`, `root`, `serial`, `size`,
  `density`, `dpr` and `coordinateMap`.
- `instance` selects the VM: omit it to use the calling agent's assignment (the first
  conversation gets `default`; later conversations get isolated instances, up to
  `maxInstances`). Pass `instance: "<id>"` from `list_instances` to target a specific VM.
- Every call is journaled in the Agent activity log (action, args preview, ok/error, duration,
  screenshots for mutating actions). It is safe to rely on it to reconstruct what happened.

## Delegating to the VM operator subagent

When the `vm_operator` tool is registered (DSH 0.4.0-rc.1+, `operatorEnabled: true`), a
multi-step Android task can be delegated instead of driven from this conversation:

```jsonc
{ "task": "Install /abs/app.apk on the default VM, sign in as qa_team and confirm the home tab says 首页. Report the texts you verified.", "instance": "default" }
```

- The `task` must be self-contained: what to do, on which VM, what to verify, and what evidence
  to return. The operator runs `apk_vm` in its own context and replies with
  `STATUS / DID / EVIDENCE / CHECKLIST / NOT_DONE / ARTIFACTS / NEXT`.
- `vm_operator` returns immediately (`kind: "activation"`); the report arrives later as a
  subagent completion notice. Do not poll it in a loop. You can steer the running operator with
  the normal `send_message` tool (its name is in the result).
- Optional arguments: `instance` (target VM hint), `model` / `provider` / `reasoning_effort`
  (one-off model choice) and `name` (label for the operator).
- **Delivery contract (0.18.1):**
  - `artifactDir`: workspace-relative directory for the operator's outputs (default
    `.apk-vm/operator/<stamp>-<label>` when the session has a workspace). The operator saves
    screenshots with `screenshot {saveTo}`, text reports with the host-only
    `apk_vm {action: "save_artifact", saveTo, content}`, and ends with
    `apk_vm {action: "artifact_manifest", dir}` — the manifest lists `path / bytes / sha256`.
    Reference files by their exact name relative to this directory.
  - `attachments`: up to 20 host paths (workspace-relative or allowed roots/temp). Text files are
    inlined (12k chars each / 30k total); images are copied to `<artifactDir>/attachments/` and a
    temp path is given for `push`; other files are listed with size/sha256.
  - `checklist`: up to 30 must-check items. The operator answers every item in its `CHECKLIST:`
    section (`covered` / `partially` / `blocked` + evidence) and puts any blocked item at the
    top (`BLOCKED: ...`).
  - The operator reports progress with `apk_vm {action: "operator_progress", summary, phase?, done?, total?}`
    (host-only, operator sessions only). The parent conversation receives
    `[vm_operator progress] 3/5 (60%) · audit — ...` as a message.
- The operator inherits **this conversation's VM binding**, so locks, leases and the activity
  log attribute its `apk_vm` calls to this session (`operatorFor: <child session id>`). You can
  keep calling `apk_vm` yourself when a single quick step is cheaper than a delegation.
- An operator cannot call `vm_operator` recursively; a conversation has at most
  `operatorMaxConcurrent` dispatches (default 1) in flight (`EOPERATOR_BUSY`).
- On older DSH hosts the tool returns a clear error — use `apk_vm` directly.
- Host-only helper actions (`save_artifact`, `artifact_manifest`, `operator_progress`) never
  touch a VM: they work without readiness, a binding or a VM handle.

## Standard loop

```jsonc
// 1. Status and readiness
{ "action": "info" }
// 2. Start only if needed (autoStart normally already did)
{ "action": "start", "timeoutMs": 300000 }
// 3. Install and launch an APK (absolute local path)
{ "action": "install", "path": "D:/work/app.apk" }
// 4. Inspect the accessibility tree before touching anything
{ "action": "ui_dump" }
// 5. Find and click: text/resource-id/content-desc beat coordinates
{ "action": "find_ui", "text": "Sign in" }
{ "action": "tap_text", "text": "Sign in" }
//    Inside a WebView, click the DOM directly:
{ "action": "tap_selector", "selector": "[data-testid=submit]", "webviewTarget": "0" }
// 6. Wait for a condition instead of sleeping
{ "action": "wait_for", "text": "Welcome", "timeoutMs": 15000 }
// 7. Assert, then capture evidence
{ "action": "assert_text", "text": "Hello from dsh-apk-vm", "timeoutMs": 5000 }
{ "action": "screenshot" }
```

## Action map

- **Lifecycle:** `info`, `start`, `stop`, `devices`, `attach_device`, `detach_device`
- **Apps & files:** `install`, `push`, `pull` (under `/data/local/tmp`, `/sdcard`,
  `/storage/emulated/0`), `apk_info` (reads APK metadata without booting), `packages`,
  `force_stop`, `clear_data`, `uninstall`
- **UI automation:** `ui_dump`, `find_ui`, `assert_text`, `tap_text`, `tap`, `swipe`,
  `long_press`, `key`, `text` (device coordinates), `type_text` (UTF-8, Chinese supported)
- **WebView / CDP:** `webview` (`list|eval|click|wait_for|insert_text|info`), `tap_css`,
  `tap_selector`
- **Debug:** `shell`, `adb` (raw argv), `logcat` (`tag`, `keyword`, `regex`, `saveTo`), `getprop`,
  `setprop`, `root`, `screenshot` (`overlay: true` draws UIAutomator boxes; `saveTo`,
  `hideKeyboard`), `record`, `perf`, `rotate`, `hide_keyboard`
- **Instances & bindings:** `list_instances`, `create_instance`, `rename_instance`,
  `destroy_instance`, `owner_status` (binding status), `claim_vm` (bind), `release_vm` (release),
  `lock_vm`, `unlock_vm`, `ownerForce` (alias `force`, explicit takeover)
- **Network / environment:** `network`, `proxy`, `env_snapshot`, `env_restore`, `install_ca`
- **Flows and skills:** `flow_*` (record/replay a journey), `skill_*` (persisted app-operation
  skills with a Control Codebook), `control_*` (semantic-code tap/input, more layout-stable
  than coordinates)
- **Host-only helpers:** `save_artifact` (write text to a workspace path), `artifact_manifest`
  (write `manifest.json` for a directory: `path / bytes / sha256`), `operator_progress` (operator
  checkpoint to its parent conversation). These never touch the VM.
- **This guide:** `guide` (returns this Markdown; no device access needed)

## Coordinates: three rules

1. `info.coordinateMap` says `device = round(css * dpr) + offset`. Screenshots are **device
   pixels** (for example 720×1280); the WebView viewport is CSS pixels (for example 360×640 at
   `dpr: 2`).
2. `tap` / `swipe` / `long_press` take **device pixels**. To click by CSS coordinates use
   `tap_css` (it reads `dpr` / `offsetX` / `offsetY` from `info`) instead of doing the math
   yourself.
3. Prefer `tap_selector` (WebView DOM) > `tap_text` / `find_ui` (native UI) > `tap_css` >
   raw `tap`. Raw coordinates break when layouts, keyboards or status bars change.

## WebView specifics

- `webview` with `webviewAction: "list"` returns DevTools targets; then use `eval`, `click`,
  `insert_text` or `wait_for` with `targetId` (or `webviewTarget`).
- `eval` takes a **single JavaScript expression**. Use an IIFE when you need several statements
  and want a value back. Values that cannot cross JSON by value come back as a property
  snapshot (`DOMRect`, `MediaQueryList`, …), so `matchMedia('(pointer: coarse)').matches` works
  directly.
- Real WebView behaviour (pointer media queries, `position: fixed` clipping, virtual keyboard
  reflow) can differ from headless browsers; verify it with `eval` inside this VM.

```jsonc
{ "action": "webview", "webviewAction": "eval",
  "script": "(() => ({ w: innerWidth, coarse: matchMedia('(pointer: coarse)').matches }))()" }
```

### Result shapes and evidence files (0.18.0)

- `tap_selector`, `webview` `click`, `wait_for` and `insert_text` return **objects**, for example
  `{ ok: true, selector, tag, text, x, y, rect, viewport, method }`; a missing selector is a
  normal tool error (`CDP_SELECTOR_NOT_FOUND` / `CDP_SELECTOR_TIMEOUT`).
- `webview` `list` returns `targets` with `{ index, targetId, title, url, type }`; a string
  `webviewTarget` matches a target id, or a unique substring of its title or url.
- `webview` `eval` summaries are capped at `maxChars` (default 4000; 0 = unlimited). When the
  JSON is longer, or `saveTo` is set, the full JSON is written to a file and returned as
  `resultPath`; the result also reports `truncated` and `totalChars`. A function value comes back
  as `{ __type: "function", name }` — wrap code in an IIFE to get a value, for example
  `(() => [...document.querySelectorAll('.card')].map(e => e.textContent))()`.
- `wait_for` supports WebView DOM waits: `testid` (`data-testid`), `selector` (CSS, open shadow
  roots pierced), `predicate` (a JS expression that must become truthy, for example
  `document.querySelectorAll('.card').length === 3`), plus `http`, `text` and `seconds`.
- `screenshot` accepts `saveTo` (workspace-relative or absolute under the workspace, temp or
  allowed roots) and `hideKeyboard: true`; the result includes `path`, `savedTo` and `sha256`.
  `pull` accepts `dest`/`saveTo` (workspace destination, parent folders are created).
- `info` reports `viewport: { cssW, cssH, dpr, deviceW, deviceH }` and `keyboard: { visible }`.
  `hide_keyboard` dismisses the soft keyboard; `tap`/`swipe`/`long_press`/`tap_css`/
  `tap_selector`/`tap_text`/webview `click` accept `settleMs` (0-5000) to wait after the gesture.
- `logcat` accepts `tag` (filter by tag), `keyword`, `regex` and `saveTo`; the summary says how
  many lines matched, and large logs can be written to a file instead of being printed.

## First call in a new conversation

The first `apk_vm` call in every new conversation returns this playbook once instead of
executing the requested action (`result.guideRequired: true`). Read it, then repeat the
call. `action=guide` is always available and never touches a VM.

## Shared vs session-bound VMs

The default instance is a **shared, resident** device: it can be used by any conversation until a
session binds it. Bind it when you need a long-lived debugging device:

- `{"action":"claim_vm","instance":"default"}` binds the default VM to this session for 30 minutes
  (renewed by every call that routes to it).
- `{"action":"create_instance","name":"my-debug","start":true}` starts an isolated extra VM and
  binds it to this session.
- `{"action":"owner_status"}` reports bindings; `{"action":"release_vm"}` releases yours.

When a conversation enters the shared default VM, the guest is reset to the home screen so you
never inherit another session foreground app. While the default VM is `shared`, any conversation
may use it; a VM bound to another session returns `vm-bound` unless you force a takeover
(`ownerForce: true`, alias `force: true`) that the user asked for. Bindings survive plugin
restarts; binding, release and takeover are recorded in the activity journal.

The panel shows the current binding and offers Claim / Release / Take over. A VM whose binding
expired returns `vm-expired`; bind it again. Extra VMs left unbound become orphans: stopped, AVD
kept, reclaimed after `orphanTtlMs` (2 h).

## VM operation locks

`lock_vm` / `unlock_vm` (or `POST /apk-vm/bindings` actions `lock`/`unlock`) make the current
binding a hard lock. While locked, every mutating request from another agent or the panel
is rejected with `409 vm-locked`; `ownerForce`/takeover cannot break it. The panel owner card
shows the lock and offers Lock/Unlock; a local admin can force-unlock. A lock does not block
read-only calls (`owner_status`, `list_instances`, `info`).

The plugin configuration can relax this: `lockEnforcement: agents` blocks only other agents
(the local panel can still operate a locked VM) and `off` makes locks advisory only;
`lockControl: user` limits lock/unlock to the panel/user (`lock_vm`/`unlock_vm` return a
`vm-lock-restricted` error).

## ARM translation

By default the VM runs the AOSP `default` image, which has `x86_64` only. A VM created with
`armTranslation: true` uses the Android 14 Google APIs image instead: it ships Google's
`libndk_translation.so` native bridge and advertises `arm64-v8a`, so APKs with only arm64 native
libraries install and run. `apk_vm info` exposes `abilist`, `nativeBridge` and `armTranslation`;
`/apk-vm/state` exposes `armTranslation.{enabled,guestArmTranslation,abilist,nativeBridge}`. An
APK with no matching native ABI (for example an arm64-only APK on the AOSP image) fails with
`INSTALL_FAILED_NO_MATCHING_ABIS` plus a hint to enable `armTranslation` and recreate the VM.

## Instances and remote VMs

- `list_instances` lists `default`, extra instances and remote sessions. Remote sessions appear
  as instances named `remote-<avdName>-<adbPort>` (for example `remote-yuagent_dsh2-5557`).
- Remote sessions are created from the panel or `POST /apk-vm/remote`; an agent normally just
  discovers them via `list_instances` and passes `"instance": "remote-…"`. Install, input,
  screenshots, UI dumps and the H.264 stream all work the same way.
- Each instance has its own WebSocket (`/apk-vm/instances/<id>/ws`), unless the panel falls back
  to PNG frames.

## Host memory, Lite mode and instance caps

A local emulator costs roughly 2–3 GB of host RAM. With `memoryGuard` on (the default) the
effective `maxInstances` is derived from total host RAM (`hostReserveMb` 4 GB reserve,
`estimatedVmMb` 3 GB per VM): **8 GB → 1 VM, 16 GB → 3 with the default requested cap,
32 GB+ → 3**. A 16 GB desktop that also runs an IDE and a browser is happier with
`maxInstances: 2`, or with `vmPreset: lite` (1 GB guest RAM / 2 vCPU / SwiftShader / 720p30),
which can fit a third VM.

- `create_instance` / local starts can fail with a `host memory guard` error: stop an idle
  instance, lower `maxInstances`, or pass `memoryOverride: true` when you knowingly
  over-commit.
- `memoryPressureReap` (on by default) stops the least-recently-used idle local VM when free
  host memory is low; extra VMs are only stopped, never destroyed.
- `list_instances`, `GET /apk-vm/state` and `/apk-vm/emulators` expose the same `memory`
  object: `effectiveMaxInstances`, `requestedMaxInstances`, `limited`, `host.freeMb/totalMb`,
  the active `profile` and `pressureReap`.
- The guard estimates from host totals: an emulator started outside the plugin, and remote
  sessions, are not counted. Use Lite mode on 8–16 GB hosts when running several agents.

## VM names and per-conversation selection

- Every VM can have a human-friendly display name; ids stay stable (`default`, `frontend`,
  `remote-…`). `list_instances` entries include `name`.
- Rename from an agent: `{"action":"rename_instance","instance":"default","name":"QA phone"}`.
  `create_instance`'s `name` doubles as the initial display name when it is a valid id. From
  the panel, use Rename in the Instances card. Names persist in
  `<profile>/.apk-vm/instance-names.json`.
- The panel follows the current conversation: it auto-selects the VM whose binding belongs to
  the active session (falling back to `default`); a manual selection sticks for that session.

## Errors and recovery

- `409 not ready` (for example `/apk-vm/instances/<id>/frame` right after attach): poll again;
  readiness usually arrives within a couple of seconds.
- Screenshot or device timeouts return structured error codes (for example
  `EDEVICE_UNRESPONSIVE`); if the guest is wedged, `stop` + `start` is the recovery.
- `vm-bound`: the VM is bound to another session; inspect with `owner_status`, release yours with
  `release_vm`, or take over explicitly with `claim_vm` + `ownerForce: true` (alias `force: true`)
  when the user asked for it.
- `vm-expired`: the binding aged out (30 min TTL after the last use); bind again with `claim_vm`.
- Failed calls are journaled too (`ok: false` with the error); read the activity log before
  retrying the same action.
- Destructive actions need explicit confirmation: `destroy_instance` requires `confirm: true`,
  and `clean_storage` requires `confirm: true` for `snapshots`, `orphan-avds`,
  `corrupt-snapshots`, `crash-dumps`, and the reversible AVD folder compression actions `compress-avd`/`decompress-avd` (Windows/NTFS only). The reversible overlay compaction action `compact-userdata` also requires `confirm: true` and needs the VM stopped. The Windows-only shared userdata base (`sharedUserdataBase: true`) is built with the `build-shared-base` storage action, which also requires `confirm: true` and a stopped VM. Never set `confirm` before checking the instance name
  and the reported reclaimable bytes.
- An action that has to boot a VM now fails after about 120 s (explicit `start`: 180 s) with an
  actionable error instead of blocking for the 20-minute boot timeout; inspect `state`/
  `logTail`, stop a wedged VM, then retry.

- `vm-locked`: the VM is hard-locked by its owner; `ownerForce`/takeover does not override a
  lock. The lock owner can `unlock_vm`; the local panel offers Unlock (admin can force-unlock).
## Panel update banner and plugin settings

The panel checks `GET /apk-vm/version` (npm registry, one-hour cache, 8 s
timeout) and shows an update banner when a newer release exists. `GET
/apk-vm/settings` returns the editable plugin settings; `POST /apk-vm/settings`
accepts a `{ patch: { key: value } }` body, validates it (booleans, numbers
with min/max, enums) and persists it in `<dataDir>/.apk-vm/plugin-settings.json`.
Hot keys (autoStart, autoReinstall, frameFps, memoryGuard, maxInstances,
sharedResident, sharedSuspendAfterMs, sharedStopAfterMs, lockEnforcement,
lockControl) are applied in place; the remaining keys are reported in
`pendingRestart`. The response is `{ saved, applied, pendingRestart,
restartRequired, settings }`. The panel page also links to the plugin page in
the DSH plugin manager.

## Suggested agent instructions

```text
You can operate a rooted Android VM with the apk_vm tool.
1) Call info first; act only when state is ready.
2) Find controls with ui_dump/find_ui; click with tap_text or tap_selector (WebView DOM).
   Avoid blind device-pixel taps; screenshots are device pixels and the viewport is CSS pixels.
3) Use wait_for instead of sleeping and assert_text to verify results.
4) Pass instance when a task targets a specific VM; never steal another session's binding
   without explicit approval.
5) Do not type secrets into the guest; it is a rooted userdebug image.
6) On failure read the error and the activity log before retrying.
7) Call action=guide to re-read docs/AGENTS.md.
```

## Boundaries

- The guest runs `userdebug` with `adb root`: treat it like a rooted device owned by the user.
- The `apk_vm` tool is available to every agent in the profile and can install apps, inject
  input and run a root shell. Grant the same trust as a terminal on the guest.
- `/apk-vm/*` HTTP routes and WebSockets are same-origin and loopback-only by default;
  `allowRemote: true` is an explicit opt-in for remote adb / SSH proxy setups.
- No telemetry: the plugin only talks to the guest, the local DSH server, and — when you
  explicitly configure it — the user's SDK download or remote SSH host.
