# Changelog

## 0.18.1 — 2027-01-02

### Added

- **VM operator delivery contract** — turns the 2027-01-01 VM operator usage feedback
  (a real 26-minute `ui-visual-audit` delegation) into optional `vm_operator` arguments and
  host-only helper actions; existing calls keep working unchanged:
  - `artifactDir` (workspace-relative; default `.apk-vm/operator/<stamp>-<label>` when the
    session has a workspace): outputs land in the workspace. Screenshots use `screenshot {saveTo}`,
    reports use host-only `save_artifact {saveTo, content}`, and `artifact_manifest {dir}` writes
    `manifest.json` with `path / bytes / sha256`; the brief requires report names to match the
    files exactly.
  - `attachments` (≤ 20 host paths): text documents are inlined (12k chars each / 30k total),
    images are copied to `<artifactDir>/attachments/` plus a temp path for `push`, other files
    are listed with size/sha256.
  - `checklist` (≤ 30 items): the operator must answer every item in its `CHECKLIST:` section
    (covered / partially / blocked + evidence) and surface blocked items first (`BLOCKED:`).
  - `apk_vm {action: "operator_progress", summary, phase?, done?, total?}` — host-only progress
    checkpoint from the operator to its parent conversation (`ctx.subagents.sendMessage`),
    rendered as `[vm_operator progress] 3/5 (60%) · audit — …`; the main agent can steer with
    `send_message`.
  - Host-only `apk_vm` actions `save_artifact {saveTo, content}` and `artifact_manifest {dir}`
    (plus `operator_progress`) work without a VM handle or binding.
- `spike/vm-operator-test.mjs`: new section covering artifactDir, attachments, checklist,
  `save_artifact`, `artifact_manifest`, `operator_progress` and invalid-input guards.

### Docs

- `docs/AGENTS.md`, `README.md`, `README.zh-CN.md`: document the new `vm_operator` arguments,
  the operator progress channel and the host-only helpers.
- `docs/RELEASE-NOTES-0.18.1.md`.

## 0.18.0 — 2027-01-01

### Added

- **Usage-feedback round** — fixes the three interface details raised in the 2027-01-01 YuAgent
  usage report and adds the evidence / DOM helpers agents kept hand-rolling:
  - `tap_selector`, `webview` `click` / `wait_for` / `insert_text` now return **structured
    objects** (`{ ok, selector, tag, text, x, y, rect, viewport, method }`) instead of booleans,
    so DSH's output validator no longer rejects a successful click with
    `"value.result" must be an object`. A missing selector is a normal tool error
    (`CDP_SELECTOR_NOT_FOUND` / `CDP_SELECTOR_TIMEOUT`).
  - `webview list` returns `targets` with `index / targetId / title / url / type`; a string
    `webviewTarget` may match a target id **or** a unique substring of its title/url. `webview`
    `eval` summaries are capped at `maxChars` (default 4000, `0` = unlimited) and spill the full
    JSON to `resultPath` with `truncated` and `totalChars`.
  - `wait_for` accepts `testid`, `selector` (open shadow roots pierced) and `predicate` DOM
    conditions; gesture and click actions accept `settleMs` (0–5000).
  - `screenshot` adds `saveTo` + `hideKeyboard` and returns `savedTo` + `sha256`; `pull` adds
    `dest` / `saveTo` into the workspace (parent folders created); `logcat` adds
    `tag` / `keyword` / `regex` / `saveTo`; new `hide_keyboard` action; `info` adds
    `viewport: { cssW, cssH, dpr, deviceW, deviceH }` and `keyboard: { visible }`.
- `spike/feedback-0180-test.mjs`: hermetic regression suite for the CDP object contracts, tool
  schema/action surface and guide keywords; wired into `npm test`.

### Documentation

- `docs/AGENTS.md`, `README.md` and `README.zh-CN.md` document the result shapes, `saveTo`/`dest`
  evidence files, DOM waits, `settleMs`, `hide_keyboard` and `viewport`.

## 0.17.1 — 2027-01-01

### Fixed

- **`vm_operator` failed on a real DSH host** with
  `session event "subagent/descriptor" carries non-JSON-serializable data`. The dispatch to
  `ctx.subagents.startActivation` omitted the required durable `label` (the built-in
  `subagent` tool passes its `description` there) and a signal; the descriptor event therefore
  contained `label: undefined`. It now passes the short task label
  (`shortOperatorLabel(task, "<tool> task")`, max 80 chars) and always an `AbortSignal`
  (falling back to a fresh one when the tool call has none). The synthetic test runtime did not
  enforce the descriptor contract; `spike/vm-operator-test.mjs` now asserts both fields.

## 0.17.0 — 2027-01-01

### Added

- **VM operator subagent (`vm_operator` + `apk-vm-operator` preset).** Android work can be
  delegated to a dedicated operator subagent: the main agent states the requirement, the operator
  plans and runs the `apk_vm` steps in its own context, and returns a short report
  (`STATUS / DID / EVIDENCE / NOT_DONE / NEXT`). The main context keeps only the task, the
  dispatch record and the report.
  - New `vm_operator` tool: `task` (required), optional `instance`, `model` / `provider` /
    `reasoning_effort` (per-call route override, validated) and `name`. Non-blocking: it returns
    `{ kind: "activation", name, childId, preset, provider, label }` immediately; the report
    arrives as a normal subagent completion notice.
  - `cordis.patch.yml` now inserts the `apk-vm-operator` agent preset (`preset-apk-vm-operator`,
    order 20): specialized persona, restricted tool set (`tool-registry-native`
    `allow: [apk_vm]`) and the standard compaction plugins. The persona lives once in
    `lib/vm-operator.js`; `scripts/sync-operator-preset.mjs` regenerates the preset block
    (`--check` detects drift).
  - **Parent-binding inheritance:** an `apk-vm-operator` subagent resolves the VM owner through
    its `parentSession` chain to the main conversation, so `apk_vm` inside the operator shares
    the parent's binding, locks and activity attribution (activity records `operatorFor:
    <child session id>`). Ordinary subagents do not inherit and still get `vm-bound`.
    `operatorInheritBinding: false` gives operators their own binding instead.
  - Settings: `operatorEnabled` (default `true`, restart), `operatorInheritBinding` (default
    `true`, hot), `operatorMaxConcurrent` (1–8, default `1`, hot); advanced `operatorPreset` /
    `operatorToolName`.
  - Concurrency: a further dispatch while `operatorMaxConcurrent` are in flight fails with
    `EOPERATOR_BUSY` (with the current count); operators cannot call `vm_operator` recursively.
  - Requires DSH 0.4.0-rc.1+ (subagent runtime + agent presets). On older hosts the tool returns
    a clear error; direct `apk_vm` calls keep working.
- Design and open questions: `docs/DESIGN-vm-operator-subagent.md`.

### Compatibility

- Re-verified on DSH Desktop 0.4.0-rc.2 (the operator path uses `ctx.subagents`,
  agent presets and `tool-registry-native`). `engines.dsh` adds `>=0.4.0-rc.2`;
  `dsh.compatibility.dshReleases` adds `"0.4.0-rc.2+": "compatible"`.

## 0.16.2 — 2026-12-27

### Compatibility

- **DSH 0.4.0-rc.1.** Re-checked the plugin against the installed DSH Desktop `0.4.0-rc.1`
  runtime and the shipped upgrade guides relevant to its surfaces. No runtime code changes
  were required: the `dsh.client` static bundle (`immediately`, `dsh-client-ui-slots` /
  `dsh-client-locale` injection and `window.__ModuleLoader__.load`), the `main` /
  `sidebar.panellist` / `plugins.bundle.config` slots, `ctx.inject(['tools'])` registration
  (already declaring canonical `output`), `webServer.register` / `registerUpgrade` /
  `getOrigin` with `auth: 'anonymous'`, `locale.register` / `bind`,
  `workingDirectory.defaultDirectory`, and the `session/disposed` listener remain compatible.
  `engines.dsh` adds `>=0.4.0-rc.1`, `dsh.compatibility.dshReleases` adds
  `"0.4.0-rc.1+": "compatible"`, and a manifest regression test keeps those declarations linked.

## 0.16.1 — 2026-12-20

### Added

- **Feedback entry point.** The panel header has a **Feedback** button and the footnote a
  Feedback link; both open `https://github.com/yuxiaole-bili/dsh-apk-vm/issues/new/choose`.
  README / README.zh-CN gained a "Feedback and bug reports" section listing what to attach
  (plugin + DSH version, `/apk-vm/setup`, `/apk-vm/state` with personal paths redacted, the
  activity-log lines).
- **Periodic DSH compatibility review.** README documents the weekly re-check against new DSH
  releases: upgrade guides, the slots/services the plugin uses, `npm run check && npm test`.

### Compatibility

- **DSH 0.3.0-rc.4.** All `/apk-vm/*` HTTP routes and the WebSocket upgrade routes now declare
  `auth: 'anonymous'` explicitly: DSH 0.3.0 makes WebServer routes require an authenticated peer
  by default, which returned 401 for local scripts, CI and loopback API calls. The plugin's own
  loopback-only + Host/Origin guard is unchanged. `engines.dsh` adds `>=0.3.0-rc.4` and
  `dsh.compatibility.dshReleases` adds `"0.3.0-rc.4+": "compatible"`.

