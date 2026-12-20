# dsh-apk-vm 0.16.1 — DSH 0.3.0 compatibility and a feedback entry point

Release date: 2026-12-20

## Highlights

- **Works on DSH Desktop 0.3.0-rc.4.** DSH 0.3.0 makes WebServer routes require an authenticated
  peer by default; loopback calls to `/apk-vm/*` (the panel, scripts, CI) got `401`. Every
  `/apk-vm/*` HTTP route and WebSocket upgrade now explicitly declares `auth: 'anonymous'`.
  The plugin's own loopback-only and Host/Origin guard is unchanged, so the API keeps the same
  local-only posture as before. `engines.dsh` and `dsh.compatibility.dshReleases` now include
  `0.3.0-rc.4+`.
- **Feedback entry point.** The panel header has a **Feedback** (反馈) button and the footnote a
  Feedback link; both open the GitHub issue chooser
  (`https://github.com/yuxiaole-bili/dsh-apk-vm/issues/new/choose`). README and README.zh-CN
  gained a "Feedback and bug reports" section that lists what to attach.
- **Periodic DSH compatibility review.** README documents the weekly re-check against new DSH
  releases and how to schedule the same check as a DSH scheduled task.

## Verification

- `npm run check` exit 0 (`check-version: ok (0.16.1)`); `npm test` exit 0.
- `spike/tool-core-test.mjs` now asserts every registered HTTP route and WebSocket upgrade
  declares `auth: 'anonymous'` (the fake `webServer` records `entry.auth`).
- Live on DSH Desktop `0.3.0-rc.4` (build 2026-12-17): the APK VM plugin page loads in the main
  slot and the sidebar list; after installing 0.16.1, `GET /apk-vm/version`, `/apk-vm/state`
  and `/apk-vm/setup` from a local script return 200 instead of 401.
- Feedback link resolves to the repository's issue chooser; README/README.zh-CN headings and
  changelogs updated.

## Upgrade notes

No configuration change is required. Existing 0.16.0 installs upgrade in place; the DSH 0.3.0
authentication fix is automatic.

## Install

```bash
dsh plugin --profile web add dsh-apk-vm@0.16.1
```

## 中文摘要

- 适配 DSH Desktop 0.3.0-rc.4：0.3.0 起 WebServer 路由默认要求登录 peer，导致本地脚本访问 `/apk-vm/*` 返回 401；本版本为全部 HTTP 与 WebSocket 路由显式声明 `auth: 'anonymous'`，loopback 与 Host/Origin 校验不变；`engines.dsh` 与 `dsh.compatibility.dshReleases` 增加 `0.3.0-rc.4+`。
- 反馈入口：面板标题栏「反馈」按钮 + 页脚反馈链接，打开 GitHub issue chooser；README / README.zh-CN 新增「反馈与问题报告」章节。
- 定期适配新版 DSH：README 记录每周核对流程（升级指南、所用槽位/服务、测试），并说明如何在 DSH 里创建每周计划任务。

## Known issues

- README screenshots/demo are still from the 0.12.x UI.
