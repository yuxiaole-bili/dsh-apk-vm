# dsh-apk-vm 0.14.2

Highlights
----------

- **Plugin settings apply in place.** Saving the settings page writes
  `<dataDir>/.apk-vm/plugin-settings.json` (an overlay on top of the row
  config) and no longer restarts the plugin.
- **Hot settings.** autoStart, autoReinstall, frameFps, memoryGuard,
  maxInstances, sharedResident, sharedSuspendAfterMs, sharedStopAfterMs,
  lockEnforcement and lockControl take effect immediately without restarting
  the plugin or the Android VM. The remaining keys are stored and applied on
  the next reload; the page shows an "instant" / "after reload" tag per row.

Chinese summary (中文摘要)
--------------------------

0.14.2 让插件设置页就地生效：保存写入
`<dataDir>/.apk-vm/plugin-settings.json`（作为行配置的覆盖层），不再重启插件。
其中 autoStart、autoReinstall、frameFps、memoryGuard、maxInstances、
sharedResident、sharedSuspendAfterMs、sharedStopAfterMs、lockEnforcement、
lockControl 十项为热更新设置，立即生效且不会重启 Android 虚拟机；其余设置在
保存后持久化，于下次插件重载时生效，页面逐项标注「即时」或「重载后生效」。

Added
-----

- Persisted settings overlay at `<dataDir>/.apk-vm/plugin-settings.json`
  (atomic write; corrupt files fall back to defaults).
- `POST /apk-vm/settings` now returns `{ saved, applied, pendingRestart,
  restartRequired, settings }` and the page reports applied/pending counts.

Changed
-------

- The settings page no longer depends on the DSH `configEditor`; saving no
  longer reloads the plugin for hot keys.

Verification
------------

- `node scripts/check-version.mjs` → ok (0.14.2)
- `npm run check` and `npm test` pass (plugin-settings 15 checks,
  shared-resident, ownership, storage-clean, ARM translation, memory, etc.)
- `node scripts/privacy-scan.mjs --untracked` → clean
- Local verification: saving a hot setting keeps the VM ready and reports
  `applied` without a plugin restart.

Known issues
------------

- Non-hot settings still require a plugin reload before they take effect.
- The README screenshots still show the 0.12.x UI and are scheduled for a
  refresh.

Install
-------

```bash
dsh plugin --profile web add dsh-apk-vm@0.14.2
```

npm: <https://www.npmjs.com/package/dsh-apk-vm>
