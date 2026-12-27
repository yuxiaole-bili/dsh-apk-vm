# dsh-apk-vm 0.16.2 — DSH 0.4.0-rc.1 compatibility

Release date: 2026-12-27

## Highlights

- **Verified against DSH Desktop 0.4.0-rc.1.** The shipped 0.4 upgrade guides were reviewed
  against every DSH surface this plugin uses. None of the applicable surfaces changed in a
  breaking way, so this release needs no runtime logic change. It adds DSH `0.4.0-rc.1` to
  the supported declarations and refreshes the version and documentation.

## Compatibility review

- `dsh.client` remains a valid manifest: `platform: "web"`, `immediately: true`, and injection
  of `@deepseek-ai/dsh-client-ui-slots` and `@deepseek-ai/dsh-client-locale`. The static
  `window.__ModuleLoader__.load({ id, factory })` registration shape is still supported.
- The `main`, `sidebar.panellist`, and `plugins.bundle.config` slots still exist with the
  registration shape used by the plugin.
- `ctx.inject(['tools'])` still exposes `tools.register(definition)`. The `apk_vm` definition
  already includes the canonical `output` declaration checked by the 0.4 registry.
- `ctx.inject(['webServer'])` still exposes `register`, `registerUpgrade`, and `getOrigin`;
  route authentication still accepts `auth: 'anonymous'` for the plugin's own loopback guard.
- `locale.register` / `locale.bind`, `workingDirectory.defaultDirectory`, and the
  `session/disposed` event consumed by the session-binding cleanup remain available.
- The 0.4 guides cover surfaces this plugin does not use (for example tool-presentation
  presets, workspace environments, conversation scroll marks, subagent/compaction APIs,
  remote SSH, and desktop CUA). No migration applies.

## Verification

- Installed runtime version: DSH Desktop `0.4.0-rc.1`, Node `24.19.0`.
- `npm run check` exit 0 (`check-version: ok (0.16.2)`).
- `npm test` exit 0, including the new `spike/dsh-compat-test.mjs` manifest regression checks.
- `node scripts/privacy-scan.mjs --untracked` exit 0.

## Upgrade notes

No configuration change is required. Existing 0.16.1 installs upgrade in place.

## Install

```bash
dsh plugin --profile web add dsh-apk-vm@0.16.2
```

## 中文摘要

- 适配 DSH Desktop `0.4.0-rc.1`：核对了 0.4 升级指南与本插件使用的接口，无需改动运行时逻辑；`engines.dsh` 与 `dsh.compatibility.dshReleases` 增加 `0.4.0-rc.1`，并补充清单回归测试。
- 兼容面包括静态客户端 bundle 与 `__ModuleLoader__.load`、`main` / `sidebar.panellist` / `plugins.bundle.config` 槽位、`tools.register`（已有规范 `output`）、`webServer` 路由与匿名鉴权、`locale`、`workingDirectory.defaultDirectory` 与 `session/disposed` 监听。
- 不需要更改配置；升级前需用户确认后才发布。

## Known issues

- README screenshots/demo are still from the 0.12.x UI.