## 0.16.0 — 2026-12-06
- **Hot quick-boot switch and reversible AVD compression.** `quickBoot` now applies instantly from the plugin settings page (no reload); `POST /apk-vm/storage` gains `compress-avd`/`decompress-avd`, using the Windows NTFS `compact.exe` to shrink an AVD folder in place (transparent, reversible, no guest changes; measured 10.68 GB -> 4.45 GB, 2.4x, on the 720x1280 Android 14 image). New in this pass: `compact-userdata` rewrites the writable `userdata-qemu.img.qcow2` overlay with `qemu-img` (typically 10–20% smaller; the VM must be stopped and the previous overlay is kept as a `.bak-<stamp>` copy).
- **Shared userdata base (Windows).** `build-shared-base` turns a stopped data image into `<avdRoot>\_shared\base.qcow2`; with `sharedUserdataBase: true` new AVDs get a small copy-on-write `userdata-qemu.img.qcow2` overlay backed by it, so many instances share one data base. Requires `qemu-img` from the emulator directory; rebuild the base to ship app updates to every instance.

### Added

- **Configurable AVD root (`avdRoot`).** AVDs, snapshots, storage accounting and the emulator
  process can live on any drive (`avdHome` is accepted as an alias); moved AVDs are adopted by
  rewriting the `.ini` `path=` and pointing `avdRoot` at the new directory.
- **Data-partition and quick-boot controls.** `dataPartitionMb` caps the data partition for new
  AVDs; `quickBoot: false` stops saving quick-boot snapshots (less disk, slower starts). Both are
  available in the settings page and survive plugin reloads.
### Fixed

- Quarantined (corrupt) quick-boot snapshot sets are pruned to the newest copy per AVD instead of
  accumulating multi-GB `ram.img` copies (one AVD had grown to ~17 GB of stale snapshots).
- With `quickBoot: false`, a stopped VM now also drops the emulator's file-backed guest-RAM image
  (`snapshots/default_boot/ram.img`, ~2.5 GB for the 720x1280 image). The emulator writes it on
  every boot even with `-no-snapshot`/`-no-snapstorage`/`-feature -FastSnapshotV1`, so a de-quick-booted
  AVD kept the image until now; it is recreated on the next boot and pruned again on stop.
- `clean_storage corrupt-snapshots` keeps working for active AVDs and reports the freed bytes.
## 0.15.0 — 2026-11-30

### Breaking

- **The owner/lease/scope model is replaced by session bindings.** A VM has at most one binding:
  the DSH session driving it, or the resident `shared` default. `vm-busy`/`vm-takeover-required` are
  replaced by `vm-bound`/`vm-locked`/`vm-expired`; the `ownerScope` tool option and the panel scope
  selector are gone. `owner_status` / `claim_vm` / `release_vm` keep their names but now report and
  manage bindings, and the HTTP surface is `GET|POST /apk-vm/bindings` (`/apk-vm/ownership` is an
  alias). Clients send `x-apk-vm-session`; loopback clients may keep `x-apk-vm-role: admin`.

### Added

- Bindings persist in `<profile>/.apk-vm/bindings.json` and are restored on plugin start;
  `<profile>/.apk-vm/leases.json` is migrated once and renamed `leases.json.migrated-v1`.
- A 30-minute binding TTL (`bindTtlMs`) renewed by use; extra instances that lose their binding
  become orphans, are stopped, and are reclaimed after `orphanTtlMs` (2 h by default).
- Panel binding card (shared / this conversation / another session) with Claim / Release /
  Take over; conflicts render per-code messages and every binding change is journaled.

### Changed

- `lock_vm`/`unlock_vm` lock the binding; `vm-locked` now takes precedence over takeover.
- The default VM is shared until a session binds it (previously: first-come lease semantics).

## 0.14.2 — 2026-11-29

### Added

- In-place plugin settings: the settings page now persists values in
  `<dataDir>/.apk-vm/plugin-settings.json` instead of restarting the plugin
  through the DSH config editor.
- Hot settings: autoStart, autoReinstall, frameFps, memoryGuard,
  maxInstances, sharedResident, sharedSuspendAfterMs, sharedStopAfterMs,
  lockEnforcement and lockControl apply immediately, without restarting the
  plugin or the Android VM. The response reports `applied` /
  `pendingRestart` and the page tags each row `instant` or `after reload`.

### Changed

- The settings page no longer needs `configEditor` and no longer triggers a
  plugin reload for the hot keys; the remaining keys are stored and applied on
  the next reload.

## 0.14.1 — 2026-11-22

### Added

- Update checks in the panel: the page shows a banner when a newer release is
  on npm, with **Update now** / **Plugin settings** shortcuts that open this
  plugin's page in the DSH plugin manager.
- Plugin settings page: 13 runtime settings (autoStart, prewarm, frameFps,
  autoSetup, autoReinstall, memoryGuard, maxInstances, sharedResident,
  sharedSuspendAfterMs, sharedStopAfterMs, armTranslation, lockEnforcement,
  lockControl) can be edited from `plugins.bundle.config` and are saved
  through the DSH config editor (the plugin restarts to apply them).
- Host endpoints `GET /apk-vm/version` and `GET/POST /apk-vm/settings` with
  validation, min/max bounds and read-only reporting when the profile cannot
  edit plugin configuration.
- Full Chinese documentation: `README.zh-CN.md` (linked from the README).

## 0.14.0 — 2026-11-21

### Added

- **ARM translation (arm64-v8a APKs on x86_64 hosts).** `armTranslation: true` selects the
  Google APIs image (`system-images;android-34;google_apis;x86_64`), which ships Google's
  `libndk_translation.so` native bridge plus the `arm64-v8a` ABI, so arm64-only APKs install and
  run without bundling a proprietary blob. `apk_vm info` and `/apk-vm/state` report the guest
  `abilist`/`nativeBridge`/`armTranslation` state, and an APK whose native libraries match no
  guest ABI now fails with an actionable error that names this option. The AOSP `default` image
  remains the zero-config default.

## 0.13.0

### Added

- **Persistent VM leases and reserved dedicated VMs.** Leases are now persisted to
  `<profile>/.apk-vm/leases.json` and restored when the plugin starts, so a dedicated
  `conversation`/`project` VM stays reserved for its owner across DSH restarts instead of being
  handed to the first session that asks. Dedicated leases carry a `reservedUntil` deadline
  (`leaseReservationTtlMs`, default 24 hours); after it expires the VM can be claimed normally
  again.
- **Explicit and audited takeover.** A lease held by another owner now reports the owner short id
  and reservation deadline in `409 vm-busy` / `409 vm-takeover-required` responses. The panel shows
  the reservation, keeps a VM held by another owner read-only and offers a **Take over** button;
  admin mutations that are not an explicit takeover are rejected with `vm-takeover-required`
  (`x-apk-vm-takeover: 1`) instead of silently operating another owner's VM. Claim, release and
  takeover transitions are recorded in the activity journal with the previous and incoming owner.
- **`force` alias for `ownerForce`.** `apk_vm` accepts `force: true` as a synonym for
  `ownerForce: true`, so the error text and the actual parameter no longer disagree;
  `claim_vm`/`release_vm` report the previous owner on takeover.
- **Owner attribution in the activity journal.** Activity entries record `owner`
  (`key`, `label`, `scope`, `role`) — sanitized and redacted like every other field — so "who did
  what" stays visible when several conversations and the panel drive the same machine.
- **Resident shared default VM.** The default VM is never released or deleted. After
  `sharedSuspendAfterMs` idle (default 5 minutes) it suspends into its quick-boot snapshot (state
  `suspended`, about 6 seconds to resume) and after `sharedStopAfterMs` (default 1 hour) it is
  marked `stopped` with the snapshot and AVD kept. Tool calls, panel actions and video clients
  reset the idle timer and a later start resumes it on demand.
- **Storage accounting for crash debris and orphan AVDs.** `GET /apk-vm/storage` now reports
  quarantined `*.corrupt-*` snapshot backups, emulator crash dumps and a `reclaimableBytes`
  total. `POST /apk-vm/storage` gained `corrupt-snapshots` and `crash-dumps` actions (both
  require `confirm: true`), and the Storage card shows the reclaimable amount with cleanup
  buttons.
- **Confirmations for destructive actions.** `destroy_instance` now requires `confirm: true`,
  and the panel asks for a second click, so neither an agent nor a mis-click can delete an
  instance AVD and its data by accident. The instance DELETE route also rejects requests
  without `?confirm=1`.
- **VM operation locks.** `lock_vm` / `unlock_vm` (and `POST /apk-vm/ownership` actions
  `lock`/`unlock`) turn the caller's lease into a hard lock: while locked, every mutating
  request from another agent or the panel is rejected with `409 vm-locked`; `ownerForce` and
  takeover do not break a lock, and only the lock owner (or a local admin unlock) can control
  the VM. Locks are persisted in `leases.json` and the panel shows Lock/Unlock. Two configuration
  keys tune the policy: `lockEnforcement` (`all` | `agents` | `off`) and `lockControl`
  (`all` | `user`).

