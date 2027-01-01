# dsh-apk-vm 0.18.0 — usage-feedback round

Release date: 2027-01-01

This release turns the 2027-01-01 YuAgent usage report into concrete tool contracts: results
that survive DSH's output validator, results/evidence written where the agent can use them, and
DOM conditions instead of sleep loops.

## Fixes (P0 → P1)

| Feedback item | 0.18.0 |
| --- | --- |
| `tap_selector` failed with `"value.result" must be an object` after the click had already worked | `tap_selector`, `webview` `click` / `wait_for` / `insert_text` return `{ ok, selector, tag, text, x, y, rect, viewport, method }`; missing selector raises `CDP_SELECTOR_NOT_FOUND` / `CDP_SELECTOR_TIMEOUT` |
| `webview list` hid `targetId` / URL / title | `result.targets: [{ index, targetId, title, url, type }]`; a string `webviewTarget` matches an id or a unique substring of title/url |
| `webview eval` cut JSON mid-string with no signal | summary capped at `maxChars` (default 4000, `0` = unlimited); full JSON written to `resultPath` when longer or `saveTo` is set; `truncated` + `totalChars` reported; function values carry a hint |
| no DOM wait | `wait_for` adds `testid`, `selector` (open shadow roots pierced) and `predicate` (truthy JS expression); `settleMs` on taps/swipes/clicks |
| no CSS viewport / keyboard state | `info.viewport: { cssW, cssH, dpr, deviceW, deviceH }` and `info.keyboard: { visible }`; new `hide_keyboard` action and `screenshot.hideKeyboard` |
| evidence could not be written to the workspace | `screenshot.saveTo`, `logcat.saveTo`, `webview eval` `saveTo`, `pull.dest`/`saveTo` (workspace-relative or absolute, parent folders created); screenshot result adds `savedTo` + `sha256` |
| logcat piping segfaults | `logcat` accepts `tag`, `keyword`, `regex`, `saveTo` server-side |

## Verification

- `npm run check` and full `npm test` pass, including the new hermetic
  `spike/feedback-0180-test.mjs` (CDP waitFor / mouse-click object contracts, tool schema and
  action surface, guide keywords).
- `scripts/privacy-scan.mjs` clean.
- Live checks on the DSH 0.4.0-rc.2 desktop host (see the release notes in the repo).

## Upgrade

```bash
dsh plugin --profile web add dsh-apk-vm@0.18.0
# DSH Desktop: Plugins → add/install, or update from the plugin page
```

No configuration changes. Existing `apk_vm` calls keep working; `tap_selector` / `webview`
clients that read a bare boolean should read `result.ok` instead.
