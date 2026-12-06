# dsh-apk-vm 0.16.0 — AVD location and disk-footprint controls

Release date: 2026-12-06

## Highlights

- **Configurable AVD root (`avdRoot`).** Keep multi-GB AVDs on another drive. AVD creation,
  snapshots, storage reports/cleanup, auto-setup and the emulator process all use the configured
  root (`avdHome` is accepted as an alias). Existing AVDs can be moved and adopted by rewriting
  the `.ini` `path=` and pointing `avdRoot` at the new folder.
- **Disk-footprint controls.** `dataPartitionMb` (default 6144, range 1024–16384) sizes the data
  partition of new AVDs; `quickBoot: false` disables quick-boot snapshot saving for people who
  prefer cold starts and less disk. Both are in the plugin settings page.
- **Corrupt snapshot debris is bounded.** Quarantined quick-boot snapshot sets are pruned to the
  newest copy per AVD, so recurring corruption can no longer grow the AVD by tens of GB.
- **No stray quick-boot RAM image when quick boot is off.** The emulator always writes a
  file-backed guest RAM image (`snapshots/<name>/ram.img`, ~2.5 GB on the 720x1280 image) on
  every boot, even with `-no-snapshot`. When `quickBoot: false` the plugin now deletes that
  auto snapshot directory when the VM stops (named snapshots in sibling directories are kept),
  which saves about 2.5 GB per AVD while the VM is stopped.

## AVD folder compression (Windows/NTFS)

`POST /apk-vm/storage` now accepts `compress-avd` and `decompress-avd`. They use the Windows
NTFS `compact.exe` utility to compress the AVD folder in place: the emulator keeps using the same
files, the guest is untouched, and the operation is reversible with `decompress-avd`. The response
reports `storedBefore`, `storedAfter`, `savedBytes` and `ratio`; on non-Windows hosts the action
returns `supported: false`. `quickBoot` is now a hot setting: toggling it in the plugin settings
page applies immediately without reloading the plugin.

## Verification

- `npm run check` exit 0 (`check-version: ok (0.16.0)`).
- Target suites: `spike/bindings-test.mjs`, `spike/instances-smoke.mjs`, `spike/storage-clean-test.mjs`,
  `spike/tool-core-test.mjs`, `spike/ui-smoke.cjs`.
- Live: moved the 21.5 GB default AVD from the profile home to a custom `avdRoot` on D:,
  cold-booted from the new location (ready, root=true), then deleted the old copy (C: free
  33.1 GB → 48.2 GB).
- Storage cleanup: `clean_storage corrupt-snapshots` removed 12.8 GB of stale quarantine copies
  (5 sets) while the VM kept running from the active snapshot.
- `node spike/snapshot-recovery-test.mjs` covers the quick-boot RAM-image prune (auto snapshot
  directory removed only when `quickBoot: false`; named snapshots kept; idempotent).
- NTFS compression on the 720x1280 AVD: 11.46 GB logical / 4.77 GB stored before; after
  compressing and deleting the unused snapshot while stopped: 8.78 GB logical / 2.09 GB
  stored; after the next boot (the emulator rebuilds its RAM image) 10.68 GB logical /
  4.45 GB stored while running. Roughly 2.4x smaller on disk, and about 2 GB while stopped.

## Upgrade notes

Existing AVDs are untouched by `dataPartitionMb` until their data is reset. To shrink an
existing AVD: stop the VM, delete `userdata-qemu.img`, `userdata-qemu.img.qcow2` and
`cache.img.qcow2`, set `dataPartitionMb`, then start the VM (the guest is reset to factory data).
To free the snapshot set without resetting data, set `quickBoot: false` and remove the
`snapshots/<name>` directory while the VM is stopped.
With `quickBoot: false` the plugin now removes the auto snapshot directory on every stop
(named snapshots are kept), so the manual cleanup above is no longer necessary.

## Install

```bash
dsh plugin --profile web add dsh-apk-vm@0.16.0
```

## 中文摘要

- AVD 物理位置可配置：`avdRoot`（别名 `avdHome`），支持把多 GB 的 AVD 放到其他磁盘；已有 AVD 移动后改 `.ini` 的 `path=` 即可接管。
- 磁盘占用控制：`dataPartitionMb` 决定新建 AVD 的 data 分区大小；`quickBoot: false` 不保存快照（更省磁盘、冷启动变慢）。两者都可在插件设置页修改。
- 损坏快照只保留最新隔离副本，避免重复损坏时快照备份无限膨胀；`clean_storage corrupt-snapshots` 会返回实际释放量。

## Userdata overlay compaction

`POST /apk-vm/storage` with `{"action":"compact-userdata","confirm":true}` rewrites the writable
`userdata-qemu.img.qcow2` overlay with `qemu-img convert` while keeping its raw backing image; it
typically reclaims 10–20% of the overlay size. The VM must be stopped first and the previous
overlay is preserved as `userdata-qemu.img.qcow2.bak-<stamp>` (only the newest backup is kept).
The tool equivalent is `clean_storage` with `storageAction: "compact-userdata"`.

## Shared userdata base (Windows)

`POST /apk-vm/storage` with `{"action":"build-shared-base","confirm":true}` writes
`<avdRoot>\_shared\base.qcow2` from the data image of a stopped AVD. Setting
`sharedUserdataBase: true` makes newly created AVDs start from that base through a small
copy-on-write `userdata-qemu.img.qcow2` overlay, so many instances share one data base.
Requires `qemu-img` from the emulator directory (Windows). Rebuild the base after app updates.

Tool equivalent: `clean_storage` with `storageAction: "build-shared-base"`.

## Known issues

- `dataPartitionMb` only affects AVDs created afterwards (or data resets); moving/shrinking an
  existing data image is not done automatically.
- README screenshots/demo are still from the 0.12.x UI.