### Changed

- Panel claim/release no longer forces by default: `POST /apk-vm/ownership` only forces when the
  request body sets `force: true`, and every owner change is journaled.
- **Bounded tool waits.** An action that has to boot the VM fails after about 120 s (explicit
  `start`: 180 s, override with `timeoutMs`) with an actionable error instead of blocking for the
  1200 s boot timeout; the VM keeps booting, so a later call can observe it ready, and
  `maybeAutoStart` skips a VM that is in a crash loop.

### Fixed

- A reserved lease could be silently taken over by another session or by the admin panel without
  an explicit takeover request.
- Leases lived only in memory and disappeared on plugin reload, which let dedicated VMs be
  re-assigned after a DSH restart.
- An explicit `claim_vm` could leave implicit tool calls on the previously assigned VM: claiming
  the default VM now updates the session mapping for the conversation, project and shared scopes,
  so the next call without an `instance` argument resolves to the VM that was just claimed.
- The activity journal recorded the requested instance id (falling back to `default` when omitted)
  instead of the VM that actually served the call, which hid such mismatches from the log.

- A `ReferenceError: recordOwnershipAction is not defined` broke takeovers started from
  `apk_vm` tool calls and the `/apk-vm/ownership` HTTP route (the journal helper was defined
  inside the route mount scope). The helper now lives at plugin scope, so takeovers are
  recorded again.
- The Windows emulator can crash (status `0xC0000005`) while writing or shortly after writing a
  quick-boot snapshot. Snapshot saves are tracked now: a `start` that arrives during a save
  waits for it to finish, a crash that follows a save disables further quick-boot saving, and
  the partially written snapshot is quarantined and the boot retried once as a cold boot.
- An incomplete quick-boot snapshot (tiny `ram.bin` or a half-written `snapshot.pb`) is now
  quarantined before launch and the plan uses `-no-snapshot-load` for a cold boot, so a broken
  snapshot can no longer crash the emulator in a restart loop.
- **Crash-loop breaker.** Three non-zero emulator exits within 15 minutes pause automatic
  recovery/auto-start and disable snapshot saving, with the reason written to the state error
  and logTail; inspect the emulator log/crash dump, then start the VM manually.

## 0.12.5

### Added

- **Download reliability for zero-config provisioning.** Every provisioning step now retries
  transient network/command failures (`setupRetries`, default 3, exponential backoff via
  `retryDelayMs`), and a 45 s no-progress watchdog aborts stalled downloads instead of hanging.
  The JDK archive resumes from a `.partial` file with HTTP Range and is re-verified against the
  SHA-256 on every attempt; the command-line-tools download now streams with a stall timeout,
  size bound and optional checksum (`commandLineToolsUrl` / `commandLineToolsSha256`) and can be
  pointed at a mirror; `sdkmanager` accepts mirror/proxy settings (`sdkManagerArgs`,
  `sdkManagerEnv`, `networkProxy`); a cumulative free-disk budget (`minFreeDiskBytes`, default
  6 GB) is checked before provisioning starts. Retries surface `attempt` and `nextDelayMs` in
  `autoSetup.detail`, and the Environment card shows "retry n/m in Ns" while backing off.
- **Memory-aware instance management.** New `lib/memory.js` reads host RAM and derives the
  effective instance cap (`memoryGuard`, `hostReserveMb` 4 GB, `estimatedVmMb` 3 GB, clamped to
  1–8), exposed as `memory` on `GET /apk-vm/state`, `/apk-vm/emulators` and
  `GET /apk-vm/instances`, and on the `apk_vm` `list_instances` action. Creating/starting a local
  VM on a low-memory host fails with an actionable error instead of swapping the machine to
  death; `memoryPressureReap` (default) stops the least-recently-used idle local VM first. The VM
  instances card shows host RAM, the effective cap, the preset and the per-VM RAM/vCPU profile.
- **Lite mode.** `vmPreset: lite` shrinks the default AVD and extra instances to 1 GB guest RAM,
  2 vCPU, SwiftShader GPU and a 720×1280 / 30 fps H.264 stream (1 fps PNG fallback), for 8–16 GB
  hosts.
- **Wedged-guest recovery.** A device that adb still lists but whose guest shell stops responding
  is detected after two consecutive boot-probe timeouts, killed through the emulator console (and
  its process tree), its broken snapshot is quarantined, and the instance is cold-started once
  instead of staying `booting` forever. `_refresh()` no longer flips between `starting` and
  `stopped` while a boot wait is in flight, and the instances card gains a Start button for
  stopped VMs.
- **Chinese changelog.** `CHANGELOG.zh-CN.md` mirrors the 0.12.x entries of the English
  changelog (the pre-0.12 history stays English-only in `CHANGELOG.md`) and release notes now
  carry a Chinese summary; the release checklist requires keeping it in sync.

## 0.12.4

### Fixed

- **Hypervisor detection regression from 0.12.3.** A refactor of the boot-speed
  bookkeeping dropped three constructor initialisers (`_accelAvailable`,
  `_snapshotSave`, `_lastLaunchArgs`). `_accelAvailable` stayed `undefined`, so
  `_detectAcceleration()` short-circuited on `!== null` and returned
  `undefined`; every start then failed with a bogus "No usable CPU hypervisor
  (AEHD/WHPX) was found" error even on hosts where `emulator -accel-check`
  reported AEHD/WHPX usable. The fields are restored, and
  `spike/snapshot-recovery-test.mjs` now asserts their initial values and that
  `_detectAcceleration()` returns a boolean, so this regression cannot silently
  ship again.

## 0.12.3

### Added

- **Agent playbook.** [`docs/AGENTS.md`](docs/AGENTS.md) ships with the package and is readable
  at runtime with `apk_vm` action `guide` (or `GET /apk-vm/guide`); the tool description,
  README and docs link to it. The guide covers the standard loop, the action map,
  device-pixel vs CSS-coordinate rules, WebView/CDP usage, instances and remote sessions,
  error recovery and safety boundaries.

- **Forced onboarding for new conversations.** The first `apk_vm` call in a new conversation
  now returns `docs/AGENTS.md` once (`result.guideRequired: true`) and executes nothing; repeat
  the call after reading it. `action=guide` stays available at any time.
- **Shared vs dedicated VM guidance.** The guide and README explain that the default instance is
  a shared, short-lived device, recommend claiming a dedicated VM for long-lived debugging, and
  note that entering the shared VM from another conversation resets the guest to its home screen
  (`input keyevent KEYCODE_HOME` + keyguard dismissal).
- **Quick-boot snapshot self-healing.** A snapshot that crashes the emulator on restore (Windows
  access violation `0xC0000005`) or that looks partially written (`snapshot.pb` much newer than
  `ram.bin`) is quarantined automatically, retried once as a cold boot, and rebuilt; the
  quarantine path is exposed as `status().snapshotRecovery`.
- **Named VMs and per-conversation auto-selection.** Every instance (including `default` and
  remote sessions) can carry a persisted display name (`<profile>/.apk-vm/instance-names.json`);
  rename with `apk_vm` action `rename_instance`, `POST /apk-vm/instances {"action":"rename",…}`
  or the panel Rename button. The panel follows the current conversation and selects the VM
  whose lease belongs to the active session instead of always showing the shared default.

### Changed

- **DSH compatibility metadata.** `package.json` now declares `engines.dsh`
  (`>=0.2.1-rc.3 || >=0.2.2-rc.1`) and `dsh.compatibility.dshReleases` (`0.2.1-rc.3+`,
  `0.2.2-rc.1+` → `compatible`), so the plugin manager and market can verify supported DSH
  releases before install/activation instead of failing at runtime. README now has a
  "Supported DSH versions" section (tested: DSH Desktop 0.2.1-rc.3 and 0.2.2-rc.3) and
  `docs/SUBMISSION.md` lists the same tested matrix.

## 0.12.2

### Fixed

- **Panel version chip reported `v0.11.1`.** `client.js` kept a hand-maintained `CLIENT_VERSION`
  constant that was never bumped after 0.11.1, so the header pill showed the wrong version on
  0.12.0/0.12.1 even though the host reported the correct `pluginVersion`. The chip now prefers
  the host-reported version, the constant is set to `0.12.2`, and `scripts/check-version.mjs`
  (run by `npm run check`) fails the build when `CLIENT_VERSION` and `package.json` disagree.

## 0.12.1

### Added

