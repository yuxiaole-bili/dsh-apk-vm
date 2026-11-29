# dsh-apk-vm 0.15.0 — session bindings replace the lease model

0.15.0 rebuilds how conversations share VMs. The five-layer owner/lease/scope/takeover/lock stack
is replaced by **one binding per VM**: the DSH session that currently drives it, or the resident
`shared` owner for the default VM.

## Highlights

- **One model, three conflict codes.** `vm-bound` (bound to another session; an explicit takeover
  is allowed), `vm-locked` (hard lock, no takeover) and `vm-expired` (the binding aged out — bind
  again). The old `vm-busy` / `vm-takeover-required` / `ownerScope` / reservation machinery is gone.
- **Bindings persist** in `<profile>/.apk-vm/bindings.json` and are restored on plugin start.
  Existing `<profile>/.apk-vm/leases.json` files are migrated once and renamed
  `leases.json.migrated-v1`.
- **30-minute TTL, renewed by use** (`bindTtlMs`). The default VM is shared until a session binds
  it; an extra VM whose binding expires becomes an orphan (stopped, AVD kept) and is reclaimed
  after `orphanTtlMs` (2 h by default).
- **New HTTP surface:** `GET|POST /apk-vm/bindings` with actions `bind`, `release`, `takeover`,
  `lock`, `unlock`; `/apk-vm/ownership` is a compatibility alias. Clients identify themselves with
  `x-apk-vm-session`; loopback clients may keep `x-apk-vm-role: admin`.
- **Tools keep their names, gain binding semantics:** `owner_status` reports bindings, `claim_vm`
  binds, `release_vm` releases, and `lock_vm` / `unlock_vm` lock the binding. `ownerForce` (alias
  `force`) is an explicit takeover and still cannot break a lock.
- **Panel:** the VM card shows the binding owner and offers Claim / Release / Take over; conflicts
  render per-code messages. Bind, release, takeover and lock changes are journaled in the activity
  log.

## Verification

- `npm run check` (all module syntax + version consistency) passes.
- `npm test`: `bindings-test` (80 checks) replaces the old ownership test; instances, tool-core,
  activity-log, storage, plugin-settings, memory, shared-resident and UI suites pass.
- `node scripts/privacy-scan.mjs --untracked` is clean.
- Migration from a real 0.14.2 `leases.json`, two-session conflict, panel takeover, lock
  enforcement, orphan reclamation and plugin-reload restore were exercised on a real emulator.

## Breaking changes

- `ownerScope` is removed from the `apk_vm` tool and the panel; the HTTP ownership body shape
  changes to `/apk-vm/bindings`.
- `409 vm-busy` / `409 vm-takeover-required` become `409 vm-bound` / `409 vm-locked` /
  `409 vm-expired`.

## Install

```bash
dsh plugin --profile web add dsh-apk-vm@0.15.0
```

## 中文摘要

0.15.0 重构虚拟机申领：原来的「所有者/租约/范围/接管/锁」五层模型被替换为**每台 VM 一个绑定**
——绑定到当前驱动它的 DSH 会话，或常驻默认 VM 的 `shared` 所有者。绑定持久化在
`<profile>/.apk-vm/bindings.json`，旧的 `leases.json` 自动迁移一次；TTL 30 分钟、按使用续期，
超时的 extra 实例成为孤儿并在 2 小时后回收。冲突码只剩 `vm-bound`、`vm-locked`、`vm-expired`；
`ownerScope` 与面板范围选择器已删除；新接口 `GET|POST /apk-vm/bindings`（`/apk-vm/ownership`
为别名）。面板绑定卡提供认领/释放/接管，所有变更写入活动日志。
