/**
 * Hermetic tests for `avdRoot` resolution and the data-partition cap in
 * patchAvdConfig. No emulator or SDK is required.
 */
import assert from 'node:assert/strict';
import { promises as fsp } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { resolveAvdRoot } from '../lib/setup.js';
import { patchAvdConfig } from '../lib/instances.js';

const checks = [];
function check(name, fn) {
  checks.push({ name, fn });
}
function eq(actual, expected, label) {
  assert.equal(actual, expected, label);
}

check('resolveAvdRoot: absolute path is resolved', () => {
  const target = path.resolve(path.parse(process.cwd()).root, 'apkvm-avd-test');
  eq(resolveAvdRoot(target), target);
});
check('resolveAvdRoot: expands ~', () => {
  const result = resolveAvdRoot('~/apkvm-avd-test');
  assert.ok(path.isAbsolute(result));
  eq(result, path.join(os.homedir(), 'apkvm-avd-test'));
});
check('resolveAvdRoot: trims whitespace', () => {
  const target = path.resolve(path.parse(process.cwd()).root, 'apkvm-avd-test');
  eq(resolveAvdRoot(`  ${target}  `), target);
});
check('resolveAvdRoot: rejects relative paths', () => {
  assert.throws(() => resolveAvdRoot('relative/avd'), /absolute/i);
});
check('resolveAvdRoot: rejects empty values', () => {
  assert.throws(() => resolveAvdRoot('   '), /empty/i);
});
check('resolveAvdRoot: null means "not configured" (caller skips it)', () => {
  assert.throws(() => resolveAvdRoot(null), /string path/i);
  assert.throws(() => resolveAvdRoot(undefined), /string path/i);
});

let tempRoot = null;
async function withTempAvd(configText) {
  tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'apkvm-avd-root-'));
  const dir = path.join(tempRoot, 'dsh_apk_test.avd');
  await fsp.mkdir(dir, { recursive: true });
  if (configText !== null) {
    await fsp.writeFile(path.join(dir, 'config.ini'), configText, 'utf8');
  }
  return tempRoot;
}

check('patchAvdConfig: writes hw and data-partition keys into a custom root', async () => {
  const root = await withTempAvd('hw.ramSize = 1536\nhw.cpu.ncore = 4\n');
  await patchAvdConfig(
    'dsh_apk_test',
    { ramSizeMb: 2048, cores: 2, gpuMode: 'swiftshader_indirect' },
    root,
    4096,
  );
  const text = await fsp.readFile(path.join(root, 'dsh_apk_test.avd', 'config.ini'), 'utf8');
  assert.match(text, /^hw\.ramSize = 2048M$/m);
  assert.match(text, /^hw\.cpu\.ncore = 2$/m);
  assert.match(text, /^disk\.dataPartition\.size = 4294967296$/m);
  await fsp.rm(root, { recursive: true, force: true });
  tempRoot = null;
});

check('patchAvdConfig: caps a large default data partition', async () => {
  const root = await withTempAvd('disk.dataPartition.size = 6442450944\n');
  await patchAvdConfig('dsh_apk_test', null, root, 2048);
  const text = await fsp.readFile(path.join(root, 'dsh_apk_test.avd', 'config.ini'), 'utf8');
  assert.match(text, /^disk\.dataPartition\.size = 2147483648$/m);
  await fsp.rm(root, { recursive: true, force: true });
  tempRoot = null;
});

check('patchAvdConfig: ignores a null data-partition cap', async () => {
  const root = await withTempAvd('disk.dataPartition.size = 6442450944\n');
  await patchAvdConfig('dsh_apk_test', null, root, null);
  const text = await fsp.readFile(path.join(root, 'dsh_apk_test.avd', 'config.ini'), 'utf8');
  assert.match(text, /^disk\.dataPartition\.size = 6442450944$/m);
  await fsp.rm(root, { recursive: true, force: true });
  tempRoot = null;
});

check('patchAvdConfig: creates config.ini when it is missing', async () => {
  const root = await withTempAvd(null);
  await patchAvdConfig('dsh_apk_test', { ramSizeMb: 1024, cores: 2 }, root, 3072);
  const text = await fsp.readFile(path.join(root, 'dsh_apk_test.avd', 'config.ini'), 'utf8');
  assert.match(text, /^hw\.ramSize = 1024M$/m);
  assert.match(text, /^disk\.dataPartition\.size = 3221225472$/m);
  await fsp.rm(root, { recursive: true, force: true });
  tempRoot = null;
});

let passed = 0;
for (const item of checks) {
  try {
    await item.fn();
    passed += 1;
    console.log(`ok ${passed} - ${item.name}`);
  } catch (error) {
    console.error(`not ok - ${item.name}`);
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
    break;
  }
}
if (tempRoot) await fsp.rm(tempRoot, { recursive: true, force: true }).catch(() => {});
console.log(passed === checks.length ? `avd-storage: ${passed} checks passed` : `avd-storage: ${passed}/${checks.length} passed`);
