# dsh-apk-vm 0.17.0 — VM operator subagent (`vm_operator`)

Release date: 2027-01-01

## Highlights

- **Delegate Android work to a dedicated operator subagent.** A new `vm_operator` tool spawns
  an `apk-vm-operator` subagent: the main agent states the requirement, the operator plans and
  runs the `apk_vm` steps in its own context, and returns a short report (`STATUS / DID /
  EVIDENCE / NOT_DONE / NEXT`). The main context keeps only the task, the dispatch record and
  the report — not the screenshots, UI dumps and retries.
- **Specialized operator preset.** `cordis.patch.yml` now inserts the `apk-vm-operator` agent
  preset (`preset-apk-vm-operator`, order 20): a focused system prompt, a restricted tool set
  (`tool-registry-native` `allow: [apk_vm]`, so only `apk_vm` is callable) and the standard
  compaction plugins for long sessions. The persona lives once in `lib/vm-operator.js`;
  `scripts/sync-operator-preset.mjs` regenerates the preset block (`--check` detects drift).
- **Parent-binding inheritance.** An operator subagent resolves the VM owner through its
  `parentSession` chain to the main conversation, so its `apk_vm` calls share the parent's
  binding, operation locks and activity attribution (the activity log records
  `operatorFor: <child session id>`). Ordinary subagents do not inherit and still get
  `vm-bound`.
- **Optional, non-blocking, bounded.** `vm_operator` returns immediately with
  `{ kind: "activation", name, childId, preset, provider, label }`; the report arrives as a
  normal subagent completion notice. At most `operatorMaxConcurrent` (default 1) dispatches per
  conversation may be in flight (`EOPERATOR_BUSY`); operators cannot recurse into
  `vm_operator`. Direct `apk_vm` calls keep working — the operator is an optional optimization.
- **DSH 0.4.0-rc.2 re-verified.** The operator path uses `ctx.subagents` (the `spawn` provider),
  agent presets and `tool-registry-native`; the release was verified on DSH Desktop
  `0.4.0-rc.2`.

## New tool: `vm_operator`

| Argument | Required | Meaning |
| --- | --- | --- |
| `task` | yes | Self-contained requirement for the operator: what to do, on which VM, what to verify, what evidence to return. |
| `instance` | no | Target VM hint (`default`, an extra instance id, or `remote-…`). |
| `model` / `provider` / `reasoning_effort` | no | One-off model route override for this operator; validated against the subagent allow-list (paired provider/model rules apply). |
| `name` | no | Operator label (`[a-z0-9][a-z0-9_-]*`, up to 24 chars). |

Example:

```jsonc
{ "task": "Install D:/work/app-debug.apk on the default VM, sign in as qa_team and confirm the home tab shows 首页. Report the exact texts you verified.", "instance": "default" }
```

## Settings

| Key | Default | Notes |
| --- | --- | --- |
| `operatorEnabled` | `true` | Register `vm_operator` and the preset. `false` hides the tool (restart required). |
| `operatorInheritBinding` | `true` | Operator subagents inherit the parent conversation's VM binding. Hot. |
| `operatorMaxConcurrent` | `1` | Max in-flight dispatches per conversation (1–8). Hot. |
| `operatorPreset` | `apk-vm-operator` | Advanced: preset id spawned by `vm_operator`. |
| `operatorToolName` | `vm_operator` | Advanced: registered tool name. |

## Requirements & compatibility

- DSH **0.4.0-rc.1+** for the operator path (subagent runtime with the `spawn` provider + agent
  presets). On older hosts `vm_operator` returns a clear error and `apk_vm` keeps working.
- `engines.dsh` adds `>=0.4.0-rc.2`; `dsh.compatibility.dshReleases` adds
  `"0.4.0-rc.2+": "compatible"`.
- No new npm dependencies.

## Verification

- `npm run check` exit 0 (`check-version: ok (0.17.0)`), including `node --check lib/vm-operator.js`
  and `node --check scripts/sync-operator-preset.mjs`.
- `npm test` exit 0, including the new `spike/vm-operator-test.mjs`: helper unit tests, preset
  sync (`cordis.patch.yml` in sync, `allow: [apk_vm]`, persona inlined), owner inheritance via
  real `apk_vm` claims (operator child claims as the parent; ordinary child → `vm-bound`),
  non-blocking `vm_operator` dispatch, busy slot, model route validation, hot settings
  (`operatorMaxConcurrent`, `operatorEnabled` pending restart) and static wiring guards.
- `node scripts/privacy-scan.mjs --untracked` exit 0.
- `spike/tool-core-test.mjs` and `spike/remote-test.mjs` updated for the second registered tool
  and passing.

## Upgrade notes

Existing installs upgrade in place. `vm_operator` is on by default; set `operatorEnabled: false`
in the plugin settings (or config) and restart if you only want direct `apk_vm` calls. The
operator relies on DSH's agent preset support, so on DSH < 0.4.0-rc.1 the tool reports an error
and direct `apk_vm` usage is unchanged.

## Install

```bash
dsh plugin --profile web add dsh-apk-vm@0.17.0
```

## 中文摘要

- 新增 **VM 操作子代理**：`vm_operator` 工具把 Android 操作委派给专用 `apk-vm-operator` 子代理（`cordis.patch.yml` 新增预设行 `preset-apk-vm-operator`，order 20）；主会话只写需求，操作员在独立上下文执行 `apk_vm`，并回传 `STATUS / DID / EVIDENCE / NOT_DONE / NEXT` 报告。
- **约束**：操作员仅可使用 `apk_vm`（`tool-registry-native allow: [apk_vm]`）+ 标准压缩插件；`vm_operator` 非阻塞返回 activation，报告走子代理完成通知；每会话默认同时 1 个委派（`operatorMaxConcurrent` 1–8，超出 `EOPERATOR_BUSY`），不能递归调用。
- **绑定继承**：`operatorInheritBinding`（默认开）让操作员沿 `parentSession` 链继承父会话的 VM 绑定、锁与活动记录归属（`operatorFor: <子会话 id>`）；普通子代理不继承（`vm-bound`）。
- **设置**：`operatorEnabled`（默认 true，需重启）、`operatorInheritBinding` / `operatorMaxConcurrent`（热）、高级 `operatorPreset` / `operatorToolName`。
- **兼容性**：`vm_operator` 需 DSH 0.4.0-rc.1+；本次在 DSH Desktop 0.4.0-rc.2 上复核，`engines.dsh` 增加 `>=0.4.0-rc.2`，`dshReleases` 增加 `0.4.0-rc.2+`。
- 已知限制：操作员依赖 DSH 的子代理运行时与 preset 机制；设计/开放问题见 `docs/DESIGN-vm-operator-subagent.md`。