- **Remote VM multi-session.** Remote hosts are now first-class VM sources: profiles live in
  `<profile>/.apk-vm/remote-profiles.json` (validated, no key contents), `RemoteSessionManager`
  can run several sessions concurrently (`remoteMaxSessions`, default 4), each with its own AVD,
  adb tunnel, H.264 stream and instance id. New helpers: `RemoteProfileBook`,
  `RemoteSessionManager`, `normalizeExtraEmulatorArgs`, `parseRemoteListeningPorts`;
  `lib/remote-instance.js` implements the remote instance surface. Remote `disconnect` now kills
  the remote emulator through `<sdkRoot>/platform-tools/adb` (fixed: non-interactive SSH PATH
  often has no adb). Covered by `spike/remote-test.mjs` (45 checks) and
  `spike/remote-instance-test.mjs` (23 checks).
- **Emulator inventory.** `GET /apk-vm/emulators` merges local AVD/device state with every saved
  remote host (`lib/emulator-inventory.js`, one SSH round trip per host) plus the panel
  "Available emulators" card.
- **Virtual camera.** Camera back/front modes and `-virtualscene-poster` posters, managed by
  `GET/POST /apk-vm/camera`, the panel Media card, or `cfg.camera` (`lib/media.js`).
- **Virtual microphone.** Mic modes `off` / `host` / `file`; file mode loops audio into a
  virtual PulseAudio source (null-sink + remap-source) and is available on Linux and remote
  hosts; managed by `GET/POST /apk-vm/mic`, the panel Media card, or `cfg.mic`.
- **Remote VM host over SSH (远端虚拟机).** `/apk-vm/remote` now turns an SSH-reachable host
  into the VM proxy instead of only opening a bare tunnel: it forwards a loopback port to the
  remote emulator's adb port, runs `adb connect` and attaches the device to the normal
  boot-wait/H.264/input/debug path. `launch: true` starts a fixed headless emulator
  (`-no-window -no-audio -no-boot-anim -gpu swiftshader_indirect`) on the remote host over the
  same connection, and `disconnect` can stop it again. The validated profile (host/user/ports/
  AVD; no key material) is persisted under `<profile>/.apk-vm/remote-profile.json`, the panel
  card prefills from it and polls the tunnel/launch state every two seconds. New helpers in
  `lib/remote.js` and a rewritten `spike/remote-test.mjs` (27 checks: validation/injection
  safety, fixed command builders, profile store, bounded `runSshCommand`, route round-trip).

### Changed

- New plugin icon (`icon.svg`, 36×36): layered screens in lemon/grass-green and violet, replacing
  the thin `currentColor` glyph that rendered nearly invisible on dark tiles.
- Refreshed the demo screenshots from the 0.12.0 panel UI (main panel, Activity card, guest,
  Environment, APK files and Rooted debug cards). Private host details — the Windows user name,
  real APK names/paths and the assistant avatar — are masked with Gaussian blur.

### Removed

- `docs/screenshot-sidebar.png`: replaced by the refreshed panel and card screenshots.

## 0.12.0

WebView read-out, remembered APKs and zero-config first run.

`webviewAction=eval` now returns real values, APKs installed through the plugin survive a guest
reset, and the plugin can provision its own JDK / Android SDK / system image / AVD on first use.

### Added

- **JSON-safe `webviewAction=eval`.** The CDP evaluation path now returns `result.value` for
  ordinary JSON values and, for objects that do not survive JSON by value (`DOMRect`,
  `MediaQueryList`, class instances), a JSON-safe property snapshot built from own properties and
  prototype getters. A compact preview of the value is appended to the tool summary, so reading
  `getBoundingClientRect().width` or `matchMedia("(pointer: coarse)").matches` no longer needs a
  screenshot. Statement blocks fall back to plain CDP evaluation (no property snapshot; the
  result is whatever the runtime returns, often `null`). New helpers
  `isSingleJsExpression`, `jsonSafeEvaluateExpression`, `previewJsValue` and
  `CdpSession.evaluateJson`; covered by five new cases in `spike/cdp-test.mjs` (17 total).
- **Remembered APKs / auto-reinstall.** Installs through the tool or the panel are recorded in
  `<profile>/.apk-vm/installed-apps.json`; uploaded APKs are archived under
  `<profile>/.apk-vm/apks` (newest 10). When the guest no longer has a remembered package (after a
  quick-boot snapshot reset, an AVD recreation or a plugin/emulator upgrade), the plugin
  re-installs it on the next boot and journals the pass as a `source: system` activity entry.
  Config: `autoReinstall` (default `true`). New `lib/installed-apps.js` and
  `spike/installed-apps-test.mjs` (9 hermetic checks).

### Changed

- `webviewAction=eval` now accepts a single expression and reports the value; the old
  statement-style fallback is unchanged.
- Multi-instance installs (HTTP and tool) also remember the APK under that instance id.

### Fixed

- `webviewAction=eval` returned `null` for `DOMRect`/`MediaQueryList` and other non-by-value
  values; it now returns a readable snapshot.

### Historical: planned 1.0.0, shipped as 0.12.0

> These notes were written for a 1.0.0 cut that was renumbered to 0.12.0 before
> release. They are kept here for history, so no 1.0.0 that never shipped appears
> between the 0.12.0 and 0.11.1 sections.

Observability and reliability release: a local Agent activity journal, hardened device
interactions, and a first-class zero-config provisioning chain.

#### Added

- **Agent activity log.** Every `apk_vm` tool call and every mutating panel/HTTP request is
  journaled locally as JSONL under `<profile>/.apk-vm/activity` (override with `activityDir`);
  entries carry `source: tool|http` and a screenshot is attached to mutating actions. New
  `GET /apk-vm/activity` (list + stats, filterable by source / action / instance / result),
  `GET /apk-vm/activity/<id>`, `GET /apk-vm/activity/<id>/shot` and
  `POST /apk-vm/activity/clear`. The sidebar gains an **Activity** timeline card with
  filters, lazy thumbnails, a full-image overlay and confirm-to-clear. Journal and screenshots
  stay on this host; nothing is uploaded (typed text is stored as a character count, not its
  content). New `lib/activity-log.js` (ring-pruned at 1000 entries / 250 MB by default).
- **Device resilience and recovery** in `lib/android.js`: bounded-budget `screenshot()` with
  health probes and structured error codes (`EDEVICE_UNRESPONSIVE`, `ESYSTEM_SERVER_DEAD`,
  `ESURFACEFLINGER_DEAD`, `ESCREENSHOT_TIMEOUT`, …) plus opt-in one-shot reconnect/reboot
  recovery; `uiDump()` WebView text salvage (`/dev/tty`, `--compressed`, `adb pull`, synthetic
  text nodes); root execution helpers (`shell(…, { forceRoot: true })` with `su` fallback,
  `readRootFile` / `writeRootFile` / `readAppDataFile` / `writeAppDataFile` /
  `writeSharedPrefs`); opt-in tap verification (before/after frame hash + jitter retry);
  clipboard-paste fallback for non-ASCII `text`; automatic guest default-route repair after an
  `isolated → shared` switch or an env restore; `probeHealth()` / `recoverDevice()` watchdog/ANR
  classification; opt-in appops preservation across `installApk()`.
- **Provisioning hardening** in `lib/jdk.js` / `lib/autosetup.js`: bundled known-good Temurin
  `17.0.21+9` checksum table (including macOS arm64) used when the Adoptium API is unreachable;
  resumable downloads with verified-archive reuse and HTTP `Range`; download-candidate probes and
  per-candidate timeouts (a blocked GitHub host can no longer stall the chain); 3 GB free-disk
  precheck; cross-process `<jdkRoot>/.lock` guard; `jdkVersion` pin; live download progress
  (`detail.progress`) in the panel; host-arch default system image (`arm64-v8a` on arm64 hosts).
- `examples/agent-workflow.mjs` — a six-step, copy-pasteable Agent workflow (state → install →
  UI tree → tap → assert → screenshot → activity timeline → device identity).
- `scripts/make-demo-gif.mjs` — dependency-free GIF89a encoder for guest screencap frames, plus
  `docs/demo.gif` (28 s: home → sample APK installed and driven through the HTTP API → 60 fps
  animation). `docs/DEMO.md` documents how to reproduce it.
- WebView control docs and examples now point at `webview`/`tap_css`/`tap_selector`
  as the preferred path for DOM content.

#### Changed

- `sdkmanager` installs (`installSystemImage`, `installSdkPackages`) always pass
  `--sdk_root=<sdkRoot>`, so a `sdkmanager` found elsewhere on `PATH` cannot install into the
  wrong SDK. `bootstrapSdk` already did this.
- The Environment report includes `javaHome` / `javaPresent`, the auto-setup state and the
  activity routes; the panel adds a Java row, auto-setup progress percent/bytes, and the Agent
  activity card. Hypervisor hints are host-architecture neutral.
- README/docs are now 1.0.0: new sections for the activity log and for multiple instances,
  physical devices and snapshots; expanded troubleshooting for the fixes above; macOS/arm64
  image selection documented; demo media checked in.

#### Fixed

- `adb` tool action failed with `Cannot access 'api' before initialization` on every call — the
  tool API is now resolved lazily per action.
- Auto-start after first-use provisioning now uses a dedicated one-shot kick, so a partially
  configured host that attempted a start before provisioning finished still boots once the
  environment reports `ok`.
- `storage` tool action failed with `storageSdkRoot is not defined` — the helper is hoisted into
  the `apply()` scope shared by the route and the tool.
