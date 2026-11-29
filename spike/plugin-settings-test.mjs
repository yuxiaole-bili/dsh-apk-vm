import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PLUGIN_SETTINGS_VERSION,
  loadPluginSettings,
  mergePluginSettings,
  pluginSettingsPath,
  savePluginSettings,
} from '../lib/plugin-settings.js';

const dirs = [];
let checks = 0;
function ok(cond, label) {
  checks += 1;
  assert.ok(cond, label);
  console.log('PASS ' + label);
}
function eq(actual, expected, label) {
  checks += 1;
  assert.deepEqual(actual, expected, label);
  console.log('PASS ' + label);
}

const root = await fsp.mkdtemp(path.join(os.tmpdir(), 'apkvm-settings-'));
dirs.push(root);
const file = pluginSettingsPath(root);

eq(file, path.join(root, '.apk-vm', 'plugin-settings.json'), 'path is <dataDir>/.apk-vm/plugin-settings.json');

const missing = loadPluginSettings(file);
eq(missing.version, PLUGIN_SETTINGS_VERSION, 'missing file returns current version');
eq(missing.values, {}, 'missing file returns empty values');

ok(savePluginSettings(file, { frameFps: 3, lockEnforcement: 'agents' }), 'save writes the overlay');
const loaded = loadPluginSettings(file);
eq(loaded.values, { frameFps: 3, lockEnforcement: 'agents' }, 'load returns saved values');
const raw = JSON.parse(await fsp.readFile(file, 'utf8'));
eq(raw.version, PLUGIN_SETTINGS_VERSION, 'on-disk version');
ok(typeof raw.savedAt === 'string' && raw.savedAt.includes('T'), 'on-disk savedAt timestamp');

const merged = mergePluginSettings({ frameFps: 2, armTranslation: false }, { frameFps: 5 });
eq(merged.frameFps, 5, 'overlay wins over row config');
eq(merged.armTranslation, false, 'row config keys are preserved');

const noRead = mergePluginSettings(null, { a: 1 });
eq(noRead, { a: 1 }, 'merge handles a missing base');
const noOverlay = mergePluginSettings({ a: 1 }, null);
eq(noOverlay, { a: 1 }, 'merge handles a missing overlay');

await fsp.writeFile(file, '{not json', 'utf8');
const corrupt = loadPluginSettings(file);
eq(corrupt.values, {}, 'corrupt JSON falls back to empty values');

const fresh = await fsp.mkdtemp(path.join(os.tmpdir(), 'apkvm-settings-'));
dirs.push(fresh);
const freshFile = pluginSettingsPath(fresh);
ok(savePluginSettings(freshFile, { x: 1 }) === true, 'save creates the .apk-vm directory');
eq(loadPluginSettings(freshFile).values, { x: 1 }, 'nested save round-trips');

const blocked = await fsp.mkdtemp(path.join(os.tmpdir(), 'apkvm-settings-'));
dirs.push(blocked);
const blocker = path.join(blocked, 'blocker.txt');
await fsp.writeFile(blocker, 'x', 'utf8');
ok(savePluginSettings(path.join(blocker, '.apk-vm', 'plugin-settings.json'), { x: 1 }) === false, 'save reports failure instead of throwing');

for (const d of dirs) await fsp.rm(d, { recursive: true, force: true });
console.log('\nplugin-settings: ' + checks + ' checks passed');
