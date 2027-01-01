#!/usr/bin/env node
/**
 * Hermetic regression checks for the 0.18.0 usage-feedback round.
 *
 * Covers the CDP contract changes (click / wait-for / insert-text return
 * structured objects; mouse-path click reports its box) and the apk_vm tool
 * surface added from the 2027-01-01 YuAgent usage report:
 *   P0 tap_selector object result, P1 webview list/eval, P1 DOM wait_for
 *   predicates, P1 viewport/profile info, P1 saveTo/dest outputs,
 *   P2 hide_keyboard, P2 logcat filters/saveTo, P2 runtime capability list.
 *
 * No emulator or real WebView is needed; a FakeSocket mirrors spike/cdp-test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const load = (rel) => import(pathToFileURL(path.join(REPO, rel)).href);
const { CdpSession } = await load('lib/cdp.js');
const { apply } = await load('index.js');

class FakeSocket {
  constructor() {
    this.readyState = 1;
    this.sent = [];
    this.listeners = new Map();
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  dispatch(type, event) {
    for (const fn of this.listeners.get(type) || []) fn(event);
  }
  send(payload) {
    this.sent.push(JSON.parse(payload));
  }
  close() {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatch('close', {});
  }
  reply(id, result) {
    this.dispatch('message', { data: JSON.stringify({ id, result }) });
  }
}

async function waitForSent(socket, count) {
  for (let i = 0; i < 100; i++) {
    if (socket.sent.length >= count) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`expected ${count} CDP message(s), got ${socket.sent.length}`);
}

// ── 1. CDP: waitFor / click now resolve to structured objects ──────────────

{
  const socket = new FakeSocket();
  const session = new CdpSession(socket, {}, { timeoutMs: 500 });
  const waiting = session.waitFor('testid:done', { timeoutMs: 300, pollMs: 5 });
  await waitForSent(socket, 1);
  assert.equal(socket.sent[0].method, 'Runtime.evaluate');
  socket.reply(socket.sent[0].id, { result: { type: 'object', value: { found: true } } });
  const waited = await waiting;
  assert.equal(waited.ok, true);
  assert.equal(waited.selector, '[data-testid="done"]');
  assert.equal(typeof waited.waitedMs, 'number');
  session.close();
  console.log('PASS cdp: waitFor returns {ok, selector, waitedMs}');
}

{
  const socket = new FakeSocket();
  const session = new CdpSession(socket, {}, { timeoutMs: 500 });
  const clicked = session.click('testid:go');
  await waitForSent(socket, 1);
  socket.reply(socket.sent[0].id, {
    result: {
      type: 'object',
      value: {
        ok: true,
        rect: { x: 12, y: 34, width: 80, height: 30 },
        clickable: true,
        tag: 'button',
        text: 'Go',
        viewport: { width: 360, height: 640 },
      },
    },
  });
  for (const index of [2, 3, 4]) {
    await waitForSent(socket, index);
    assert.equal(socket.sent[index - 1].method, 'Input.dispatchMouseEvent');
    socket.reply(socket.sent[index - 1].id, {});
  }
  const result = await clicked;
  assert.equal(result.ok, true);
  assert.equal(result.method, 'mouse');
  assert.equal(result.selector, '[data-testid="go"]');
  assert.equal(result.tag, 'button');
  assert.equal(result.text, 'Go');
  assert.equal(result.x, 12);
  assert.equal(result.y, 34);
  assert.deepEqual(result.viewport, { width: 360, height: 640 });
  session.close();
  console.log('PASS cdp: mouse-path click returns {ok, selector, tag, text, x, y, method}');
}

// ── 2. apk_vm tool schema / action surface (real apply, fake Host) ──────────

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-vm-feedback-'));
const toolsByName = new Map();
const disposers = [];
const pushDisposer = (dispose) => {
  if (typeof dispose === 'function') disposers.push(dispose);
};
const webServer = {
  getOrigin: () => 'http://127.0.0.1:0',
  register: () => () => {},
  registerUpgrade: () => () => {},
};
const hostCtx = {
  get: () => undefined,
  inject: (names, install) => {
    const effect = (fn) => {
      const dispose = fn();
      pushDisposer(dispose);
      return dispose;
    };
    if (names.includes('webServer')) return install({ effect, webServer });
    if (names.includes('tools')) {
      return install({
        effect,
        tools: {
          register: (registered) => {
            toolsByName.set(registered.name, registered);
            return () => toolsByName.delete(registered.name);
          },
        },
      });
    }
    install({ effect });
  },
  effect: (fn) => {
    const dispose = fn();
    pushDisposer(dispose);
    return dispose;
  },
};

apply(hostCtx, {
  autoSetup: false,
  autoStart: false,
  prewarm: false,
  operatorEnabled: false,
  roots: [tmpRoot],
  activityDir: path.join(tmpRoot, 'activity'),
});

const tool = toolsByName.get('apk_vm');
assert.ok(tool && typeof tool.execute === 'function', 'apk_vm tool is registered');
const props = tool.parameters.properties;
for (const key of [
  'maxChars',
  'settleMs',
  'hideKeyboard',
  'saveTo',
  'dest',
  'testid',
  'predicate',
  'tag',
  'keyword',
  'regex',
]) {
  assert.ok(props[key], `apk_vm schema exposes ${key}`);
}
assert.match(props.action.description, /\bhide_keyboard\b/, 'hide_keyboard is a documented action');
assert.match(tool.description, /saveTo/i, 'tool description mentions saveTo/dest outputs');
assert.ok(tool.parameters.additionalProperties === false);
console.log('PASS apk_vm schema: feedback params + hide_keyboard action are registered');

// The guide (docs/AGENTS.md) must teach the new behaviours to agents.
const guideCall = await tool.execute({ action: 'guide' }, {});
// DSH renders the tool summary as the model-visible text, so the playbook is
// returned in `summary` (result only carries path/chars/bytes).
const guideText = guideCall && typeof guideCall.summary === 'string' ? guideCall.summary : '';
assert.equal(typeof guideText, 'string');
assert.ok(guideText.length > 500, 'guide action returns the playbook text');
for (const needle of ['hide_keyboard', 'saveTo', 'viewport']) {
  assert.ok(guideText.includes(needle), `docs/AGENTS.md mentions ${needle}`);
}
console.log('PASS guide: docs/AGENTS.md documents the 0.18.0 feedback features');

// Static guard rails on index.js wiring (cheap, catches half-applied edits).
const source = fs.readFileSync(path.join(REPO, 'index.js'), 'utf8');
for (const needle of [
  "case 'hide_keyboard':",
  'resolveOutputLocal(',
  'workspaceDirFor(',
  'saveArtifact(',
  'settleDelay(',
  'postFilter',
  'const filtered =',
  'resultPath',
  'savedTo',
]) {
  assert.ok(source.includes(needle), `index.js contains ${needle}`);
}

// Clean up the fake host.
for (const dispose of disposers.reverse()) {
  try {
    dispose();
  } catch {}
}
fs.rmSync(tmpRoot, { recursive: true, force: true });
console.log('FEEDBACK 0.18.0 TESTS PASS');