- Tool failures now return JSON-safe `{ ok: false, summary, result }` errors instead of throwing
  non-round-trippable exceptions.
- `push` reported a misleading "local file not found under an allowed root" for files that exist
  but sit outside the configured roots, or for paths on case-insensitive filesystems. Paths are
  realpath-canonicalized, and "outside the allowed roots" (with the resolved roots and a `roots`
  config hint) is now distinct from "file not found".
- Screenshots could block for the full 180 s budget when the guest `SurfaceFlinger` /
  `system_server` had wedged, with no hint or recovery path. They now fail fast with a
  structured, actionable device error and an opt-in recovery hook.
- `ui_dump` / `inspect_ui` returned almost no text for WebView-hosted content on some images;
  the dump is now supplemented from guest-side `uiautomator dump`/`adb pull` text nodes.
- `shell` ran as the unprivileged `shell` user even when the VM reported `root: true`; root
  helpers now make `su` usage explicit (app-data writes still need the app's SELinux category,
  which is documented).
- Taps on WebView buttons could be silently lost; callers can opt into verification (frame hash
  diff + ±1 px retry). Non-ASCII `type_text` that reached the IME but not a WebView field falls
  back to clipboard paste.
- After switching an isolated VM to shared networking (or restoring a snapshot created in shared
  mode) the guest could be left without a default route and apps reported `ENETUNREACH`; the
  default route is now repaired in the background.
- Reinstalling an APK could reset the "install unknown apps" appops flag; `installApk()` can now
  snapshot and restore allowed appops (opt-in).
- `autoSetup` could hang for the full download budget on a blocked GitHub host; candidate probes
  and per-candidate timeouts plus the known-good JDK table make it fail over instead.
- macOS arm64 provisioning selected the x86_64 image; it now defaults to `arm64-v8a`.

- `GET/POST /apk-vm/camera` accepted poster paths that did not exist; save/apply now reject
  missing or unreadable `-virtualscene-poster` files with the offending poster name and path
  instead of failing later on the next emulator launch.

##### Zero-config first run

##### Added

- **Automatic environment provisioning (`autoSetup`, default `true`).** The first
  `GET /apk-vm/state` or `GET /apk-vm/setup` request — opening the panel, or an Agent's first
  `apk_vm` call — starts a background chain when the environment is incomplete: download a
  portable **Temurin JDK 17** from Adoptium (SHA-256-verified), bootstrap the Android SDK
  command-line tools and accept licenses, install `platform-tools`/`emulator`/`build-tools`/
  `platforms`, install the configured system image, and create the AVD. The existing
  `autoStart` flow then boots the VM. A cold machine downloads roughly 2.5 GB; set
  `autoSetup: false` to keep setup manual.
- New `lib/jdk.js`: `findManagedJdk()` / `ensureJdk()` — Temurin 17 download with checksum
  verification, retry-friendly archive reuse, cross-platform extraction, and a managed JDK root
  (`~/.dsh/apk-vm/jdk`, override with `jdkRoot`).
- JDK download mirror fallback: when the GitHub-hosted Adoptium asset is unreachable (common on
  mainland-China networks), the archive is fetched from the built-in Tsinghua mirror — or the
  `jdkMirror` config / `DSH_APK_VM_JDK_MIRROR` env override — and still verified against
  Adoptium's published SHA-256 checksum.
- New `lib/autosetup.js`: single-flight orchestrator with per-step progress, cancel and retry;
  exposed as `autoSetup` on `GET /apk-vm/setup`, `POST /apk-vm/setup`
  (`action: auto-setup` / `cancel-auto-setup`), `/apk-vm/state` and the `apk_vm` `info` result.
- `GET /apk-vm/setup` now reports `javaHome` / `javaPresent`; the Environment card shows a Java
  row plus live auto-setup progress with cancel/retry.

##### Changed

- `findJavaHome()` also looks in the plugin-managed JDK directory and `extraJavaHomes`, so
  `sdkmanager`/`avdmanager` work without a system-wide JDK or `JAVA_HOME`.
- When provisioning finishes, the VM and the instance manager adopt the freshly detected SDK,
  emulator and AVD paths (without overriding explicit config), then boot once through the normal
  `autoStart` flow — a cold install goes from zero to a running VM without extra clicks.
- First-run documentation is now install → open the panel → automatic provisioning → VM start.

##### Fixed

- The Environment card could stay empty on exactly the machines that needed setup: a
  `GET /apk-vm/setup` payload with `ok: false` was treated as a failed request. It now renders
  the report and exposes the manual and automatic setup actions from there.
