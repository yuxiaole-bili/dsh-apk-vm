# APK Virtual Machine — a DeepSeek Harness plugin

[![CI](https://github.com/yuxiaole-bili/dsh-apk-vm/actions/workflows/ci.yml/badge.svg)](https://github.com/yuxiaole-bili/dsh-apk-vm/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/dsh-apk-vm.svg)](https://www.npmjs.com/package/dsh-apk-vm)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![GitHub](https://img.shields.io/badge/github-yuxiaole--bili%2Fdsh--apk--vm-181717)](https://github.com/yuxiaole-bili/dsh-apk-vm)
[![Listed on dsh-plugin.org](https://dsh-plugin.org/badges/listed.svg)](https://dsh-plugin.org/plugins/yuxiaole-bili/dsh-apk-vm)

**完整中文说明（Chinese documentation）：[README.zh-CN.md](README.zh-CN.md)**

**Run a real Android APK inside a local, rooted, open-source Android VM and preview it in the DeepSeek Harness sidebar — streamed as H.264/WebCodecs video at up to 60 fps.**

<p align="center">
  <a href="docs/screenshot-panel.png">
    <img src="docs/screenshot-panel.png" alt="APK Virtual Machine panel with a live H.264 Android screen in DeepSeek Harness" width="820">
  </a>
</p>
<p align="center"><sub>Real panel capture: rooted Android 14 guest, live H.264 stream, input controls and installed-app tools — no mockup.</sub></p>
<p align="center">
  <code>dsh plugin --profile web add dsh-apk-vm</code>
  &nbsp;·&nbsp;
  <a href="examples/README.md">reproducible demo</a>
</p>

**Why it is useful**

- **Sidebar-first Android** — install and use an APK without opening a separate emulator window.
- **Real, low-latency stream** — H.264/WebCodecs up to 60 fps with tap, swipe, key and text input.
- **Agent-native** — `apk_vm` tools, a live UI Inspector, copy-ready selectors and record/replay flows.
- **Local and inspectable** — open-source AOSP emulator, rooted debug API, network/storage controls, no telemetry.
- **Expandable viewer** — turn the narrow sidebar panel into a full-window VM with one click; Escape restores it.
- **Large-screen controls** — collapsible tools, quality presets (540p/30 → 960p/60), double-click expand, quick rotate, and a stale-UI/version warning.

This repository contains the static DSH plugin `dsh-apk-vm`. It adds a first-class sidebar
entry ("APK Virtual Machine" / "APK 虚拟机") whose main panel boots an AOSP Android Emulator,
installs an APK into the guest, streams the guest display into the panel, and forwards
tap / swipe / key / text input back into the VM. The guest is a `userdebug` image prepared for
root (`adb root` on every boot), and the plugin exposes that rooted device to DSH through a
same-origin, loopback-only debug HTTP API and an `apk_vm` Agent tool.

> **中文简介**：在 DeepSeek Harness 的侧边栏里预览 Android APK。插件会启动本地开源
> AOSP Android 虚拟机（Android 14 / API 34，`system-images;android-34;default;x86_64`），
> 安装 APK，并通过 scrcpy H.264 + WebCodecs 把画面串流到侧边栏（最高 60 fps），同时把
> 点击、滑动、按键、文本输入送回虚拟机。支持拖拽 APK 上传、环境自检卡片、root 调试
> API 与 `apk_vm` Agent 工具；多个 Agent 可各自使用独立的隔离虚拟机实例（多开）。
> 参考机上冷启动约 29.5 s、快照快速启动约 8.4–10.5 s。
> 当前 **Windows x64 与 Linux x86_64（headless）为端到端已验证平台**；macOS 仅做探测/CI
> 覆盖，详见 `docs/LINUX-E2E.md`。

**Status:** `0.18.1` · Apache-2.0 · no npm runtime dependencies · no build step.

This is an open-source DSH plugin published on npm as **`dsh-apk-vm`**. Repository:
[github.com/yuxiaole-bili/dsh-apk-vm](https://github.com/yuxiaole-bili/dsh-apk-vm).
Maintainer: [yuxiaole-bili](https://github.com/yuxiaole-bili/).
Please read [CONTRIBUTING.md](CONTRIBUTING.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md),
[SECURITY.md](SECURITY.md), [docs/PRIVACY.md](docs/PRIVACY.md) and [docs/RELEASING.md](docs/RELEASING.md) before opening issues or
releasing.

## One-line value

Turn DeepSeek Harness into a local Android APK workbench: boot a rooted AOSP VM, preview it at
up to 60 fps in the sidebar, and let Agents install, tap, inspect and debug APKs without leaving
the session.

## Install

Install the published npm package (the command used by the DSH plugin center and the community
market):

```bash
dsh plugin --profile web add dsh-apk-vm
```

For the Electron-managed Desktop profile, use **Plugins → add/install local bundle** with this
directory, or install the package through the app's plugin manager.

Source fallback without npm:

```bash
dsh plugin --profile web add github:yuxiaole-bili/dsh-apk-vm
# local clone / non-Electron profile:
dsh plugin --profile desktop add <path-to-this-clone>
```

## Capability category

**开发与运维 / Developer Tools** — Android VM lifecycle, APK install/preview, rooted debugging
and Agent-facing UI automation for development workflows.

## Risks, permissions and compatibility

**Requirements**

- Android SDK with `adb`, emulator, `sdkmanager`/`avdmanager`, a matching system image and an AVD
  (the Environment card checks all of this; on a cold machine the default `autoSetup` provisions
  it — JDK 17, SDK, system image and AVD — on first use, downloading roughly 2.5 GB; set
  `autoSetup: false` to keep setup manual).
- Hardware virtualization: AEHD/WHPX on Windows, KVM on Linux, or HVF on macOS.
- Node.js ≥ 20 only for the repository's headless checks; the plugin itself has no npm
  dependencies or build step.
- Each running VM costs roughly 2–3 GB of host RAM (`hw.ramSize` 1.5 GB default plus
  emulator/GPU overhead); `maxInstances` defaults to 3 extra VMs. The `memoryGuard` (default on)
  caps the effective count from total host RAM and the `vmPreset: lite` preset shrinks the guest
  to 1 GB / 2 vCPU for 8–16 GB machines.

**Permissions / risk**

- The guest is intentionally `userdebug` and rooted (`adb root` on boot); do not put secrets or
  personal data in the AVD.
- `apk_vm` is registered for every Agent in the profile and exposes guest root shell, app
  install/uninstall, UIAutomator and input injection. Grant it the same trust as a terminal on a
  rooted Android device.
- `/apk-vm/*` HTTP routes and WebSocket upgrades are same-origin and **loopback-only by
  default**; `allowRemote: true` is an explicit opt-in for use behind a trusted authenticated
  proxy.
- No telemetry. Network access only occurs for `autoSetup` provisioning (a SHA-256-verified
  Temurin JDK 17 from `api.adoptium.net`, then the user's own `sdkmanager` for SDK packages and
  the system image — roughly 2.5 GB on a cold machine), for manual downloads you trigger, or
  when you configure a remote adb device.

**Supported DSH versions**

The package declares its DSH compatibility in `package.json` so the plugin manager and market can
check it before install and activation:

- `engines.dsh`: `>=0.2.1-rc.3 || >=0.2.2-rc.1 || >=0.3.0-rc.4 || >=0.4.0-rc.1 || >=0.4.0-rc.2` — tested against DSH Desktop
  `0.2.1-rc.3` (static bundle/plugin APIs), `0.2.2-rc.3`, `0.3.0-rc.4`, `0.4.0-rc.1`, and `0.4.0-rc.2` (current reference
  host: release `0.4.0-rc.2`, Node `24.19.0`). Older DSH releases are rejected
  by the plugin manager as `incompatible-version`; a version exemption can still be granted
  manually.
- `dsh.compatibility.dshReleases`: `0.2.1-rc.3+`, `0.2.2-rc.1+`, `0.3.0-rc.4+`, `0.4.0-rc.1+`, `0.4.0-rc.2+` → `compatible`
  (market metadata).
- **DSH 0.4.0-rc.1 / 0.4.0-rc.2.** The 0.4 upgrade guides affect other plugin surfaces; the static client
  bundle, slots, and `tools` / `webServer` / `sessions` / `workingDirectory` APIs this plugin
  uses remain compatible. 0.17.0 adds the optional `vm_operator` subagent (agent presets +
  subagent runtime from the 0.4 line) and re-verifies on 0.4.0-rc.2.
- **DSH 0.3.0 route authentication.** DSH 0.3.0 makes WebServer routes require an authenticated
  peer by default, which returned `401` for local scripts calling `/apk-vm/*`. The plugin's HTTP
  routes and WebSocket upgrades now explicitly declare `auth: 'anonymous'`; its own loopback-only
  and Host/Origin guard is unchanged (see [Security](#security)).
- DSH releases newer than the tested range are expected to work through the stable static
  bundle/plugin APIs, but are not claimed as verified here. The plugin is re-checked against new
  DSH releases on a periodic schedule; see
  [Staying compatible with new DSH releases](#staying-compatible-with-new-dsh-releases). The
  [DSH plugin API documentation](https://dsh-plugin.org/) covers the bundle/plugin contract.

**Compatibility**

- Windows x64 and Linux x86_64 (headless, KVM + SwiftShader) are verified end-to-end
  (boot, H.264, rooted debug, APK install, Agent tool). macOS has SDK discovery + headless CI
  coverage but no live emulator run in this repository.
  See [docs/LINUX-E2E.md](docs/LINUX-E2E.md).
- Optional integration with
  [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar); the plugin falls back
  cleanly when that service is absent.
- AOSP Android 14 / API 34, x86_64 system image; physical/remote adb devices can be attached
  instead of the AVD.

---

## Demo / visible proof

Real screenshots from the reference host (0.12.0 UI; the Windows user name, real APK names/paths
and the assistant avatar are Gaussian-blurred):

![APK VM main panel](docs/screenshot-panel.png)

![Agent and user activity journal](docs/screenshot-activity.png)

![The sample APK running inside the Android guest](docs/screenshot-device.png)

28-second capture of the loop: home screen → sample APK installed and driven by the API →
60 fps animation in the guest (720×1280, 3.2 MiB):

![APK VM demo](docs/demo.gif)

| Asset | Status |
| --- | --- |
| `docs/screenshot-panel.png` | ✅ main panel: Environment, APK files, ownership, Activity, rooted debug, guest H.264 |
| `docs/screenshot-activity.png` | ✅ Activity card: agent + user operations with screenshot thumbnails |
| `docs/screenshot-device.png` | ✅ guest running the sample APK on the H.264 canvas |
| `docs/screenshot-environment.png` | ✅ Environment self-check card |
| `docs/screenshot-apk-files.png` | ✅ APK files / remembered installs card |
| `docs/screenshot-debug.png` | ✅ Rooted debug toolbox card |
| `docs/demo.gif` | ✅ 28 s loop (720×1280, 3.2 MiB); reproducible from the guest-side screencap loop in [DEMO.md](DEMO.md) |

The [Performance](#performance) and [Verification](#verification) sections list exactly what was
measured, on which host, and how. Real `apk_vm` output from the reference run:

```text
find_ui {"text":"Phone"}  -> Phone @ 102,1121
assert_text {"text":"Phone"} -> found 1 matching UI node(s)
tap_text {"text":"Phone"} -> tapped Phone at 102,1121
key {"text":"HOME"}       -> returned to launcher
```

---

## Features

- **Sidebar entry + main panel.** Registers a localized sidebar item (`sidebar.panellist`,
  id `apk-vm`, order 30) with a phone glyph ([icon.svg](icon.svg)), plus a full center-column
  panel (`main`, key `apk-vm`). Both are live-verified in the reference profile.
- **Environment self-check card.** A one-glance readiness report for the host — SDK, `adb`,
  emulator, command-line tools (`sdkmanager`/`avdmanager`), the configured system image, the
  AVD, and CPU acceleration — with the missing pieces and the available repair actions
  (`GET/POST /apk-vm/setup`). The card can create the AVD when the system image is already
  installed, and — when `allowSetupDownloads: true` — install missing SDK components, or
  **bootstrap a completely empty host** (download Google command-line tools, extract, accept
  licenses, install platform-tools/emulator/build-tools/platform).
- **Zero-config first run (即装即用).** `autoSetup: true` (default) provisions a completely cold
  host on first use: it downloads a SHA-256-verified Temurin JDK 17 from Adoptium, bootstraps the
  SDK command-line tools, installs `platform-tools`/`emulator`/`build-tools`/`platforms`, the
  configured system image and the AVD, with live progress plus cancel/retry in the Environment
  card (`autoSetup` on `GET/POST /apk-vm/setup`). The normal `autoStart` flow then boots the VM;
  set `autoSetup: false` to keep setup manual.
- **Download resilience for the zero-config first run.** Every provisioning step retries
  transient network failures with exponential backoff (`setupRetries: 3`, `retryDelayMs: 2000`)
  and no-data stalls are detected by a 45 s no-progress watchdog, so a link that dies at 10 %
  resumes instead of hanging. The JDK archive resumes from a `.partial` file with HTTP Range and
  is re-verified against the SHA-256 checksum on each attempt; a configurable mirror
  (`jdkMirror`) bypasses unreachable GitHub assets. The command-line-tools archive can point at
  a mirror or proxy (`commandLineToolsUrl`, `commandLineToolsSha256`, `sdkManagerArgs`,
  `sdkManagerEnv`, `networkProxy`), and the cumulative free-disk budget
  (`minFreeDiskBytes`, default 6 GB) is checked before provisioning starts.
- **Memory guard, Lite mode and instance management.** A local emulator costs ~2–3 GB of host
  RAM, so with `memoryGuard` on (default) the effective `maxInstances` is derived from total
  host RAM (8 GB → 1; 16 GB → 3 with the default requested cap; clamped to 1–8), free host RAM
  is checked at start, and a low-memory machine refuses to start another VM with a clear error
  instead of swapping itself to death. On a 16 GB desktop that also runs an IDE and a browser,
  keep `maxInstances` at 2 or switch to `vmPreset: lite`, which
  shrinks the AVD to 1 GB RAM / 2 vCPU / SwiftShader with a 720p30 H.264 stream, and
  `memoryPressureReap` (default on) stops the least-recently-used idle local VM when memory is
  tight (extra VMs are stopped, never destroyed). The VM instances card shows host RAM, the
  effective cap, the preset and the per-VM RAM/vCPU profile; `GET /apk-vm/state` and
  `GET /apk-vm/emulators` expose the same `memory` object.
- **Multi-agent isolation / multi-instance.** Several DSH Agents can drive separate VMs at the
  same time: each conversation owns a renewable lease on the VM it uses, so a second
  conversation never silently steals the first one's emulator. The first conversation gets the
  default VM; a competing conversation gets an isolated instance with its own AVD, emulator
  port, snapshot, debug state and **H.264/WebCodecs stream**
  (`maxInstances`, default 3 extra; extra VMs use a 720×1280 preview display).
  Extra instances expose `owner` / `lastUsedAt` / `idleMs`, and are **stopped automatically**
  after `instanceIdleMs` without panel frames, stream clients or Agent commands (AVD kept for
  quick reuse). The panel selector and **VM instances** card show owner/idle state and offer
  Stop/Destroy. The `apk_vm` tool accepts
  `instance` and exposes `list_instances` / `create_instance` / `destroy_instance` /
  `owner_status` / `claim_vm` / `release_vm` / `lock_vm` / `unlock_vm`.
- **Multi-AVD switching.** The Environment card lists the AVDs visible to the emulator and can
  switch (`GET /apk-vm/avds`, `POST /apk-vm/avd`); the current AVD is stopped, switched and
  restarted automatically.
- **APK upload by button or drag-and-drop.** The panel has an **Upload APK** button and a
  drop overlay on the screen area; the file is posted to `/apk-vm/upload`
  (raw APK bytes, ≤ 500 MiB, `.apk`/ZIP magic checked), installed into the running VM and
  launched. Uploaded files live in the OS temp dir and are cleaned up when the plugin is
  disposed. Installing by absolute local path is still available (`/apk-vm/install`).
- **APK bundles: APKS / XAPK / split APKs.** The Upload APK flow accepts `.apk`, `.apks`
  (bundletool output) and `.xapk` files; split APKs are extracted to a temp directory and
  installed with `adb install-multiple`. Plain `.apk` still uses `adb install -r`.
  `.aab` is rejected with a clear "build APKs with bundletool first" message.
- **UI Inspector + selector generation.** Toggle **Inspect UI** in the panel to overlay
  clickable UIAutomator nodes on the live screen. Selecting a node shows its text, resource id,
  class and bounds and gives copy-ready `tap_text` / `assert_text` commands for the `apk_vm`
  tool. Also available to Agents as the `inspect_ui` action.
- **Interaction recorder / replay.** Start a recording, use the panel or Agent tool normally,
  then save the tap / swipe / key / text sequence as a JSON flow under the OS temp directory.
  Flows can be listed, replayed with their original relative timing, downloaded or deleted.
  Agents get `flow_start`, `flow_stop`, `flow_list` and `flow_replay`.
- **Network debugging and port forwarding.** The Network card manages host→guest port
  forwards, custom DNS (next emulator start), guest `/etc/hosts` via a root bind mount,
  HTTP proxy + CA installation, isolated/shared instance modes, and a guest-side connectivity
  test. Optional pcap capture can be downloaded from the panel. See
  [Network controls](#network-controls).
- **Storage panel + guarded cleanup.** A Storage card reports the AVD, snapshot, SDK, temp-file
  and free-disk footprint and offers explicit cleanups: plugin temp files, quick-boot
  snapshots for a stopped AVD, and orphan `dsh_apk_*` AVDs. Destructive actions need a second
  click and never touch the active VM.
- **App-operation Skills + Control Codebook.** Record a navigation once, then replay it fast
  to a target page. Skills use a persisted **Control Codebook** (stable numeric or semantic
  codes, plus optional image features) instead of raw coordinates; each Skill embeds its own
  codebook so it stays reproducible. The Agent tool gets `skill_*` and `control_*` actions;
  the panel has a small Skills card for recording, running and deleting them.
- **Installed-app management.** The panel's **Installed apps** card lists third-party packages
  for the active instance and offers force-stop, clear-data and uninstall; it uses the same
  rooted `debug/packages` + `debug/action` API as the Agent tool.
- **Remembered APKs and auto-reinstall.** APKs installed through the panel or the tool are
  remembered in `<profile>/.apk-vm/installed-apps.json` (path, package, label, launch activity,
  instance). When a quick-boot snapshot reset, a recreated AVD or a plugin/emulator upgrade leaves
  the guest without one of those packages, the plugin reinstalls it automatically on the next boot
  (`autoReinstall: true`, default) and records the pass in the activity journal. Uploaded APKs are
  archived under `<profile>/.apk-vm/apks` (newest 10) so the reinstall does not depend on the
  original temp file.
- **Agent activity log (图形化工作日志).** Every `apk_vm` tool call is journaled locally — action,
  bounded argument preview, result, error, duration, instance, and an optional screenshot for
  mutating actions. The sidebar **Agent activity** card renders it as a filterable timeline with
  thumbnails, a full-screen overlay and 3 s auto-refresh, so you can see exactly what an Agent did
  to the VM. See [Agent activity log](#agent-activity-log).
- **Device resilience and recovery.** Screenshot timeouts return a structured
  `DEVICE_UNRESPONSIVE`-style error with an actionable message instead of a bare 180 s timeout;
  `ui_dump`/`inspect_ui` supplement WebView content with a guest-side `uiautomator dump` text
  fallback; `shell` gains an explicit `root: true` path (`su 0`); `tap`/`text` can verify and
  retry; network mode switches repair the guest default route; watchdog/ANR crashes are detected
  with a recovery hint; reinstall re-grants the install/unknown-sources appop on debug VMs.
  See [Troubleshooting](#troubleshooting) for each case.
- **Optional [`dsh-better-sidebar`](https://github.com/omdsh-dev/DSH-better-sidebar) tab.**
  When that community plugin is installed, this plugin registers a real tab type
  (`apk-vm:preview`) through its service — no fork, no DOM hacks, and it degrades cleanly when
  the service is absent (see [compatibility](#compatibility-with-dsh-better-sidebar)).
- **VM lifecycle from the UI.** Start / stop / restart the AVD or save a snapshot; the
  Environment card lists all adb devices (emulator, USB/physical, network) and can attach one at
  runtime. Detach restores the managed AVD identity. Live state, serial, boot mode/time, and a
  bounded diagnostic log are shown.
- **Remote VM hosts over SSH (multiple concurrent sessions, 远端虚拟机).** Any SSH-reachable
  macOS/Linux/Windows box can back one or more VM sessions: the plugin keeps validated profiles
  under `<profile>/.apk-vm/remote-profiles.json` (host/user/ports/AVD, never the key contents),
  forwards a loopback port to the remote emulator's adb port, runs `adb connect` and attaches the
  device, so the same panel/H.264/input/debug surface drives the remote guest. Up to
  `remoteMaxSessions` sessions can run at once, each with its own AVD; `launch: true` starts a
  fixed headless emulator on the remote host over the same SSH connection and `disconnect` stops
  it again. The panel lists saved profiles and live sessions with per-session connect/disconnect.
  See [Multiple instances, physical devices and snapshots](#multiple-instances-physical-devices-and-snapshots).
- **Available emulator inventory.** `GET /apk-vm/emulators` returns one merged table of local AVDs
  (name, target, ABI, RAM, LCD, snapshot count, running state, size) plus the AVDs and adb devices
  of every saved remote host, so you can see what can be started before spawning anything.
- **Virtual camera.** Configure the guest camera (`-camera-back` / `-camera-front`: `emulated`,
  `virtualscene`, `webcam`, `none`) and feed the virtual scene with PNG/JPEG posters
  (`-virtualscene-poster`). The panel's Media card manages the modes and poster list; settings
  apply to newly spawned instances and to the default VM after a restart.
- **Virtual microphone.** Microphone modes: `off`, `host` (pass a host input device through to the
  guest; Windows/Linux/macOS) and `file` (loop an audio file into a virtual PulseAudio source;
  Linux hosts and remote SSH hosts). Configure it in the panel Media card, through
  `/apk-vm/mic`, or with `cfg.mic`; remote sessions upload posters/audio to
  `/tmp/apk-vm-media/<id>` over the same SSH connection.
- **APK discovery + one-click install.** Recursively finds `*.apk` under the configured roots,
  reads package name / label / launcher activity with `aapt2 dump badging`, then runs
  `adb install -r` and launches the app with `am start`.
- **Static APK preview.** `GET /apk-vm/apk-info?path=…` reports version, min/target SDK,
  permissions, native ABIs, features and launcher activity without starting the VM;
  `GET /apk-vm/apk-icon?path=…` extracts the raster launcher icon directly from the APK ZIP.
  The APK list shows icons when a raster icon is present.
- **Live H.264 stream, up to 60 fps.** Default transport is scrcpy 5.0.1 H.264 over the
  same-origin WebSocket `/apk-vm/ws`, decoded with `WebCodecs VideoDecoder` onto a `<canvas>`
  (configured for 60 fps, 540×960, 6 Mbps). Late clients get a `RESET_VIDEO` keyframe request.
  If `WebCodecs` / `WebSocket` is unavailable, the panel falls back to `adb exec-out screencap -p`
  PNG polling (target 1–10 fps).
- **Full input forwarding.** Click → tap, drag → swipe, wheel → swipe, **two-finger pinch/zoom**
  via the scrcpy control socket, plus Home / Back / Recents / Power and a text field; after
  clicking the screen, common hardware keys (arrows/Enter/Escape/Tab/Backspace/Delete) and
  printable characters are forwarded as Android key/text input. Clipboard text can be written to
  the device (scrcpy `SET_CLIPBOARD`) or read back (`GET_CLIPBOARD`). Coordinates are converted
  from the rendered phone frame to the device resolution.
- **Rooted debug surface + extra device tools.** Auto `adb root` after every boot, an on-device
  toolkit at `/data/local/tmp/dsh/debug.sh`, a same-origin debug HTTP API, and an `apk_vm`
  Agent tool every DSH agent can call: root shell, logcat, props, packages, install, push/pull,
  reboot, force-stop / clear-data / uninstall, screenshot, **rotate**, **UIAutomator UI tree**,
  **5-second screen recording (pulled to the host temp dir)** and **performance snapshot**.
- **Fast start.** Hypervisor detection (AEHD / WHPX / KVM / HAXM / HVF), host GPU rendering,
  quick-boot snapshots, prewarm and auto-start — measured **cold 29.5 s**, **quick boot
  8.4–10.5 s** on the reference host ([details](#fast-start-four-layers)).
- **Cross-platform SDK discovery.** `lib/setup.js` and `lib/android.js` discover Android SDK,
  `adb`, the emulator and AVDs across Windows, macOS and Linux layouts (including `.exe`
  suffixes and per-OS fallback locations). Windows x64 and **Linux x86_64 headless** are
  verified end-to-end; see [docs/LINUX-E2E.md](docs/LINUX-E2E.md).
- **Same-origin only.** Every `/apk-vm/*` HTTP route and the `/apk-vm/ws` upgrade rejects
  cross-origin requests; request bodies and command output are bounded, and host processes are
  spawned with argv arrays (never a shell string).
- **Themed + localized.** All chrome uses `--dsw-alias-*` theme tokens; English and 简体中文
  are bundled in [locale/](locale).
- **Dependency-free backend.** The Host half uses Node built-ins only: no npm dependencies,
  no build step.

---

## UI Inspector and flow recorder

- `GET /apk-vm/debug/inspect` (and `/apk-vm/instances/<id>/debug/inspect`) returns the parsed
  UIAutomator nodes with bounds, labels, and generated `find_ui` / `assert_text` / `tap_text`
  commands. The panel's **Inspect UI** button renders the same data as an overlay.
- `GET|POST /apk-vm/flows` (and `/apk-vm/instances/<id>/flows`) lists, starts, stops, replays
  and deletes recorded flows. The panel has a **Flow recorder** card with the same actions.
- `apk_vm` actions: `inspect_ui`, `flow_start`, `flow_stop`, `flow_list`, `flow_replay`.
- `POST /apk-vm/debug/proxy` sets the guest HTTP proxy; `DELETE` clears it.
- `POST /apk-vm/debug/ca` accepts a host `.pem`/`.crt` path and installs it under the guest's
  user CA directory with the correct subject hash.

## WebView and Chrome DevTools Protocol

H5 pages and hybrid Apps often expose nothing useful to UIAutomator. The plugin now speaks CDP
to the running WebView: it discovers `webview_devtools_remote` sockets, forwards each over
`adb forward` on loopback, and keeps the connection internal to the Host process.

- `apk_vm` actions: `webview` (`webviewAction=list|eval|click|wait_for|insert_text|info`),
  `tap_selector`, `tap_css`, `type_text`, `wait_for`.
- `webviewAction=list` returns sanitized target metadata (`id`, `title`, `url`, `type`), never a
  DevTools WebSocket URL or token. Select a target with `targetId` or `webviewTarget`.
- `webviewAction=eval` evaluates a single JavaScript expression and returns `result.value` plus a
  compact preview in `summary`. JSON values come back as-is; values that do not survive
  `JSON.stringify` by value (`DOMRect`, `MediaQueryList`, other objects) come back as a JSON-safe
  property snapshot, so `document.querySelector("#x").getBoundingClientRect().width` and
  `matchMedia("(pointer: coarse)").matches` read correctly instead of returning `null`. Statement
  blocks fall back to plain CDP evaluation (no property snapshot; the result is whatever the
  runtime returns, often `null`); wrap a sequence in an expression instead: `(() => { const r = document.querySelector("#x").getBoundingClientRect(); return { width: r.width, height: r.height }; })()`.
- `click` and `wait_for` accept
  ordinary CSS and `testid:VALUE` (which maps to `[data-testid="VALUE"]`). **Open** shadow roots
  are traversed; closed shadow roots and iframes are not.
- `tap_selector` uses the same deep query and clicks through CDP. `tap_css` is for canvas or
  non-DOM UI: it converts CSS viewport coordinates with `info.coordinateMap`.
- `type_text` injects Unicode through the scrcpy control stream; it does not require ADBKeyboard.
- `wait_for` accepts a selector, an HTTP URL, a UI text condition, or a number of seconds. It
  polls and returns the elapsed time instead of forcing fixed sleeps.
- CDP is diagnostic/automation only and is never exposed to the network: the bridge binds to
  loopback and closes its forwards when the Agent call/plugin disposes.

### Actionable results and evidence files (0.18.0)

The 2027-01-01 YuAgent usage report asked for three interface details to be fixed; 0.18.0
turns them into concrete tool contracts:

- `tap_selector`, `webview` `click` / `wait_for` / `insert_text` return **objects** (never a
  bare boolean): `{ ok: true, selector, tag, text, x, y, rect, viewport, method }`. A missing
  selector is a normal tool error (`CDP_SELECTOR_NOT_FOUND` / `CDP_SELECTOR_TIMEOUT`), so the
  DSH output validator can never reject a successful click.
- `webview` `list` returns `targets: [{ index, targetId, title, url, type }]`, and a string
  `webviewTarget` matches a target id **or** a unique substring of its title/url (for example
  `webviewTarget: "YuAgent"`). `webview` `eval` summaries are capped at `maxChars` (default
  4000, `0` = unlimited); when the JSON is longer or `saveTo` is given, the full JSON is saved
  and returned as `resultPath`, with `truncated` and `totalChars`. Functions cannot cross CDP —
  wrap code in an IIFE (`(() => ... )()`).
- `wait_for` adds WebView DOM conditions: `testid`, `selector` (open shadow roots pierced) and
  `predicate` (a JS expression that must become truthy), alongside `http`, `text`, `seconds`.
  Gesture and click actions accept `settleMs` (0–5000).
- `screenshot` accepts `saveTo` and `hideKeyboard: true`, returns `path` + `savedTo` + `sha256`;
  `pull` accepts `dest`/`saveTo` into the workspace (parent folders created) and `logcat` accepts
  `tag` / `keyword` / `regex` / `saveTo`. `hide_keyboard` dismisses the soft keyboard, and
  `info` now reports `viewport: { cssW, cssH, dpr, deviceW, deviceH }` plus `keyboard: { visible }`.

Example Agent sequence for a hybrid App:

```text
apk_vm { action: "webview", webviewAction: "list" }
apk_vm { action: "webview", webviewAction: "eval", script: "matchMedia('(pointer: coarse)').matches" }
apk_vm { action: "webview", webviewAction: "eval", script: "document.querySelector('#file-card').getBoundingClientRect()" }
apk_vm { action: "webview", webviewAction: "click", selector: "testid:login" }
apk_vm { action: "type_text", text: "中文角色名" }
apk_vm { action: "wait_for", selector: "[data-testid=home]" }
```

## App-operation Skills and Control Codebook

App-operation Skills are short, replayable navigation recipes for tests. Instead of recording
raw coordinates, the Agent works through a **Control Codebook**: a small table that gives stable
codes to controls it has identified. A Skill embeds a copy of that codebook, so it can be replayed
later even if the live UI tree changes its node order.

1. Start a recording with `skill_start` (optionally pass a codebook), then use
   `control_ui` / `control_features` to inspect controls.
2. Save or refine codes with `control_codebook`, then act with `control_tap`,
   `control_input`, `control_long_press`, `control_swipe`, `control_assert` or `control_wait`.
   Each semantic action is appended to the recording.
3. Stop with `skill_stop`. The Skill stores its embedded codebook and steps under the workspace
   `.apk-vm/skills/` directory (gitignored).
4. Replay with `skill_run`, optionally using `untilCode` to stop at a page and `speed` to scale
   optional waits. Steps use `waitFor` polling, not only fixed sleeps.

A codebook entry looks like this:

```json
{
  "codebook": {
    "version": 1,
    "entries": [
      { "code": "A01", "name": "USERNAME", "features": { "resourceId": "com.example:id/user" } },
      { "code": "LOGIN_BTN", "aliases": ["A02"], "features": { "text": "Sign in", "clickable": true } },
      { "code": "STAR", "features": { "image": { "name": "star-icon", "hash": "…", "maxDistance": 10 } } }
    ]
  }
}
```

- Codes may be numeric (`A01`) or semantic (`LOGIN_BTN`); aliases are accepted too.
- A matcher combines structural features (`resourceId`, `text`, `textAny`, `contentDesc`,
  `className`, `clickable`, `enabled`, bounds ratio). Multiple matches are an explicit error with
  candidates, never a silent first match.
- `control_features` can capture optional image features (PNG dHash + average/dominant colour)
  for a control; give the image a name and merge the suggested entry into the codebook.
  Image matching is only used when the entry declares `features.image`.
- `skill_run` accepts `variables` for `{{placeholder}}` interpolation, `dryRun` to resolve
  controls without touching the device, and `timeoutMs`. A failed step returns a screenshot path,
  UI XML, candidates and the step index.
- The raw temporal flow recorder (`flow_*`) is still available for compatibility; Skills are the
  semantic, code-based option.

HTTP routes: `GET|POST /apk-vm/skills` and `POST /apk-vm/controls` (with the same
`/apk-vm/instances/<id>/...` variants). `apk_vm` actions: `skill_list`, `skill_get`,
`skill_save`, `skill_delete`, `skill_start`, `skill_stop`, `skill_cancel`, `skill_run`,
`skill_codebook`, `control_ui`, `control_features`, `control_codebook`, `control_tap`, `control_input`,
`control_long_press`, `control_swipe`, `control_assert`, `control_wait`, `control_launch`.

This feature deliberately does **not** call arbitrary functions inside the target app. It drives
the app only through its UI, so it keeps working for third-party APKs and does not require app
instrumentation.

## VM bindings and dedicated conversation VMs

Every running VM has at most one **binding**: the DSH session that currently drives it, or the
special `shared` owner for the resident default VM. Bindings are persisted to
`<profile>/.apk-vm/bindings.json` and restored on the next plugin start. The old `leases.json`
is migrated once and renamed `leases.json.migrated-v1`.

- **The default VM is shared until a session binds it.** Any conversation may use it while it is
  shared; the first conversation that needs a long-lived device binds it for 30 minutes
  (`bindTtlMs`, renewed by every `apk_vm` call routed to that VM). A different conversation then
  receives `409 vm-bound` and may use another instance or take over.
- **Extra instances are bound on creation.** When an extra VM binding expires it becomes an
  **orphan**: stopped, AVD and snapshot kept, reclaimed after 2 hours (`orphanTtlMs`). It can be
  rebound before then by its previous owner or adopted with a takeover.
- **Three conflict codes only:** `vm-bound` (bound to another session, explicit takeover allowed),
  `vm-locked` (hard lock) and `vm-expired` (binding aged out; bind again).
- **Tools:** `list_instances`, `create_instance`, `destroy_instance`, `owner_status` (binding
  status), `claim_vm` (bind), `release_vm` (release), `lock_vm`, `unlock_vm`. Pass
  `ownerForce: true` (alias `force: true`) only for an explicit takeover; omit `instance` to use
  the calling session binding.
- **HTTP:** `GET|POST /apk-vm/bindings` (actions `bind`, `release`, `takeover`, `lock`, `unlock`);
  `/apk-vm/ownership` is an alias. Clients identify with `x-apk-vm-session: <id>`; loopback
  clients may send `x-apk-vm-role: admin` to act as the local user. `GET /apk-vm/state` and
  `GET /apk-vm/instances` include binding metadata.
- **Panel:** the VM card shows the current binding (shared / this conversation / another session),
  offers **Claim**, **Release** and **Take over**, and disables controls for a VM locked by its
  owner. Bind, release, takeover and lock changes are recorded in the activity journal.

Locks are part of the binding. `lock_vm` / `unlock_vm` make the current binding a hard lock: while
locked, every mutating request from another agent or the panel is rejected with `409 vm-locked`; an
explicit takeover does not override it, and only the lock owner (or a local admin force-unlock from
the panel) can unlock. Read-only calls keep working. The lock policy is configurable:
`lockEnforcement` is `all` (default), `agents` (only other agents are blocked; the local panel may
still operate) or `off` (advisory markers only), and `lockControl` is `all` or `user` (only the
panel may lock/unlock).

### ARM translation (arm64-v8a APKs on x86_64 hosts)

Android 14 Google APIs images ship Google's `libndk_translation.so` native bridge and advertise the
`arm64-v8a` ABI, so APKs with only arm64 native libraries install and run on the x86_64 emulator.
Set `armTranslation: true` (or point `systemImage` at a Google APIs image yourself) to use
`system-images;android-34;google_apis;x86_64` instead of the AOSP image; the image is provisioned
through `sdkmanager` (about 1.3 GB, first download needs `allowSetupDownloads: true`). The guest
reports its ABI list and native bridge in `apk_vm info` (`abilist`, `nativeBridge`,
`armTranslation`) and `/apk-vm/state` (`armTranslation`). Installing an APK whose native libraries
match no ABI of the guest returns an actionable error that names this option.
## Multiple instances, physical devices and snapshots

- **Isolated extra instances.** `POST /apk-vm/instances {"name":"agent-a","start":true}` creates a
  dedicated AVD + emulator (+ its own H.264 stream) for another Agent conversation; lease rules
  are in [VM ownership](#vm-ownership-and-dedicated-conversationproject-vms). Extra instances are
  idle-stopped after `instanceIdleMs`; the AVD is kept for quick reuse.
- **Physical / network devices.** `GET /apk-vm/devices` lists adb devices;
  `POST /apk-vm/device {"serial":"…"}` attaches an online USB/physical/network device and
  detaches back to the managed AVD with `{"serial":""}`. The Environment card offers the same
  attach/detach actions.
- **Remote VM host (SSH proxy).** `GET/POST /apk-vm/remote` runs the guest behind an SSH host:
  an `ssh -N -L` loopback tunnel forwards the remote emulator's adb port, `adb connect
  127.0.0.1:<localPort>` registers it and the normal attach/boot-wait path runs, so the panel
  streams the remote guest over the same H.264 channel. `POST {"action":"connect","host","user",
  "keyPath"?,"remotePort":5558,"avdName"?,"launch":true}` optionally starts a **fixed headless
  emulator** on the remote host (`-no-window -no-audio -no-boot-anim -gpu
  swiftshader_indirect`) over the same SSH connection; `{"action":"disconnect",
  "stopEmulator":true}` also kills an emulator the plugin launched. The validated profile has no
  secrets (the SSH key path stays on this host) and is persisted under
  `<profile>/.apk-vm/remote-profile.json`, so the panel card prefills after a restart. Only the
  fixed command shape is executed; every value is validated and single-quote escaped.
- **Named VMs and per-conversation selection.** Give any VM (including `default` and remote
  sessions) a display name with `apk_vm {"action":"rename_instance","instance":"default","name":"QA
  phone"}` or `POST /apk-vm/instances {"action":"rename","instance":"…","name":"…"}`; the panel
  has a Rename button in the Instances card. Names persist under
  `<profile>/.apk-vm/instance-names.json`, and `list_instances` / `GET /apk-vm/instances`
  include `name`. The panel auto-selects the VM owned by the current conversation (falling
  back to `default`), so a multi-agent setup no longer always shows one fixed VM.
- **Named AVD snapshots.** `GET /apk-vm/snapshots` lists snapshots;
  `POST /apk-vm/snapshots {"action":"save|load|delete","name":"…"}` manages them. The quick-boot
  snapshot (`snapshotName`, default `default_boot`) is handled automatically. The panel's
  Snapshot card stores, restores and deletes snapshots and shows their footprint; they live under
  `~/.android/avd/<avd>.avd/snapshots/`.

## Agent activity log

Every `apk_vm` tool call and every mutating panel/HTTP action (tap, swipe, typed text, install,
snapshot save/load, debug shell, ...) is journaled locally, so you can see what an Agent — or a
person clicking in the panel — actually did to the VM, when, and with what result. The panel adds
a sidebar **Activity** card that renders the journal as a timeline.

- Storage: `<profile>/.apk-vm/activity/activity.jsonl` plus `screenshots/<id>.png`; ring-pruned
  (1000 entries / 250 MB by default). `activityDir` overrides the location.
- Each entry records `source` (`tool` for the agent tool, `http` for panel/API operations,
  `system`), `tool` (`apk_vm`, `panel` or a client label), `action`, `summary`, `ok` / `error`,
  `durationMs`, `instanceId`, a bounded `argsPreview`, and an optional screenshot for mutating
  actions (`tap`/`swipe`/`key`/`text`/`install`/`type_text`/…).
- HTTP (same origin, local only):
  `GET /apk-vm/activity?limit=&beforeId=&action=&instanceId=&source=&ok=` (newest first + `stats`),
  `GET /apk-vm/activity/<id>` (one entry), `GET /apk-vm/activity/<id>/shot` (PNG),
  `POST /apk-vm/activity/clear`.
- The card filters by source (Agent/User) / instance / action / errors only, lazy-loads thumbnails, opens a full-screen
  overlay with metadata, auto-refreshes every 3 s while open and clears with a confirmation.
- The journal is local-only and is never uploaded, but it can contain screen content and command
  arguments — clear it before recording or sharing the panel. Typed text is journaled as a
  character count, not its content.

A worked, dependency-free example is in [examples/agent-workflow.mjs](examples/agent-workflow.mjs): it drives state → install → UI tree → tap → assertion → screenshot and then prints the activity timeline the call just produced.

## Storage management

`GET /apk-vm/storage` reports the logical size of every AVD, its quick-boot snapshots, the
Android SDK, plugin temp files and the free space on the AVD volume. The panel's **Storage**
card uses the same endpoint.

`POST /apk-vm/storage` accepts:

```json
{ "action": "temp" }
{ "action": "snapshots", "avdName": "dsh_apk", "confirm": true }
{ "action": "orphan-avds", "confirm": true }
{ "action": "corrupt-snapshots", "confirm": true }
{ "action": "crash-dumps", "confirm": true }
```

- `temp` removes only screenshots, MP4 recordings, uploaded APKs and flow JSON created by this
  plugin.
- `snapshots` deletes the quick-boot snapshots of a **stopped** plugin-managed AVD; the next
  boot is a cold boot.
- `orphan-avds` removes only `dsh_apk_*` AVDs that are not registered to any instance and are
  not active.
- `corrupt-snapshots` deletes quarantined `*.corrupt-*` snapshot backups; `crash-dumps` deletes
  emulator crash reports under the temp directory. `totals.reclaimableBytes` sums orphan AVDs,
  corrupt backups, crash dumps and temp files, so it is the upper bound for one cleanup pass.
- Every destructive action (`snapshots`, `orphan-avds`, `corrupt-snapshots`, `crash-dumps`,
  `destroy_instance`) requires `confirm: true`; the panel asks for a second click.
- An action that has to boot a VM fails after about 120 s (explicit `start`: 180 s, override
  with `timeoutMs`) instead of blocking for the full boot timeout; the VM keeps booting.
- `apk_vm` tool actions: `storage`, `clean_storage` (`storageAction`, `avdName`, `confirm`).

### Compressing AVD files (Windows/NTFS)

On Windows the AVD directory can be compressed in place with `compact.exe`. The operation is
transparent and reversible: the emulator keeps using the same files, boot times and guest data are
unaffected, and the on-disk footprint typically drops by 2-4x. Trigger it from the panel Storage card
or through the API:

```bash
curl -X POST http://127.0.0.1:59480/apk-vm/storage -H "content-type: application/json" -d '{"action":"compress-avd"}'
curl -X POST http://127.0.0.1:59480/apk-vm/storage -H "content-type: application/json" -d '{"action":"decompress-avd"}'
```

The response reports `storedBefore`, `storedAfter`, `savedBytes` and `ratio`. On Linux and macOS the
action returns `supported: false`; use filesystem-level compression (btrfs/zfs/APFS) instead.

The same two actions are available through the `apk_vm` tool as
`clean_storage` with `storageAction: "compress-avd"` / `"decompress-avd"`.

Measured on the 720x1280 Android 14 image: 10.68 GB logical -> 4.45 GB stored
(2.4x) while the VM is running and 1.8 GB while it is stopped (see below).

The emulator also creates a file-backed guest-RAM image at
`snapshots/default_boot/ram.img` (~2.5 GB for the 720x1280 image) on every
boot, even with snapshots disabled; `-no-snapshot`, `-no-snapstorage` and
`-feature -FastSnapshotV1` do not prevent it (QEMU maps guest RAM through it:
`-mem-path ...ram.img`). With `quickBoot: false` the plugin deletes that unused
snapshot directory when the VM stops, so a stopped AVD keeps the compressed
footprint instead of carrying the unused image. While the emulator runs the
image is required and counts as allocated disk; it is compressed together with
the rest of the AVD (it does not shrink much because it holds live RAM).

### Compacting the userdata overlay

The writable `userdata-qemu.img.qcow2` overlay grows as the guest writes; deleting files in the
guest does not reclaim it. `POST /apk-vm/storage` with `{"action":"compact-userdata","confirm":true}`
rewrites the overlay with `qemu-img convert` while keeping its raw backing image, typically
reclaiming 10–20%. The VM must be stopped first; the previous overlay is kept as a
`userdata-qemu.img.qcow2.bak-<stamp>` copy (the newest backup is kept). The tool equivalent is
`clean_storage` with `storageAction: "compact-userdata"` and `confirm: true`.
Add `"compress": true` to also write zlib-compressed qcow2 clusters (`qemu-img convert -c`);
Android images are mostly sparse zeros, so the extra gain is usually below 1%.

### Sharing one userdata base across instances (Windows)

Every extra VM normally copies the whole 6 GB data image. On Windows you can keep one
copy-on-write base and give each new AVD a small overlay instead:

1. Stop the VM whose data should become the base (`default` by default).
2. `POST /apk-vm/storage` with `{"action":"build-shared-base","confirm":true,"instance":"default"}`.
   This writes `<avdRoot>\_shared\base.qcow2` from the data image of the stopped AVD.
3. Enable `sharedUserdataBase: true` in the plugin config (or the settings page) and reload the plugin.
   New AVDs then start with an empty `userdata-qemu.img.qcow2` overlay backed by
   `..\_shared\base.qcow2`; only guest writes are stored per instance.
4. Rebuild the base after installing or updating apps that every instance should inherit.

The tool equivalent is `clean_storage` with `storageAction: "build-shared-base"` and
`confirm: true`. Requires `qemu-img` from the Android emulator directory (Windows only).



## Network controls

`GET /apk-vm/network` returns the guest addresses, current proxy, DNS, hosts count, mode,
port forwards and pcap status. `POST /apk-vm/network` accepts `action`:

```json
{ "action": "mode", "mode": "isolated|shared" }
{ "action": "forward-add", "localPort": 18080, "remotePort": 8080, "shared": false }
{ "action": "forward-remove", "localPort": 18080 }
{ "action": "dns", "servers": ["1.1.1.1"] }
{ "action": "hosts", "entries": ["198.51.100.10 api.example.test"] }
{ "action": "test", "host": "198.51.100.10", "port": 8080 }
{ "action": "reverse-add", "localPort": 8080, "hostPort": 3000 }
{ "action": "reverse-remove", "localPort": 8080 }
{ "action": "validate" }
{ "action": "pcap", "path": "D:\\apk-vm-capture.pcap" }
```

- Port forwards use `adb forward tcp:<hostPort> tcp:<guestPort>`. The panel offers one-click
  presets for **Metro 8081**, **HTTP 8080**, **Frida 27042** and **DevTools 9222**, plus the
  manual host/guest fields.
- DNS is applied by the emulator `-dns-server` flag on the next start.
- Hosts entries are bind-mounted over the guest `/etc/hosts` (root required) and reapplied
  after a plugin-managed boot.
- `shared` forwards are reachable from other VMs through the emulator's host alias; the
  QEMU NAT itself remains isolated.
- pcap capture is passed to the emulator as `-tcpdump` and starts on the next emulator start;
  download via `GET /apk-vm/network/pcap`.
- `reverse-add` maps guest `127.0.0.1:<localPort>` to host `127.0.0.1:<hostPort>` with
  `adb reverse`; `reboot` re-adds it during environment restore.
- `validate` reports Android's `VALIDATED`/`INTERNET` state. An isolated QEMU NAT cannot pass
  the captive-portal probe, so WebView may reject non-loopback HTTP even when `nc`/`curl`
  succeed; the action returns an explicit hint instead of pretending the network is validated.


A public, dependency-free demo lives in [examples](examples/README.md):

```bash
node examples/demo.mjs
```

It installs the committed MIT-licensed 12 KB sample APK (`dev.dsh.sample`), reads the
UIAutomator tree, taps **Say hello**, asserts that the screen now says
`Hello from dsh-apk-vm`, and saves a 720×1280 screenshot to `examples/demo-out/`. No personal
APK, private key or host-specific path is required.

---

## Quickstart

### 1. Prerequisites

| Requirement | Notes |
| --- | --- |
| **DeepSeek Harness** | A profile that can install local plugin bundles (the desktop Web UI or any agent with the `plugin_manager` tool). |
| **Android SDK** | `platform-tools` (adb), `emulator`, `build-tools` (for `aapt2`), command-line tools (`sdkmanager`/`avdmanager`) and an AOSP system image. The SDK command-line tools need a JDK (17 works); on a cold machine the default `autoSetup` downloads a portable Temurin JDK 17 and bootstraps the SDK itself. |
| **AOSP system image** | `system-images;android-34;default;x86_64` (Android 14, API 34) — the image used for all measurements below. Configurable with `systemImage`. |
| **Hardware virtualization** | Required for the x86_64 image: AEHD or WHPX on Windows, KVM on Linux, HVF on macOS. See [acceleration matrix](#cpu-acceleration-matrix). |
| **Disk / RAM** | A few GB for the SDK + system image and the AVD (first-run provisioning downloads roughly 2.5 GB: JDK ≈190 MB + command-line tools + SDK packages + system image); an emulator with a modern desktop GPU is recommended. |
| **Node.js 24+** *(optional)* | Only for running this repository's checks ([Verification](#verification)). The plugin itself has no npm dependencies. |

The plugin's **Environment** card performs this check for you (see
[First run](#5-first-run)); the commands below are the manual equivalent.

#### CPU acceleration matrix

| Host OS | Backend | How to enable |
| --- | --- | --- |
| Windows | **AEHD** (Android Emulator Hypervisor Driver) | Install via SDK Manager package `extras;google;Android_Emulator_Hypervisor_Driver`, or the standalone installer; requires administrator rights and a reboot. Recommended when Hyper-V/WHPX is **not** active. |
| Windows | **WHPX** | Enable the *Windows Hypervisor Platform* optional feature (and Hyper-V if desired), reboot. Alternative when Hyper-V is already in use. |
| Linux | **KVM** | Load `kvm_intel`/`kvm_amd`, ensure `/dev/kvm` exists and your user can access it (e.g. `kvm` group), then reboot/login again. |
| macOS | **HVF** (Hypervisor.framework) | Built into macOS; the emulator uses it automatically on Intel and Apple Silicon hosts. |

Check the host before starting the plugin:

```bash
"$ANDROID_HOME/emulator/emulator" -accel-check
```

The plugin also runs the SDK's `emulator-check accel` itself and reports the result in
`/apk-vm/state` (`vm.accel`), `/apk-vm/setup` (`accel`) and the panel log. If no hypervisor is
usable, it **fails fast** with an explicit error instead of hanging for 20 minutes (the x86_64
image cannot boot under pure TCG).

### 2. Install the plugin

Copy or clone this repository anywhere local:

```bash
git clone https://github.com/yuxiaole-bili/dsh-apk-vm.git
cd dsh-apk-vm
```

Then pick one:

- **CLI npm install (community market / non-`desktop` profile)**:
  ```bash
  dsh plugin --profile web add dsh-apk-vm
  ```
  Source fallback: `dsh plugin --profile web add github:yuxiaole-bili/dsh-apk-vm`.
- **DSH Web UI** — open **Plugins**, choose to add/install a plugin bundle from a local
  directory, and select this folder. The bundle patch is [cordis.patch.yml](cordis.patch.yml);
  the `dsh.client` declaration in [package.json](package.json) loads `client.js` into the Web UI.
- **Agent tool** — ask a DSH agent to run `plugin_manager` with action `install_bundle` and the
  target set to this folder path.
- **CLI local install (non-Electron profiles only)** —
  `dsh plugin --profile <profile> add <path-to-this-folder>`. The Electron-managed `desktop`
  profile must be managed from the app UI instead.

After installing or upgrading the plugin, **reload the DSH Web page** so the new client bundle
is loaded.

### 3. Provide an Android SDK, system image and AVD (automatic by default)

With the shipped `autoSetup: true` this step is automatic: the first `/apk-vm/state` or
`/apk-vm/setup` request — opening the panel, or an Agent's first `apk_vm` call — detects what is
missing and provisions it in the background while the **Environment** card shows the current
step. The chain is:

1. **JDK 17** — when no system JDK/`JAVA_HOME` is found, a portable Temurin build is downloaded
   from Adoptium (`api.adoptium.net`, SHA-256 verified) into `~/.dsh/apk-vm/jdk` (override with
   `jdkRoot`). Adoptium's archive is hosted on GitHub; when that is unreachable (for example on
   mainland-China networks) a built-in Tsinghua mirror is tried next with the same checksum.
2. **Command-line tools** — `commandlinetools` are unpacked and SDK licenses accepted.
3. **SDK packages** — `platform-tools`, `emulator`, `build-tools` and `platforms`.
4. **System image** — the configured `systemImage` (default `system-images;android-34;default;x86_64`).
5. **AVD** — `avdName` (default `dsh_apk`) is created.

**Cancel** / **Retry** are available in the card, and the same state is exposed as `autoSetup`
in `GET /apk-vm/setup`. Set `autoSetup: false` to provision manually instead:

The plugin auto-discovers the SDK (`sdkRoot`, `ANDROID_HOME`, `ANDROID_SDK_ROOT`, then common
per-OS locations) and adb/emulator; the Environment card's one-click actions remain available as
a fallback (including **Create AVD** and, with `allowSetupDownloads: true`, an
`sdkmanager --install` for the image). The manual commands are:

```bash
sdkmanager --install "platform-tools" "emulator" "build-tools;34.0.0" \
  "system-images;android-34;default;x86_64"
avdmanager create avd -n dsh_apk -k "system-images;android-34;default;x86_64"
```

The plugin can also attach to an already-running adb device instead of spawning the AVD; set
`serial` (for example `emulator-5558` or `<device-ip>:5555`) and leave `emulatorPath`/`avdName`
unset.

### 4. Configure

The bundle ships with portable defaults (SDK auto-detection, `avdName: dsh_apk`). Review the
config for your machine — at minimum `roots` if you want extra APK scan directories. The full
list of keys is in the [configuration reference](#configuration).

```yaml
config:
  # sdkRoot: 'C:/Android/sdk'       # optional; otherwise auto-detected
  # emulatorPath: 'C:/Android/sdk/emulator/emulator.exe'  # optional; auto-detected
  # serial: 'emulator-5558'        # ...or attach an existing adb serial instead of spawning
  systemImage: 'system-images;android-34;default;x86_64'
  avdName: dsh_apk
  port: 5558
  roots: ['C:/projects']           # extra APK discovery roots (workspace is automatic)
  gpuMode: host
  accel: auto
  requireAccel: true
  quickBoot: true
  snapshotName: default_boot
  saveSnapshotAfterBoot: true
  prewarm: false                   # opt-in warm boot on plugin activation
  prewarmDelayMs: 3000
  autoStart: true
  multiInstance: true              # isolated VMs for concurrent agents
  maxInstances: 3                  # extra VMs (default VM is always available)
  instanceIdleMs: 900000           # stop idle extra VMs after 15 min (AVD kept)
  instanceReapIntervalMs: 60000
  # Resident shared default VM: lease can be released, VM/AVD are never deleted.
  # Idle -> suspend into the quick-boot snapshot; longer idle -> state "stopped"
  # (snapshot kept). Activity resets the timer and resumes it on demand.
  sharedResident: true
  sharedSuspendAfterMs: 300000     # suspend the default VM after 5 min idle
  sharedStopAfterMs: 3600000       # mark it "stopped" after 1 h suspended
  memoryGuard: true                # cap instances from host RAM; refuse low-memory starts
  # hostReserveMb: 4096            # RAM kept for the host/other apps
  # estimatedVmMb: 3072            # estimated cost of one local emulator
  vmPreset: standard               # standard | lite (1 GB / 2 vCPU / SwiftShader / 720p30)
  memoryPressureReap: true         # stop LRU idle VMs before creating another one
  bindTtlMs: 1800000               # VM binding lifetime; renewed by apk_vm calls
  orphanTtlMs: 7200000             # keep an unbound extra VM for 2h before reclaiming it
  lockEnforcement: all             # all | agents | off (operation-lock policy)
  lockControl: all                 # all | user (who may lock/unlock a VM)
  # avdRoot: 'D:/Android/avd'       # physical AVD root (default: ~/.android/avd)
  # dataPartitionMb: 4096           # data partition for NEW AVDs (default 6144)
# sharedUserdataBase: false    # Windows: new AVDs share <avdRoot>\_shared\base.qcow2
  # armTranslation: true         # use the Google APIs image (libndk_translation + arm64-v8a ABIs)
  allowRemote: false               # reject non-loopback VM API clients
  autoSetup: true                  # zero-config first run: auto-provision JDK 17 + SDK + image + AVD
  setupRetries: 3                  # retries per provisioning step (exponential backoff)
  retryDelayMs: 2000
  # minFreeDiskBytes: 6442450944   # cumulative free-disk budget before provisioning
  # jdkRoot: 'C:/tools/dsh-jdk'   # where the auto-downloaded JDK 17 lives
  # jdkVersion: 17                 # Temurin major version to provision (known-good table covers 17.0.21+9)
  # jdkMirror: 'https://mirrors.tuna.tsinghua.edu.cn/Adoptium'  # override the JDK mirror fallback
  # activityDir: 'C:/tools/apk-vm-activity'  # journal + screenshot storage (default <profile>/.apk-vm/activity)
  allowSetupDownloads: false       # gate the optional manual system-image download action
  # commandLineToolsUrl: 'https://example.com/commandlinetools-win-latest.zip'  # mirror for the tools archive
  # commandLineToolsSha256: '...'  # checksum for the custom archive
  # sdkManagerArgs: ['--no_https'] # passed verbatim to sdkmanager (mirrors / flags)
  # sdkManagerEnv: { SDK_TEST_BASE_URL: 'https://mirror.example.com/android/repository/' }
  # networkProxy: { host: 127.0.0.1, port: 7890 }  # --proxy_* flags for sdkmanager only
  scrcpy: true
  scrcpyMaxSize: 960
  scrcpyMaxFps: 60
  scrcpyBitrate: 6000000
  frameFps: 2                      # only the PNG fallback target (1-10)
```

If `emulatorPath` / `adbPath` are omitted, the plugin auto-discovers the Android SDK from
`sdkRoot`, then `ANDROID_HOME` / `ANDROID_SDK_ROOT`, then common per-user/system install
locations, and finally falls back to `PATH`. Spawning an AVD still needs `avdName`; use `serial`
to attach an existing device instead.

### 5. First run

1. Open the DSH sidebar and click **APK Virtual Machine**. On a cold machine the **Environment**
   card shows **Setup needed** and starts the automatic provisioning chain (progress with
   **Cancel** / **Retry**; see
   [step 3](#3-provide-an-android-sdk-system-image-and-avd-automatic-by-default)). Green
   **Ready** means the SDK, image, AVD and acceleration were found. Hypervisor setup is the one
   prerequisite the plugin cannot do for you — see [Prerequisites](#1-prerequisites).
2. Press **Start VM** (or let `prewarm`/`autoStart` boot it). The **first start is a cold boot**
   (measured 29.5 s on the reference host); the plugin then saves the quick-boot snapshot
   `default_boot`, and later starts restore it (measured 8.4–10.5 s).
3. Install an APK: click **Upload APK**, drag an `.apk` file onto the panel, or pick one from the
   discovered list / install by absolute path. The app is installed and launched automatically.
   Use the phone frame for input and the **Rooted debug** card for root shell, logcat, props,
   UI tree, rotation, recording, perf and screenshot.
4. Or delegate to an agent, for example: *"Use the `apk_vm` tool to install
   `C:/work/app.apk` and take a screenshot."*

---

## Configuration

All keys are optional; defaults are shown in the **Default** column.

| Key | Default | Purpose |
| --- | --- | --- |
| `emulatorPath` | auto-detected | Path to the Android emulator executable. Auto-discovered from the SDK / `PATH`. |
| `avdName` | — | AVD name to spawn. Required to spawn an AVD. |
| `serial` | — | Attach this adb serial instead of spawning an emulator. |
| `port` | `5558` | Emulator console port used when spawning. |
| `sdkRoot` | `ANDROID_HOME` / `ANDROID_SDK_ROOT` | Android SDK root for `adb`, `aapt2`, `emulator-check`, `sdkmanager`/`avdmanager`. |
| `adbPath` | `<sdk>/platform-tools/adb` | Explicit adb executable. |
| `systemImage` | `system-images;android-34;default;x86_64` (`arm64-v8a` on arm64 hosts) | System image required by the Environment card and used for AVD creation. Set `armTranslation: true` instead to use the Google APIs image, which ships `libndk_translation.so` and the `arm64-v8a` ABI. |
| `spawnEmulator` | `true` | Set `false` to only attach (never spawn). |
| `emulatorArgs` | `[]` | Extra argv appended to the emulator command line. |
| `roots` | `[]` | Extra APK discovery roots. The DSH working directory, `process.cwd()` and the home directory are added automatically. |
| `bootTimeoutMs` | `1200000` | Max wait for the guest to report `sys.boot_completed=1`. |
| `gpuMode` | `host` | `host` uses the real GPU; `swiftshader_indirect` is the software fallback for headless hosts. |
| `accel` | `auto` | `auto` detects AEHD/WHPX/KVM/HAXM/HVF; `on`/`off` force the decision. |
| `requireAccel` | `true` | Fail fast with an explicit error when no hypervisor is found, instead of booting forever under TCG. |
| `quickBoot` | `true` | Restore the saved AVD snapshot when present; `false` adds `-no-snapshot`. Setting it to `false` also stops saving new quick-boot snapshots, which frees the multi-GB `ram.img`/`ram.bin` set at the cost of a ~20–30 s cold boot. |
| `snapshotName` | `default_boot` | Snapshot name to load/save. |
| `saveSnapshotAfterBoot` | `true` | Save a snapshot after the first successful cold boot. |
| `prewarm` | `false` | Boot the VM in the background shortly after plugin activation. |
| `prewarmDelayMs` | `3000` | Delay before the prewarm start. |
| `autoStart` | `true` | Start the VM on the first `/apk-vm/state` or `/apk-vm/frame` request. |
| `autoReinstall` | `true` | Remember APKs installed through the plugin and reinstall missing ones on the next boot (registry in `<profile>/.apk-vm/installed-apps.json`, archived APKs in `<profile>/.apk-vm/apks`). Set `false` to opt out. |
| `remoteMaxSessions` | `4` | Maximum concurrent remote SSH VM sessions (1–16). |
| `camera` | `{ back: "emulated", front: "none", posters: [] }` | Guest camera modes and virtual-scene poster list (`posters` entries: `{name, path}`). |
| `mic` | `{ mode: "off" }` | Guest microphone: `off` / `host` (host input passthrough) / `file` (loop an audio file into a virtual source; Linux and remote hosts). Optional `backend`, `filePath`. |
| `multiInstance` | `true` | Allow isolated extra VMs for concurrent Agents. |
| `maxInstances` | `3` | Maximum number of extra instances (in addition to the default VM). Each running instance costs guest RAM/CPU. |
| `memoryGuard` | `true` | Cap the effective instance count from host RAM and refuse to start a local VM when free memory is below the reserve. Remote sessions are not counted. |
| `hostReserveMb` | `4096` | Host RAM kept free when computing the effective cap / deciding whether a new VM fits. |
| `estimatedVmMb` | `3072` | Estimated host RAM used by one local emulator (AVD RAM + qemu/GPU overhead) for the guard and the panel estimate. |
| `vmPreset` | `standard` | `standard` or `lite` (1 GB guest RAM, 2 vCPU, SwiftShader GPU, 1 fps PNG / 720p30 H.264). Applies to the default AVD (rewritten on activation) and to extra instances. |
| `memoryPressureReap` | `true` | When memory is tight, stop the least-recently-used idle local VM before creating another one. Extra VMs are stopped, never destroyed. |
| `instanceIdleMs` | `900000` | Stop an extra instance after this long without panel frames, a video client, or an Agent command (AVD is kept). |
| `instanceReapIntervalMs` | `60000` | How often the idle reaper checks extra instances. |
| `sharedResident` | `true` | Keep the default VM resident: leases can be released, but the VM and its AVD are never released/deleted. After `sharedSuspendAfterMs` idle it suspends into its quick-boot snapshot (state `suspended`, ~6 s resume); after `sharedStopAfterMs` it is marked `stopped` (snapshot/AVD kept). Any tool/panel/stream activity resets the idle timer. |
| `sharedSuspendAfterMs` | `300000` | Idle time (ms) before the resident default VM suspends into its quick-boot snapshot. |
| `sharedStopAfterMs` | `3600000` | How long the resident default VM may stay suspended before it is marked `stopped` (snapshot is kept). |
| `bindTtlMs` | `1800000` | Lifetime of a VM binding. Every `apk_vm` call that routes to the VM renews it; set `0` to disable expiry. |
| `orphanTtlMs` | `7200000` | How long an unbound extra VM stays an orphan (stopped, AVD kept) before it is reclaimed. Rebinding or an explicit takeover adopts it. |
| `lockEnforcement` | `all` | Operation-lock policy: `all` (hard lock for every other mutating client, including a panel takeover), `agents` (only other agents are blocked; the local panel may still operate a locked VM), `off` (locks are advisory and never block). |
| `lockControl` | `all` | Who may lock/unlock: `all` (agents or the panel) or `user` (panel/user only; `lock_vm`/`unlock_vm` return an error). |
| `operatorEnabled` | `true` | Register the `vm_operator` tool and the `apk-vm-operator` agent preset. Set `false` to hide delegation and use `apk_vm` directly (restart required). |
| `operatorInheritBinding` | `true` | Operator subagents act on the **parent conversation's** VM binding instead of claiming a VM for their own child session. Hot setting. |
| `operatorMaxConcurrent` | `1` | How many operator dispatches a conversation may have in flight at once (1–8). A further call returns `EOPERATOR_BUSY`. Hot setting. |
| `operatorPreset` | `apk-vm-operator` | Advanced: agent-preset id the `vm_operator` tool spawns. Keep the default unless you provide your own preset row. |
| `operatorToolName` | `vm_operator` | Advanced: name of the delegation tool registered in the tool registry. |
| `armTranslation` | `false` | Use the Google APIs system image (`system-images;android-34;google_apis;x86_64`), which ships Google's `libndk_translation.so` and the `arm64-v8a` ABI so arm64-only APKs install and run on the x86_64 emulator. An explicit `systemImage` wins over this flag. |
| `avdRoot` | `%USERPROFILE%\.android\avd` | Physical AVD root directory. Point it at another drive to keep multi-GB AVDs off the system disk; existing AVDs can be moved and their `.ini` `path=` updated. Applies to new AVDs, snapshots, storage accounting and the emulator process (`ANDROID_AVD_HOME`). Also accepts `avdHome` as an alias. |
| `dataPartitionMb` | `6144` | Data-partition size (MB, 1024–16384) written into AVDs created from now on. The emulator allocates a full-size `userdata-qemu.img`, so lowering it shrinks new VMs; an existing AVD needs a data reset. |
| `sharedUserdataBase` | `false` | Windows only: new AVDs get a copy-on-write `userdata-qemu.img.qcow2` overlay backed by `<avdRoot>\_shared\base.qcow2` (build it with `build-shared-base`). Requires `qemu-img` from the emulator directory. |
| `allowRemote` | `false` | Allow non-loopback clients to reach `/apk-vm/*` and `/apk-vm/ws` (only behind your own authenticated proxy). |
| `allowSetupDownloads` | `false` | Allow the Environment card's `install-image` action to run `sdkmanager --install` (large download). |
| `autoSetup` | `true` | Provision a missing JDK 17 / SDK packages / system image / AVD automatically on first use (roughly 2.5 GB on a cold machine). Set `false` to keep setup manual. |
| `jdkRoot` | `~/.dsh/apk-vm/jdk` | Where the auto-downloaded Temurin JDK 17 is installed. A system JDK / `JAVA_HOME` is preferred when present. |
| `jdkVersion` | `17` | Temurin major version to provision when `autoSetup` needs a JDK. |
| `jdkMirror` | built-in Tsinghua mirror | Mirror base URL (or array of bases) used for the Temurin JDK archive when the GitHub-hosted Adoptium download is unreachable, verified with the same SHA-256 checksum. Env: `DSH_APK_VM_JDK_MIRROR`; an empty value disables the fallback. |
| `setupRetries` | `3` | Automatic retries per provisioning step after a transient network/command failure (exponential backoff). |
| `retryDelayMs` | `2000` | Base delay between provisioning retries; doubled each attempt. |
| `minFreeDiskBytes` | `6442450944` (6 GB) | Cumulative free-disk budget checked before provisioning starts (JDK + tools + image + AVD). |
| `commandLineToolsUrl` | Google archive | Optional mirror URL for the command-line-tools archive (checksum option below). |
| `commandLineToolsSha256` | — | Optional SHA-256 for `commandLineToolsUrl`; the download is verified like the JDK. |
| `sdkManagerArgs` | `[]` | Extra arguments passed verbatim to `sdkmanager` (for example `["--no_https"]` for a mirror). |
| `sdkManagerEnv` | `{}` | Extra environment variables for `sdkmanager` (for example `SDK_TEST_BASE_URL` for an SDK mirror). |
| `networkProxy` | — | `{host, port, user, password}` translated into `--proxy_*` flags for `sdkmanager` only; the plugin itself never proxies its own requests. |
| `activityDir` | `<profile>/.apk-vm/activity` | Where the Agent activity journal (`activity.jsonl`) and its screenshots are stored. |
| `frameFps` | `2` | PNG fallback target frame rate, 1–10 (the H.264 path is not affected). |
| `scrcpy` | `true` | Enable the H.264/WebCodecs transport. |
| `scrcpyMaxSize` | `960` | Encoder max size; 960 yields 540×960 video. |
| `scrcpyMaxFps` | `60` | Encoder frame-rate cap, 1–60. |
| `scrcpyBitrate` | `6000000` | Video bitrate in bits/s. |
| `scrcpyPort` | `27183` | Local adb-forward port for the scrcpy server tunnel. |
| `scrcpyJarPath` | vendored JAR | Override the scrcpy server JAR path. |

The Environment report (`GET /apk-vm/setup`) returns `ok`, `platform`, `sdkRoot`, `adbPath`,
`emulatorPath`, `avdmanagerPath`, `sdkmanagerPath`, `emulatorVersion`, `systemImage` +
`systemImagePresent`, `avdName` + `avdPresent` + `avdPath`, `javaHome` + `javaPresent`,
`accel { available, backend, detail }`, `hypervisorNotes`, `missing[]` and `actions[]` with
per-action availability. It also carries the auto-setup state: `autoSetupEnabled` plus
`autoSetup { state, step, totalSteps, stepId, message, error, warnings[], startedAt,
finishedAt }`; `POST /apk-vm/setup` with `{ action: "auto-setup" }` starts/retries provisioning
and `{ action: "cancel-auto-setup" }` cancels it.

`GET /apk-vm/state`, `GET /apk-vm/emulators`, `GET /apk-vm/instances` and the
`apk_vm` `list_instances` action also expose a `memory` object:
`{ available, totalMb, freeMb, reserveMb, estimatedVmMb, guard, pressureReap,
requestedMaxInstances, effectiveMaxInstances, preset: { name, ramSizeMb, cores, ... },
limited, reason }`. It is the same object the panel uses for the host-memory line and the
instance cap. `POST /apk-vm/instances` (create) and `create_instance` honour it: when a local VM
does not fit, the request fails with an actionable error, or `memoryPressureReap` stops an idle
VM first.

---

## Architecture

```
┌────────────────────────────── DSH Web UI ────────────────────────────────┐
│ sidebar.panellist [apk-vm, order 30] ──click──▶ main[apk-vm] panel       │
│                         Client half: client.js                           │
│  Environment card · upload/drop · APK list · phone frame (WebCodecs      │
│  canvas or PNG fallback) · Rooted debug card                             │
└──────────────────────────────────┬───────────────────────────────────────┘
                                   │ same-origin HTTP + WebSocket
┌──────────────────────────────────▼───────────────────────────────────────┐
│ DSH Host: index.js  (/apk-vm/* routes, ws relay, debug API, agent tool)  │
│  ├─ lib/android.js  AndroidVm: AVD lifecycle, adb, aapt2, input, debug   │
│  ├─ lib/setup.js    Environment detection, createAvd, installSystemImage │
│  ├─ lib/scrcpy.js   ScrcpySession: push server, adb forward, H.264 demux │
│  │                  (Annex-B → AVCC), control messages (RESET_VIDEO, …)  │
│  └─ lib/ws.js       dependency-free RFC 6455 WebSocket server            │
└──────────────────────────────────┬───────────────────────────────────────┘
                                   │ adb
                    ┌──────────────▼──────────────┐
                    │ AOSP Android Emulator        │
                    │ Android 14 / API 34, x86_64  │
                    │ userdebug, adbd as root      │
                    └──────────────────────────────┘
```

| Layer | Implementation | Role |
| --- | --- | --- |
| VM | AOSP Android Emulator (`emulator` + `system-images;android-34;default;x86_64`) | Boots the open-source Android system image; driven through adb. |
| Setup | [lib/setup.js](lib/setup.js), [lib/jdk.js](lib/jdk.js), [lib/autosetup.js](lib/autosetup.js) | Dependency-free SDK / adb / emulator / AVD / acceleration detection plus one-click `create-avd` and optional `install-image`; `lib/jdk.js` provisions a managed Temurin JDK 17 and `lib/autosetup.js` runs the first-use auto-provisioning chain. |
| Journal | [lib/activity-log.js](lib/activity-log.js) | Records every `apk_vm` tool call and every mutating panel/HTTP request (`source: tool|http|system`; action, argument preview, result/error, duration, instance, screenshot for mutating actions) as local JSONL + PNGs; backs the panel timeline and the `/apk-vm/activity` routes. |
| Installed apps | [lib/installed-apps.js](lib/installed-apps.js) | Persists APKs installed through the plugin (`<profile>/.apk-vm/installed-apps.json`, archived copies under `<profile>/.apk-vm/apks`) and re-installs missing packages on the next boot (`autoReinstall`). |
| Memory | [lib/memory.js](lib/memory.js) | Host RAM snapshot, effective instance cap derived from RAM, `standard` / `lite` preset resolution and the low-memory start checks used by `lib/instances.js`; exposed as `memory` on `GET /apk-vm/state`, `/apk-vm/emulators` and `/apk-vm/instances`. |
| Streaming | scrcpy 5.0.1 server (`lib/vendor/scrcpy-server-v5.0.1.jar`, pushed to `/data/local/tmp/scrcpy-server.jar`) + [lib/scrcpy.js](lib/scrcpy.js) | H.264 screen capture and the scrcpy control protocol, without the desktop scrcpy client. |
| Device bridge | `adb` from Android SDK platform-tools | install / launch / screencap / input / logcat / file push-pull. |
| Plugin runtime | DSH plugin APIs (`slots`, `locale`, `webServer`, `tools`, `dsh.client`) | Sidebar entry, main panel, same-origin HTTP/WebSocket control plane, agent tool. |

No npm dependencies are used: the Host half imports only Node built-ins, `client.js` is a
pre-built browser bundle, and the plugin has no build step.

### Fast start: four layers

| Layer | What it does |
| --- | --- |
| **Hardware CPU acceleration** | Runs `emulator-check accel`; when AEHD / WHPX / KVM / HAXM / HVF is usable the emulator gets hardware virtualization. Pure TCG is never silently attempted for the x86_64 image (`requireAccel: true` fails fast with a clear error). |
| **Host GPU** | `-gpu host` renders the VM with the real GPU instead of SwiftShader; switch `gpuMode` on headless/no-GPU hosts. |
| **Quick-boot snapshot** | The first successful cold boot saves `adb emu avd snapshot save default_boot`; later starts pass `-snapshot default_boot`. A leftover `ram.img` without `snapshot.pb` is not treated as a valid snapshot. |
| **Warm start** | `prewarm: true` boots the VM ~3 s after plugin activation; `autoStart: true` boots it on the first `/apk-vm/state`/`/apk-vm/frame` request. |

`/apk-vm/state` exposes `vm.bootKind` (`cold` / `snapshot` / attach), `vm.bootMs`,
`vm.accel`, `vm.gpuMode` and `vm.snapshotAvailable`; the panel shows `cold Ns` / `quick Ns`.

### H.264 streaming and input

The default transport (when `scrcpy: true`) is:

```
scrcpy-server (guest H.264) → adb forward → ScrcpyVideoDemuxer → Annex-B→AVCC
  → /apk-vm/ws WebSocket → browser VideoDecoder → <canvas>
```

- WebSocket text frame `init`: `{ codec:"h264", codecString, description (avcC, base64),
  width, height, maxFps, bitrate }`.
- Binary frame: `[0]=1][1=keyframe flag][2..9]=pts (int64 LE)][10..]=AVCC NAL units]`.
- A client that connects to an already-running session triggers a scrcpy control
  `RESET_VIDEO` (type 17) so it receives a fresh keyframe; clients drop delta frames until the
  first keyframe so the canvas never decodes garbage.
- The session is shared by all connected clients; when the last client disconnects the scrcpy
  encoder is stopped after a grace period (the VM keeps running). Stopping/restarting the VM or
  unloading the plugin stops the stream.
- Input is independent of the streaming path: `/apk-vm/input` remains the only input channel
  (the panel does not bypass it), so input keeps working with the PNG fallback.

The protocol notes collected while implementing this against scrcpy 5.0.1 are in
[spike/scrcpy/PROTOCOL.md](spike/scrcpy/PROTOCOL.md).

### HTTP control plane (same origin, local only)

Every route rejects cross-origin requests; the WebSocket upgrade is checked the same way.
JSON bodies are bounded to 64 KiB; the raw APK upload is bounded to 500 MiB.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/apk-vm/state` | VM state, serial, boot time/kind, accel/GPU, root/debug status, display size, current APK, stream counters, log tail. |
| GET | `/apk-vm/setup?force=1` | Environment report (SDK/adb/emulator/tools/image/AVD/acceleration, missing items, available actions). Cached ~15 s. |
| POST | `/apk-vm/setup` | `{"action":"refresh"\|"create-avd"\|"install-image"\|"install-tools"\|"bootstrap-sdk"}` plus `"auto-setup"` / `"cancel-auto-setup"` for first-use provisioning. `install-tools`/`bootstrap-sdk` accept optional `packages`; manual download actions require `allowSetupDownloads: true` or `confirmDownload: true` (otherwise `403`). |
| GET | `/apk-vm/apks` | Discover `*.apk` files under the configured roots. |
| GET | `/apk-vm/apk-info?path=…` | Static APK metadata (package/version/targetSdk/permissions/features/native code/launch activity/icon path) via `aapt2`. |
| GET/HEAD | `/apk-vm/apk-icon?path=…` | Extract the raster launcher icon from the APK ZIP (PNG/WebP/JPEG). |
| GET | `/apk-vm/devices` | List adb devices (`serial`, `state`, `kind`, `model`, `product`, transport) plus current/managed-device metadata. |
| POST | `/apk-vm/device` | `{"serial":"<adb-serial>"}` attach an online physical/network device; `{"serial":""}` detach and restore the managed AVD. |
| GET/POST | `/apk-vm/remote` | Multi-session SSH-proxied VMs: `POST {"action":"connect","profile":{host,user,keyPath?,sshPort?,remotePort?,avdName?,launch?},"connectTimeoutMs"?}`, `{"action":"disconnect","id"?,"stopEmulator"?,"detachDevice"?}`, `{"action":"remove-session","id"?}`, `{"action":"status"}`, `{"action":"save-profile"}`, `{"action":"forget-profile","id"?}`; `GET` returns `{sessions,profiles,counts,…}`. |
| GET | `/apk-vm/emulators` | Merged local + remote emulator inventory (`local`, `remotes[]`, `updatedAt`). |
| GET | `/apk-vm/guide` | Agent playbook (`docs/AGENTS.md`) as Markdown; same content as `apk_vm` action `guide`. |
| GET/POST | `/apk-vm/camera` | Virtual camera settings: `POST {"action":"save"|"apply","camera":{back,front,posters[]},"restart"?}`. |
| GET/POST | `/apk-vm/mic` | Virtual microphone settings: `POST {"action":"save"|"apply","mic":{mode,backend,filePath},"restart"?}`. |
| POST | `/apk-vm/vm` | `{"action":"start"\|"stop"\|"restart"\|"snapshot"}`. |
| POST | `/apk-vm/install` | `{"path":"C:/path/app.apk"}` → install + launch. |
| POST | `/apk-vm/upload` | Raw APK/APKS/XAPK/AAB bytes (≤ 500 MiB) with the file name in the `x-apk-name` header → validate ZIP/APK magic, write to the OS temp dir, install + launch. |
| GET | `/apk-vm/frame?t=…` | Latest PNG frame (`409` while the VM is not ready). |
| POST | `/apk-vm/input` | `tap` / `swipe` / `key` / `text` payloads. |
| POST | `/apk-vm/touch` | Multi-touch scrcpy control (`{"action":"down\|move\|up\|cancel","pointerId":0,"x":…,"y":…}` in video-frame coordinates) for pinch/zoom. |
| GET/POST | `/apk-vm/clipboard` | Read the device clipboard (`GET`, scrcpy `GET_CLIPBOARD`) or write text (`POST {"text":…}`). Explicit calls only; no background clipboard sync. |
| GET/POST | `/apk-vm/snapshots` | List named AVD snapshots; `POST {"action":"save\|load\|delete","name":…}`. |
| POST | `/apk-vm/ui-test` | `{"name":…,"assertions":[…],"updateBaseline":false}` — UIAutomator assertions + exact-byte screenshot baseline; returns JSON and Markdown. |
| POST | `/apk-vm/network/har` | `{"path":"…har","method"?,"status"?,"domain"?,"search"?}` — load an external proxy HAR, summarize/filter and include bounded entries + curl. |
| POST | `/apk-vm/stream` | `{"fps":1–10}` — set the PNG fallback target frame rate. |
| POST | `/apk-vm/stream/quality` | `{"preset":"low\|balanced\|high"}` — change H.264 resolution/bitrate/fps; the scrcpy session reconnects. |
| GET (upgrade) | `/apk-vm/ws` | WebSocket H.264 stream (see above). |
| GET/POST | `/apk-vm/bindings` | `GET` returns the current binding, the default binding and all bindings; `POST {"action":"bind\|release\|takeover\|lock\|unlock","instanceId":"default","force"?}` manages them. Conflicts return `409` with `code` `vm-bound` / `vm-locked` / `vm-expired`. `/apk-vm/ownership` is an alias. |
| GET | `/apk-vm/instances` | List default + extra VM instances, including `name`, `binding` (`kind`: `shared`/`session`, `ownerId`, `since`, `expiresAt`, `locked`), `lastUsedAt`, `idleMs`, `idleTimeoutMs`, `videoClients`. |
| POST | `/apk-vm/instances` | `{"name":"agent-a","start":true}` — create an isolated AVD/VM; every extra instance has its own H.264 stream. `{"action":"rename","instance":"default","name":"QA phone"}` sets a display name. |
| DELETE | `/apk-vm/instances/:id` | Stop/dispose an extra instance (the default cannot be destroyed). |
| GET/POST | `/apk-vm/instances/:id/...` | Per-instance mirror of `state`, `frame`, `vm`, `input`, `install`, `upload`, `debug/*`. |
| GET | `/apk-vm/activity?limit=&beforeId=&action=&instanceId=&ok=` | Agent activity journal, newest first, with `stats`; `enabled: true`. |
| GET | `/apk-vm/activity/<id>/shot` | PNG screenshot attached to one activity entry. |
| POST | `/apk-vm/activity/clear` | Clear the activity journal and its screenshots. |

Uploaded APKs are written under `<os temp>/dsh-apk-vm-uploads` and that directory is removed
when the plugin is disposed (best-effort stale-file cleanup also runs before each upload).

---

## Rooted debug surface

The VM image is the AOSP `android-34;default;x86_64` **userdebug** build. After every boot the
Host half prepares a rooted debug environment and captures it in the quick-boot snapshot:

- **adb root by default.** `_prepareDebugSystem()` runs `adb root`, waits for adbd, and verifies
  `uid=0(root)`. The image has `ro.debuggable=1` and `ro.adb.secure=0`, so there is no adb
  authorization prompt. State reports `root: true` plus identity (`debugBuild`, `adbSecure`).
- **Debug-friendly settings.** adb/development settings enabled, package verifier and
  adb-install verification disabled, `persist.sys.usb.config=adb`, root-access property set.
- **On-device toolkit** at `/data/local/tmp/dsh/debug.sh` (+ `README.txt`, mode 755):
  `info | logs [lines] | prop <name> [value] | pkgs | install <apk> | help`.
- **Snapshot persistence.** Root state, settings and the toolkit are captured by
  `adb emu avd snapshot save default_boot`; a quick boot restores them and `adb root` is
  re-applied idempotently.
- The emulator accepts only `-prop qemu.*` arguments, so root/debug state is applied right after
  boot (not faked via a `-prop ro.*` flag) and then snapshotted.

### Debug HTTP API (same origin)

| Method | Path | Operation |
| --- | --- | --- |
| GET | `/apk-vm/debug/info` | serial, identity (Android/API/ABI/debug), root, toolkit, display, uptime. |
| POST | `/apk-vm/debug/shell` | `{"command":"id; getprop …"}` → rooted shell (bounded stdout/stderr/code). |
| GET | `/apk-vm/debug/logcat?lines=200&buffer=main&filter=…` | bounded logcat dump; `buffer=crash` for the crash buffer. |
| GET/POST | `/apk-vm/debug/prop` | read (`?name=`) / write (`{"name","value"}`) system properties. |
| GET | `/apk-vm/debug/packages` | third-party (or `?all=1` all) packages with APK paths. |
| POST | `/apk-vm/debug/root` | ensure adbd is root. |
| POST | `/apk-vm/debug/push` | `{"localPath","remotePath"}` (remote under `/data/local/tmp`, `/sdcard`, `/storage/emulated/0`). |
| POST | `/apk-vm/debug/pull` | `{"remotePath","localPath"}` (local confined to APK roots + temp). |
| POST | `/apk-vm/debug/reboot` | `{"mode":"system"\|"recovery"\|"bootloader"}`. |
| POST | `/apk-vm/debug/action` | `force-stop` / `clear-data` / `uninstall` by package name. |
| POST | `/apk-vm/debug/rotate` | `{"orientation":"portrait"\|"landscape"\|"left"\|"right"\|"upside-down"}` or rotation `0..3`; locks the guest rotation. |
| GET | `/apk-vm/debug/ui` | UIAutomator hierarchy XML (bounded to 500 000 chars) plus node count and guest remote path. |
| POST | `/apk-vm/debug/record` | `{"seconds":1–60}` (default 5) → `screenrecord` MP4 pulled to the host temp dir; returns `localPath` and byte size; the panel auto-downloads it. |
| GET | `/apk-vm/artifacts?name=…` | Download a screenshot/recording previously written by the plugin into the OS temp dir (basename whitelist, no arbitrary paths). |
| GET | `/apk-vm/debug/perf` | load average, `/proc/meminfo` totals/free/available and the first lines of `dumpsys cpuinfo`. |
| GET/HEAD | `/apk-vm/debug/screenshot` | PNG download (`Content-Disposition: attachment`). Add `?overlay=1` to draw the current UIAutomator interactive-node boxes on the image. |
| POST | `/apk-vm/debug/env` | `{"action":"capture"\|"restore","envSnapshot":{…}}` — snapshot or re-apply network mode, proxy, DNS intent, hosts and port/reverse forwards. |

### Agent tool `apk_vm`

Registered globally through `ctx.tools`, so every DSH agent can operate the rooted VM directly:
`info`, `shell`, `logcat`, `getprop`, `setprop`, `packages`, `install`, `push`, `pull`,
`reboot`, `root`, `force_stop`, `clear_data`, `uninstall`, `rotate`, `ui_dump`, `record`, `perf`,
`screenshot` (add `overlay:true` for UIAutomator boxes), high-level input `tap` / `swipe` / `long_press` / `key` / `text`
(device coordinates), **CSS-coordinate input** `tap_css` / `tap_selector`, Unicode `type_text`,
**WebView CDP** `webview` (`list|eval|click|wait_for|insert_text|info`), conditional `wait_for`,
network `reverse-add` / `reverse-remove` / `reverse-list` / `validate`, environment
`env_snapshot` / `env_restore` and raw `adb` argv,
UI automation `find_ui` / `assert_text` / `tap_text` (UIAutomator text/resource-id/content-desc/class),
clipboard `clipboard_get` / `clipboard_set`,
static `apk_info` (metadata without booting a VM),
device management (`devices`, `attach_device`, `detach_device`),
plus `start` / `stop` and instance management (`list_instances`, `create_instance`,
`destroy_instance`). It calls the same Host methods as the HTTP routes and the panel (no
duplicated logic).

An agent-facing playbook ships in [docs/AGENTS.md](docs/AGENTS.md) and is readable at runtime
with `{"action":"guide"}` (or `GET /apk-vm/guide`): the standard loop, action map,
device-pixel vs CSS-coordinate rules, WebView/CDP usage, instance and remote-session handling,
and error recovery.

The **first `apk_vm` call in a new conversation** returns that guide once
(`result.guideRequired: true`) and executes nothing: read it, then repeat the call. The default
instance is shared until a session binds it; when a conversation needs a long-lived debugging VM,
`claim_vm {"instance":"default"}` binds it or `create_instance` starts an isolated extra VM.
Entering the shared VM from a different conversation resets the guest to its home screen.

For concurrent Agents, pass `instance` to target a specific VM; when omitted, the tool resolves
the calling session's binding (first conversation binds the default VM; later conversations get
isolated instances created on demand until `maxInstances`). Bindings survive plugin restarts
(30 min TTL, renewed by use); an unbound extra VM becomes an orphan and is reclaimed after 2 h.
`owner_status` reports bindings, `claim_vm` / `release_vm` bind and release, and
`ownerForce=true` (alias `force=true`) is an explicit takeover. Each extra instance has its own
H.264 WebSocket (`/apk-vm/instances/<id>/ws`) and falls back to PNG if WebCodecs is unavailable.

0.18.0 additions from the usage feedback: `hide_keyboard`; `saveTo` on `screenshot` / `logcat` /
`webview eval`; `dest` on `pull`; `settleMs` on taps/swipes/clicks; `maxChars`, `testid`,
`predicate`, `hideKeyboard`, `tag`, `keyword`, `regex` parameters; and structured objects back
from `tap_selector` / `webview` `click` / `wait_for` / `insert_text`.

UI automation is live-verified against a multi-instance VM: `find_ui {"text":"Phone"}` returned
`Phone @ 102,1121`, `assert_text {"text":"Phone"}` found one node, `tap_text {"text":"Phone"}`
tapped that center and opened the app, and `key HOME` returned to the launcher.

### VM operator subagent (`vm_operator`)

Instead of calling `apk_vm` from the main conversation, agents can **delegate** Android work to a
dedicated operator subagent. The main agent states the requirement; the operator plans and runs
the `apk_vm` steps in its own context and returns a short, structured report. The main context
then only keeps the task, the dispatch record and the final report — not the dozens of
screenshots, UI dumps and retries.

```jsonc
{ "task": "Install D:/work/app-debug.apk on the default VM, sign in as qa_team, and confirm the home tab shows 首页. Report the exact texts you verified." }
```

- **Tool:** `vm_operator` is registered next to `apk_vm` (name configurable through
  `operatorToolName`). Arguments: `task` (required, self-contained requirement), optional
  `instance` (VM hint / target), optional `model`, `provider`, `reasoning_effort` (per-call model
  override; the route is validated against the subagent allow-list) and `name` (operator label).
  It returns immediately with `{ kind: "activation", name, childId, preset, provider, label }`;
  the operator's report arrives as a normal subagent completion notice.
- **Preset:** `apk-vm-operator` is an `@deepseek-ai/dsh-agent-preset` inserted by this plugin's
  `cordis.patch.yml` (row id `preset-apk-vm-operator`, order 20). It has a specialized
  Chinese/English system prompt (goal → observe → act → verify → report, with the
  `STATUS / DID / EVIDENCE / NOT_DONE / NEXT` report format), a restricted tool set (only
  `apk_vm` via `tool-registry-native` `allow: [apk_vm]`) and the standard compaction plugins for
  long sessions. The persona is defined once in `lib/vm-operator.js`; `scripts/sync-operator-preset.mjs`
  regenerates the preset block in `cordis.patch.yml` (`--check` fails when they drift).
- **Binding inheritance:** when `operatorInheritBinding` is on (default), a subagent carrying
  the `apk-vm-operator` preset resolves the VM owner by walking its `parentSession` chain to the
  main session, so `apk_vm` inside the operator acts on the parent's VM (same leases, locks and
  activity attribution, plus `operatorFor: <child session id>`). Ordinary subagents do **not**
  inherit and still get `vm-bound`. Set `operatorInheritBinding: false` to give operators their
  own isolated binding instead.
- **Concurrency:** at most `operatorMaxConcurrent` (default 1) dispatches run per owner at once;
  a second call returns `EOPERATOR_BUSY` with the current count. Operators cannot call
  `vm_operator` recursively. `operatorEnabled: false` hides the tool and requires a restart.
- **Requirement:** the operator uses DSH's subagent runtime (`ctx.subagents` with the `spawn`
  provider) and agent presets, which need DSH **0.4.0-rc.1+**. On older hosts the tool returns a
  clear error and `apk_vm` keeps working directly.
- **Fallback:** direct `apk_vm` calls remain available; the operator is an optional optimization,
  not the only way to drive a VM. Design and open questions live in
  [docs/DESIGN-vm-operator-subagent.md](docs/DESIGN-vm-operator-subagent.md).

#### Delivery contract for long delegations (0.18.1)

The 2027-01-01 VM operator usage feedback asked for three things; 0.18.1 adds them as optional
`vm_operator` arguments (existing calls keep working unchanged):

- **Artifacts land in the workspace.** `artifactDir` (workspace-relative; default
  `.apk-vm/operator/<stamp>-<label>` when the session has a workspace) is created before the
  operator starts and described in its brief. Screenshots use `screenshot {saveTo}`, reports use
  the host-only `save_artifact {saveTo, content}` action, and `artifact_manifest {dir}` writes
  `manifest.json` with `path / bytes / sha256` for every file. The result carries
  `artifactDir`; the operator's report references files by their exact names relative to it.
- **Progress + steering.** `apk_vm {action: "operator_progress", summary, phase?, done?, total?}`
  (host-only; operator sessions only) sends a `[vm_operator progress] 3/5 (60%) · audit — …`
  message to the parent conversation through `ctx.subagents.sendMessage`. The parent can steer
  the running operator with the normal `send_message` tool.
- **Reference attachments and a must-check list.** `attachments` (workspace / roots / temp
  paths, ≤ 20) are resolved on the host: text documents are inlined into the brief (capped at
  12k chars each / 30k total), images are copied to `<artifactDir>/attachments/` and a temp
  path is given so the operator can `push` them to the guest; `checklist` (≤ 30 items) makes
  the operator answer every item in its `CHECKLIST:` section and put any blocked item at the
  top (`BLOCKED: …`).
- **Host-only helpers:** `save_artifact`, `artifact_manifest` and `operator_progress` are
  available from `apk_vm` without a VM handle, a binding or readiness (they never touch the
  device).

### Panel UI

The APK VM panel has an **Environment** card (readiness, missing items, Create AVD / Download
image / Re-check) and a **Rooted debug** card: root/shell badge, Android/API/ABI line, rooted
command input (equivalent to `adb shell`), Logcat / **Live logcat** / **Crash log** / Props / Root /
**UI tree** / **Perf** /
**Record 5s** / **Rotate** / **Screenshot** buttons, and a bounded output console.

---

## Compatibility with dsh-better-sidebar

[dsh-better-sidebar](https://github.com/omdsh-dev/DSH-better-sidebar) is the community sidebar
workbench (right-sidebar tabs, bottom workbench, file viewers). When it is active, this plugin
registers a real tab type through its documented service — no forks, no DOM hacks, no hard
dependency:

- The client half defers with `ctx.inject(['betterSidebar'], …)`, so the plugin keeps working
  unchanged on a plain DSH and simply gains the tab when the service appears.
- `ctx.betterSidebar.registerTab({ id: 'apk-vm:preview', title, description, icon, order: 60,
  single: true, component })` — the tab appears in the native right Sidebar's **+** menu and in
  the bottom workbench, rendered with the same VM console adapted to a narrow pane (stacked APK
  list, compact header, `visible`-gated frame polling).
- The main panel gains an **"Open in side bar"** action that calls
  `ctx.betterSidebar.openTab({ type: 'apk-vm:preview', target: 'right' })` for the active
  session (with a clear message when no session is open).
- Everything degrades cleanly: the service is optional, and a missing/broken service never
  affects the native `main` panel or the left sidebar entry.

Live-verified in the reference profile: the `sidebar.right.pane.tab` slot lists the occupant
`dsh-better-sidebar:apk-vm:preview` (`active: true`). The sandbox test
[spike/ui-better-sidebar-smoke.cjs](spike/ui-better-sidebar-smoke.cjs) separately asserts
descriptor fields, localization, disposal, the "already present" path, and resilience when the
service disappears.

---

## Performance

Measured on the **reference host**: Windows x64, AEHD 2.2 hardware acceleration, `-gpu host`
(NVIDIA RTX 5070 Ti), AOSP `system-images;android-34;default;x86_64` (Android 14 / API 34).
These are observations from a single machine, not universal guarantees.

| Metric | Result |
| --- | --- |
| Cold boot (first boot; also after re-saving the snapshot for the current AVD config) | **29.5 s** |
| Quick boot (snapshot restore) | **8.4 s** measured (`Boot completed in 8371 ms`, `bootKind: snapshot`); **8.4–10.5 s** across runs — inside the 30 s target |
| Raw H.264 stream over `/apk-vm/ws` (60 Hz animation test app) | **~59.3 fps** (425–474 packets in 8 s, zero protocol errors) |
| Headless browser software WebCodecs decode | **318 frames / 6.32 s = 50.3 fps** (~57 fps excluding ~0.7 s startup) |
| Late second client (keyframe recovery) | **234 packets / 4 s (~58.5 fps)** after `RESET_VIDEO` |
| PNG `screencap` fallback | **~1.1 fps** at 720×1280 (transport limit; not a regression) |
| Rooted guest | `adb shell id` = `uid=0(root)`; `ro.debuggable=1`; `ro.adb.secure=0`; toolkit installed (755) |

FPS is **content-driven**: scrcpy only emits frames when the screen changes, so a static home
screen legitimately shows a low FPS. The 60 Hz animation test sustains ~59 fps over the wire.
The `Target FPS` selector applies only to the PNG fallback; the H.264 path is capped by
`scrcpyMaxFps`.

Host memory is the other cost driver: each local emulator costs roughly 2–3 GB (1.5 GB AVD RAM
plus qemu/GPU overhead). With `memoryGuard: true` the effective instance cap is derived from
total RAM minus `hostReserveMb` (4 GB) divided by `estimatedVmMb` (3 GB), then clamped by
`maxInstances`: 8 GB → 1 VM, 16 GB → 3 (the default requested cap), 32 GB+ → 3. A 16 GB desktop
that also runs an IDE and a browser is happier with `maxInstances: 2`; `vmPreset: lite` lowers
the guest to 1 GB / 2 vCPU / SwiftShader and a 720p30 stream when you need a third.

---

## Verification

### Automated checks (CI)

[.github/workflows/ci.yml](.github/workflows/ci.yml) runs on `ubuntu-latest` with Node.js 24 on
every push and pull request (full headless suite), plus a **cross-platform headless matrix**
(`ubuntu-latest`, `windows-latest`, `macos-latest`) that runs syntax checks, setup detection,
instance lifecycle and the UI bundle smoke test:

- `node --check` on `index.js`, `client.js` and every `lib/*.js` module;
- [spike/ui-smoke.cjs](spike/ui-smoke.cjs) — 136 sandbox assertions against the real client
  bundle (module wrapper, registration, i18n, rendering states, POST handlers);
- [spike/ui-better-sidebar-smoke.cjs](spike/ui-better-sidebar-smoke.cjs) — descriptor /
  localization / disposal / fallback assertions for the optional integration;
- [spike/setup-smoke.mjs](spike/setup-smoke.mjs) — 30 hermetic environment-detection /
  create-avd / install-image / setup-report checks (mocked OS layouts and `exec`, no SDK needed);
- [spike/android/mock-device.mjs](spike/android/mock-device.mjs) — device critical path against
  a mock adb (24 checks), including real `aapt2` APK metadata parsing;
- [spike/android/launch-plan.mjs](spike/android/launch-plan.mjs) — fast-boot argv plans
  (snapshot restore, fail-fast without a hypervisor, explicit TCG, `-no-snapshot`).

**No Android emulator or AVD is required in CI.** Emulator-dependent integration tests are
**Windows-local only** and are not suitable for hosted CI runners (nested virtualization is not
available on GitHub-hosted runners).

### Reference-host verification

| Check | Result |
| --- | --- |
| Bundle install via DSH `plugin_manager install_bundle` | `application: applied`, no warnings |
| Sidebar registration (`sidebar.panellist`, id `apk-vm`, order 30) | active in the live slot tree |
| Main panel registration (`main`, key `apk-vm`) | active in the live slot tree |
| `GET /apk-vm/state` / `GET /apk-vm/apks` | `200 {"ok":true,…}`; discovered the workspace `sample.apk` and user APKs |
| `GET /apk-vm/frame` while stopped | `409` with JSON error (as specified) |
| Client bundle | `node --check` OK; 136/136 sandbox checks pass |
| dsh-better-sidebar tab | live `sidebar.right.pane.tab` occupant `dsh-better-sidebar:apk-vm:preview`; smoke test passes |
| Host/backend modules | `node --check` OK; `lib/android.js` smoke tests 11/11; mock-device 24/24 |
| Environment detection | `spike/setup-smoke.mjs` 30/30 (hermetic, runs on CI) |
| scrcpy relay | 160 assertions incl. a fake-device end-to-end protocol test; real emulator measured ~59 fps |
| H.264 / WebCodecs | raw stream 59.3 fps; headless software decode 50.3 fps; late-client keyframe recovery works |
| Fast boot | cold 29.5 s; quick boot 8.4–10.5 s (`bootKind: snapshot`) |
| Rooted guest / debug API | `root:true`, `debugPrepared:true`; `/debug/info`, `/debug/shell`, `/debug/logcat`, `/debug/prop`, `/debug/packages`, snapshot save all returned `ok` |
| Agent tool `apk_vm` | registered through `ctx.tools`; DSH reported the updated tool schema |

The APK upload, environment card, and the added device actions (rotate / UI tree / record / perf /
screenshot download) are implemented in this release and covered by the syntax and headless
suites where applicable; the measured table above only lists values that were actually observed.
No screenshots are published yet (see [Demo](#demo)).

Run the same headless suites locally (Windows or any OS) from the repository root:

```bash
node --check index.js
node --check client.js
for f in lib/*.js; do node --check "$f"; done
node spike/ui-smoke.cjs
node spike/ui-better-sidebar-smoke.cjs
node spike/setup-smoke.mjs
node spike/cdp-test.mjs
node spike/installed-apps-test.mjs
node spike/android/mock-device.mjs
node spike/android/launch-plan.mjs
```

`spike/android/mock-device.mjs` needs a real `aapt2`; install Android SDK build-tools or point
`ANDROID_HOME` / `ANDROID_SDK_ROOT` at an SDK that has them.

---

## Troubleshooting

### The Environment card says "Setup needed"

The report lists each missing item: SDK path, `adb`, emulator, `sdkmanager`/`avdmanager`, the
configured system image, the AVD, or CPU acceleration. With the default `autoSetup: true` the
card starts provisioning automatically; while it runs you see the current step plus **Cancel** /
**Retry**.

- Missing JDK: auto-setup downloads Temurin JDK 17 into `~/.dsh/apk-vm/jdk` automatically; a
  system JDK / `JAVA_HOME` is used instead when present.
- Missing SDK/emulator: auto-setup installs the SDK packages; or set `sdkRoot` (or
  `ANDROID_HOME` / `ANDROID_SDK_ROOT`) to an existing SDK.
- Missing system image: auto-setup installs it; or install it with `sdkmanager`, or set
  `allowSetupDownloads: true` and use **Download image** in the card.
- Missing AVD: auto-setup creates it; or use **Create AVD** / run
  `avdmanager create avd -n dsh_apk -k "system-images;android-34;default;x86_64"`.
- Missing acceleration: see the next section — this is a host-level requirement auto-setup cannot
  satisfy.

### Auto-setup fails or is stuck

The card shows the last step and the error (`autoSetup.error` in `GET /apk-vm/setup`). Each
provisioning step is retried automatically (`setupRetries`, default 3, exponential backoff) and
downloads that stop transferring data are aborted by a 45 s no-progress watchdog, so a link that
dies mid-download recovers instead of hanging. Common causes: no network access to
`api.adoptium.net` / `dl.google.com` (or to `github.com`, where Adoptium hosts the JDK archive —
the built-in Tsinghua mirror is tried automatically), a proxy or firewall, an antivirus locking
freshly extracted files, or less than the required free disk space (`minFreeDiskBytes`, default
6 GB, is checked before provisioning). Press **Retry**: the JDK archive is reused when its
SHA-256 checksum matches and resumes from a `.partial` file with HTTP Range otherwise; a mirror
can be pinned with `jdkMirror` (or `DSH_APK_VM_JDK_MIRROR`). For proxies and mirrors behind the
SDK downloads set `networkProxy` (translated to `sdkmanager --proxy_*` flags), `sdkManagerArgs`,
`sdkManagerEnv`, or point `commandLineToolsUrl` / `commandLineToolsSha256` at your own tools
archive. You can also set `autoSetup: false` and provision manually (see
[step 3](#3-provide-an-android-sdk-system-image-and-avd-automatic-by-default)); parts that already
succeeded are skipped on the next attempt.

### The VM refuses to start because the host is low on memory

With `memoryGuard: true` (default) a local emulator is only started when the host has room for
it: total RAM minus `hostReserveMb` (4 GB) divided by `estimatedVmMb` (~3 GB) gives the
effective instance cap (`GET /apk-vm/state` → `memory.effectiveMaxInstances`; the panel shows it
on the VM instances card). Close other emulators/apps, raise `hostReserveMb`/`estimatedVmMb` only
after measuring, set `vmPreset: lite` to shrink new guests to 1 GB / 2 vCPU, enable
`memoryPressureReap` (default) so idle VMs are stopped first, or move work to a remote VM
(`/apk-vm/remote`, see [Remote VM host over SSH](#remote-vm-host-over-ssh)). `memoryGuard: false`
disables the check.

### "No usable CPU hypervisor (AEHD/WHPX) was found"

The plugin fails fast (`requireAccel: true` by default) because an x86_64 system image cannot
boot under pure software TCG. Check with `"$ANDROID_HOME/emulator/emulator" -accel-check`, then:

- **Windows (AEHD):** install the `extras;google;Android_Emulator_Hypervisor_Driver` package or
  the standalone AEHD installer, then reboot. Conflicts with Hyper-V/WHPX, WSL2, memory
  integrity/VBS, or vendor emulator drivers (MuMu, BlueStacks, LDPlayer, Nox) can prevent AEHD
  from loading or cause an installer error such as **1450** — stop/disable the competing
  driver, reboot, and retry. Do not run two hypervisor stacks at the same time.
- **Windows (WHPX):** enable the *Windows Hypervisor Platform* feature and reboot. If the
  Windows component store is damaged, enabling WHPX can fail (for example DISM error **14098**);
  repair Windows or use AEHD instead.
- **Linux:** enable KVM in the firmware, load the KVM module, and make sure your user can open
  `/dev/kvm`.
- **macOS:** HVF is built in; make sure the machine is not running inside another VM.

Setting `requireAccel: false` / `accel: off` is only useful for diagnostics — the x86_64 guest
is not expected to finish booting that way.

### AEHD installed but the emulator is slow or refuses to start

- Confirm the driver is running (`sc query aehd` on Windows) and that virtualization is enabled
  in the BIOS/UEFI.
- A stale vendor driver (for example MuMu's `MuMuVMMDrv`) can hold AMD-V/VT-x. Stop/disable it
  and reboot. (Restore it later if you still use that emulator.)
- A reboot is required after changing hypervisor-related Windows features or drivers.

### Emulator / scrcpy port conflicts

| Port | Used for | Fix |
| --- | --- | --- |
| `5558` (`port`) | Emulator console port | Change `port`, or close the stale emulator/adb process. |
| `27183` (`scrcpyPort`) | Local adb forward for the scrcpy tunnel | Change `scrcpyPort`. |
| `5037` | adb server | `adb kill-server` if a stale or foreign adb server owns it. |

### Quick boot fails: "different AVD configuration", black screen, or no snapshot

- The snapshot is only valid for the AVD configuration that created it. After changing the AVD
  (API level, ABI, resolution, GPU mode, `-writable-system`, …) delete the old snapshot and let
  the plugin create a new one: remove
  `~/.android/avd/<avdName>.avd/snapshots/<snapshotName>` (on Windows,
  `%USERPROFILE%\.android\avd\<avdName>.avd\snapshots\<snapshotName>`), then start cold again.
- A snapshot directory with `ram.img` but no `snapshot.pb` is not a valid snapshot; the plugin
  ignores it. Delete it or set `quickBoot: false` once to force a clean cold boot.
- **Corrupt snapshots heal themselves.** If restoring the quick-boot snapshot crashes the
  emulator (`emulator exited (code 3221225477…)`, Windows access violation `0xC0000005`) or the
  files look partially written (`snapshot.pb` much newer than `ram.bin`), the plugin quarantines
  the directory as `snapshots/<name>.corrupt-<timestamp>`, retries once as a cold boot and
  rebuilds a fresh snapshot. The quarantine path is reported in `status().snapshotRecovery`; the
  old directory can be deleted.
- If a stale offline adb emulator is attached, `adb kill-server` (or kill the leftover
  `emulator`/`qemu-system-*` process) and retry.

### `push` reports "outside the allowed roots" or "local file not found"

`apk_vm push` accepts only local files under the allowed roots: the DSH workspace,
`process.cwd()`, the home directory and the OS temp dir, plus anything you add to `roots`.
The two failures are distinct now — *outside the allowed roots* lists the roots and how to extend
them; *local file not found* means the path really does not exist (both used to share one
misleading message). On Windows the comparison is case- and separator-insensitive after
`realpath` normalization, so mixed separators in the same home directory match. If the file legitimately
lives elsewhere, add its directory to `roots` in the plugin config, or copy it under the
workspace / temp dir first.

### `adb` or `storage` tool actions fail with a JavaScript error

Fixed in 1.0.0: `adb` used to fail with `Cannot access 'api' before initialization` for every
call (an initialization-order bug) and `storage` failed with `storageSdkRoot is not defined`.
Both paths are covered by `spike/tool-core-test.mjs`; no configuration workaround is needed after
updating.

### A screenshot times out, the WebView UI tree is empty, or taps seem lost

- A screenshot that hangs usually means the guest UI is wedged (`SurfaceFlinger`/`system_server`
  stopped producing frames). The tool now returns a structured error (`DEVICE_UNRESPONSIVE` /
  `SCREENSHOT_TIMEOUT`) with a recovery hint instead of an opaque timeout, and the optional
  auto-recovery path (adb reconnect, then at most one emulator reboot with a cooldown) is used
  when enabled. A quick manual recovery is `apk_vm reboot`, or stop/start the VM in the panel.
- `ui_dump` / `inspect_ui` on a WebView can return very few nodes with no visible text. The tool
  now supplements the tree with a guest-side `uiautomator dump` text pass, so card titles and
  button labels inside WebViews still show up (the original UIAutomator JSON shape is
  unchanged).
- A `tap` inside a WebView that appears to do nothing may have been injected but ignored by the
  page. `tap` can verify the frame changed and retry once with a small offset; when the screen is
  byte-identical before and after, the result reports `changed: false` so you can distinguish a
  lost injection from a page that is genuinely stuck.
- `shell` runs as the `shell` user (`uid 2000`) even though the VM is rooted. Use the explicit
  root path (`shell` with `root: true`, i.e. `su 0 sh -c …`) for `/data/data` reads and
  `shared_prefs` writes; writing app-private files also needs the app's SELinux category
  (`u:object_r:app_data_file:s0:c<…>`) because `toybox chcon` has no `--reference`.
- Chinese `text` injection can succeed on the input channel but not reach a WebView field; the
  text path now verifies the field and falls back to a clipboard/`input text` style delivery,
  reporting which method worked.

### Panel / WebView testing from a phone

Driving the panel and a hybrid App from a phone surfaces a few coordinate and lifecycle pitfalls:

- **Coordinates are physical pixels.** The panel streams a 720×1280 screen and `tap`/`swipe`
  take device pixels, while `getBoundingClientRect()` inside the WebView returns CSS pixels at
  the page's device pixel ratio (2 on the default AVD). Convert with `info.coordinateMap`:
  `device = round(css * dpr) + offset`. Prefer `tap_css` / `tap_selector` (both CDP-based) for
  DOM UI instead of converting by hand; `tap_css` is for canvas / non-DOM UI.
- **Pin the instance.** When more than one VM exists, pass `instance: "default"` (or the id you
  own) on every `apk_vm` call so a start or install never lands on a clean extra instance.
- **`webviewAction=eval` now returns values**, including non-JSON-by-value objects (`DOMRect`,
  `MediaQueryList`) via a property snapshot — see
  [WebView and Chrome DevTools Protocol](#webview-and-chrome-devtools-protocol).
- **The soft keyboard moves the layout.** Typing raises the keyboard and pans the page, so a
  second `tap` can land on the previous field and concatenate account/password. Send `BACK` after
  each field before tapping the next one, or use `insert_text` / `type_text` with a selector.
- **A wedged emulator can make the guest look reset.** If `screencap` hangs and the state flips to
  `starting`, stop/start the instance or `apk_vm reboot`. Installed APKs are remembered and
  re-installed after a quick-boot reset (`autoReinstall`, default on), but Android-side login state
  is app data: `clear_data` wipes it. The 180 s screenshot timeout and the `adb` action error are
  fixed in 1.0.0 (see the earlier sections).

### The guest loses its network after switching to shared mode

Switching an instance to `shared` can leave the guest with a link-scope route but no default
gateway, and a reboot clears it again. The plugin now detects and repairs the default route
(`ip route add default via <emulator host alias>`) when the mode becomes shared, and the network
status reports `ENETUNREACH` explicitly. If a repair still fails, reboot the VM once — the route
is restored by the normal environment restore.

### The VM stops responding after a watchdog / ANR crash

A `system_server` watchdog crash (`DeadSystemException`, `WAITED_HALF`) can kill the foreground
app, drop focus to `FallbackHome` and make screenshots fail. The plugin now probes a few cheap
health signals and reports a structured `unresponsive` status with the ANR trace location
(`/data/anr`) and a recovery action; stop/start (or `apk_vm reboot`) restores the VM.

### "Install unknown apps" is reset after reinstalling an APK

Android clears the per-package `REQUEST_INSTALL_PACKAGES` appop when a package is reinstalled, so
an auto-update test can fail right after `install`. On debug/local VMs the plugin snapshots and
re-grants the previously allowed appops after install (configurable); otherwise re-open the
settings toggle for that package.

### APK upload fails

- The upload endpoint accepts raw `.apk`/ZIP bytes up to **500 MiB**; larger files return `413`
  and non-ZIP content returns `400`. Use **Install from path** for unusual cases.
- Only one install (path install or upload) can run at a time — a concurrent request returns
  `409`; wait for the current install to finish.
- A file that installs on a phone can still be rejected by the emulator (ABI/split APK); the
  error is shown in the panel and in `/apk-vm/state`.

### The sidebar panel does not update after install/upgrade

- Reload the DSH Web page so the new `client.js` bundle is loaded; a long-lived tab may keep the
  old bundle cached.
- If API requests return `401`/`403` after a DSH restart, sign in / refresh the session — the
  DSH Web GUI requires its auth token, and the plugin routes live behind the same server.
- Check the plugin log tail in the panel (`/apk-vm/state` → `vm.logTail`) and the DSH host log.

### Low FPS / a blank canvas

- A static screen legitimately shows low FPS — scrcpy only encodes frames when the display
  changes. Measure with an animation, not the home screen.
- A blank canvas that never receives a keyframe: reload the page; the panel requests
  `RESET_VIDEO` on connect. If the browser has no `WebCodecs`/`WebSocket`, the panel falls back
  to PNG polling (~1 fps) automatically.
- The `Target FPS` selector changes only the PNG fallback; use `scrcpyMaxFps` for H.264.

### APK is not listed / `aapt2` errors

- Add the project directory to `roots`; the DSH working directory, `process.cwd()` and the home
  directory are searched automatically.
- Install Android SDK `build-tools` (provides `aapt2`) and make sure `ANDROID_HOME` /
  `ANDROID_SDK_ROOT` points at the SDK, or set the SDK root via config.
- A malformed or non-APK file is rejected by `aapt2 dump badging`; the panel surfaces the error.

### macOS / Linux notes

SDK/adb/emulator/AVD discovery covers the standard per-OS layouts (including Homebrew and
`/opt` style installs), but end-to-end emulator + streaming behavior has only been verified on
Windows x64 so far. If you hit a platform issue, include `/apk-vm/setup` output in the bug
report — it lists exactly which paths were detected.

---

## Checking for updates and the plugin settings page

The APK VM page shows a small banner when a newer `dsh-apk-vm` release is
available on npm ("新版本 vX 已发布"). Click **Update now** (前往更新) or
**Plugin settings** (插件设置) to jump to this plugin's page in the DSH plugin
manager, where the plugin card links to npm and the GitHub releases.

Most runtime settings can also be edited from that plugin page (the
`plugins.bundle.config` slot) without hand-editing `cordis.patch.yml`:
`autoStart`, `prewarm`, `frameFps`, `autoSetup`, `autoReinstall`,
`memoryGuard`, `maxInstances`, `sharedResident`, `sharedSuspendAfterMs`,
`sharedStopAfterMs`, `armTranslation`, `lockEnforcement`, `lockControl`,
`dataPartitionMb`. Updates are stored in `<dataDir>/.apk-vm/plugin-settings.json`
and survive plugin reloads; the row config in `cordis.patch.yml` still acts as
the default for keys the overlay does not set.

Settings marked **instant** (the operations settings: `autoStart`,
`autoReinstall`, `frameFps`, `memoryGuard`, `maxInstances`,
`sharedResident`, `sharedSuspendAfterMs`, `sharedStopAfterMs`,
`lockEnforcement`, `lockControl`) apply immediately without restarting the
plugin or the VM. The remaining keys are persisted and apply after the next
plugin reload. The settings page shows an "instant" / "after reload" tag per
row and reports how many values were applied immediately after saving.

Endpoints used by the panel: `GET /apk-vm/version` (npm registry lookup with a
one-hour cache) and `GET /apk-vm/settings` / `POST /apk-vm/settings`
(current values and validation; unknown keys or out-of-range values are
rejected). `POST` returns `{ saved, applied, pendingRestart,
restartRequired, settings }`.

## Feedback and bug reports

Found a bug or have an idea? Open an issue at
<https://github.com/yuxiaole-bili/dsh-apk-vm/issues/new/choose> — the panel header has a
**Feedback** (反馈) button that opens this page. Bug reports are easiest to triage with:

- the `dsh-apk-vm` version (`GET /apk-vm/version`, or the badge next to the panel title) and the
  DSH version (DSH menu → About);
- the output of `GET /apk-vm/setup` (the Environment card: SDK / AVD / acceleration status) and
  `GET /apk-vm/state` with personal paths redacted;
- the relevant lines from the panel's Activity card or the `apk_vm` tool error.

Templates: [bug report](.github/ISSUE_TEMPLATE/bug_report.yml) and
[feature request](.github/ISSUE_TEMPLATE/feature_request.yml). Security issues go through
[SECURITY.md](SECURITY.md) instead of the public issue tracker.

## Staying compatible with new DSH releases

DSH's plugin API moves quickly. This release was verified against DSH Desktop `0.4.0-rc.2`; the
supported range lives in `package.json` (`engines.dsh` and `dsh.compatibility.dshReleases`). The
plugin is re-checked against new DSH releases on a **weekly** schedule: update DSH, read the
upgrade guides shipped with the app (`<DSH install>/docs/upgrade-guides/`), check the APIs this
plugin uses (static bundle export, the `plugins.bundle.config` slot, the `main` /
`sidebar.panellist` slots, the host `webServer` / `tools` services, and — for `vm_operator` — the
subagent runtime, agent presets and the `tool-registry-native` plugin), run
`npm run check && npm test`, fix breakage, and publish a patch release.

You can run the same periodic check in DSH: create a scheduled task (for example weekly,
Monday 10:00) whose prompt asks an agent to compare the installed DSH version with this
plugin's `engines.dsh`, review the DSH upgrade guides, and run the test suite before reporting
or fixing an issue.

## Security

This plugin intentionally exposes powerful local control over an Android emulator. Read this
before pointing the DSH Web UI at an untrusted network.

- **The plugin manages processes on your machine.** It spawns the Android emulator, `adb`,
  `sdkmanager` and `avdmanager` with `child_process.spawn(exe, argv)` — never through a shell —
  so user-supplied strings are not shell-interpreted. Paths are validated (APK/bundle paths must
  exist and end in `.apk`/`.apks`/`.xapk`; push/pull paths are restricted to `/data/local/tmp`,
  `/sdcard`, `/storage/emulated/0` and allowed local roots).
- **Only emulators spawned by this plugin are stopped.** `stop()` sends `adb emu kill` only when
  this process owns the emulator; a pre-existing/attached device (physical, remote adb or a
  manually started emulator) is detached and left running.
- **The guest is deliberately rooted and debuggable.** `adb root`, `ro.debuggable=1` and
  `ro.adb.secure=0` mean anything you install inside the VM is not sandboxed from root. Do not
  put real secrets or personal data in the AVD.
- **The debug HTTP API is a local root shell for the guest.** `/apk-vm/debug/shell` runs
  arbitrary commands *inside the emulator* (not on the host), and `/apk-vm/debug/action` can
  uninstall packages. Requests are same-origin only and bounded, but any page/extension that can
  make same-origin requests to your DSH Web server can exercise them.
- **Upload and environment setup are privileged local actions.** Upload accepts only APK/ZIP
  bytes up to 500 MiB and installs them into the guest; `create-avd` writes an AVD; and
  `install-image` runs `sdkmanager --install` only when the user opted in with
  `allowSetupDownloads: true` (default `false`). Automatic provisioning (`autoSetup`, default
  `true`) also downloads the JDK 17 from `api.adoptium.net` (SHA-256 verified; when the
  GitHub-hosted asset is unreachable the built-in mirror is used with the same checksum) and
  runs the user's own `sdkmanager`/`avdmanager` for the SDK packages, image and AVD on first
  use; set `autoSetup: false` to disable it. All of these are reachable only from the same origin and
  loopback clients.
- **The `apk_vm` Agent tool is available to every agent in the DSH profile.** Grant agent access
  to this plugin with the same care as giving an agent a terminal on an Android device.
- **Loopback-only by default.** In addition to the same-origin check, every `/apk-vm/*` HTTP
  route and the WebSocket upgrade reject non-loopback clients unless `allowRemote: true` is
  explicitly set (for use behind your own authenticated reverse proxy). This means exposing the
  DSH Web UI on the LAN does not automatically expose the root debug API.
- **Keep the DSH Web server local.** If you expose the DSH Web UI beyond localhost (reverse
  proxy, LAN bind, tunnel), you also expose the plugin routes. Add authentication at the proxy
  layer or keep the port local; do not disable the same-origin/loopback checks.
- **No telemetry.** The plugin makes no network requests of its own to analytics or tracking
  services; network activity is limited to `autoSetup` provisioning (Temurin JDK from
  `api.adoptium.net` or its mirror, then the SDK packages/image through the user's own
  `sdkmanager`, which contacts Google's SDK repository) and the same-origin DSH Web server.
- **Provisioning proxy/mirror settings stay with the child process.** `networkProxy` is translated
  into `sdkmanager --proxy_*` flags only, and `sdkManagerArgs` / `sdkManagerEnv` are passed to the
  child `sdkmanager` invocation only. The plugin never proxies its own requests, and none of these
  values (including a proxy password) is written to the activity journal or exposed on HTTP
  routes.
- **The Agent activity log is local-only.** Tool-call journal entries and screenshots are written
  under `<profile>/.apk-vm/activity` on this host and are never sent anywhere. They can contain
  screen content and command arguments, so clear the journal before sharing a recording of the
  panel (the card has a confirmed **Clear** action, or `POST /apk-vm/activity/clear`).

To report a vulnerability, follow [SECURITY.md](SECURITY.md) — please use private disclosure,
not a public issue.

---

## Roadmap

The features below are **not shipped yet** — they are tracked for future releases. Everything
described above is implemented in this release.

- **Physical-device attach and the remote VM proxy are shipped but not exhaustively verified.**
  `/apk-vm/devices` + `/apk-vm/device` and the SSH-proxied `/apk-vm/remote` path (loopback
  tunnel, `adb connect`, attach/boot-wait, optional fixed headless emulator launch) are
  implemented and covered hermetically by `spike/remote-test.mjs`; per-device/per-host quirks
  (OEM adb authorization, screen size/orientation, root availability, a host without an
  emulator binary) still need an environment-specific smoke test.
- **Audio streaming** — forward guest audio alongside the video stream.
- **Cloud runners** — a managed cloud VM service. The SSH-proxied remote host path is already
  available (see [Multiple instances, physical devices and snapshots](#multiple-instances-physical-devices-and-snapshots)),
  but it expects an Android SDK/emulator on a host you control rather than provisioning one.

QEMU + Android-x86 for hosts without hardware virtualization and `-writable-system` image
customization remain research notes in [DESIGN.md](DESIGN.md) §8.

---

## Known limitations
- **Remote multi-session needs distinct AVDs.** Android refuses to run a second emulator on the
  same AVD unless every instance was started with `-read-only`; the plugin therefore expects a
  separate AVD per remote session (clone the AVD on the remote host if needed).
- **The virtual camera is not a file-to-camera bridge.** Supported inputs are the emulator's
  built-in virtual scene (with PNG/JPEG posters) and host webcams; arbitrary video files are not
  injected as camera frames.
- **The virtual microphone `file` mode needs a Linux/PulseAudio host.** On Windows only `host`
  passthrough is available, and camera/mic changes apply to a running default VM only after it is
  restarted.
- **The memory guard is an estimate, not a hard limit.** It reads host totals (`os` APIs), assumes
  `estimatedVmMb` per local VM and refuses/clamps new local VMs, but it cannot stop an externally
  started emulator and it counts remote sessions as zero host RAM. Set `memoryGuard: false` if the
  estimate is too conservative for your machine.
- **`vmPreset: lite` resizes hardware profiles, not a running guest.** The default AVD's
  `hw.ramSize`/`hw.cpu.ncore` are rewritten on activation and extra instances get them at create
  time; an already running VM must be restarted to pick them up.
- **Download resume is partial.** The JDK archive resumes from `.partial` with HTTP Range and is
  checksum-verified on every retry; the command-line-tools archive, SDK packages and system image
  are retried per step (whole-file), and `sdkmanager` owns its own retry/proxy behaviour. The 45 s
  no-progress watchdog applies to the JDK and command-line-tools downloads.

- **Windows x64 and Linux x86_64 are the end-to-end verified platforms.** macOS SDK/adb/
  emulator/AVD discovery is implemented and `arm64` hosts automatically select the
  `arm64-v8a` system image, but emulator + H.264 behavior on macOS/Apple Silicon is still
  unverified end-to-end.
- **Hardware virtualization is mandatory** for the x86_64 AOSP image; pure TCG fails by design.
- **Quick boot is snapshot-based.** Changing AVD configuration invalidates the snapshot; recreate
  it as described in [Troubleshooting](#quick-boot-fails-different-avd-configuration-black-screen-or-no-snapshot).
- **H.264 FPS is content-driven.** Static screens show low FPS; the PNG fallback is ~1 fps by
  transport limitation.
- **The rooted debug API is local-only by design.** Do not expose the DSH Web port to untrusted
  networks.
- **The activity journal records `apk_vm` tool calls** (the path Agents normally use). Direct HTTP
  calls to `/apk-vm/*` from a script are not journaled; the journal is capped at 1000 entries /
  250 MB by default (`activityDir` changes the location; the caps are not configurable yet).
- **No audio yet** (see [Roadmap](#roadmap)).

---

## Contributing

Contributions are welcome. Start with [CONTRIBUTING.md](CONTRIBUTING.md) for the development
workflow, repository layout, the checks to run before a PR, and the rules for the UI half
(theme tokens, localization, no new npm dependencies). All participants are expected to follow
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md). Security issues should follow [SECURITY.md](SECURITY.md).
By contributing you agree that your contributions are licensed under the repository's Apache-2.0
terms. Release mechanics are in [docs/RELEASING.md](docs/RELEASING.md).

Quick reference for a change:

```bash
node --check index.js && node --check client.js
for f in lib/*.js; do node --check "$f"; done
node spike/ui-smoke.cjs
node spike/ui-better-sidebar-smoke.cjs
node spike/setup-smoke.mjs
node spike/cdp-test.mjs
node spike/installed-apps-test.mjs
node spike/android/mock-device.mjs
node spike/android/launch-plan.mjs
node spike/instances-smoke.mjs
node scripts/privacy-scan.mjs --untracked
```

Use [.github/ISSUE_TEMPLATE/bug_report.yml](.github/ISSUE_TEMPLATE/bug_report.yml) for bugs and
[.github/ISSUE_TEMPLATE/feature_request.yml](.github/ISSUE_TEMPLATE/feature_request.yml) for
features. Emulator integration testing is Windows-local only (see
[CONTRIBUTING.md](CONTRIBUTING.md#testing)); hosted CI runs the headless suites only.

---

## License

Licensed under the **Apache License, Version 2.0** — see [LICENSE](LICENSE). Third-party
components and attribution are listed in [NOTICE](NOTICE).

- **scrcpy** — © Genymobile and contributors, Apache-2.0. The server JAR
  `lib/vendor/scrcpy-server-v5.0.1.jar` is redistributed unmodified under that license and is
  pushed to the guest at runtime; the desktop scrcpy client is not used.
- **AOSP Android Emulator / system images / adb** — © The Android Open Source Project,
  Apache-2.0. They are installed separately through the Android SDK and are not bundled in this
  repository.
- **dsh-better-sidebar** — a separate community plugin (not bundled here); the optional
  integration uses its published service only.

This project is not affiliated with or endorsed by Genymobile, the Android Open Source Project,
or the DeepSeek Harness project. "Android" is a trademark of Google LLC.