- The privacy scanner also matches non-ASCII workspace paths written with `/` (not only `\`),
  gained an `--untracked` mode for scanning uncommitted files, and two host-specific example
  paths in comments plus a test fixture were made host-neutral.

## 0.11.1

Clipboard/text tools no longer need a panel to already have a control stream; network proxy has an alias.

### Fixed

- `clipboard_get` / `clipboard_set` and Unicode `type_text` now start the scrcpy control
  stream on demand when no panel client is connected, then release it through the normal
  idle timer. Clipboard reads time out with `504` instead of misreporting a stale stream
  as a missing one (`409`).
- `action=network, networkAction=proxy` is accepted as an alias for the top-level `proxy`
  action, including `enabled:false` / `clear:true` to disable it.

## 0.11.0

WebView/CDP control, reliable tool JSON, CSS-coordinate input, Unicode typing and reboot-safe network state.

### Added

- **Native WebView control over Chrome DevTools Protocol.** New `lib/cdp.js` discovers
  `webview_devtools_remote` sockets through adb, forwards them on loopback, and exposes
  `webview list|eval|click|wait_for|insert_text|info`. Selectors support ordinary CSS and
  `testid:VALUE` for `[data-testid="VALUE"]`, including nested **open** shadow roots.
  Each Agent call owns a short-lived CDP connection; targets are sanitized and WebSocket URLs
  are never returned to the model.
- `tap_css` clicks by CSS viewport coordinates, applying `info.coordinateMap`
  (`device = round(css * dpr) + offset`) so callers do not hand-calculate a status bar.
- `tap_selector` resolves a DOM selector to a CDP mouse click.
- `type_text` sends UTF-8/Unicode text through the existing scrcpy control stream (Chinese,
  emoji and other non-ASCII input no longer depend on ADBKeyboard).
- `wait_for` supports selector, HTTP, UI-text and seconds conditions with polling instead of
  blind sleeps.
- `screenshot` accepts `overlay:true` (and `/apk-vm/debug/screenshot?overlay=1`) to draw
  UIAutomator interactive-node boxes on the PNG and return the matching boxes.
- `networkAction=reverse-add|reverse-remove|reverse-list` manages guest→host `adb reverse`.
- `networkAction=validate` reports Android's `VALIDATED`/`INTERNET` state and gives a clear
  WebView hint when the captive-portal probe has not passed.
- `networkInfo` now includes reverse forwards and connectivity validation.
- `env_snapshot` and `env_restore` capture/re-apply network mode, proxy, DNS intent, hosts and
  forwards. `reboot` schedules this automatically after `sys.boot_completed`.
- `adb` runs a raw adb argv and returns structured `stdout`/`stderr`/`exit`.
- `info` now reports adb path, external-device flag, physical/override size, density, `dpr`,
  stable-inset status bar, rotation and a ready-to-use coordinate map.

### Fixed

- `apk_vm` no longer returns invalid/lossless-JSON errors: `lib/json-safe.js` normalizes
  `undefined`, `NaN`/`Infinity`, bigint, Buffer/TypedArray, Date, Error and cyclic values before
  every tool result.
- Tools relying on scrcpy can type Unicode without changing the input protocol.

## 0.10.2

Panel administrator mode and owner-header compatibility.

### Added

- The human Web panel is now an **administrator** owner: it may operate any VM even when an
  Agent conversation holds the lease. Admin requests bypass the `409 vm-busy` guard but do not
  steal or refresh the agent lease.
- `x-apk-vm-role: admin` is accepted only from loopback requests; non-loopback callers are
  downgraded to `user`. `ownerStatus`, `ownerLabel` and the panel usage card expose the role.

### Fixed

- Browser `fetch` no longer rejects the panel owner label with `String contains non
  ISO-8859-1 code point`; labels and workspace paths are percent-encoded and decoded on Host.
- Panel **Claim** / **Release** actions force ownership for the local admin, so the human can
  recover control of a VM held by an Agent.

## 0.10.1

Fix panel requests failing with non-ISO-8859-1 header values.

### Fixed

- Percent-encode the panel owner label before sending it as `x-apk-vm-label`, so Chromium
  `fetch` no longer rejects requests with `String contains non ISO-8859-1 code point`.
- Decode percent-encoded owner HTTP headers/query values on the Host, including Chinese
  workspace paths and labels.

## 0.10.0

VM ownership and dedicated conversation/project VMs.

### Added

- **Renewable VM owner leases** — each conversation owns the VM it drives; a second conversation
  gets its own instance instead of silently taking over the default VM.
- **Ownership scopes** — `shared` (first come), `conversation` (dedicated per DSH session), and
  `project` (dedicated per workspace). Leases expire after 30 minutes and renew on `apk_vm`
  calls that route to the VM.
- **Conflict protection** — an explicit foreign `instance` returns `vm-busy` with the current
  owner; `ownerForce=true` is an explicit takeover.
- **Agent actions** — `owner_status`, `claim_vm`, `release_vm`, plus `ownerScope` / `ownerLabel`
  on normal VM actions.
- **HTTP API** — `GET|POST /apk-vm/ownership` (`status`, `claim`, `release`, `touch`); owner
  metadata in `GET /apk-vm/state` and `/apk-vm/instances`.
- **Panel display** — the VM instances card shows the current owner and ownership scope.
- **Panel usage card** — human-readable owner label plus Claim / Release buttons and a
  `shared` / `conversation` / `project` scope control; mutating panel HTTP requests carry
  the matching owner headers.
- **HTTP owner validation** — state-changing `/apk-vm/*` requests return `409 vm-busy` with
  the current owner when their `x-apk-vm-owner` header does not match; GET routes stay open.
  The panel also sends `x-apk-vm-scope` / `x-apk-vm-session` / `x-apk-vm-workspace` /
  `x-apk-vm-label`, and a matching owner header auto-claims a free VM.
- **Automatic release** — the `session/disposed` Host event releases every lease held by a
  closed conversation, with the lease TTL as fallback.
- **Readable labels** — `ownerLabelFor()` now shows `对话 …`, `项目 <folder>` or `共享 …`
  instead of a raw key.
- **Port presets** — one-click Metro 8081, HTTP 8080, Frida 27042 and DevTools 9222 forwards.

## 0.9.0

App-operation Skills and the Control Codebook.

### Added

- **App-operation Skills** — record a semantic navigation once, then replay it fast to a target
  page for tests. Skills embed their own Control Codebook, so they keep working when UIAutomator
  node order changes. Stored under the workspace `.apk-vm/skills/` directory.
- **Control Codebook** — numeric (`A01`) and semantic (`LOGIN_BTN`) codes plus aliases, matched
  by structural features (`resourceId`, `text`, `textAny`, `contentDesc`, `className`,
  `clickable`, `enabled`, bounds ratio) with deterministic ambiguity errors.
- **Image features** — optional PNG dHash plus average/dominant colour for icon-only controls;
  `control_features` returns a ready-to-save entry with a human image name.
- **Agent actions** — `skill_list/get/save/delete/start/stop/cancel/run/codebook` and
  `control_ui/features/codebook/tap/input/long_press/swipe/assert/wait/launch`.
- **Panel Skills card** — start/stop recording, name a target code, run or delete a Skill.
- Pure-Node PNG decoding for the image features, so there are still no runtime dependencies.

### Notes

- Skills use UI automation only; arbitrary in-app function invocation is intentionally not
  supported.
- Runtime `snapshotId` numbers are not persisted in Skills. Codebook codes are the stable
  interface.

## 0.8.1

Remote VM over SSH.

### Added

- **SSH adb tunnel** for a remote Android VM: forward a local loopback port to the remote
  emulator's adb port with `ssh -N -L`, then attach the normal adb device. The key path is
  supplied per connection and never stored.
- Remote SSH card with host/user/key/remote-port fields, connect/disconnect state, and automatic
  tunnel cleanup when the plugin unloads.

### Notes

- SSH forwarding requires an SSH server and an adb port reachable from that server
  (for example an emulator started with its console port forwarded).
- The remote host/user/key are not persisted.

## 0.8.0

Sidebar workspace, APK debugging, network and regression tools.

### Added

- **Collapsible tools aside**, **expand/full-window**, **in-app floating VM window**, remembered
  expand state, double-click expand, keyboard `Esc` restore and a dedicated close button.
- **Multi-instance grid** with frame thumbnails and one-click instance switching.
- **Stream quality presets** (540p/30, 720p/60, 960p/60) that restart only the scrcpy session,
  a quick rotate control, first-boot hint, and stale-client/version warning.
- **One-click environment setup** for SDK tools, system image and AVD creation with explicit
  download confirmation; single-step setup actions remain available.
- **APK quick actions**: launch installed app, validated deep links, grant/revoke permissions,
  plus existing stop/clear-data/uninstall. `.aab` uploads convert through bundletool when available.
- **Named VM snapshots**: save, restore and delete per-AVD snapshots.
- **Passive clipboard**: explicit “copy device clipboard to host” and “paste host clipboard to
  device” actions; no polling, listeners or background sync.
- **HAR network panel**: load a HAR exported by an external proxy/DevTools, summarize status
  classes/bytes/domains and inspect up to 500 requests with bounded fields.
- **UI check/visual baseline**: run UIAutomator assertions and SHA-256 screenshot baselines,
  return a JSON/Markdown report, and copy a `curl` for HAR entries.
- **Remote adb host:port input** for attached network devices.

### Notes

- AAB conversion requires `bundletool` (executable, `BUNDLETOOL_JAR`, or a jar in the repo/tools dir).
- Visual regression is exact-byte baseline comparison; it does not ship a pixel-diff image library.
- Clipboard remains passive by design; there is no automatic sync.

## 0.7.0

Sidebar usability and streaming controls.

### Added

- **Expand / restore button** in the VM panel header. It turns the panel into a
  full-window overlay so a narrow `dsh-better-sidebar` tab can show a large phone screen;
  press Escape or click the button again to restore the sidebar layout. The last state is
  remembered, double-clicking the phone toggles it, and the overlay has a dedicated close button.
- **Collapsible tools aside** in the embedded sidebar: APK/debug cards are hidden by default
  so the phone gets the available height; a Tools button reveals them.
- **Stream quality presets** — Low 540p/30, Balanced 720p/60, High 960p/60. Changing the
  preset restarts only the scrcpy session and lets the panel reconnect.
- Quick **rotate** and **first-boot hint** in the stage controls.
- **Version and stale-UI warning** — the header shows the client version, and a
  client/host version mismatch offers a Reload UI action.
- **APK quick actions** — launch an installed app, open a validated deep link, grant/revoke a
  permission, plus the existing stop/clear/uninstall controls.
- **One-click environment setup** — an explicit button chains SDK tools, system image,
  AVD creation and VM start; the click confirms downloads even when global auto-download is off.
- **Passive clipboard** — host clipboard is read/written only when the user clicks
  “paste host clipboard” or “copy device clipboard”. No polling or background sync.

## 0.6.2

Sidebar usability.

### Added

- **Expand / restore button** in the VM panel header. It turns the panel into a
  full-window overlay so a narrow `dsh-better-sidebar` tab can show a large phone screen;
  press Escape or click the button again to restore the sidebar layout.
- The overlay hides the APK/debug aside, keeps the H.264 stream and input controls, and
  reuses the existing canvas/WebSocket session (no second stream).

## 0.6.1

Network panel completeness.

### Added

- Network card pcap path input and apply action (capture starts on the next emulator start).
- `setTcpdumpPath` API/tool wiring for per-instance pcap configuration.

### Fixed

- Clearing the hosts list now unmounts the `/etc/hosts` bind mount instead of leaving the last
  entries active until reboot.

## 0.6.0

Network controls.

### Added

- Port forwarding management (`forward-add` / `forward-remove`) over adb, with a host-port →
  guest-port list and optional `shared` rules.
- Custom DNS servers via the emulator `-dns-server` launch flag (restart required) and guest
  `/etc/hosts` injection through a root bind mount, reapplied after boot.
- Proxy connectivity test from inside the guest (`ping` + toybox `nc`), and current proxy
  display in the Network card.
- Per-instance network mode:
  - `isolated` (default QEMU-NAT isolation)
  - `shared` (host-mediated TCP sharing through shared port forwards)
- Optional emulator pcap capture (`-tcpdump`) with `GET /apk-vm/network/pcap` download.
- Network card UI for forwards, DNS, hosts, mode, test, and pcap; `apk_vm` action `network`.
- Per-instance network route: `/apk-vm/instances/<id>/network`.

### Notes

- Shared mode is host-mediated TCP sharing, not L2 bridging; instances keep their own QEMU NAT.
- DNS changes take effect on the next emulator start; hosts changes apply live and survive a
  restart while the plugin keeps the configured entries.
- pcap export is opt-in and only writes traffic from the emulator's user-mode network.

## 0.5.0

Storage management.

### Added

- Storage panel: AVD / snapshot / SDK / plugin temp / free-disk footprint, with guarded
  cleanup actions (two-click confirmation for destructive actions).
- `GET /apk-vm/storage` and `POST /apk-vm/storage` (`temp`, `snapshots`, `orphan-avds`).
- `apk_vm` actions `storage` and `clean_storage`.
- `lib/storage.js` with dependency-free size accounting and cleanup helpers; unit coverage for
  temp cleanup, orphan AVD detection and snapshot-aware accounting.

### Notes

- Snapshot cleanup only targets a stopped plugin-managed AVD; the active VM is never deleted.
- Orphan cleanup only matches `dsh_apk_*` AVDs that are not registered to an instance.

## 0.4.1

Privacy cleanup for the published proof assets.

### Changed

- Cropped `docs/screenshot-sidebar.png` to the plugin panel only (removes the center session
  area and workspace label; the APK paths were already redacted).
- Removed host account names from `docs/LINUX-E2E.md`; the document now describes the KVM
  group requirement without identifying accounts.

## 0.4.0

Substantive feature release: inspection, replay, package bundles, network debugging,
reproducible demo, and real Linux support.

### Added

- **UI Inspector + selector generation.** `GET /apk-vm/debug/inspect` returns parsed
  UIAutomator nodes with bounds, labels and copy-ready `find_ui` / `assert_text` / `tap_text`
  commands; the panel renders a clickable overlay and the `apk_vm` tool gains `inspect_ui`.
- **Interaction recorder / replay.** `GET|POST /apk-vm/flows` lists, starts, stops, replays
  and deletes JSON flows of tap/swipe/key/text input; the panel has a Flow recorder card and
  Agents get `flow_start`, `flow_stop`, `flow_list`, `flow_replay`.
- **APKS / XAPK / split APK installation.** Upload and install `adb install-multiple` bundles;
  `.aab` is rejected with a bundletool hint. The APK list tags bundle files.
- **Network debugging.** Set/clear the guest global HTTP proxy and install a local PEM/DER CA
  with the correct OpenSSL subject hash via `/apk-vm/debug/proxy` and `/apk-vm/debug/ca`
  (plus Agent tool actions `proxy` and `install_ca`).
- **Reproducible public demo.** `examples/` contains a committed MIT-licensed 12 KB sample
  APK, a deterministic SDK-only build script, and `demo.mjs`, which installs it, taps the
  button, asserts `Hello from dsh-apk-vm`, and saves a screenshot.
- **Real Linux support.** Headless x86_64 validation on Ubuntu 22.04 with KVM and
  SwiftShader: boot, adb root, APK install, UIAutomator input, H.264/scrcpy, proxy, CA and
  screenshots; documented in `docs/LINUX-E2E.md`.

### Fixed

- **Dangerous auto-attach stop behavior.** `AndroidVm.stop()` no longer sends
  `adb emu kill`/`adb disconnect` to a pre-existing device that this process did not spawn;
  it leaves such devices running and reports `stopped`. A regression test covers it.
- Headless Linux launches now request `-no-metrics` and fall back from host GPU to
  `swiftshader_indirect` when no display is present.
- `uiDump()` now includes UIAutomator stderr in its error instead of a generic
  "empty hierarchy".
- `spike/android/smoke.mjs` updated for the richer APK metadata and the current
  package-not-found message.

## 0.3.13

Open-source package identity.

### Changed

- Package name changed from `@local/dsh-apk-vm` to **`dsh-apk-vm`**, following the DSH plugin
  naming convention (`dsh-*`). The Host export, client bundle id, Cordis patch row, smoke tests
  and docs were updated to match.
- `author` is now `yuxiaole-bili <https://github.com/yuxiaole-bili/>`.
- Removed `private: true` and added `publishConfig` for the public npm package
  **`dsh-apk-vm`**; the primary install command is now
  `dsh plugin --profile web add dsh-apk-vm` (source/GitHub install remains a fallback).
  Published: <https://www.npmjs.com/package/dsh-apk-vm> (`0.3.13`).
- Wrote the package/plugin descriptions (English + Chinese `meta.description`), expanded
  keywords, and added a suggested GitHub repository description/topics list to
  `docs/RELEASING.md`.
- Configured repository metadata for
  <https://github.com/yuxiaole-bili/dsh-apk-vm>: `repository`, `homepage`, `bugs`, README
  badges/repository link, issue-template security/repository links, and the local `origin`
  remote.
- Added the community-market submission package: one-line value, copyable source install
  command, capability category, risk/permissions/compatibility section, real screenshots
  (main panel + right sidebar), and `docs/SUBMISSION.md` with the filled `dsh-plugin.org` issue
  template.

## 0.3.12

Clipboard fix + open-source release preparation.

### Fixed

- `SET_CLIPBOARD` returned a BigInt sequence that could not be JSON-serialized; it is now a
  decimal string.
- `GET_CLIPBOARD` now sends the required single `copyKey` payload byte instead of an empty
  message, which previously stalled the control stream and timed out.
- Live-verified: set `dsh-clipboard-test-42`, then read it back successfully.

### Open-source preparation

- Added `CODE_OF_CONDUCT.md`, `.editorconfig` and `docs/RELEASING.md`.
- Removed personal/local paths from DEMO/DESIGN/spike docs and scripts; removed the stale
  hard-coded DSH WebSocket port fallback from `client.js`.
- Updated `NOTICE` (only the bundled scrcpy JAR is redistributed; test-only upstream sources are
  not in the repo), `SECURITY.md` supported versions and loopback threat model.
- Package metadata: author; contributor/security/CoC/docs included in the npm pack file list.
- README: open-source distribution note, CoC/release links, lifecycle test in the contributor
  quick reference.
- Added `docs/PRIVACY.md` and `scripts/privacy-scan.mjs`; CI scans the tracked tree for personal
  paths, private IPs, agent instance IDs, credential patterns and emails. The clean single-commit
  `open-source` branch is the recommended public history; the local dev history contains older
  workspace paths.

## 0.3.11

Clipboard sync over scrcpy control.

### Added

- `buildSetClipboardMessage()` (u8 type=9, u64 sequence, u8 paste, i32 length, UTF-8) and
  `ScrcpySession.setClipboard()` / `requestClipboard()` (`GET_CLIPBOARD`, awaited device reply).
- `GET/POST /apk-vm/clipboard` plus per-instance `/apk-vm/instances/<id>/clipboard`.
- Panel debug card: **Copy field to device** / **Get device clipboard** buttons (the latter also
  writes to the host clipboard when permitted).
- `apk_vm` actions `clipboard_set` / `clipboard_get`.

## 0.3.10

Two-finger pinch/zoom over the scrcpy control socket.

### Added

- `POST /apk-vm/touch` (and per-instance `/apk-vm/instances/<id>/touch`) forwards multi-pointer
  touch down/move/up/cancel to the active scrcpy session. Coordinates are video-frame pixels.
- The screen promotes a two-finger gesture from the adb single-pointer path to a scrcpy
  multi-touch pinch, with pointer capture and 60 Hz move throttling.
- `ScrcpyStream.sendTouch()` / `ExtraVmInstance.sendTouch()` for per-instance control.

## 0.3.9

Agent UI automation.

### Added

- `apk_vm` actions `find_ui` / `assert_text` / `tap_text`: dump UIAutomator XML, filter nodes by
  text / resource-id / content-desc / class, return matching bounds/centers, assert presence, or
  tap the matching node's center. `assert_text` returns `ok:false` on a missing node instead of
  throwing, so Agents can branch on assertions.

### Verified

- Live multi-instance VM: `find_ui {"text":"Phone"}` → `Phone @ 102,1121`;
  `assert_text` found 1 node; `tap_text` opened Phone; `key HOME` returned to the launcher.

## 0.3.8

Bootstrap a completely empty Android SDK.

### Added

- `bootstrapSdk()`: downloads the official command-line tools ZIP for Windows/macOS/Linux,
  extracts it into `<sdkRoot>/cmdline-tools/latest`, runs `sdkmanager --licenses`, then installs
  platform-tools/emulator/build-tools/platform. HTTPS only, 512 MiB cap, temp archive cleanup,
  JDK pre-check, no shell interpolation.
- `POST /apk-vm/setup {"action":"bootstrap-sdk"}`, gated by `allowSetupDownloads`;
  Environment card shows **Bootstrap SDK** when sdkmanager is missing.
- Setup report action list + 2 hermetic bootstrap tests (injected download/extract/exec).

### Verified

- `spike/setup-smoke.mjs`: **32/32** (bootstrap argv, extracted sdkmanager, license/install
  calls, invalid-package rejection).
- Live host: setup actions include `bootstrap-sdk` (unavailable because sdkmanager exists).

## 0.3.7

Hardware keyboard forwarding in the H.264/PNG screen.

### Added

- Clicking the guest screen focuses it; common hardware keys (arrows, Enter, Escape, Tab,
  Backspace, Delete, Home) become Android key events, and printable characters are forwarded as
  text input. Input fields are excluded so typing in the panel is unaffected.
- Screen hint documents the keyboard behavior.

## 0.3.6

SDK component installation from the Environment card.

### Added

- `installSdkPackages({ packages })` in `lib/setup.js`: validated, bounded
  `sdkmanager --install <pkg…>` with optional license stdin.
- `POST /apk-vm/setup {"action":"install-tools"}` installs missing
  platform-tools/emulator/build-tools/platform (or caller-supplied `packages`), gated by
  `allowSetupDownloads: true`.
- Environment card exposes the **Install SDK tools** action when adb/emulator are missing.
- Setup report action list and hermetic setup test updated (30/30).

## 0.3.5

Static APK preview.

### Added

- `aapt2` badging parser now returns versionName/versionCode, min/target SDK, permissions,
  features, native ABIs and the launcher icon path in addition to package/label/activity.
- `GET /apk-vm/apk-info?path=…` static metadata (no VM boot).
- `GET /apk-vm/apk-icon?path=…` extracts a raster launcher icon directly from the APK ZIP with
  a dependency-free ZIP reader (adaptive XML icons are reported but not rasterized).
- APK list shows icons for raster APKs; `apk_vm` action `apk_info`.

### Verified

- `anim60.apk`: targetSdk 34, zero permissions, activity resolved.
- `DSH-1.12-vc13.apk`: icon extracted as a 631-byte PNG (`89 50 4e 47` signature).
- `yuagent-final.apk`: versionName 0.4.4, 5 permissions, adaptive XML icon reported.

## 0.3.4

Live logcat and crash observability.

### Added

- Debug card: **Live logcat** toggle (2 s polling), **Crash log** button (`logcat -b crash`).
- `AndroidVm.logcat({ buffer })` supports `main|system|crash|events|all|radio|kernel`;
  HTTP routes accept `?buffer=`, and the `apk_vm` tool accepts `buffer`.
- Verified `npm test` and the client smoke suite with the new debug controls.

## 0.3.3

Physical/remote adb device switching.

### Added

- `AndroidVm.listDevices()` reports emulator, USB/physical and network adb devices with
  state/model/product/transport metadata.
- `GET /apk-vm/devices` and `POST /apk-vm/device` (`{"serial":…}` / `{"serial":""}`) attach an
  online device or restore the managed AVD identity; the Environment card has a device picker
  with Attach/Detach.
- `apk_vm` actions `devices`, `attach_device`, `detach_device`.
- Stop/dispose never sends `emu kill` or disconnects an external physical device.

### Verified

- Attached the running emulator as an external device and detached back to `dsh_apk` while
  retaining `ready`; `/apk-vm/devices` returns serial/state/kind/model.

## 0.3.2

Artifact download for screenshots/recordings.

### Added

- `GET /apk-vm/artifacts?name=…` streams a plugin-created screenshot/recording from the OS temp
  dir with a strict basename whitelist (no arbitrary paths).
- The panel's Record action now auto-downloads the MP4 after `screenrecord` completes.

## 0.3.1

Loopback-only VM API by default.

### Security

- Every `/apk-vm/*` HTTP route and the WebSocket upgrade now reject clients whose TCP peer is
  not loopback unless `allowRemote: true` is explicitly configured. Exposing the DSH Web UI on
  the LAN no longer automatically exposes the rooted debug API.
- Documented the reverse-proxy/LAN threat model and `allowRemote` opt-in.

## 0.3.0

Production lifecycle + management layer.

### Added

- **Instance lifecycle:** extra VMs expose `owner` / `lastUsedAt` / `idleMs`; an idle reaper stops
  extras after `instanceIdleMs` (default 15 min) when no panel frames, H.264 clients or Agent
  commands are active. AVDs are kept for quick reuse. New **VM instances** panel card with
  owner/idle and Stop/Destroy actions.
- **Installed-app management:** panel card lists third-party packages for the active instance and
  exposes force-stop / clear-data / uninstall (backed by the existing rooted debug routes).
- **Agent high-level input:** `apk_vm` actions `tap`, `swipe`, `long_press`, `key`, `text` with
  device-coordinate validation and the same per-instance routing as shell/debug actions.
- Hermetic `spike/instances-smoke.mjs` lifecycle test + CI step.

### Verified

- `apk_vm key HOME`, `tap 360,1180`, `long_press 360,1180,600ms`, `text "dsh"` all succeeded on the
  default VM via an isolated subagent.
- `/apk-vm/instances` returns owner/idle metadata; lifecycle unit test passes.

## 0.2.4

Fix H.264 input coordinate mapping.

### Fixed

- H.264 frames are downscaled (540×960) but `input tap` expects the guest display
  coordinate space (720×1280). The client previously sent video coordinates directly, so a tap
  at YuAgent (device ~446,1014 → video ~334,760) landed in the Phone icon. Input mapping now
  always uses `wm size` (swapped when rotated) while video dimensions only control the canvas
  aspect.
- Clicking icons in the H.264 view now hits the intended app.

## 0.2.3

Fix H.264 WebSocket target in the DSH desktop shell.

### Fixed

- The desktop shell can load the panel from a custom scheme where `location.host` is empty or
  meaningless; the client previously fell back to a hard-coded stale localhost port, so the
  H.264 WebSocket never connected and the panel stayed on the 1–2 fps PNG path.
- `/apk-vm/state` now returns the server's real origin; the client derives `ws://`/`wss://` from
  it. WebSocket close/decoder errors are also included in the client capability report.
- Header continues to show the active transport (`H.264` vs `PNG`).

## 0.2.2

Stream-mode visibility / diagnostics.

### Added

- The header frame-rate badge now shows the transport: `FPS 59.0 · H.264` or `FPS 1.5 · PNG`,
  so a low FPS is no longer ambiguous.
- Client capability report (`POST /apk-vm/client-report`) records the client build, WebCodecs
  availability and `avc1` support in `/apk-vm/state.client`; the panel shows a fallback hint
  when H.264 is unsupported in the current WebView.

## 0.2.1

Per-instance H.264 for multi-agent VMs.

### Added

- **Every extra instance now has its own H.264/WebCodecs stream** (`lib/video-stream.js`,
  `ScrcpyStream`): independent scrcpy server, free local port, init/AVCC/keyframe handling,
  rotation re-init and idle stop. Extra instances are created with a 720×1280 display
  (instead of the pixel_5 1080×2340 profile) so several GPU encoders stay stable.
- Extra instance WebSocket endpoint: `/apk-vm/instances/<id>/ws`; panel instance selector now
  shows H.264 canvas for extras too, with PNG fallback.

### Fixed

- Earlier 0.2.0 extra instances used PNG preview; larger AVD resolutions could stall the
  emulator GPU when combined with a second scrcpy encoder. 720×1280 + per-instance stream is
  stable.

### Verified

- Extra instance (emulator-5560, 720×1280): H.264 init `540×960`, **412 packets/10 s** with the
  60Hz animation app; extra frame PNG and default VM remained responsive; destroy returns to
  default only.

## 0.2.0

Multi-agent / multi-instance support.

### Added

- **Multiple concurrent VMs.** `InstanceManager` (`lib/instances.js`) creates isolated instances
  with their own AVD, emulator console port, snapshot and AndroidVm state. The first Agent gets
  the default VM; later Agents are assigned isolated instances automatically (up to
  `maxInstances`, default 3 extra).
- HTTP instance API: `GET/POST /apk-vm/instances`, `DELETE /apk-vm/instances/:id`, and a
  per-instance namespace `/apk-vm/instances/:id/{state,frame,vm,input,install,upload,debug/*}`.
- Panel instance selector + **New VM / Destroy VM** actions; extra instances use PNG preview
  (H.264 remains on the default VM).
- `apk_vm` Agent tool: `instance` parameter, per-Agent assignment, and
  `list_instances` / `create_instance` / `destroy_instance` / `start` / `stop` actions.
- `multiInstance` + `maxInstances` config; release version 0.2.0.

### Verified

- Two VMs run concurrently: default `emulator-5558` and extra `emulator-5560`
  (`dsh_apk_test1`), both ready/root, extra frame PNG and root shell verified while default
  remained ready. Extra instance cold boot ~27.5 s, later quick boot from its own snapshot.

## 0.1.0

First open-source release.

### Added

- Sidebar `apk-vm` entry + main panel, optional `dsh-better-sidebar` tab.
- AOSP Android Emulator lifecycle with quick-boot snapshot, host GPU, hypervisor detection.
- H.264/WebCodecs stream up to 60 fps over `/apk-vm/ws`; PNG screencap fallback.
- Rooted guest debug surface: auto `adb root`, on-device toolkit, `/apk-vm/debug/*` HTTP API,
  `apk_vm` Agent tool (shell/logcat/props/packages/install/push/pull/reboot/root/rotate/
  ui_dump/record/perf/screenshot/actions).
- One-glance Environment card + `/apk-vm/setup`: cross-platform SDK/adb/emulator/system image/
  AVD/acceleration detection, AVD creation, opt-in system-image download.
- APK upload by button or drag-and-drop (`/apk-vm/upload`, 500 MiB limit, ZIP magic check).
- Multi-AVD list/switch (`/apk-vm/avds`, `/apk-vm/avd`).
- Same-origin guard for HTTP routes and WebSocket upgrades; bounded bodies/outputs; argv-only
  child processes.
- Apache-2.0 LICENSE/NOTICE, CONTRIBUTING, SECURITY, GitHub Actions CI, issue/PR templates,
  README/demo script.

### Known limitations

- Windows x64 is the only end-to-end verified host; macOS/Linux discovery is tested hermetically.
- Static screens naturally show a low FPS (encoder emits on change); audio and physical-device
  switching are roadmap items.
