/**
 * dsh-apk-vm 鈥?Host half.
 *
 * Mounts the APK Virtual Machine bridge behind the Web server:
 *   GET  /apk-vm/state    VM lifecycle snapshot (adb/emulator state, display size)
 *   GET  /apk-vm/apks     discover *.apk files under the configured roots
 *   POST /apk-vm/vm       { action: 'start' | 'stop' | 'restart' }
 *   POST /apk-vm/install  { path }  install + launch one APK inside the VM
 *   GET  /apk-vm/frame    latest PNG frame (screencap; polled by the sidebar panel)
 *   POST /apk-vm/input    tap / swipe / key / text forwarded to the VM
 *
 * The Android runtime is an open-source AOSP Android Emulator (software TCG when
 * no hypervisor is available), driven through adb by lib/android.js. The design
 * and the open-source framework choices are documented in README.md / DESIGN.md.
 */
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, realpathSync } from 'node:fs';
import { promises as fsp } from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AndroidVm } from './lib/android.js';
import { InstanceManager } from './lib/instances.js';
import { defaultInstanceNamesPath } from './lib/instance-names.js';
import { loadPluginSettings, mergePluginSettings, pluginSettingsPath, savePluginSettings } from './lib/plugin-settings.js';
import {
  BindingError,
  DEFAULT_BIND_TTL_MS,
  DEFAULT_ORPHAN_TTL_MS,
  SHARED_OWNER_ID,
  normalizeSessionId,
} from './lib/bindings.js';
import { ScrcpySession, annexbToAvcc, CONTROL_MESSAGE_TYPE } from './lib/scrcpy.js';
import { detectEnvironment, createAvd, installSystemImage, installSdkPackages, bootstrapSdk, resolveAvdRoot, resolveSystemImage } from './lib/setup.js';
import { createAutoSetup } from './lib/autosetup.js';
import { ensureJdk, defaultJdkRoot } from './lib/jdk.js';
import { acceptWebSocket } from './lib/ws.js';
import { parseUiHierarchy, decorateUiNodes, buildInspectorPayload, snapshotIdForXml } from './lib/ui-inspector.js';
import { annotateScreenshot } from './lib/png-annotate.js';
import { FlowRecorder } from './lib/flows.js';
import { normalizeCodebook, resolveControl, suggestFeatures } from './lib/control-codebook.js';
import { attachNodeImageFeatures } from './lib/image-features.js';
import { SkillStore, SkillRecorder, runSkill, normalizeSkill, skillSummary } from './lib/app-skills.js';
import {
  collectStorage,
  cleanTempFiles,
  cleanSnapshots,
  cleanOrphanAvds,
  cleanCorruptSnapshots,
  cleanCrashDumps,
  compactAvdFolder,
  compactUserdataOverlays,
  buildUserdataBase,
  formatBytes,
} from './lib/storage.js';
import { buildApksFromAab, aabInfo, detectBundletool } from './lib/aab.js';
import { readHarFile, summarizeHar, filterHar, toCurl } from './lib/har.js';
import { runAssertions, compareScreenshot, createTestReport, reportMarkdown } from './lib/ui-tests.js';
import { RemoteProfileBook, RemoteSessionManager, defaultRemoteProfilesPath, normalizeRemoteProfile, buildSshCommandArgs, quoteRemoteArg, runSshCommand } from './lib/remote.js';
import { CdpBridge, previewJsValue } from './lib/cdp.js';
import { losslessJson } from './lib/json-safe.js';
import { ActivityLog } from './lib/activity-log.js';
import { InstalledAppRegistry, defaultInstalledAppsPath, reinstallMissingApps, summarizeReinstallResult } from './lib/installed-apps.js';
import { normalizeCameraConfig, normalizeMicConfig, checkPosterFile, mediaLaunchOptions, cameraCapabilities, micCapabilities, micSourceName, remoteAudioPath, remoteMediaPaths, remotePosterPath } from './lib/media.js';
import { collectLocalInventory, collectRemoteInventory, buildEmulatorInventory } from './lib/emulator-inventory.js';
import {
  OPERATOR_MAX_DEPTH,
  OPERATOR_PROVIDER,
  buildOperatorPrompt,
  createOperatorSlots,
  isOperatorSession,
  isSubagentCaller,
  normalizeOperatorConcurrency,
  normalizeOperatorModelArgs,
  normalizeOperatorPreset,
  normalizeOperatorToolName,
  normalizeOperatorChecklist,
  normalizeOperatorAttachments,
  sanitizeOperatorArtifactDir,
  defaultOperatorArtifactDir,
  formatOperatorProgress,
  OPERATOR_LIMITS,
  resolveOperatorOwnerHeader,
  shortOperatorLabel,
} from './lib/vm-operator.js';

const PLUGIN_PACKAGE_JSON = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));
const PLUGIN_PACKAGE_VERSION = String(PLUGIN_PACKAGE_JSON.version || '0.0.0');
const UPDATE_CHECK_TTL_MS = 60 * 60 * 1000;
const UPDATE_CHECK_TIMEOUT_MS = 8000;
const UPDATE_REGISTRIES = ['https://registry.npmjs.org/dsh-apk-vm/latest', 'https://registry.npmmirror.com/dsh-apk-vm/latest'];

let activePluginConfig = null;
let mountedHostContext = null;
let pluginUpdateState = { ready: false, failed: false, checkedAt: null, current: PLUGIN_PACKAGE_VERSION, latest: null, updateAvailable: false, error: null };
let pluginUpdatePromise = null;

const PLUGIN_VERSION = (() => {
  try {
    return JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version || 'unknown';
  } catch {
    return 'unknown';
  }
})();

export const name = 'dsh-apk-vm';

const PLUGIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SCRCPY_JAR = path.join(PLUGIN_DIR, 'lib', 'vendor', 'scrcpy-server-v5.0.1.jar');

/**
 * Agent playbook shipped with the package (docs/AGENTS.md). Cached after the
 * first read; `null` when a local build does not carry the file (the tool then
 * reports that the guide is not bundled instead of failing).
 */
const AGENT_GUIDE_PATH = path.join(PLUGIN_DIR, 'docs', 'AGENTS.md');
// Single source of truth for the tool action enum (schema + early validation).
const TOOL_ACTIONS = Object.freeze(["info", "shell", "logcat", "getprop", "setprop", "packages", "install", "push", "pull", "reboot", "root", "force_stop", "clear_data", "uninstall", "rotate", "hide_keyboard", "ui_dump", "inspect_ui", "proxy", "install_ca", "network", "record", "perf", "screenshot", "tap", "swipe", "long_press", "key", "text", "apk_info", "find_ui", "assert_text", "tap_text", "clipboard_get", "clipboard_set", "devices", "attach_device", "detach_device", "start", "stop", "list_instances", "create_instance", "rename_instance", "destroy_instance", "owner_status", "claim_vm", "release_vm", "lock_vm", "unlock_vm", "flow_start", "flow_stop", "flow_list", "flow_replay", "storage", "clean_storage", "skill_list", "skill_get", "skill_save", "skill_delete", "skill_start", "skill_stop", "skill_cancel", "skill_run", "skill_codebook", "control_ui", "control_features", "control_codebook", "control_tap", "control_input", "control_long_press", "control_swipe", "control_assert", "control_wait", "control_launch", "webview", "tap_css", "tap_selector", "type_text", "wait_for", "env_snapshot", "env_restore", "adb", "save_artifact", "artifact_manifest", "operator_progress", "guide"]);


let agentGuideCache;
function readAgentGuide() {
  if (agentGuideCache === undefined) {
    try {
      agentGuideCache = readFileSync(AGENT_GUIDE_PATH, 'utf8');
    } catch {
      agentGuideCache = null;
    }
  }
  return agentGuideCache;
}

/** Body limit for the JSON control endpoints. */
const BODY_LIMIT_BYTES = 64 * 1024;
/** Upload limit for browser APK uploads (500 MiB; Android emulator system apps are smaller). */
const UPLOAD_LIMIT_BYTES = 500 * 1024 * 1024;
/** Reuse one screencap for this long; a TCG frame is expensive to capture. */
const FRAME_TTL_MS = 200;
/** Cache `wm size` for a while to keep the 2 s status poll cheap. */
const SCREEN_TTL_MS = 15_000;
/** Media (virtual camera / mic) settings live next to the activity journal. */
const MEDIA_SETTINGS_VERSION = 1;
const DEFAULT_CAMERA_CONFIG = { back: 'emulated', front: 'none', posters: [] };
const DEFAULT_MIC_CONFIG = { mode: 'off' };

function mediaSettingsPath(dataRoot) {
  return path.join(dataRoot, '.apk-vm', 'media.json');
}

// Media settings are read synchronously so the default AndroidVm can be built
// with its camera/mic launch arguments before the first boot. A corrupt or
// partially written file falls back to the built-in defaults.
function loadMediaSettings(dataRoot, cfg) {
  let stored = null;
  try {
    stored = JSON.parse(readFileSync(mediaSettingsPath(dataRoot), 'utf8'));
  } catch {
    stored = null;
  }
  const cameraInput = { ...DEFAULT_CAMERA_CONFIG, ...(cfg.camera && typeof cfg.camera === 'object' ? cfg.camera : {}), ...(stored && stored.camera && typeof stored.camera === 'object' ? stored.camera : {}) };
  const micInput = { ...DEFAULT_MIC_CONFIG, ...(cfg.mic && typeof cfg.mic === 'object' ? cfg.mic : {}), ...(stored && stored.mic && typeof stored.mic === 'object' ? stored.mic : {}) };
  try {
    return { camera: normalizeCameraConfig(cameraInput), mic: normalizeMicConfig(micInput) };
  } catch {
    return { camera: normalizeCameraConfig(DEFAULT_CAMERA_CONFIG), mic: normalizeMicConfig(DEFAULT_MIC_CONFIG) };
  }
}

/**
 * Optional AVD hardware profile ("lite" mode) for memory-constrained hosts.
 * A null result means "standard": the existing defaults are kept untouched.
 * InstanceManager normalizes the same setting for extra instances.
 */
const VM_PRESET_LITE = Object.freeze({
  name: 'lite',
  ramSizeMb: 1024,
  cores: 2,
  gpuMode: 'swiftshader_indirect',
  frameFps: 1,
  scrcpyMaxSize: 720,
  scrcpyMaxFps: 30,
});

function normalizeVmPreset(value) {
  if (!value || value === 'standard') return null;
  if (value === 'lite') return VM_PRESET_LITE;
  if (typeof value === 'object' && !Array.isArray(value)) return { name: 'custom', ...value };
  return null;
}

function isReady(vm) {
  return vm && vm.state === 'ready';
}

/**
 * Tool results must survive a lossless JSON round-trip. The shared helper
 * converts values that JSON cannot represent without failing the whole action.
 */

function sendJson(res, status, body) {
  const text = JSON.stringify(body);
  // Request-level activity logging reads ok/error from the final payload.
  try {
    res._apkvmResponseBody = body;
  } catch {
    /* ignore */
  }
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(text);
}

function sendError(res, status, message) {
  const text = String(message || 'unknown error');
  // Request-level activity logging attaches this message to a failed entry.
  try {
    res._apkvmErrorMessage = text;
  } catch {
    /* ignore */
  }
  sendJson(res, status, { ok: false, error: text });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT_BYTES) {
        reject(new Error(`request body exceeds ${BODY_LIMIT_BYTES} bytes`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8').trim();
      if (!raw) {
        req._apkvmJsonBody = {};
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('request body must be a JSON object'));
          return;
        }
        req._apkvmJsonBody = parsed;
        resolve(parsed);
      } catch (error) {
        reject(new Error(`invalid JSON body: ${error.message}`));
      }
    });
    req.on('error', reject);
  });
}

/** Read a raw request body with a hard byte limit (browser APK upload). */
function readRawBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let settled = false;
    const chunks = [];
    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
      try {
        req.destroy();
      } catch {
        /* ignore */
      }
    };
    req.on('data', (chunk) => {
      if (settled) return;
      size += chunk.length;
      if (size > limitBytes) {
        fail(new Error(`upload exceeds ${limitBytes} bytes`));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on('error', (error) => fail(error && error.message ? error : new Error(String(error))));
  });
}

/** Reject browser cross-origin requests to the local debug surface. */
/** When false (default), only requests originating on loopback may use the VM APIs. */
let ALLOW_REMOTE = false;

function isLoopbackAddress(address) {
  const value = String(address || '').toLowerCase();
  return value === '127.0.0.1' || value === '::1' || value === '::ffff:127.0.0.1';
}

function isSameOrigin(req) {
  if (!ALLOW_REMOTE && !isLoopbackAddress(req.socket && req.socket.remoteAddress)) return false;
  const host = String(req.headers.host || '').toLowerCase();
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host.toLowerCase() !== host) return false;
    } catch {
      return false;
    }
  }
  const site = String(req.headers['sec-fetch-site'] || '').toLowerCase();
  if (site && site !== 'same-origin' && site !== 'same-site' && site !== 'none') return false;
  return true;
}

/** Check whether a local TCP port is free for the scrcpy forward tunnel. */
function isPortFree(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once('error', () => resolve(false));
    server.once('listening', () => server.close(() => resolve(true)));
    try {
      server.listen(port, '127.0.0.1');
    } catch {
      resolve(false);
    }
  });
}

async function pickScrcpyPort(preferred) {
  if (await isPortFree(preferred)) return preferred;
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = 28000 + Math.floor(Math.random() * 2000);
    if (await isPortFree(candidate)) return candidate;
  }
  return preferred;
}

function resolveRoots(ctx, configured) {
  const roots = [];
  const push = (candidate) => {
    if (typeof candidate === 'string' && candidate.trim() && !roots.includes(candidate)) {
      roots.push(path.resolve(candidate));
    }
  };
  if (Array.isArray(configured)) configured.forEach(push);
  try {
    const workingDirectory = typeof ctx.get === 'function' ? ctx.get('workingDirectory') : undefined;
    if (workingDirectory && typeof workingDirectory.defaultDirectory === 'string') {
      push(workingDirectory.defaultDirectory);
    }
  } catch {
    /* optional service */
  }
  push(process.cwd());
  push(os.homedir());
  return roots;
}

function resolveApkPath(candidate, roots) {
  const raw = String(candidate || '').trim();
  if (!raw) throw new Error('APK path is required');
  const paths = [raw];
  if (!path.isAbsolute(raw)) {
    for (const root of roots) paths.push(path.join(root, raw));
  }
  for (const p of paths) {
    try {
      const resolved = path.resolve(p);
      if (!/\.(?:apk|apks|xapk)$/i.test(resolved)) continue;
      if (existsSync(resolved)) return resolved;
    } catch {
      /* try next */
    }
  }
  throw new Error(`APK file not found: ${raw}`);
}

function parseVersionParts(value) {
  return String(value || '0').split(/[^0-9]+/).filter(Boolean).slice(0, 4).map((part) => Number(part) || 0);
}

function isVersionNewer(latest, current) {
  const a = parseVersionParts(latest);
  const b = parseVersionParts(current);
  for (let index = 0; index < 4; index += 1) {
    const left = a[index] || 0;
    const right = b[index] || 0;
    if (left !== right) return left > right;
  }
  return false;
}

async function checkPluginVersion(force) {
  const now = Date.now();
  if (!force && pluginUpdateState.checkedAt && now - pluginUpdateState.checkedAt < UPDATE_CHECK_TTL_MS) {
    return pluginUpdateState;
  }
  if (pluginUpdatePromise) return pluginUpdatePromise;
  pluginUpdatePromise = (async () => {
    let latest = null;
    let error = null;
    for (const url of UPDATE_REGISTRIES) {
      try {
        const response = await fetch(url, {
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(UPDATE_CHECK_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`registry responded with ${response.status}`);
        const body = await response.json();
        if (body && typeof body.version === 'string' && body.version) {
          latest = body.version;
          break;
        }
        throw new Error('registry response had no version');
      } catch (caught) {
        error = caught;
      }
    }
    pluginUpdateState = {
      ready: true,
      failed: latest === null,
      checkedAt: Date.now(),
      current: pluginUpdateState.current,
      latest,
      updateAvailable: latest !== null && isVersionNewer(latest, pluginUpdateState.current),
      error: latest === null && error ? String(error.message || error) : null,
    };
    return pluginUpdateState;
  })().finally(() => {
    pluginUpdatePromise = null;
  });
  return pluginUpdatePromise;
}

const PLUGIN_SETTING_SPECS = [
  { key: 'autoStart', type: 'boolean', default: true, group: 'runtime' },
  { key: 'prewarm', type: 'boolean', default: false, group: 'runtime' },
  { key: 'frameFps', type: 'number', default: 2, min: 1, max: 60, group: 'runtime' },
  { key: 'autoSetup', type: 'boolean', default: true, group: 'runtime' },
  { key: 'autoReinstall', type: 'boolean', default: true, group: 'runtime' },
  { key: 'memoryGuard', type: 'boolean', default: true, group: 'memory' },
  { key: 'maxInstances', type: 'number', default: 3, min: 1, max: 8, group: 'memory' },
  { key: 'sharedResident', type: 'boolean', default: true, group: 'memory' },
  { key: 'sharedSuspendAfterMs', type: 'number', default: 300000, min: 60000, max: 86400000, group: 'memory' },
  { key: 'sharedStopAfterMs', type: 'number', default: 3600000, min: 60000, max: 86400000, group: 'memory' },
  { key: 'armTranslation', type: 'boolean', default: false, group: 'advanced' },
  { key: 'lockEnforcement', type: 'select', default: 'all', options: ['all', 'agents', 'off'], group: 'ownership' },
  { key: 'lockControl', type: 'select', default: 'all', options: ['all', 'user'], group: 'ownership' },
  { key: 'quickBoot', type: 'boolean', default: true, group: 'runtime' },
  { key: 'sharedUserdataBase', type: 'boolean', default: false, group: 'runtime' },
  { key: 'dataPartitionMb', type: 'number', default: 6144, min: 1024, max: 16384, group: 'runtime' },
  { key: 'operatorEnabled', type: 'boolean', default: true, group: 'operator' },
  { key: 'operatorInheritBinding', type: 'boolean', default: true, group: 'operator' },
  { key: 'operatorMaxConcurrent', type: 'number', default: 1, min: 1, max: 8, group: 'operator' },
];

// Settings that can be applied to the running plugin without reloading it.
// Everything else is persisted to `<dataDir>/.apk-vm/plugin-settings.json` and
// takes effect the next time the plugin is (re)loaded; the settings page shows
// that distinction so the VM is never restarted just to flip one switch.
const HOT_SETTING_KEYS = Object.freeze([
  'autoStart',
  'autoReinstall',
  'frameFps',
  'memoryGuard',
  'maxInstances',
  'quickBoot',
  'sharedResident',
  'sharedSuspendAfterMs',
  'sharedStopAfterMs',
  'lockEnforcement',
  'lockControl',
  'operatorInheritBinding',
  'operatorMaxConcurrent',
]);

function collectPluginSettings() {
  const current = activePluginConfig && typeof activePluginConfig === 'object' ? activePluginConfig : {};
  const settings = PLUGIN_SETTING_SPECS.map((spec) => {
    const raw = Object.prototype.hasOwnProperty.call(current, spec.key) ? current[spec.key] : spec.default;
    return {
      key: spec.key,
      type: spec.type,
      group: spec.group,
      value: raw,
      default: spec.default,
      min: spec.min,
      max: spec.max,
      options: spec.options || null,
      hot: HOT_SETTING_KEYS.indexOf(spec.key) !== -1,
    };
  });
  const applied = {};
  for (const item of settings) applied[item.key] = item.value;
  return {
    ok: true,
    version: PLUGIN_PACKAGE_VERSION,
    profile: 'desktop',
    source: 'plugin state (.apk-vm/plugin-settings.json) + row config',
    restartRequired: false,
    editable: true,
    reason: null,
    hotKeys: [...HOT_SETTING_KEYS],
    settings,
    applied,
  };
}

function validatePluginSettingsPatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('settings patch must be an object');
  const allowed = new Map(PLUGIN_SETTING_SPECS.map((spec) => [spec.key, spec]));
  const clean = {};
  for (const key of Object.keys(patch)) {
    const spec = allowed.get(key);
    if (!spec) throw new Error(`unknown setting: ${key}`);
    const value = patch[key];
    if (spec.type === 'boolean') {
      if (typeof value !== 'boolean') throw new Error(`${key} must be a boolean`);
      clean[key] = value;
    } else if (spec.type === 'number') {
      const number = Number(value);
      if (!Number.isFinite(number)) throw new Error(`${key} must be a number`);
      if (number < spec.min || number > spec.max) throw new Error(`${key} must be between ${spec.min} and ${spec.max}`);
      clean[key] = number;
    } else if (spec.type === 'select') {
      if (spec.options.indexOf(String(value)) === -1) throw new Error(`${key} must be one of ${spec.options.join(', ')}`);
      clean[key] = String(value);
    }
  }
  if (Object.keys(clean).length === 0) throw new Error('settings patch is empty');
  return clean;
}

function hotSettingKeysFor(patch) {
  const hot = [];
  const pendingRestart = [];
  for (const key of Object.keys(patch || {})) {
    (HOT_SETTING_KEYS.indexOf(key) === -1 ? pendingRestart : hot).push(key);
  }
  return { hot, pendingRestart };
}

/**
 * Mount the routes and own the AndroidVm instance.
 * @param ctx cordis host context.
 * @param config optional row config: { roots, adbPath, sdkRoot, emulatorPath, avdName, serial, spawnEmulator }.
 */
function resolveQemuImgPath(emulatorPath) {
  if (!emulatorPath) return null;
  const binary = process.platform === 'win32' ? 'qemu-img.exe' : 'qemu-img';
  const candidate = path.join(path.dirname(String(emulatorPath)), binary);
  return existsSync(candidate) ? candidate : null;
}

async function buildSharedUserdataBaseForPlugin(instanceManager, cfg, avdRoot, instanceId = "default") {
  const id = String(instanceId || "default");
  const entry = instanceManager ? instanceManager.list().find((item) => item.id === id) : null;
  if (entry && entry.state && entry.state !== "stopped" && entry.state !== "error") {
    throw new Error(`stop the VM before building its shared userdata base: ${id} is ${entry.state}`);
  }
  const emulatorPath = (instanceManager && instanceManager.emulatorPath) || cfg.emulatorPath;
  const qemuImg = resolveQemuImgPath(emulatorPath);
  if (!qemuImg) throw new Error("qemu-img is required to build a shared userdata base");
  const baseAvd = (instanceManager && instanceManager.baseAvdName) || cfg.avdName || "dsh_apk";
  const avd = (entry && entry.avdName) || (id === "default" ? baseAvd : `${baseAvd}_${id}`);
  const rootDir = avdRoot || (instanceManager && instanceManager.avdRoot) || undefined;
  return buildUserdataBase({ avdRoot: rootDir, qemuImg, avd });
}

async function compactUserdataForPlugin(instanceManager, cfg, avdRoot, { compress = false } = {}) {
  const running = instanceManager && typeof instanceManager.list === 'function'
    ? instanceManager.list().filter((entry) => entry && entry.state && entry.state !== 'stopped' && entry.state !== 'error')
    : [];
  if (running.length) {
    throw new Error(`stop the VM before compacting its userdata overlay: ${running.map((entry) => entry.id).join(', ')}`);
  }
  const emulatorPath = (instanceManager && instanceManager.emulatorPath) || (cfg && cfg.emulatorPath) || null;
  const qemuImg = resolveQemuImgPath(emulatorPath);
  if (!qemuImg) throw new Error('qemu-img was not found next to emulatorPath; set emulatorPath in the plugin config');
  const targetRoot = avdRoot || (instanceManager && instanceManager.avdRoot) || process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android', 'avd');
  return compactUserdataOverlays({ avdRoot: targetRoot, qemuImg, compress: compress === true });
}

export function apply(ctx, config = {}) {
  const cfg = config && typeof config === 'object' ? config : {};
  activePluginConfig = cfg;
  ALLOW_REMOTE = cfg.allowRemote === true;
  // Media settings must be known before the default AndroidVm is constructed:
  // camera/mic flags are part of the emulator launch argv.
  const dataRoot = resolveRoots(ctx, cfg.roots)[0] || process.cwd();
  // The settings page writes `<dataDir>/.apk-vm/plugin-settings.json`. Merge the
  // persisted overrides over the row config *before* anything is constructed so
  // a saved setting survives a plugin reload without editing cordis.patch.yml.
  const pluginSettingsFile = pluginSettingsPath(dataRoot);
  const storedPluginSettings = loadPluginSettings(pluginSettingsFile);
  {
    const knownSettings = new Set(PLUGIN_SETTING_SPECS.map((spec) => spec.key));
    const overrides = {};
    for (const [key, value] of Object.entries(storedPluginSettings.values || {})) {
      if (knownSettings.has(key)) overrides[key] = value;
    }
    Object.assign(cfg, mergePluginSettings(cfg, overrides));
  }
  const mediaSettings = loadMediaSettings(dataRoot, cfg);
  const initialMedia = mediaLaunchOptions(mediaSettings);
  // Lite mode is applied to the default VM as well: GPU + frame rate are part
  // of the AndroidVm options (the AVD RAM/CPU profile is patched separately),
  // while extra instances get the same profile from InstanceManager.
  const vmPreset = normalizeVmPreset(cfg.vmPreset);
  const presetGpuMode = vmPreset && typeof vmPreset.gpuMode === 'string' ? vmPreset.gpuMode : null;
  const presetFrameFps = vmPreset && Number.isFinite(Number(vmPreset.frameFps)) ? Number(vmPreset.frameFps) : null;
  // Operation-lock policy. enforcement: 'all' (default, hard block for every
  // other client), 'agents' (other agents are blocked but the local panel can
  // still operate), 'off' (locks are advisory and never block). control: 'all'
  // (agents or the panel may lock/unlock) or 'user' (panel/user only).
  let lockEnforcement = cfg.lockEnforcement === 'agents' || cfg.lockEnforcement === 'off'
    ? cfg.lockEnforcement
    : 'all';
  let lockControl = cfg.lockControl === 'user' ? 'user' : 'all';
  // APK VM Operator: a specialist subagent preset that the vm_operator tool
  // dispatches to. The operator inherits this session's VM binding (owner
  // context) when operatorInheritBinding is on, and only one operator per
  // owner runs at a time by default (operatorMaxConcurrent, hot).
  let operatorInheritBinding = cfg.operatorInheritBinding !== false;
  const operatorPreset = normalizeOperatorPreset(cfg.operatorPreset);
  const operatorToolName = normalizeOperatorToolName(cfg.operatorToolName);
  let operatorMaxConcurrent = normalizeOperatorConcurrency(cfg.operatorMaxConcurrent);
  const operatorSlots = createOperatorSlots(operatorMaxConcurrent);
  const operatorEnabled = cfg.operatorEnabled !== false;
  // ARM translation: the Google APIs image ships Google's libndk_translation
  // native bridge plus the arm64-v8a ABI, so arm64-only APKs install and run
  // without bundling any proprietary blob.
  const armTranslation = cfg.armTranslation === true;
  const systemImage = resolveSystemImage({ systemImage: cfg.systemImage, armTranslation });
  // Physical AVD location: cfg.avdRoot keeps multi-GB AVDs off the system
  // drive. An existing AVD directory can be moved and then pointed at here.
  let avdRoot = null;
  let avdRootWarning = null;
  try {
    const requestedAvdRoot = cfg.avdRoot !== undefined && cfg.avdRoot !== null && cfg.avdRoot !== ''
      ? cfg.avdRoot
      : cfg.avdHome;
    if (requestedAvdRoot !== undefined && requestedAvdRoot !== null && requestedAvdRoot !== '') {
      avdRoot = resolveAvdRoot(requestedAvdRoot);
      // Child processes (emulator, avdmanager, adb) inherit this so they all
      // resolve the same AVD home as the plugin.
      process.env.ANDROID_AVD_HOME = avdRoot;
    }
  } catch (error) {
    avdRootWarning = "invalid avdRoot config: " + (error && error.message ? error.message : error);
  }
  const vm = new AndroidVm({
    sdkRoot: cfg.sdkRoot || process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || undefined,
    adbPath: cfg.adbPath || undefined,
    emulatorPath: cfg.emulatorPath || undefined,
    avdName: cfg.avdName || undefined,
    avdRoot: avdRoot || undefined,
    serial: cfg.serial || undefined,
    port: cfg.port || undefined,
    emulatorArgs: Array.isArray(cfg.emulatorArgs) ? cfg.emulatorArgs : undefined,
    extraEmulatorArgs: initialMedia.extraEmulatorArgs,
    enableAudio: initialMedia.enableAudio,
    spawnEmulator: cfg.spawnEmulator !== false,
    apkRoots: Array.isArray(cfg.roots) ? cfg.roots : undefined,
    bootTimeoutMs: cfg.bootTimeoutMs || undefined,
    // Fast-boot strategy: host GPU + hypervisor detection + quick-boot snapshots.
    gpuMode: presetGpuMode || cfg.gpuMode || undefined,
    accel: cfg.accel || undefined,
    requireAccel: cfg.requireAccel !== false,
    quickBoot: cfg.quickBoot !== false,
    snapshotName: cfg.snapshotName || undefined,
    saveSnapshotAfterBoot: cfg.saveSnapshotAfterBoot !== false,
    dnsServers: Array.isArray(cfg.dnsServers) ? cfg.dnsServers.map(String) : undefined,
    networkMode: cfg.networkMode || undefined,
    tcpdumpPath: cfg.tcpdumpPath || undefined,
  });

  const instanceManager =
    cfg.multiInstance === false
      ? null
      : new InstanceManager({
          sdkRoot: vm.sdkRoot || cfg.sdkRoot || undefined,
          adbPath: vm.adbPath,
          emulatorPath: vm.emulatorPath,
          systemImage: systemImage,
          baseAvdName: cfg.avdName || 'dsh_apk',
          avdRoot: avdRoot || undefined,
          dataPartitionMb: cfg.dataPartitionMb || undefined,
          sharedUserdataBase: cfg.sharedUserdataBase === true,
          namesFile: defaultInstanceNamesPath(dataRoot),
          maxInstances: cfg.maxInstances || 3,
          // Memory guard + optional lite hardware profile (see lib/memory.js).
          vmPreset: cfg.vmPreset || 'standard',
          memoryGuard: cfg.memoryGuard !== false,
          hostReserveMb: cfg.hostReserveMb,
          estimatedVmMb: cfg.estimatedVmMb,
          memoryPressureReap: cfg.memoryPressureReap !== false,
          gpuMode: cfg.gpuMode || 'host',
          // Resident shared default VM: it is never released/deleted. After an
          // idle period it suspends into a quick-boot snapshot, later it is
          // marked stopped; any tool/panel/stream activity resumes it on demand.
          defaultVm: vm,
          sharedResident: cfg.sharedResident !== false,
          sharedSuspendAfterMs: cfg.sharedSuspendAfterMs,
          sharedStopAfterMs: cfg.sharedStopAfterMs,
          snapshotName: cfg.snapshotName || 'default_boot',
          scrcpyJarPath: SCRCPY_JAR,
          scrcpyMaxSize: cfg.scrcpyMaxSize || 960,
          scrcpyBitrate: cfg.scrcpyBitrate || 6_000_000,
          scrcpyMaxFps: cfg.scrcpyMaxFps || 60,
          idleTimeoutMs: cfg.instanceIdleMs || 15 * 60 * 1000,
          bindTtlMs: cfg.bindTtlMs || DEFAULT_BIND_TTL_MS,
          orphanTtlMs: cfg.orphanTtlMs || DEFAULT_ORPHAN_TTL_MS,
          // The legacy leases.json is migrated into bindings.json on startup.
          leasesFile: path.join(dataRoot, '.apk-vm', 'leases.json'),
          bindingsFile: path.join(dataRoot, '.apk-vm', 'bindings.json'),
          dnsServers: Array.isArray(cfg.dnsServers) ? cfg.dnsServers.map(String) : undefined,
          networkMode: cfg.networkMode || undefined,
          tcpdumpPath: cfg.tcpdumpPath || undefined,
          // Read at create() time so a media change applies to the next instance.
          mediaOptionsProvider: () => mediaLaunchOptions(mediaSettings),
          log: (line) => vm._pushLog(line),
        });

  if (avdRootWarning) vm._pushLog("[vm] " + avdRootWarning);
  let lastApk = null;
  let lastClientReport = null;
  let serverOrigin = null;
  let registerInstanceRoutes = null;
  let disposeInstanceRoutes = null;
  const flowRecorder = new FlowRecorder();
  const cdpBridges = new Map();
  // Lite mode: keep the default AVD small on memory-constrained hosts. Fire and
  // forget — a missing AVD is normal before auto-setup runs.
  void applyVmPresetToDefaultAvd();
  if (instanceManager) {
    instanceManager.onCreated = (id) => {
      registerInstanceRoutes?.(id);
    };
    // A closed conversation must not keep the default VM claimed forever.
    // TTL expiry is the fallback when the sessions service is unavailable.
    ctx.inject(['sessions'], (host) => {
      host.effect(() => {
        if (typeof host.on !== 'function') return () => {};
        const off = host.on('session/disposed', (session) => {
          const id = session && (session.id || (session.header && session.header.id));
          if (!id) return;
          const released = instanceManager.releaseBySession(id);
          if (released.length) vm._pushLog(`released VM lease(s) after session ${id}: ${released.map((entry) => entry.instanceId).join(', ')}`);
        });
        return () => {
          if (typeof off === 'function') off();
        };
      }, 'dsh-apk-vm: release VM leases when a session is disposed');
    });
  }
  let installInFlight = null;
  let startKick = null;
  let autoStartKicked = false;
  // Provisioning completion gets its own one-shot kick: a partially configured host can
  // consume utoStartKicked from an earlier (failed) manual/auto start attempt.
  let provisionAutoStarted = false;
  const frame = { buffer: null, at: 0, inFlight: null, receivedAt: [] };
  const screen = { value: null, at: 0 };
  let preferAutoStart = cfg.autoStart !== false;
  let streamFps = Number.isFinite(Number(presetFrameFps || cfg.frameFps)) ? Math.min(10, Math.max(1, Math.round(Number(presetFrameFps || cfg.frameFps)))) : 2;
  // Applies the hot subset of the settings page to the running plugin (no
  // reload, no VM restart). The route handler below calls this after persisting
  // the overlay; every other key is only persisted and applies on next reload.
  function applyPluginRuntimeSettings(patch) {
    const applied = [];
    const pendingRestart = [];
    for (const [key, value] of Object.entries(patch || {})) {
      if (key === 'lockEnforcement') {
        lockEnforcement = value === 'agents' || value === 'off' ? value : 'all';
        cfg.lockEnforcement = lockEnforcement;
        applied.push(key);
      } else if (key === 'lockControl') {
        lockControl = value === 'user' ? 'user' : 'all';
        cfg.lockControl = lockControl;
        applied.push(key);
      } else if (key === 'operatorInheritBinding') {
        operatorInheritBinding = value !== false;
        cfg.operatorInheritBinding = operatorInheritBinding;
        applied.push(key);
      } else if (key === 'operatorMaxConcurrent') {
        operatorMaxConcurrent = normalizeOperatorConcurrency(value);
        operatorSlots.setLimit(operatorMaxConcurrent);
        cfg.operatorMaxConcurrent = operatorMaxConcurrent;
        applied.push(key);
      } else if (key === 'autoStart') {
        preferAutoStart = value !== false;
        cfg.autoStart = value !== false;
        applied.push(key);
      } else if (key === 'frameFps') {
        streamFps = Math.min(10, Math.max(1, Math.round(Number(presetFrameFps || value) || 2)));
        cfg.frameFps = value;
        applied.push(key);
      } else if (key === 'quickBoot') {
        const enabled = value !== false;
        cfg.quickBoot = enabled;
        if (vm && typeof vm === 'object') {
          vm.quickBoot = enabled;
          if (enabled) vm.saveSnapshotAfterBoot = true;
        }
        applied.push(key);
      } else if (key === 'autoReinstall') {
        cfg.autoReinstall = value;
        applied.push(key);
      } else if (key === 'sharedResident' || key === 'sharedSuspendAfterMs' || key === 'sharedStopAfterMs') {
        cfg[key] = value;
        applied.push(key);
      } else if (key === 'memoryGuard' || key === 'maxInstances') {
        cfg[key] = value;
        applied.push(key);
      } else {
        cfg[key] = value;
        pendingRestart.push(key);
      }
    }
    if (instanceManager && typeof instanceManager.applySharedPolicy === 'function') {
      instanceManager.applySharedPolicy({
        sharedResident: cfg.sharedResident !== false,
        sharedSuspendAfterMs: cfg.sharedSuspendAfterMs,
        sharedStopAfterMs: cfg.sharedStopAfterMs,
      });
    }
    if (instanceManager && typeof instanceManager.applyRuntimeLimits === 'function') {
      instanceManager.applyRuntimeLimits({
        memoryGuard: cfg.memoryGuard !== false,
        maxInstances: cfg.maxInstances,
      });
    }
    return { applied, pendingRestart };
  }

  function measuredFrameFps() {
    const now = Date.now();
    const cutoff = now - 5000;
    while (frame.receivedAt.length && frame.receivedAt[0] < cutoff) frame.receivedAt.shift();
    if (frame.receivedAt.length < 2) return null;
    const span = now - frame.receivedAt[0];
    if (span <= 0) return null;
    return Math.round((frame.receivedAt.length / (span / 1000)) * 10) / 10;
  }

  /* ---- H.264 video stream (scrcpy) ---------------------------------- *
   * The PNG screencap path is capped near 1-2 fps by adb. For real frame
   * rates the plugin runs the Apache-2.0 scrcpy server (vendored jar), parses
   * its H.264 stream with lib/scrcpy.js, converts Annex-B 鈫?AVCC, and relays
   * the packets over a no-dependency WebSocket (/apk-vm/ws) to the panel,
   * which decodes them with WebCodecs VideoDecoder. Input still goes through
   * the existing /apk-vm/input routes.                                    */

  const scrcpyConfig = {
    enabled: cfg.scrcpy !== false,
    jarPath: cfg.scrcpyJarPath ? String(cfg.scrcpyJarPath) : SCRCPY_JAR,
    maxSize: Math.min(4096, Math.max(240, Number(cfg.scrcpyMaxSize) || 960)),
    bitrate: Math.max(500_000, Number(cfg.scrcpyBitrate) || 6_000_000),
    maxFps: Math.min(60, Math.max(1, Number(cfg.scrcpyMaxFps) || 60)),
    port: Number(cfg.scrcpyPort) || 27183,
  };
  const STREAM_PRESETS = Object.freeze({
    low: { maxSize: 540, bitrate: 2_500_000, maxFps: 30 },
    balanced: { maxSize: 720, bitrate: 4_000_000, maxFps: 60 },
    high: { maxSize: 960, bitrate: 6_000_000, maxFps: 60 },
  });
  let streamPreset = 'custom';
  for (const [name, preset] of Object.entries(STREAM_PRESETS)) {
    if (
      preset.maxSize === scrcpyConfig.maxSize &&
      preset.bitrate === scrcpyConfig.bitrate &&
      preset.maxFps === scrcpyConfig.maxFps
    ) {
      streamPreset = name;
      break;
    }
  }

  async function setStreamQuality(preset) {
    const name = String(preset || '').toLowerCase();
    const config = STREAM_PRESETS[name];
    if (!config) throw new Error(`unknown stream preset: ${preset || '(missing)'}`);
    scrcpyConfig.maxSize = config.maxSize;
    scrcpyConfig.bitrate = config.bitrate;
    scrcpyConfig.maxFps = config.maxFps;
    streamPreset = name;
    const wasActive = Boolean(scrcpyState && scrcpyState.session && scrcpyState.session.state === 'running');
    if (wasActive) await stopScrcpy();
    return {
      ok: true,
      preset: name,
      maxSize: config.maxSize,
      bitrate: config.bitrate,
      maxFps: config.maxFps,
      restarted: wasActive,
    };
  }
  let scrcpyState = null;
  let scrcpyIdleTimer = null;
  let scrcpyInitClients = null; // WeakSet of clients that already got the init JSON

  let setupCache = null;
  let setupCacheAt = 0;
  // The managed JDK directory lib/jdk.js downloads into. Passing it explicitly
  // keeps detection/installs consistent when cfg.jdkRoot overrides the default.
  const configuredJdkRoot = cfg.jdkRoot ? String(cfg.jdkRoot) : defaultJdkRoot({ platform: process.platform });
  async function loadSetup(force = false) {
    const now = Date.now();
    if (!force && setupCache && now - setupCacheAt < 15000) return setupCache;
    setupCache = await detectEnvironment({
      sdkRoot: cfg.sdkRoot || undefined,
      adbPath: cfg.adbPath || undefined,
      emulatorPath: cfg.emulatorPath || undefined,
      avdName: cfg.avdName || undefined,
      avdHome: avdRoot || undefined,
      systemImage: systemImage,
      jdkRoot: configuredJdkRoot,
    });
    setupCacheAt = now;
    return setupCache;
  }

  /* ---- "即装即用" auto-provisioning ---------------------------------- *
   * On FIRST USE (GET /apk-vm/state or GET /apk-vm/setup) an incomplete
   * environment is provisioned in the background: managed JDK -> command-line
   * tools -> SDK packages -> system image -> AVD. The chain reports progress on
   * the HTTP status payloads, can be cancelled between steps and retried
   * explicitly. Multiple triggers share one run (single-flight inside
   * lib/autosetup.js); a failed/cancelled run is not retried by polling.     */
  const autoSetupEnabled = cfg.autoSetup !== false;
  let lastAutoSetupState = null;

  function autoSetupLog(line) {
    try {
      vm._pushLog(String(line));
    } catch {
      /* logging must never break provisioning */
    }
  }

  let autoSetupReadyHandled = false; // provisioning adoption / auto-start fire once

  /**
   * After auto-provisioning completes, let the already-constructed VM and the
   * multi-instance manager see the freshly installed SDK, emulator and AVD, and
   * boot the VM once. On a fresh install none of that existed when apply() ran,
   * so the normal auto-start guard (vm fields) could not fire on its own.
   */
  async function adoptProvisionedEnvironment() {
    try {
      const report = await loadSetup(true); // force a fresh detection after provisioning
      try {
        vm.applyEnvironment({
          sdkRoot: report && report.sdkRoot,
          adbPath: report && report.adbPath,
          emulatorPath: report && report.emulatorPath,
          avdName: report && report.avdName,
        });
      } catch (error) {
        autoSetupLog(`[auto-setup] VM environment adoption failed: ${error && error.message ? error.message : error}`);
      }
      if (instanceManager && report) {
        try {
          if (!instanceManager.sdkRoot && report.sdkRoot) instanceManager.sdkRoot = String(report.sdkRoot);
          if (!instanceManager.adbPath && report.adbPath) instanceManager.adbPath = String(report.adbPath);
          if (!instanceManager.emulatorPath && report.emulatorPath) {
            instanceManager.emulatorPath = String(report.emulatorPath);
          }
        } catch (error) {
          autoSetupLog(
            `[auto-setup] instance manager environment adoption failed: ${error && error.message ? error.message : error}`,
          );
        }
      }
      // Boot once: the VM only becomes startable now that it knows its paths. Use a dedicated
      // one-shot flag (not autoStartKicked) so a partially configured host that already tried to
      // start before provisioning finished still boots after the environment becomes ready.
      if (preferAutoStart && !provisionAutoStarted && report && report.ok && vm.emulatorPath) {
        provisionAutoStarted = true;
        autoStartKicked = true;
        void ensureStarted();
      }
    } catch (error) {
      autoSetupLog(`[auto-setup] post-provisioning setup failed: ${error && error.message ? error.message : error}`);
    }
  }

  /**
   * SDK download/install knobs shared by auto-setup and the manual panel steps.
   * These map straight onto lib/setup.js options; unknown/empty values are left
   * untouched so the defaults keep working.
   */
  function provisionNetworkOptions() {
    const options = {};
    if (Array.isArray(cfg.sdkManagerArgs) && cfg.sdkManagerArgs.length) options.sdkManagerArgs = cfg.sdkManagerArgs.map(String);
    if (cfg.sdkManagerEnv && typeof cfg.sdkManagerEnv === 'object' && !Array.isArray(cfg.sdkManagerEnv)) options.sdkManagerEnv = cfg.sdkManagerEnv;
    if (cfg.networkProxy && typeof cfg.networkProxy === 'object' && !Array.isArray(cfg.networkProxy)) options.networkProxy = cfg.networkProxy;
    if (typeof cfg.commandLineToolsUrl === 'string' && cfg.commandLineToolsUrl) options.commandLineToolsUrl = cfg.commandLineToolsUrl;
    if (typeof cfg.commandLineToolsSha256 === 'string' && cfg.commandLineToolsSha256) options.commandLineToolsSha256 = cfg.commandLineToolsSha256;
    return options;
  }

  /**
   * Lite mode patches the default AVD too (extra instances get the profile from
   * InstanceManager). config.ini is plain text and is read at the next boot, so
   * this is best-effort: a missing AVD just means setup has not created it yet.
   */
  async function applyVmPresetToDefaultAvd() {
    try {
      if (!vmPreset) return;
      const ramSizeMb = Number(vmPreset.ramSizeMb);
      const cores = Number(vmPreset.cores);
      if (!Number.isFinite(ramSizeMb) && !Number.isFinite(cores)) return;
      const avdHome = avdRoot || process.env.ANDROID_AVD_HOME || path.join(os.homedir(), '.android', 'avd');
      const avd = String(cfg.avdName || 'dsh_apk');
      const configPath = path.join(avdHome, `${avd}.avd`, 'config.ini');
      if (!existsSync(configPath)) return;
      let text = readFileSync(configPath, 'utf8');
      if (!text.endsWith('\n')) text += '\n';
      const setKey = (key, value) => {
        const line = `${key}=${value}`;
        const pattern = new RegExp(`^${key}=.*$`, 'm');
        text = pattern.test(text) ? text.replace(pattern, line) : `${text}${line}\n`;
      };
      if (Number.isFinite(ramSizeMb) && ramSizeMb > 0) setKey('hw.ramSize', String(Math.round(ramSizeMb)));
      if (Number.isFinite(cores) && cores > 0) setKey('hw.cpu.ncore', String(Math.round(cores)));
      await fsp.writeFile(configPath, text, 'utf8');
      vm._pushLog(`applied the ${vmPreset.name || 'custom'} VM preset to the default AVD ${avd}`);
    } catch (error) {
      vm._pushLog(`applying the VM preset to the default AVD failed: ${error && error.message ? error.message : error}`);
    }
  }

  function buildAutoSetup(enabled) {
    return createAutoSetup({
      enabled,
      sdkRoot: cfg.sdkRoot || undefined,
      adbPath: cfg.adbPath || undefined,
      emulatorPath: cfg.emulatorPath || undefined,
      avdName: cfg.avdName || 'dsh_apk',
      avdHome: avdRoot || undefined,
      systemImage: systemImage,
      platform: process.platform,
      jdkRoot: configuredJdkRoot,
      jdkMirror: cfg.jdkMirror,
      jdkVersion: cfg.jdkVersion,
      // Download reliability knobs (lib/autosetup.js): retries with backoff,
      // cumulative disk budget, and SDK-manager/network overrides.
      stepRetries: cfg.setupRetries,
      retryDelayMs: cfg.retryDelayMs,
      minFreeDiskBytes: cfg.minFreeDiskBytes,
      ...provisionNetworkOptions(),
      log: autoSetupLog,
      onUpdate: (snapshot) => {
        if (snapshot.state === lastAutoSetupState) return;
        lastAutoSetupState = snapshot.state;
        if (snapshot.state === 'ready') {
          setupCache = null; // next GET re-detects
          if (!autoSetupReadyHandled) {
            autoSetupReadyHandled = true;
            void adoptProvisionedEnvironment();
          }
        }
        autoSetupLog(`[auto-setup] ${snapshot.state}: ${snapshot.message}`);
        if (snapshot.state === 'failed' && snapshot.error) autoSetupLog(`[auto-setup] ${snapshot.error}`);
      },
      deps: {
        detectEnvironment,
        ensureJdk,
        bootstrapSdk,
        installSdkPackages,
        installSystemImage,
        createAvd,
      },
    });
  }

  const autoSetup = buildAutoSetup(autoSetupEnabled);
  // cfg.autoSetup === false means "do not provision automatically"; an explicit
  // POST /apk-vm/setup { action:'auto-setup', confirmDownload:true } may still
  // start one run (in that case an enabled second instance is built lazily).
  let autoSetupOverride = null;
  function activeAutoSetup() {
    return autoSetupOverride || autoSetup;
  }

  /**
   * Kick provisioning on first use. Deliberately not repeated on every poll:
   * failed/cancelled runs require an explicit retry via POST /apk-vm/setup so
   * the panel's state polling cannot hammer a failing download in a loop.
   */
  function maybeAutoSetup(reason) {
    if (!autoSetupEnabled) return;
    const current = activeAutoSetup().status();
    if (current.state === 'failed' || current.state === 'cancelled') return;
    void activeAutoSetup().start(reason).catch(() => {});
  }

  function getScrcpyState() {
    if (scrcpyState) return scrcpyState;
    scrcpyInitClients = new WeakSet();
    scrcpyState = {
      session: null,
      startPromise: null,
      clients: new Set(),
      init: null,
      initSent: false,
      initSignature: null,
      dims: null,
      videoConfig: null,
      pending: [],
      lastError: null,
      fps: 0,
      frames: 0,
      fpsAt: 0,
    };
    return scrcpyState;
  }

  function scrcpyBroadcastText(payload) {
    const st = getScrcpyState();
    const text = JSON.stringify(payload);
    for (const client of st.clients) client.sendText(text);
  }

  function scrcpyBroadcastBinary(payload) {
    const st = getScrcpyState();
    for (const client of st.clients) client.sendBinary(payload);
  }

  function sendScrcpyInit(st) {
    if (!st.dims || !st.videoConfig) return;
    const signature = `${st.dims.width}x${st.dims.height}:${st.videoConfig.codecString}:${Buffer.from(st.videoConfig.avcC).toString('base64')}`;
    const changed = Boolean(st.initSignature && st.initSignature !== signature);
    if (changed) {
      // Rotation / encoder reset: every client must reconfigure its decoder.
      st.init = null;
      st.initSent = false;
      st.initSignature = null;
      st.pending = [];
      scrcpyInitClients = new WeakSet();
    }
    if (!st.init) {
      st.init = {
        type: 'init',
        codec: 'h264',
        codecString: st.videoConfig.codecString,
        description: Buffer.from(st.videoConfig.avcC).toString('base64'),
        width: st.dims.width,
        height: st.dims.height,
        maxFps: scrcpyConfig.maxFps,
        bitrate: scrcpyConfig.bitrate,
      };
    }
    if (scrcpyInitClients) {
      for (const client of st.clients) {
        if (scrcpyInitClients.has(client)) continue;
        scrcpyInitClients.add(client);
        client.sendText(JSON.stringify(st.init));
      }
    }
    st.initSignature = signature;
    if (st.initSent) return;
    st.initSent = true;
    const pending = st.pending.splice(0);
    for (const packet of pending) scrcpyBroadcastBinary(packet);
  }

  function scrcpyRecordFrame(st) {
    const now = Date.now();
    st.frames += 1;
    if (!st.fpsAt) st.fpsAt = now;
    if (now - st.fpsAt >= 1000) {
      st.fps = Math.round((st.frames / (now - st.fpsAt)) * 1000 * 10) / 10;
      st.frames = 0;
      st.fpsAt = now;
    }
  }

  function scrcpyStatus() {
    const st = scrcpyState;
    return {
      enabled: scrcpyConfig.enabled,
      active: Boolean(st && st.session && st.session.state === 'running'),
      clients: st ? st.clients.size : 0,
      fps: st ? st.fps : 0,
      maxFps: scrcpyConfig.maxFps,
      maxSize: scrcpyConfig.maxSize,
      bitrate: scrcpyConfig.bitrate,
      preset: streamPreset,
      width: st && st.dims ? st.dims.width : null,
      height: st && st.dims ? st.dims.height : null,
      error: st && st.lastError ? String(st.lastError.message || st.lastError) : null,
    };
  }

  async function stopScrcpy() {
    if (scrcpyIdleTimer) {
      clearTimeout(scrcpyIdleTimer);
      scrcpyIdleTimer = null;
    }
    const st = scrcpyState;
    if (!st) return;
    const session = st.session;
    st.session = null;
    st.startPromise = null;
    st.init = null;
    st.initSent = false;
    st.initSignature = null;
    st.dims = null;
    st.videoConfig = null;
    st.pending = [];
    st.frames = 0;
    st.fps = 0;
    st.fpsAt = 0;
    for (const client of st.clients) {
      try {
        client.close(1001, 'video stream stopped');
      } catch {
        /* ignore */
      }
    }
    st.clients.clear();
    if (session) {
      try {
        await session.stop();
      } catch {
        /* ignore */
      }
    }
  }

  function scheduleScrcpyIdleStop() {
    if (scrcpyIdleTimer) clearTimeout(scrcpyIdleTimer);
    scrcpyIdleTimer = setTimeout(() => {
      scrcpyIdleTimer = null;
      const st = scrcpyState;
      if (st && st.clients.size === 0) void stopScrcpy();
    }, 15000);
    if (typeof scrcpyIdleTimer.unref === 'function') scrcpyIdleTimer.unref();
  }

  function ensureScrcpy() {
    const st = getScrcpyState();
    if (!scrcpyConfig.enabled) return Promise.reject(new Error('H.264 video stream is disabled'));
    if (st.session && st.session.state === 'running') return Promise.resolve(st);
    if (st.startPromise) return st.startPromise;
    st.startPromise = (async () => {
      try {
        if (!existsSync(scrcpyConfig.jarPath)) {
          throw new Error(`scrcpy server jar not found: ${scrcpyConfig.jarPath}`);
        }
        const status = await vm.status();
        if (!isReady(status)) throw new Error(`VM is not ready (state: ${status.state})`);
        try {
          await vm.ensureRoot();
        } catch {
          /* scrcpy server works as shell too */
        }
        const session = new ScrcpySession({
          adbPath: vm.adbPath,
          serial: status.serial,
          serverJarPath: scrcpyConfig.jarPath,
          port: await pickScrcpyPort(scrcpyConfig.port),
          maxSize: scrcpyConfig.maxSize,
          videoBitRate: scrcpyConfig.bitrate,
          maxFps: scrcpyConfig.maxFps,
          logLevel: 'warn',
        });
        st.session = session;
        st.init = null;
        st.initSent = false;
        st.initSignature = null;
        st.dims = null;
        st.videoConfig = null;
        st.pending = [];
        st.lastError = null;
        st.fps = 0;
        st.frames = 0;
        st.fpsAt = 0;
        session.onInit((payload) => {
          if (!payload || !payload.width || !payload.height) return;
          st.dims = { width: payload.width, height: payload.height };
          sendScrcpyInit(st);
        });
        session.onConfig((config) => {
          if (!config || !config.avcC) return;
          st.videoConfig = {
            avcC: Buffer.isBuffer(config.avcC) ? config.avcC : Buffer.from(config.avcC),
            codecString: config.codecString,
          };
          sendScrcpyInit(st);
        });
        session.onSession((payload) => {
          if (!payload || !payload.width || !payload.height) return;
          if (st.dims && st.dims.width === payload.width && st.dims.height === payload.height) return;
          st.dims = { width: payload.width, height: payload.height };
          sendScrcpyInit(st);
        });
        session.onVideo((packet) => {
          if (!packet || !packet.data || packet.isConfig) return;
          let avcc;
          try {
            avcc = annexbToAvcc(packet.data);
          } catch {
            return;
          }
          const pts = Math.max(0, Number(packet.pts) || 0);
          const buffer = Buffer.allocUnsafe(10 + avcc.length);
          buffer[0] = 1; // video packet
          buffer[1] = packet.isKeyFrame ? 1 : 0;
          buffer.writeBigInt64LE(BigInt(Math.round(pts)), 2);
          avcc.copy(buffer, 10);
          scrcpyRecordFrame(st);
          if (st.initSent) scrcpyBroadcastBinary(buffer);
          else if (st.pending.length < 240) st.pending.push(buffer);
        });
        session.onError((error) => {
          st.lastError = error instanceof Error ? error : new Error(String(error));
          scrcpyBroadcastText({ type: 'error', error: String(st.lastError.message || st.lastError) });
        });
        await session.start();
        return st;
      } catch (error) {
        const failure = error instanceof Error ? error : new Error(String(error));
        st.lastError = failure;
        const failed = st.session;
        st.session = null;
        if (failed) {
          try {
            await failed.stop();
          } catch {
            /* ignore */
          }
        }
        scrcpyBroadcastText({ type: 'error', error: String(failure.message || failure) });
        throw failure;
      } finally {
        st.startPromise = null;
      }
    })();
    return st.startPromise;
  }

  // Clipboard/text tools must work even when no panel client is connected.
  // Start the scrcpy control stream lazily, then let the normal idle timer stop it.
  async function ensureControlSession() {
    const st = await ensureScrcpy();
    const session = st && st.session;
    if (!session || session.state !== 'running') {
      throw new Error('H.264 control stream is not running');
    }
    return session;
  }

  function handleScrcpyClient(client) {
    const st = getScrcpyState();
    st.clients.add(client);
    if (instanceManager) instanceManager.noteSharedActivity();
    sendScrcpyInit(st);
    if (st.initSent && st.session && st.session.state === 'running') {
      // A late client only has delta frames; ask the encoder for a fresh keyframe.
      void Promise.resolve(st.session.sendEmptyMessage(CONTROL_MESSAGE_TYPE.RESET_VIDEO)).catch(() => {});
    }
    client.onClose(() => {
      st.clients.delete(client);
      if (st.clients.size === 0) scheduleScrcpyIdleStop();
    });
    client.onError(() => {
      st.clients.delete(client);
      if (st.clients.size === 0) scheduleScrcpyIdleStop();
    });
    ensureScrcpy().catch((error) => {
      const message = String((error && error.message) || error);
      client.sendText(JSON.stringify({ type: 'error', error: message }));
      client.close(1011, 'stream unavailable');
    });
  }

  const rootsFor = () => resolveRoots(ctx, cfg.roots);
  // Semantic App Skills live in the workspace (not the OS temp dir), so a
  // recorded "go to checkout" recipe survives VM restarts and can be reviewed.
  const skillStore = new SkillStore({
    dir: cfg.skillsDir
      ? path.resolve(String(cfg.skillsDir))
      : path.join(rootsFor()[0] || process.cwd(), '.apk-vm', 'skills'),
  });
  const skillRecorder = new SkillRecorder({ store: skillStore });
  // Graphical agent activity timeline ("what did the Agent do in the VM?"):
  // every apk_vm tool call is appended to a small JSONL ring, optionally with
  // a screenshot for mutating actions, and the panel renders it as a timeline.
  const activityLog = new ActivityLog(
    cfg.activityDir
      ? { rootDir: path.resolve(String(cfg.activityDir)) }
      : { dataDir: rootsFor()[0] || process.cwd() },
  );
  // APKs installed through the plugin are remembered locally so a reset VM can
  // get them back automatically (see reinstallRememberedApps below).
  const appRegistry = new InstalledAppRegistry({
    file: defaultInstalledAppsPath(rootsFor()[0] || process.cwd()),
  });
  // Saved remote VM hosts (SSH profiles) + live remote sessions. The session
  // manager owns tunnel/instance lifecycle and registers remote instances into
  // the same instance list as local extras (see lib/remote-instance.js).
  const remoteProfileBook = new RemoteProfileBook({
    file: defaultRemoteProfilesPath(dataRoot),
  });
  const remoteManager = new RemoteSessionManager({
    dataDir: dataRoot,
    profiles: remoteProfileBook,
    instances: instanceManager,
    sdkRoot: vm.sdkRoot,
    adbPath: vm.adbPath,
    scrcpyJarPath: SCRCPY_JAR,
    scrcpyMaxSize: cfg.scrcpyMaxSize || 960,
    scrcpyBitrate: cfg.scrcpyBitrate || 6000000,
    scrcpyMaxFps: cfg.scrcpyMaxFps || 60,
    maxSessions: cfg.remoteMaxSessions || 4,
    log: (line) => vm._pushLog(line),
  });
  // Sessions that received a file-loop virtual microphone; disconnect stops it.
  const remoteMicSessions = new Set();

  // One-time onboarding: the first apk_vm call in each conversation returns the
  // playbook instead of touching a device. Persisted next to the other runtime
  // state so a host restart does not re-teach the same conversation, but capped
  // and pruned so the file cannot grow without bound.
  const GUIDE_SEEN_VERSION = 1;
  const GUIDE_SEEN_MAX_SESSIONS = 200;
  const GUIDE_SEEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const guideSeenFile = path.join(dataRoot, '.apk-vm', 'guide-seen.json');
  const guideSeenSessions = new Map();
  let guideSeenLoaded = false;
  function loadGuideSeenSessions() {
    if (guideSeenLoaded) return;
    guideSeenLoaded = true;
    try {
      const parsed = JSON.parse(readFileSync(guideSeenFile, 'utf8'));
      const sessions = parsed && typeof parsed.sessions === 'object' && parsed.sessions ? parsed.sessions : {};
      const cutoff = Date.now() - GUIDE_SEEN_TTL_MS;
      for (const [id, at] of Object.entries(sessions)) {
        if (typeof at === 'number' && at >= cutoff) guideSeenSessions.set(String(id), at);
      }
    } catch {
      /* missing/invalid file: every conversation starts un-onboarded */
    }
  }
  function persistGuideSeenSessions() {
    loadGuideSeenSessions();
    const sessions = {};
    for (const [id, at] of guideSeenSessions) sessions[id] = at;
    const payload = { version: GUIDE_SEEN_VERSION, updatedAt: new Date().toISOString(), sessions };
    void (async () => {
      try {
        await fsp.mkdir(path.dirname(guideSeenFile), { recursive: true });
        const tmp = `${guideSeenFile}.${process.pid}.${Date.now()}.tmp`;
        await fsp.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
        await fsp.rename(tmp, guideSeenFile);
      } catch {
        /* best effort: onboarding must never fail a tool call */
      }
    })();
  }
  function guideSessionSeen(sessionId) {
    loadGuideSeenSessions();
    const at = guideSeenSessions.get(String(sessionId));
    if (at === undefined) return false;
    if (Date.now() - at > GUIDE_SEEN_TTL_MS) {
      guideSeenSessions.delete(String(sessionId));
      return false;
    }
    return true;
  }
  function markGuideSessionSeen(sessionId) {
    loadGuideSeenSessions();
    const id = String(sessionId);
    guideSeenSessions.delete(id);
    guideSeenSessions.set(id, Date.now());
    while (guideSeenSessions.size > GUIDE_SEEN_MAX_SESSIONS) {
      const oldest = guideSeenSessions.keys().next();
      if (oldest.done) break;
      guideSeenSessions.delete(oldest.value);
    }
    persistGuideSeenSessions();
  }

  // A shared VM is a common device: when a different conversation starts using
  // the default instance again, reset the guest to its launcher so a new Agent
  // never inherits someone else's foreground app. Readiness is awaited in the
  // background so the tool response stays fast.
  async function waitForReadyApi(api, timeoutMs = 120000) {
    const deadline = Date.now() + Math.max(5000, Number(timeoutMs) || 0);
    let last = null;
    while (Date.now() < deadline) {
      try {
        last = await api.status();
      } catch {
        last = null;
      }
      if (last && last.state === 'ready' && last.serial) return last;
      if (last && last.state === 'error' && last.error) return last;
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 1000);
        if (timer && typeof timer.unref === 'function') timer.unref();
      });
    }
    return last;
  }

  async function restoreSharedDesktop(api, owner, previousOwner) {
    try {
      if (!owner || owner.scope !== 'shared' || !owner.sessionId) return;
      if (previousOwner && previousOwner.sessionId === owner.sessionId) return;
      const status = await waitForReadyApi(api, 120000);
      if (!status || status.state !== 'ready' || !status.serial) return;
      await api.adb(['-s', status.serial, 'shell', 'input', 'keyevent', 'KEYCODE_HOME'], {
        timeoutMs: 15000,
        maxBytes: 16 * 1024,
      });
      await api.adb(['-s', status.serial, 'shell', 'wm', 'dismiss-keyguard'], {
        timeoutMs: 15000,
        maxBytes: 16 * 1024,
      }).catch(() => {});
      if (typeof vm._pushLog === 'function') {
        vm._pushLog(`[shared] restored the home screen for ${owner.label || owner.sessionId}`);
      }
    } catch {
      /* best effort: never block or fail the tool call */
    }
  }

  async function remoteState() {
    const [state, listed] = await Promise.all([
      remoteManager.remoteState(),
      vm.listDevices().catch(() => ({ ok: false, devices: [] })),
    ]);
    const sessions = Array.isArray(state.sessions) ? state.sessions : [];
    const profiles = Array.isArray(state.profiles) ? state.profiles : [];
    return {
      ...state,
      ok: true,
      counts: state.counts || {
        sessions: sessions.length,
        connected: sessions.filter((item) => item.state === 'connected').length,
      },
      // Legacy single-session aliases kept for older panel builds.
      tunnel: sessions.length && sessions[0].tunnel ? sessions[0].tunnel : null,
      launch: sessions.length ? sessions[0] : null,
      profile: profiles[0] || null,
      profileError: state.profilesError || null,
      vm: await vm.status(),
      devices: Array.isArray(listed.devices) ? listed.devices : [],
    };
  }

  // Persisted virtual camera / microphone settings for the local default VM.
  async function persistMediaSettings() {
    try {
      const target = mediaSettingsPath(dataRoot);
      await fsp.mkdir(path.dirname(target), { recursive: true });
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
      const payload = {
        version: MEDIA_SETTINGS_VERSION,
        updatedAt: new Date().toISOString(),
        camera: mediaSettings.camera,
        mic: mediaSettings.mic,
      };
      await fsp.writeFile(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
      await fsp.rename(tmp, target);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error && error.message ? error.message : String(error) };
    }
  }

  function mediaStateBody() {
    return {
      ok: true,
      version: MEDIA_SETTINGS_VERSION,
      camera: mediaSettings.camera,
      mic: mediaSettings.mic,
      launch: mediaLaunchOptions(mediaSettings),
      settingsPath: mediaSettingsPath(dataRoot),
      capabilities: { camera: cameraCapabilities(), mic: micCapabilities() },
    };
  }

  // Arm the current settings on every VM; a restart is what makes emulator
  // launch flags (camera/mic) take effect, and the panel decides when to do it.
  function applyMediaSettingsToDefaultVm() {
    const media = mediaLaunchOptions(mediaSettings);
    try {
      vm.extraEmulatorArgs = media.extraEmulatorArgs;
      vm.enableAudio = media.enableAudio === true;
    } catch {
      /* best effort */
    }
    let applied = 0;
    try {
      applied = instanceManager.applyMediaOptions(media).applied;
    } catch {
      /* best effort */
    }
    return { ok: true, applied, media: { extraEmulatorArgs: media.extraEmulatorArgs, enableAudio: media.enableAudio } };
  }

  async function restartDefaultVmForMedia() {
    try {
      await vm.stop();
    } catch {
      /* already stopped */
    }
    await vm.start();
    return { ok: true, vm: await vm.status() };
  }

  // Media args for a remote headless launch (camera posters are rewritten to
  // remote paths before they are passed to the emulator command).
  function remoteLaunchMedia(config) {
    const source = config || mediaSettings;
    const launch = mediaLaunchOptions(source);
    const warnings = [];
    if (source.mic && source.mic.mode === 'file' && process.platform === 'win32') {
      warnings.push('file-loop microphone input needs a PulseAudio host; use host mode on Windows');
    }
    return { extraEmulatorArgs: launch.extraEmulatorArgs, enableAudio: launch.enableAudio, warnings };
  }

  // Stream a local file to the remote host through the session's SSH profile.
  async function uploadToRemote(profile, localPath, remotePath) {
    const args = buildSshCommandArgs(profile, `mkdir -p ${quoteRemoteArg(path.posix.dirname(remotePath))} && cat > ${quoteRemoteArg(remotePath)}`);
    const data = await fsp.readFile(localPath);
    await new Promise((resolve, reject) => {
      const child = spawn('ssh', args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
      let stderr = '';
      child.stderr.on('data', (chunk) => {
        stderr = `${stderr}${chunk.toString('utf8')}`.slice(-8192);
      });
      child.on('error', reject);
      child.on('close', (code) => {
        if (code === 0) resolve();
        else reject(new Error((stderr.trim() || `ssh exited with code ${code}`).slice(0, 400)));
      });
      child.stdin.on('error', () => {});
      child.stdin.end(data);
    });
  }

  function remoteMicEnv() {
    const media = remoteMediaPaths(dataRoot);
    const source = micSourceName(dataRoot);
    return { media, sourceName: source, sinkName: `${source}_sink`, rate: 48000, channels: 1 };
  }

  // PulseAudio virtual microphone without sudo: loop the audio file into a
  // null-sink and remap its monitor to a real source (module-pipe-source is not
  // available on the reference remote host).
  function buildRemoteMicStartCommand(audioPath) {
    const env = remoteMicEnv();
    const q = (value) => quoteRemoteArg(value);
    const sourceArg = q(`source_name=${env.sourceName}`);
    const sinkArg = q(`sink_name=${env.sinkName}`);
    return [
      'set -u',
      `mkdir -p -- ${q(env.media.dir)} ${q(env.media.audioDir)}`,
      `if [ -f ${q(env.media.pidFile)} ]; then kill "$(cat ${q(env.media.pidFile)})" 2>/dev/null || true; rm -f ${q(env.media.pidFile)}; fi`,
      `_idx=$(pactl list short modules 2>/dev/null | grep -F ${sourceArg} | cut -f1 | head -n 1); [ -n "$_idx" ] && pactl unload-module "$_idx" >/dev/null 2>&1 || true`,
      `_sink=$(pactl list short modules 2>/dev/null | grep -F ${sinkArg} | cut -f1 | head -n 1); [ -n "$_sink" ] && pactl unload-module "$_sink" >/dev/null 2>&1 || true`,
      `pactl load-module module-null-sink ${sinkArg} rate=${env.rate} channels=${env.channels} >/dev/null 2>&1 || exit 1`,
      `pactl load-module module-remap-source master=${q(env.sinkName + '.monitor')} ${sourceArg} channels=${env.channels} >/dev/null 2>&1 || exit 1`,
      `ffmpeg -nostdin -hide_banner -loglevel error -re -stream_loop -1 -i ${q(audioPath)} -f s16le -ar ${env.rate} -ac ${env.channels} - 2> ${q(env.media.logFile)} | pacat --playback --raw --format=s16le --rate=${env.rate} --channels=${env.channels} --device=${q(env.sinkName)} >/dev/null 2>&1 &`,
      `echo $! > ${q(env.media.pidFile)}`,
      'sleep 1',
      `pactl set-default-source ${sourceArg} >/dev/null 2>&1 || true`,
      `pactl list short sources 2>/dev/null | cut -f2 | grep -Fx ${q(env.sourceName)} || exit 1`,
    ].join('\n');
  }

  function buildRemoteMicStopCommand() {
    const env = remoteMicEnv();
    const q = (value) => quoteRemoteArg(value);
    const sourceArg = q(`source_name=${env.sourceName}`);
    const sinkArg = q(`sink_name=${env.sinkName}`);
    return [
      'set -u',
      `if [ -f ${q(env.media.pidFile)} ]; then kill "$(cat ${q(env.media.pidFile)})" 2>/dev/null || true; sleep 1; kill -9 "$(cat ${q(env.media.pidFile)})" 2>/dev/null || true; rm -f ${q(env.media.pidFile)}; fi`,
      `_idx=$(pactl list short modules 2>/dev/null | grep -F ${sourceArg} | cut -f1 | head -n 1); [ -n "$_idx" ] && pactl unload-module "$_idx" >/dev/null 2>&1 || true`,
      `_sink=$(pactl list short modules 2>/dev/null | grep -F ${sinkArg} | cut -f1 | head -n 1); [ -n "$_sink" ] && pactl unload-module "$_sink" >/dev/null 2>&1 || true`,
      'pactl set-default-source auto_null.monitor >/dev/null 2>&1 || true',
    ].join('\n');
  }

  const snapshotApk = () => (lastApk ? { ...lastApk } : null);

  function rememberInstalledApp(apkPath, meta, instanceId = 'default') {
    if (!apkPath) return;
    void appRegistry
      .record({
        apkPath,
        packageName: (meta && meta.packageName) || null,
        label: (meta && meta.label) || path.basename(apkPath),
        launchActivity: (meta && meta.launchActivity) || null,
        instanceId,
      })
      .catch(() => {});
  }

  let reinstallKick = null;
  let reinstallOnReadyKicked = false;

  /**
   * Reinstall remembered APKs whose package is missing on the ready VM. Runs
   * once per plugin start when an already-running VM is observed, and after
   * every background start. Writes one `source: system` activity entry when it
   * actually reinstall anything (or fails).
   */
  async function reinstallRememberedApps(reason) {
    if (cfg.autoReinstall === false) return { skipped: 'disabled' };
    if (reinstallKick) return reinstallKick;
    reinstallKick = (async () => {
      try {
        const status = await vm.status();
        if (!isReady(status)) return { skipped: 'not-ready' };
        const result = await reinstallMissingApps({
          registry: appRegistry,
          listPackages: () => vm.listPackages({ thirdPartyOnly: false }),
          installApk: (apkPath) => vm.installApk(apkPath),
        });
        if (result.reinstalled.length || result.failed.length) {
          void activityLog.record({
            action: 'reinstall',
            source: 'system',
            tool: 'apk-vm',
            summary: summarizeReinstallResult(result),
            ok: result.ok && result.failed.length === 0,
            error: result.failed.length
              ? result.failed.map((item) => item.error).filter(Boolean).join('; ').slice(0, 800)
              : result.error || null,
            durationMs: null,
          });
          if (typeof console !== 'undefined' && typeof console.log === 'function') {
            console.log(`[apk-vm] auto-reinstall (${reason}): ${summarizeReinstallResult(result)}`);
          }
        }
        return result;
      } catch (error) {
        if (typeof console !== 'undefined' && typeof console.log === 'function') {
          console.log(`[apk-vm] auto-reinstall (${reason}) failed: ${error && error.message ? error.message : error}`);
        }
        return { ok: false, error: String((error && error.message) || error) };
      } finally {
        reinstallKick = null;
      }
    })();
    return reinstallKick;
  }

  function maybeReinstallOnReady(status) {
    if (reinstallOnReadyKicked) return;
    if (!status || status.state !== 'ready') return;
    reinstallOnReadyKicked = true;
    void reinstallRememberedApps('ready');
  }

  /** Resolve, install and launch one APK; shared by the HTTP route, upload and Agent tool. */
  async function installApkFromPath(candidate, options = {}) {
    let apkPath;
    if (options.trustedPath === true) {
      apkPath = path.resolve(String(candidate || ''));
      if (!/\.(?:apk|apks|xapk|aab)$/i.test(apkPath) || !existsSync(apkPath)) {
        throw new Error(`uploaded APK/bundle is missing or invalid: ${apkPath}`);
      }
    } else {
      apkPath = resolveApkPath(candidate, rootsFor());
    }
    if (/\.aab$/i.test(apkPath)) {
      const built = await buildApksFromAab({
        aabPath: apkPath,
        outDir: path.join(os.tmpdir(), 'dsh-apk-vm-aab'),
        mode: 'universal',
        bundletoolPath: options.bundletoolPath,
        javaPath: options.javaPath,
      });
      if (!built.ok) throw new Error(built.error || 'AAB conversion failed; install bundletool and retry');
      apkPath = built.apksPath;
    }
    const status = await vm.status();
    if (!isReady(status)) throw new Error(`VM is not ready (state: ${status.state}); start it first`);
    let meta;
    try {
      meta = await vm.installApk(apkPath);
    } catch (error) {
      const message = String((error && error.message) || error);
      if (/INSTALL_FAILED_NO_MATCHING_ABIS/i.test(message)) {
        throw new Error(
          `${message} — the APK ships native libraries for an ABI this VM does not support. ` +
            'Enable ARM translation (armTranslation: true) in <profile>/cordis.patch.yml: it selects ' +
            'the Google APIs image, which carries libndk_translation.so and the arm64-v8a ABI. ' +
            'Then restart the VM and install again.',
        );
      }
      throw error;
    }
    lastApk = {
      path: apkPath,
      packageName: meta.packageName || null,
      label: meta.label || path.basename(apkPath),
      launchActivity: meta.launchActivity || null,
      launched: meta.launched !== false,
      installedAt: Date.now(),
      bundle: meta.bundle || null,
    };
    frame.buffer = null;
    frame.at = 0;
    // Persist the installed app into the quick-boot image so the next start
    // restores straight into the installed state.
    void vm.saveSnapshot().catch(() => {});
    if (options.trustedPath === true) {
      // Uploads live in the OS temp dir and are pruned; keep a copy so the
      // reinstall registry still has a usable APK after a VM reset.
      const archived = await persistUploadedApk(apkPath, meta);
      rememberInstalledApp(archived || apkPath, meta, 'default');
    } else {
      rememberInstalledApp(apkPath, meta, 'default');
    }
    return { ...lastApk };
  }

  /**
   * Copy an uploaded APK into `<dataDir>/.apk-vm/apks` (keeping the newest 10)
   * so auto-reinstall survives temp-dir cleanup. Best effort: returns the
   * original path when the copy fails.
   */
  async function persistUploadedApk(apkPath, meta) {
    try {
      const archiveDir = path.join(rootsFor()[0] || process.cwd(), '.apk-vm', 'apks');
      await fsp.mkdir(archiveDir, { recursive: true });
      const stem = String((meta && meta.packageName) || 'app').replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 60) || 'app';
      const target = path.join(archiveDir, `${stem}-${Date.now()}.apk`);
      await fsp.copyFile(apkPath, target);
      try {
        const names = (await fsp.readdir(archiveDir)).filter((name) => name.toLowerCase().endsWith('.apk'));
        if (names.length > 10) {
          const stats = [];
          for (const name of names) {
            const stat = await fsp.stat(path.join(archiveDir, name)).catch(() => null);
            if (stat) stats.push({ name, mtimeMs: stat.mtimeMs });
          }
          stats.sort((a, b) => b.mtimeMs - a.mtimeMs);
          for (const stale of stats.slice(10)) {
            await fsp.rm(path.join(archiveDir, stale.name), { force: true }).catch(() => {});
          }
        }
      } catch {
        /* pruning is best effort */
      }
      return target;
    } catch {
      return apkPath;
    }
  }

  const uploadDir = path.join(os.tmpdir(), 'dsh-apk-vm-uploads');
  async function prepareUploadDir() {
    await fsp.mkdir(uploadDir, { recursive: true });
    // Best-effort stale cleanup; uploaded APKs are only needed for this session.
    try {
      const entries = await fsp.readdir(uploadDir);
      const cutoff = Date.now() - 24 * 60 * 60 * 1000;
      for (const entry of entries) {
        const file = path.join(uploadDir, entry);
        const stat = await fsp.stat(file).catch(() => null);
        if (stat && stat.isFile() && stat.mtimeMs < cutoff) await fsp.rm(file, { force: true }).catch(() => {});
      }
    } catch {
      /* cleanup is best effort */
    }
    return uploadDir;
  }
  async function cleanupUploads() {
    await fsp.rm(uploadDir, { recursive: true, force: true }).catch(() => {});
  }

  /**
   * Canonicalize a path for containment checks: resolve symlinks/junctions when
   * the path exists, otherwise canonicalize the deepest existing parent. This
   * makes Windows drive-letter case and slash direction irrelevant.
   */
  function canonicalLocalPath(value) {
    const resolved = path.resolve(value);
    try {
      return realpathSync.native(resolved);
    } catch {
      const parent = path.dirname(resolved);
      if (parent === resolved) return resolved;
      try {
        return path.join(canonicalLocalPath(parent), path.basename(resolved));
      } catch {
        return resolved;
      }
    }
  }

  /** Comparison key for allowed-root checks (case-insensitive separators on win32). */
  function localPathKey(value) {
    let key = canonicalLocalPath(value);
    if (process.platform === 'win32') key = key.replace(/\//g, '\\').toLowerCase();
    // Keep filesystem roots ('/' or 'c:\') intact; then drop a trailing separator.
    if (key.length > 1 && key.endsWith(path.sep)) key = key.slice(0, -1);
    return key;
  }

  function localPathInside(key, rootKey) {
    if (key === rootKey) return true;
    return key.startsWith(rootKey.endsWith(path.sep) ? rootKey : `${rootKey}${path.sep}`);
  }

  function describeDebugRoots(roots) {
    return roots.map((root) => `  - ${path.resolve(root)}`).join('\n');
  }

  /** Resolve a host-side path for debug push/pull, confined to the scan roots + temp. */
  function resolveDebugLocal(candidate, mustExist) {
    const raw = String(candidate || '').trim();
    if (!raw) throw new Error('local path is required');
    const roots = [...rootsFor(), os.tmpdir()];
    const rootKeys = roots.map((root) => localPathKey(root));
    const candidates = [raw];
    if (!path.isAbsolute(raw)) for (const root of roots) candidates.push(path.join(root, raw));
    let outside = null;
    for (const value of candidates) {
      try {
        const resolved = path.resolve(value);
        const key = localPathKey(resolved);
        if (!rootKeys.some((rootKey) => localPathInside(key, rootKey))) {
          if (!outside) outside = resolved;
          continue;
        }
        if (!mustExist || existsSync(resolved)) return resolved;
      } catch {
        /* try next */
      }
    }
    if (outside) {
      throw new Error(
        `local path is outside the allowed roots: ${outside}\nAllowed roots:\n${describeDebugRoots(roots)}\n` +
          'Move the file under one of these roots, or add its directory to the plugin `roots` config.',
      );
    }
    throw new Error(`local file not found: ${raw}\nAllowed roots:\n${describeDebugRoots(roots)}`);
  }

  /** Workspace working directory of the calling agent (saved artifacts may land there). */
  function workspaceDirFor(exec) {
    try {
      const header = exec && exec.agent && exec.agent.session && exec.agent.session.header;
      const cwd = (header && header.cwd) || (exec && exec.agent && exec.agent.cwd);
      if (cwd && typeof cwd === 'string') return path.resolve(cwd);
    } catch {
      /* no workspace context */
    }
    return null;
  }

  /**
   * Resolve a host output path for saveTo / dest: the workspace working
   * directory, the configured roots and the temp dir are writable. Relative
   * paths resolve against the workspace cwd. Missing parent dirs are created
   * by the callers (`saveArtifact` does it for them).
   */
  function resolveOutputLocal(candidate, exec, defaultName) {
    const ws = workspaceDirFor(exec);
    const roots = [...rootsFor(), os.tmpdir(), ...(ws ? [ws] : [])];
    const raw = String(candidate ?? '').trim();
    let value;
    if (raw) value = path.isAbsolute(raw) ? raw : path.resolve(ws || os.tmpdir(), raw);
    else value = path.join(os.tmpdir(), defaultName || `apk-vm-out-${Date.now()}`);
    const resolved = path.resolve(value);
    const key = localPathKey(resolved);
    const allowed = roots.some((root) => localPathInside(key, localPathKey(root)));
    if (!allowed) {
      throw new Error(
        `output path is outside the allowed roots: ${resolved}\nAllowed roots:\n${describeDebugRoots(roots)}\n` +
          'Use a workspace-relative path, a path inside the workspace working directory, a configured root, or the temp dir.',
      );
    }
    return resolved;
  }

  /** Write an artifact to a host path (saveTo), creating parent folders; returns path/bytes/sha256. */
  async function saveArtifact(candidate, exec, defaultName, data) {
    const target = resolveOutputLocal(candidate, exec, defaultName);
    await fsp.mkdir(path.dirname(target), { recursive: true });
    await fsp.writeFile(target, data);
    const bytes = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    return { path: target, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  /** sha256 + byte size for an existing artifact (copy path for screenshot saveTo). */
  async function fileDigest(file) {
    const bytes = await fsp.readFile(file);
    return { bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
  }

  /** Optional post-input settling delay in ms (0-5000): lets animations/keyboards settle. */
  async function settleDelay(ms) {
    const value = Math.max(0, Math.min(5000, Number(ms) || 0));
    if (value > 0) await new Promise((resolve) => setTimeout(resolve, value));
    return value;
  }

  const ARTIFACT_IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp']);
  const ARTIFACT_TEXT_EXT = new Set([
    '.md', '.markdown', '.txt', '.json', '.log', '.logcat', '.csv', '.tsv', '.xml', '.yml', '.yaml',
    '.js', '.mjs', '.cjs', '.ts', '.html', '.htm', '.css', '.har', '.svg',
  ]);

  /** Coarse label for an artifact file, by extension. */
  function artifactKind(file) {
    const ext = path.extname(String(file || '')).toLowerCase();
    if (ARTIFACT_IMAGE_EXT.has(ext)) return 'image';
    if (ext === '.json' || ext === '.har') return 'json';
    if (ext === '.mp4' || ext === '.webm') return 'video';
    if (ext === '.log' || ext === '.logcat') return 'log';
    if (ARTIFACT_TEXT_EXT.has(ext)) return 'text';
    return 'file';
  }

  /**
   * Recursively list artifact files under dirAbs (posix relative paths, root
   * manifest.json excluded, symlinks skipped, capped at 2000 entries).
   */
  async function listArtifactFiles(dirAbs) {
    const files = [];
    const walk = async (current, prefix) => {
      let entries;
      try {
        entries = await fsp.readdir(current, { withFileTypes: true });
      } catch {
        return;
      }
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (files.length >= 2000) return;
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isSymbolicLink()) continue;
        const abs = path.join(current, entry.name);
        if (entry.isDirectory()) {
          await walk(abs, rel);
          continue;
        }
        if (!entry.isFile()) continue;
        if (!prefix && entry.name === 'manifest.json') continue;
        const data = await fsp.readFile(abs);
        files.push({
          path: rel,
          name: entry.name,
          bytes: data.length,
          sha256: createHash('sha256').update(data).digest('hex'),
          kind: artifactKind(entry.name),
        });
      }
    };
    await walk(dirAbs, '');
    files.sort((a, b) => a.path.localeCompare(b.path));
    return files;
  }

  /** Write manifest.json into dirAbs; returns { manifestPath, manifest, files }. */
  async function writeArtifactManifest(dirAbs) {
    let stat;
    try {
      stat = await fsp.stat(dirAbs);
    } catch {
      throw new Error(`artifact directory not found: ${dirAbs}`);
    }
    if (!stat.isDirectory()) throw new Error(`artifact path is not a directory: ${dirAbs}`);
    const files = await listArtifactFiles(dirAbs);
    const manifest = {
      version: 1,
      generatedAt: new Date().toISOString(),
      dir: dirAbs,
      count: files.length,
      totalBytes: files.reduce((sum, f) => sum + f.bytes, 0),
      files,
    };
    const manifestPath = path.join(dirAbs, 'manifest.json');
    await fsp.writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
    return { manifestPath, manifest, files };
  }

  /**
   * Resolve, copy and (for text) inline the main agent's reference attachments.
   * Images go to <artifactDir>/attachments and a host temp path the operator can
   * push to the guest; text documents are capped and inlined into the prompt.
   */
  async function prepareOperatorAttachments(rawPaths, exec, artifactDirAbs, stamp) {
    const out = [];
    let textBudget = OPERATOR_LIMITS.attachmentTotalTextChars;
    const attachDir = artifactDirAbs ? path.join(artifactDirAbs, 'attachments') : '';
    for (const raw of rawPaths) {
      const source = resolveOutputLocal(raw, exec, '');
      let stat;
      try {
        stat = await fsp.stat(source);
      } catch {
        throw new Error(`attachment not found: ${raw}`);
      }
      if (!stat.isFile()) throw new Error(`attachment is not a file: ${raw}`);
      const name = path.basename(source);
      const ext = path.extname(name).toLowerCase();
      const bytes = await fsp.readFile(source);
      const entry = {
        name,
        sourcePath: source,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      };
      if (attachDir) {
        await fsp.mkdir(attachDir, { recursive: true });
        await fsp.writeFile(path.join(attachDir, name), bytes);
      }
      if (ARTIFACT_IMAGE_EXT.has(ext)) {
        entry.kind = 'image';
        const tempDir = path.join(os.tmpdir(), 'apk-vm-operator-refs', stamp);
        await fsp.mkdir(tempDir, { recursive: true });
        const tempPath = path.join(tempDir, name);
        await fsp.writeFile(tempPath, bytes);
        entry.tempPath = tempPath;
      } else if (ARTIFACT_TEXT_EXT.has(ext) && bytes.length <= 2_000_000) {
        entry.kind = 'text';
        let text = bytes.toString('utf8');
        const capped = Math.min(OPERATOR_LIMITS.attachmentTextChars, Math.max(0, textBudget));
        const truncated = text.length > capped;
        text = text.slice(0, Math.max(0, capped));
        textBudget -= text.length;
        entry.text = truncated
          ? `${text}\n[... truncated: showing ${text.length} of ${bytes.length} bytes; full file copied to attachments/${name} ...]`
          : text;
      } else {
        entry.kind = 'other';
      }
      out.push(entry);
    }
    return out;
  }

  /** Idempotent background start used by prewarm / auto-start / the Start button. */
  function ensureStarted() {
    if (startKick) return startKick;
    startKick = vm
      .start()
      .then(() => {
        // A fresh boot may have lost installed apps (snapshot reset / recreated
        // AVD); put back the ones this plugin installed.
        void reinstallRememberedApps('start');
      })
      .catch((error) => {
        if (typeof console !== 'undefined' && typeof console.log === 'function') {
          console.log(`[apk-vm] background start failed: ${error && error.message ? error.message : error}`);
        }
      })
      .finally(() => {
        startKick = null;
      });
    return startKick;
  }

  function maybeAutoStart(status) {
    if (!preferAutoStart || autoStartKicked) return;
    if (vm._crashLoop === true) return; // crash-loop breaker: require a manual start
    if (!status || status.state !== 'stopped') return;
    if (!vm.emulatorPath && !vm.serial) return; // nothing this plugin can start
    if (status.serial) return;
    autoStartKicked = true;
    void ensureStarted();
  }

  async function getFrame() {
    if (frame.buffer && Date.now() - frame.at < FRAME_TTL_MS) return frame.buffer;
    if (frame.inFlight) return frame.inFlight;
    frame.inFlight = vm
      .screenshot()
      .then((buffer) => {
        frame.buffer = buffer;
        frame.at = Date.now();
        return buffer;
      })
      .finally(() => {
        frame.inFlight = null;
      });
    return frame.inFlight;
  }

  async function getScreen(serial) {
    if (screen.value && Date.now() - screen.at < SCREEN_TTL_MS) return screen.value;
    try {
      const size = await vm.screenSize();
      if (size && size.width > 0 && size.height > 0) {
        screen.value = { width: size.width, height: size.height, serial };
        screen.at = Date.now();
      }
      return screen.value;
    } catch {
      return screen.value;
    }
  }

  async function stateBody() {
    const status = await vm.status();
    const ready = status && status.state === 'ready';
    let display = null;
    if (ready) display = await getScreen(status.serial);
    maybeAutoStart(status);
    maybeReinstallOnReady(status);
    return {
      ok: true,
      pluginVersion: PLUGIN_VERSION,
      vm: {
        state: status.state,
        serial: status.serial || null,
        avd: status.avd || null,
        bootMs: status.bootMs ?? null,
        bootKind: status.bootKind || null,
        quickBoot: status.quickBoot !== false,
        snapshotName: status.snapshotName || null,
        snapshotAvailable: status.snapshotAvailable === true,
        gpuMode: status.gpuMode || null,
        accel: status.accel === true ? 'hardware' : status.accel === false ? 'software' : null,
        root: status.root === true,
        debugPrepared: status.debugPrepared === true,
        debugToolkit: status.debugToolkit || null,
        identity: status.identity || null,
        error: status.error || null,
        logTail: Array.isArray(status.logTail) ? status.logTail.slice(-40) : [],
      },
      screen: display ? { width: display.width, height: display.height } : null,
      apk: snapshotApk(),
      rememberedApps: await appRegistry.summary(),
      installing: Boolean(installInFlight),
      warming: Boolean(startKick),
      stream: { fps: streamFps, hostFps: measuredFrameFps(), h264: scrcpyStatus() },
      origin: serverOrigin,
      multiInstance: Boolean(instanceManager),
      // Host memory + effective instance cap + lite profile (lib/memory.js).
      // Guarded so an older lib/instances.js never breaks the state route.
      memory: instanceManager && typeof instanceManager.memory === 'function' ? instanceManager.memory() : null,
      // Resident shared default VM policy state (suspended/stopped/idle timers).
      shared: instanceManager && typeof instanceManager.sharedStatus === 'function' ? instanceManager.sharedStatus() : null,
      // Operation-lock policy: 'all' | 'agents' | 'off' + lock control 'all' | 'user'.
      lockPolicy: { enforcement: lockEnforcement, control: lockControl },
      // ARM64 translation: config intent plus what the guest actually reports.
      armTranslation: {
        enabled: armTranslation,
        systemImage,
        guestArmTranslation: Boolean(status.identity && status.identity.armTranslation),
        abilist: status.identity && Array.isArray(status.identity.abilist) ? status.identity.abilist : [],
        nativeBridge: status.identity ? status.identity.nativeBridge || null : null,
      },
      client: lastClientReport,
      binding: instanceManager ? instanceManager.ownerInfo('default') : null,
      instances: [
        {
          id: 'default',
          kind: 'default',
          avdName: status.avd || vm.avdName || null,
          name: instanceManager ? instanceManager.nameFor('default', status.avd || vm.avdName) : status.avd || vm.avdName || null,
          port: vm.port || null,
          state: status.state,
          serial: status.serial || null,
          root: status.root === true,
          apk: snapshotApk(),
          binding: instanceManager ? instanceManager.ownerInfo('default') : null,
          lastUsedAt: null,
          idleMs: null,
          videoClients: null,
        },
        ...(instanceManager ? instanceManager.list() : []),
      ],
      setup: { autoSetup: activeAutoSetup().status() },
      roots: rootsFor(),
    };
  }

  /** Journal an ownership transition (claim/release/takeover) with owner metadata. */
  // Owned by the plugin scope (not a single HTTP route set): tool calls can
  // journal takeovers too, so this must stay reachable from resolveToolApi.
  function recordOwnershipAction(action, instanceId, owner, previous = null) {
    try {
      const descriptor = owner && typeof owner === 'object'
        ? {
            key: owner.key || null,
            label: owner.label || null,
            scope: owner.scope || null,
            role: owner.role || null,
          }
        : null;
      if (!descriptor || !descriptor.key) return;
      const previousLabel = previous && (previous.label || previous.key)
        ? String(previous.label || previous.key)
        : null;
      void activityLog.record({
        action: 'ownership',
        source: 'http',
        tool: 'panel',
        instanceId: String(instanceId || 'default'),
        summary: `${action} ${instanceId}${previousLabel ? ` (was ${previousLabel})` : ''} -> ${descriptor.label || descriptor.key}`,
        ok: true,
        owner: descriptor,
      });
    } catch {
      /* activity logging must never break ownership */
    }
  }

  /** Android SDK root shared by the storage route and the apk_vm storage action. */
  function storageSdkRoot() {
    if (vm.sdkRoot) return vm.sdkRoot;
    if (vm.adbPath) return path.dirname(path.dirname(vm.adbPath));
    return process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || null;
  }

  function mountRoutes(webServer, hostContext = null) {
    mountedHostContext = hostContext;
    try {
      serverOrigin = webServer.getOrigin();
    } catch {
      serverOrigin = null;
    }
    const disposers = [];
    const wrapHandler = (handler, describeActivity) => async (req, res) => {
      if (!isSameOrigin(req)) {
        sendError(res, 403, 'cross-origin request rejected');
        return;
      }
      const record = describeActivity && req.method === 'POST' ? describeActivity : null;
      const startedAt = record ? Date.now() : 0;
      let failure = null;
      try {
        await handler(req, res);
      } catch (error) {
        failure = error;
        sendError(res, 500, error && error.message ? error.message : error);
      }
      if (record) {
        try {
          await recordUserActivity(describeActivity(req), req, res, startedAt, failure);
        } catch {
          /* activity logging must never break a request */
        }
      }
    };
    // HTTP callers identify themselves with x-apk-vm-owner/scope/session/
    // workspace/label headers (query parameters are accepted too). A POST that
    // controls a running VM must match the current lease; reads stay read-only.
    const OWNER_GUARDED_POST_PATHS = new Set([
      '/apk-vm/controls',
      '/apk-vm/skills',
      '/apk-vm/flows',
      '/apk-vm/input',
      '/apk-vm/touch',
      '/apk-vm/clipboard',
      '/apk-vm/vm',
      '/apk-vm/device',
      '/apk-vm/remote',
      '/apk-vm/install',
      '/apk-vm/upload',
      '/apk-vm/stream',
      '/apk-vm/stream/quality',
      '/apk-vm/ui-test',
      '/apk-vm/snapshots',
      '/apk-vm/network',
      '/apk-vm/network/har',
      '/apk-vm/debug/shell',
      '/apk-vm/debug/prop',
      '/apk-vm/debug/push',
      '/apk-vm/debug/pull',
      '/apk-vm/debug/reboot',
      '/apk-vm/debug/action',
      '/apk-vm/debug/rotate',
      '/apk-vm/debug/proxy',
      '/apk-vm/debug/ca',
      '/apk-vm/debug/record',
      '/apk-vm/debug/env',
    ]);

    function requestQuery(req) {
      try {
        return new URL(String(req.url || '/'), 'http://apk-vm.local').searchParams;
      } catch {
        return new URLSearchParams();
      }
    }

    function isLoopbackRequest(req) {
      const address = String((req && req.socket && req.socket.remoteAddress) || '');
      return address === '127.0.0.1' || address === '::1' || address.startsWith('::ffff:127.');
    }

    function requestSessionId(req) {
      const header = req.headers && (req.headers['x-apk-vm-session'] || req.headers['X-Apk-Vm-Session']);
      const query = requestQuery(req);
      return normalizeSessionId(header || query.get('session') || '');
    }

    function isLocalAdmin(req) {
      return isLoopbackRequest(req) && String((req.headers && req.headers['x-apk-vm-role']) || '') === 'admin';
    }

    function httpOwnerFromRequest(req) {
      const sessionId = requestSessionId(req);
      if (!sessionId) return null;
      return {
        key: sessionId,
        sessionId,
        scope: 'session',
        workspace: null,
        label: sessionId,
        role: isLocalAdmin(req) ? 'admin' : 'user',
        source: 'http',
      };
    }

    function takeoverRequested(req) {
      const header = String((req.headers && (req.headers['x-apk-vm-takeover'] || req.headers['X-Apk-Vm-Takeover'])) || '').toLowerCase();
      const query = requestQuery(req);
      const value = String(header || query.get('takeover') || '').toLowerCase();
      return value === '1' || value === 'true' || value === 'yes' || value === 'on';
    }

    function sendBindingFailure(res, error) {
      if (error && error.name === 'BindingError') {
        sendJson(res, error.status || 409, { ok: false, code: error.code, error: error.message, binding: error.binding || null });
        return;
      }
      sendJson(res, 400, { ok: false, error: error && error.message ? error.message : String(error) });
    }

    function assertHttpOwner(req, res, instanceId = 'default') {
      if (!instanceManager) return true;
      if (req.method === 'GET' || req.method === 'HEAD') return true;
      const incoming = httpOwnerFromRequest(req);
      let binding = instanceManager.ownerInfo(instanceId);
      if (binding && binding.kind === 'shared') return true;
      if (!binding) {
        if (!incoming) {
          sendJson(res, 409, { ok: false, code: 'vm-expired', error: `VM ${instanceId} is not bound; send x-apk-vm-session to bind it`, binding: null });
          return false;
        }
        try {
          instanceManager.claimOwner(instanceId, incoming);
          if (instanceId === 'default') instanceManager.noteSharedActivity();
          return true;
        } catch (error) {
          sendBindingFailure(res, error);
          return false;
        }
      }
      if (incoming && binding.ownerId === incoming.key) {
        instanceManager.touchOwner(instanceId, incoming.key);
        if (instanceId === 'default') instanceManager.noteSharedActivity();
        return true;
      }
      // A hard lock is checked before any takeover: an explicit takeover header must never
      // break a lock. lockEnforcement=agents lets the local (loopback admin) panel operate.
      const lockBlocks = binding.locked === true
        && lockEnforcement !== 'off'
        && !(lockEnforcement === 'agents' && isLocalAdmin(req));
      if (lockBlocks) {
        sendBindingFailure(res, new BindingError(instanceId, 'vm-locked', `VM ${instanceId} is locked by ${binding.label}; unlock it first`, binding));
        return false;
      }
      if (takeoverRequested(req)) {
        try {
          if (!incoming) throw new Error('takeover requires x-apk-vm-session');
          instanceManager.claimOwner(instanceId, incoming, { force: true });
          recordOwnershipAction('takeover', instanceId, incoming, binding || null);
          if (instanceId === 'default') instanceManager.noteSharedActivity();
          return true;
        } catch (error) {
          sendBindingFailure(res, error);
          return false;
        }
      }
      if (binding.kind === 'orphan') {
        sendBindingFailure(res, new BindingError(instanceId, 'vm-expired', `VM ${instanceId} was released and is waiting for cleanup; bind it again to resume it`, binding));
        return false;
      }
      sendBindingFailure(res, new BindingError(instanceId, 'vm-bound', `VM ${instanceId} is bound to ${binding.label}; pass x-apk-vm-takeover: 1 to take it over`, binding));
      return false;
    }

    // Mutating panel/HTTP routes whose requests are journaled as user activity.
    // Read-only routes (state/frame/screenshots/...) stay out of the journal.
    const USER_ACTIVITY_PATHS = new Set([
      '/apk-vm/controls',
      '/apk-vm/skills',
      '/apk-vm/flows',
      '/apk-vm/ui-test',
      '/apk-vm/setup',
      '/apk-vm/ownership',
      '/apk-vm/bindings',
      '/apk-vm/instances',
      '/apk-vm/avds',
      '/apk-vm/avd',
      '/apk-vm/devices',
      '/apk-vm/device',
      '/apk-vm/camera',
      '/apk-vm/mic',
      '/apk-vm/remote',
      '/apk-vm/vm',
      '/apk-vm/install',
      '/apk-vm/upload',
      '/apk-vm/input',
      '/apk-vm/touch',
      '/apk-vm/clipboard',
      '/apk-vm/stream',
      '/apk-vm/stream/quality',
      '/apk-vm/debug/env',
      '/apk-vm/debug/shell',
      '/apk-vm/debug/prop',
      '/apk-vm/debug/push',
      '/apk-vm/debug/pull',
      '/apk-vm/debug/reboot',
      '/apk-vm/debug/action',
      '/apk-vm/snapshots',
      '/apk-vm/debug/rotate',
      '/apk-vm/debug/proxy',
      '/apk-vm/debug/ca',
      '/apk-vm/network/har',
      '/apk-vm/network',
      '/apk-vm/network/pcap',
      '/apk-vm/debug/record',
      '/apk-vm/apks',
    ]);

    function activityText(value, max) {
      const text = value == null ? '' : String(value);
      return text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text;
    }

    function activityNumber(value) {
      const number = Number(value);
      return Number.isFinite(number) ? String(Math.round(number * 100) / 100) : '?';
    }

    function httpActivityTool(req) {
      let tool = 'panel';
      try {
        const owner = httpOwnerFromRequest(req);
        if (owner) {
          tool = String(owner.label || owner.session || owner.key || owner.owner || 'http-client');
        }
      } catch {
        /* ignore */
      }
      return tool.slice(0, 80);
    }

    // One mutating HTTP request -> one journal entry. Everything is
    // best-effort: unknown routes fall back to a generic label.
    function userActivitySpec(pathname, req, body, query, instanceId) {
      const b = body && typeof body === 'object' ? body : {};
      const key =
        String(pathname || '')
          .replace(/^\/apk-vm\/instances\/[^/]+/, '')
          .replace(/^\/apk-vm/, '') || '/';
      let action = 'http';
      let summary = `${String((req && req.method) || 'POST')} ${pathname}`;
      let shotAction = null;
      let argsPreview = null;
      if (key === '/input') {
        const type = String(b.type || b.action || 'input').toLowerCase();
        if (type === 'tap') {
          action = 'tap';
          summary = `tap (${activityNumber(b.x)}, ${activityNumber(b.y)})`;
          shotAction = 'tap';
        } else if (type === 'swipe') {
          action = 'swipe';
          summary = `swipe (${activityNumber(b.x1)}, ${activityNumber(b.y1)}) -> (${activityNumber(b.x2)}, ${activityNumber(b.y2)})`;
          shotAction = 'swipe';
        } else if (type === 'long_press') {
          action = 'long_press';
          summary = `long press (${activityNumber(b.x)}, ${activityNumber(b.y)})`;
          shotAction = 'long_press';
        } else if (type === 'key') {
          action = 'key';
          summary = `key ${activityText(b.key, 60)}`;
          shotAction = 'key';
        } else if (type === 'text') {
          action = 'text';
          // Never journal the raw text: password fields and personal data would
          // otherwise leak into the local journal. Record only its length.
          const typedLength = String(b.text == null ? '' : b.text).length;
          summary = `type ${typedLength} char${typedLength === 1 ? '' : 's'}`;
          shotAction = 'text';
          argsPreview = JSON.stringify({ type: 'text', text: `<${typedLength} chars>` });
        } else {
          action = 'input';
          summary = `input ${type}`;
        }
      } else if (key === '/touch') {
        action = 'touch';
        summary = `touch ${activityText(b.action, 20)} (${activityNumber(b.x)}, ${activityNumber(b.y)})`;
      } else if (key === '/clipboard') {
        action = 'clipboard';
        const text = String(b.text == null ? '' : b.text);
        summary = text ? `set clipboard (${text.length} chars)` : 'clipboard request';
      } else if (key === '/vm') {
        action = 'vm';
        summary = `VM ${activityText(b.action, 30) || 'request'}`;
      } else if (key === '/camera') {
        action = 'camera';
        const config = b.config && typeof b.config === 'object' ? b.config : b;
        summary = `camera ${activityText(b.action, 20) || 'save'} (back=${activityText(config.back, 20) || '?'})`;
      } else if (key === '/mic') {
        action = 'mic';
        const config = b.config && typeof b.config === 'object' ? b.config : b;
        summary = `mic ${activityText(b.action, 20) || 'save'} (${activityText(config.mode, 20) || '?'})`;
      } else if (key === '/install') {
        action = 'install';
        summary = `install ${activityText(String(b.path || '').split(/[\\/]/).pop(), 100) || 'APK'}`;
        shotAction = 'install';
      } else if (key === '/upload') {
        action = 'install';
        const length = Number((req && req.headers && req.headers['content-length']) || 0);
        summary = `upload APK${length > 0 ? ` (${Math.round(length / 1024)} KB)` : ''}`;
        shotAction = 'install';
      } else if (key === '/setup') {
        action = 'setup';
        summary = `setup ${activityText(b.action, 40) || 'refresh'}`;
      } else if (key === '/snapshots') {
        action = 'snapshot';
        const name = activityText(b.name, 60);
        summary = `snapshot ${activityText(b.action, 20) || 'save'}${name ? ` ${name}` : ''}`;
      } else if (key === '/network' || key === '/network/har' || key === '/network/pcap') {
        action = key === '/network' ? 'network' : key === '/network/har' ? 'network.har' : 'network.pcap';
        summary = `${action.replace('network.', '')} ${activityText(b.action, 30) || 'request'}`.trim();
      } else if (key === '/debug/shell') {
        action = 'shell';
        summary = `shell ${activityText(b.command || b.cmd, 90)}`;
      } else if (key === '/debug/prop') {
        action = 'prop';
        summary = `prop ${activityText(b.name, 60)}${b.value !== undefined ? ` = ${activityText(b.value, 60)}` : ''}`;
      } else if (key === '/debug/push' || key === '/debug/pull') {
        action = key === '/debug/push' ? 'push' : 'pull';
        const local = activityText(b.local || b.path, 80);
        const remote = activityText(b.remote, 80);
        summary = key === '/debug/pull' ? `pull ${remote} -> ${local}` : `push ${local} -> ${remote}`;
      } else if (key === '/debug/reboot') {
        action = 'reboot';
        summary = `reboot ${activityText(b.mode || '', 20)}`.trim();
      } else if (key === '/debug/rotate') {
        action = 'rotate';
        summary = `rotate ${activityText(b.mode || b.orientation, 30)}`;
      } else if (key === '/debug/proxy') {
        action = 'proxy';
        summary = b.host ? `proxy ${activityText(b.host, 60)}${b.port ? `:${activityText(b.port, 10)}` : ''}` : 'proxy change';
      } else if (key === '/debug/ca') {
        action = 'install_ca';
        summary = 'install CA certificate';
      } else if (key === '/debug/record') {
        action = 'record';
        summary = `record ${activityText(b.seconds, 10)}s`;
      } else if (key === '/debug/action' || key === '/debug/env') {
        action = 'debug';
        summary = `debug ${activityText(b.action, 40)}`;
      } else if (key === '/controls') {
        action = 'control';
        summary = `control ${activityText(b.action, 40)}`;
      } else if (key === '/skills') {
        action = 'skill';
        summary = `skill ${activityText(b.action, 30)} ${activityText(b.skillId || b.name, 60)}`.trim();
      } else if (key === '/flows') {
        action = 'flow';
        summary = `flow ${activityText(b.action, 30)} ${activityText(b.flowId || b.name, 60)}`.trim();
      } else if (key === '/ui-test') {
        action = 'ui_test';
        summary = `UI test ${activityText(b.name || b.action, 60)}`.trim();
      } else if (key === '/device') {
        action = 'device';
        summary = `device ${activityText(b.action, 30)} ${activityText(b.serial, 80)}`.trim();
      } else if (key === '/remote') {
        action = 'remote';
        summary = `remote ${activityText(b.action, 30)}`;
      } else if (key === '/ownership') {
        action = 'ownership';
        summary = `ownership ${activityText(b.action, 30)}`;
      } else if (key === '/instances') {
        action = 'instances';
        summary = `instances ${activityText(b.action, 30)} ${activityText(b.id || b.avdName, 60)}`.trim();
      } else if (key === '/avd' || key === '/avds') {
        action = 'avd';
        summary = `avd ${activityText(b.action, 30)} ${activityText(b.name || b.avdName, 60)}`.trim();
      } else if (key === '/stream' || key === '/stream/quality') {
        action = 'stream';
        summary = `stream ${activityText(b.action || b.quality, 30)}`.trim();
      }
      if (!argsPreview) {
        try {
          const text = JSON.stringify(b);
          argsPreview = text.length > 700 ? `${text.slice(0, 700)}…` : text;
        } catch {
          argsPreview = null;
        }
      }
      return {
        action,
        summary,
        tool: httpActivityTool(req),
        instanceId: instanceId || 'default',
        argsPreview,
        shotAction: shotAction && ACTIVITY_SHOT_ACTIONS.has(shotAction) ? shotAction : null,
      };
    }

    async function captureActivityShotBound(spec) {
      let timer = null;
      try {
        const shot = await Promise.race([
          captureActivityShot({ instance: spec && spec.instanceId }),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(null), 3000);
          }),
        ]);
        return shot || null;
      } catch {
        return null;
      } finally {
        if (timer) clearTimeout(timer);
      }
    }

    async function recordUserActivity(spec, req, res, startedAt, failure) {
      try {
        const specSafe = spec && typeof spec === 'object' ? spec : {};
        const status = Number(res && res.statusCode) || 200;
        const responseBody = res && res._apkvmResponseBody;
        const responseOk = !(
          responseBody &&
          typeof responseBody === 'object' &&
          responseBody.ok === false
        );
        const ok = !failure && status < 400 && responseOk;
        const error = ok
          ? null
          : String(
              (failure && (failure.message || failure)) ||
                (res && res._apkvmErrorMessage) ||
                (responseBody && typeof responseBody === 'object' && responseBody.error) ||
                `HTTP ${status}`,
            );
        let shot = null;
        // Screenshots are nice-to-have: cap the wait so a wedged guest can
        // never delay the request path (that is the 1.0.0 bug class).
        if (ok && specSafe.shotAction) {
          shot = await captureActivityShotBound(specSafe);
        }
        let owner = null;
        try {
          if (instanceManager) {
            const incoming = httpOwnerFromRequest(req);
            if (incoming) {
              owner = {
                key: incoming.key,
                label: incoming.label,
                scope: incoming.scope,
                role: incoming.role,
              };
            }
          }
        } catch {
          owner = null;
        }
        await activityLog.record({
          action: String(specSafe.action || 'http').slice(0, 100),
          source: 'http',
          tool: String(specSafe.tool || 'panel').slice(0, 100),
          instanceId: String(specSafe.instanceId || 'default'),
          summary: String(specSafe.summary || '').slice(0, 500),
          ok,
          error: error ? error.slice(0, 800) : null,
          durationMs: Math.max(0, Date.now() - startedAt),
          argsPreview: specSafe.argsPreview || null,
          shot: shot || undefined,
          owner: owner || undefined,
        });
      } catch {
        /* activity logging must never break a request */
      }
    }

    // DSH 0.3.0 makes route auth default to `required` (401 for unauthenticated
    // loopback calls). This plugin's API has always been loopback/Host-Origin
    // guarded; declare anonymous so scripts, CI and same-origin panel fetches
    // keep working. DSH Connection source checks still apply to anonymous routes.
    const register = (pathname, handler) => {
      const describeActivity = USER_ACTIVITY_PATHS.has(pathname)
        ? (req) => userActivitySpec(pathname, req, req._apkvmJsonBody || {}, requestQuery(req), 'default')
        : null;
      disposers.push(
        webServer.register({
          kind: 'exact',
          path: pathname,
          auth: 'anonymous',
          handler: wrapHandler(async (req, res) => {
            if (req.method === 'POST' && OWNER_GUARDED_POST_PATHS.has(pathname) && !assertHttpOwner(req, res, 'default')) {
              return;
            }
            await handler(req, res);
          }, describeActivity),
        }),
      );
    };


    async function handleFlowRequest(req, res, instanceId, inputFn) {
      if (req.method === 'GET') {
        sendJson(res, 200, {
          ok: true,
          instance: instanceId,
          recording: flowRecorder.isRecording(instanceId),
          flows: await flowRecorder.list(instanceId),
        });
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      try {
        if (action === 'start') {
          const flow = flowRecorder.start(instanceId, body.name);
          sendJson(res, 200, { ok: true, action, ...flow });
          return;
        }
        if (action === 'stop') {
          const flow = await flowRecorder.stop(instanceId);
          sendJson(res, 200, { ok: true, action, ...flow });
          return;
        }
        if (action === 'replay') {
          if (!body.id) throw new Error('replay requires id');
          const result = await flowRecorder.replay(body.id, inputFn, { instanceId });
          sendJson(res, 200, { ok: true, action, ...result });
          return;
        }
        if (action === 'delete') {
          if (!body.id) throw new Error('delete requires id');
          const removed = await flowRecorder.remove(body.id, instanceId);
          sendJson(res, 200, { ok: true, action, removed });
          return;
        }
        throw new Error(`unsupported flow action: ${action || '(missing)'}`);
      } catch (error) {
        sendError(res, 400, error.message);
      }
    }

    function activeSkill(instanceId) {
      return skillRecorder.active(instanceId);
    }

    function codebookForRequest(instanceId, supplied) {
      const active = activeSkill(instanceId);
      if (active) return active.skill.codebook;
      if (supplied) return normalizeCodebook(supplied);
      throw new Error('no codebook: start a Skill recording first or pass codebook');
    }

    async function resolveControlOnDevice(api, codebook, code, options = {}) {
      const value = String(code || '').trim();
      if (!value) throw new Error('control code is required');
      const dump = await api.uiDump();
      const parsed = parseUiHierarchy(dump.xml);
      const wantsImage = options.withImage === true
        || (codebook.entries || []).some((entry) => entry.features && entry.features.image);
      if (wantsImage && typeof api.screenshotBuffer === 'function') {
        try {
          attachNodeImageFeatures(await api.screenshotBuffer(), parsed.nodes);
        } catch {
          // Image matching will report a clear "no screenshot image features" error.
        }
      }
      let screen = null;
      try {
        screen = await api.screenSize();
      } catch {
        screen = null;
      }
      const result = resolveControl(codebook, value, parsed.nodes, { screen });
      if (!result.node || !result.node.bounds || !result.node.bounds.center) {
        throw new Error(`control ${value} has no usable bounds on the current screen`);
      }
      return { ...result, snapshotId: snapshotIdForXml(dump.xml), screen };
    }

    function recordControlStep(instanceId, step, body) {
      if (body && body.record === false) return false;
      if (!activeSkill(instanceId)) return false;
      skillRecorder.add(instanceId, step);
      return true;
    }

    async function handleControlRequest(req, res, instanceId, apiFactory) {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase().replace(/-/g, '_');
      const api = apiFactory();
      try {
        await ensureToolApiReady(api, 'control');
        if (action === 'ui') {
          const inspector = buildInspectorPayload(await api.uiDump(), await api.screenSize().catch(() => null));
          sendJson(res, 200, { ok: true, ...inspector });
          return;
        }
        if (action === 'codebook') {
          const active = activeSkill(instanceId);
          if (active) {
            const codebook = await skillRecorder.updateCodebook(instanceId, body.codebook || {});
            sendJson(res, 200, { ok: true, codebook, recording: true });
            return;
          }
          const skillId = String(body.skillId || body.id || '').trim();
          if (!skillId) throw new Error('no active recording; codebook needs skillId');
          const skill = await skillStore.get(skillId);
          if (!skill) throw new Error(`unknown Skill: ${skillId}`);
          skill.codebook = normalizeCodebook(body.codebook || {});
          const saved = await skillStore.save(skill);
          sendJson(res, 200, { ok: true, skill: skillSummary(saved), codebook: saved.codebook });
          return;
        }
        if (action === 'launch') {
          const pkg = String(body.packageName || body.package || '').trim();
          if (!pkg) throw new Error('control launch requires package');
          const result = await api.launchPackage(pkg);
          recordControlStep(instanceId, { action: 'launch', package: pkg }, body);
          sendJson(res, 200, { ok: true, action, package: pkg, result, recorded: Boolean(activeSkill(instanceId)) });
          return;
        }
        const codebook = codebookForRequest(instanceId, body.codebook);
        if (action === 'features') {
          const code = String(body.code || '').trim();
          if (!code) throw new Error('control features requires code');
          const target = await resolveControlOnDevice(api, codebook, code, { withImage: true });
          const image = target.node && target.node.imageFeatures
            ? {
                name: String(body.imageName || code).slice(0, 120),
                hash: target.node.imageFeatures.hash,
                avgColor: target.node.imageFeatures.avgColor,
                dominantColor: target.node.imageFeatures.dominantColor,
                maxDistance: body.maxDistance,
                colorTolerance: body.colorTolerance,
              }
            : null;
          const entry = {
            code,
            ...(body.name ? { name: String(body.name) } : {}),
            features: { ...suggestFeatures(target.node), ...(image ? { image } : {}) },
          };
          sendJson(res, 200, {
            ok: true,
            action,
            code: target.code,
            snapshotId: target.snapshotId,
            features: target.node.features || suggestFeatures(target.node),
            imageFeatures: target.node.imageFeatures || null,
            suggestedEntry: entry,
          });
          return;
        }
        if (action === 'assert' || action === 'wait') {
          const code = String(body.code || '').trim();
          const exists = body.exists !== false;
          let target = null;
          let error = null;
          try {
            target = await resolveControlOnDevice(api, codebook, code);
          } catch (caught) {
            error = caught;
          }
          if (exists && !target) throw error || new Error(`control ${code} is not visible`);
          if (!exists && target) throw new Error(`control ${code} is visible; exists=false assertion failed`);
          const step = { action: action === 'wait' ? 'waitFor' : 'assert', code };
          if (!exists) step.exists = false;
          const recorded = recordControlStep(instanceId, step, body);
          sendJson(res, 200, {
            ok: true,
            action,
            code,
            exists,
            snapshotId: target ? target.snapshotId : null,
            recorded,
          });
          return;
        }
        if (action === 'swipe') {
          const fromCode = String(body.fromCode || body.from || '').trim();
          const toCode = String(body.toCode || body.to || '').trim();
          let from = null;
          let to = null;
          if (fromCode) from = await resolveControlOnDevice(api, codebook, fromCode);
          if (toCode) to = await resolveControlOnDevice(api, codebook, toCode);
          let x1 = from ? from.node.bounds.center.x : Number(body.x1);
          let y1 = from ? from.node.bounds.center.y : Number(body.y1);
          let x2 = to ? to.node.bounds.center.x : Number(body.x2);
          let y2 = to ? to.node.bounds.center.y : Number(body.y2);
          if (![x1, y1, x2, y2].every(Number.isFinite)) {
            throw new Error('control swipe needs fromCode/toCode or numeric x1,y1,x2,y2');
          }
          const durationMs = Math.max(1, Math.min(60000, Number(body.durationMs) || 300));
          await api.input({ type: 'swipe', x1, y1, x2, y2, durationMs });
          const step = fromCode || toCode
            ? { action: 'swipe', fromCode: fromCode || undefined, toCode: toCode || undefined, durationMs }
            : { action: 'swipe', x1, y1, x2, y2, durationMs };
          const recorded = recordControlStep(instanceId, step, body);
          sendJson(res, 200, { ok: true, action, fromCode: fromCode || null, toCode: toCode || null, x1, y1, x2, y2, recorded });
          return;
        }
        const code = String(body.code || '').trim();
        const target = await resolveControlOnDevice(api, codebook, code);
        const center = target.node.bounds.center;
        if (action === 'tap') {
          await api.input({ type: 'tap', x: center.x, y: center.y });
          const recorded = recordControlStep(instanceId, { action: 'tap', code }, body);
          sendJson(res, 200, { ok: true, action, code: target.code, x: center.x, y: center.y, snapshotId: target.snapshotId, recorded });
          return;
        }
        if (action === 'input') {
          const text = body.text === undefined ? (body.value === undefined ? '' : String(body.value)) : String(body.text);
          const submit = body.submit === true;
          await api.input({ type: 'tap', x: center.x, y: center.y });
          await new Promise((resolve) => setTimeout(resolve, 120));
          if (text) await api.input({ type: 'text', text: text.slice(0, 4096) });
          if (submit) await api.input({ type: 'key', key: 'ENTER' });
          const recorded = recordControlStep(instanceId, { action: 'input', code, value: text, ...(submit ? { submit: true } : {}) }, body);
          sendJson(res, 200, { ok: true, action, code: target.code, chars: text.length, submit, snapshotId: target.snapshotId, recorded });
          return;
        }
        if (action === 'long_press') {
          const durationMs = Math.max(300, Math.min(60000, Number(body.durationMs) || 800));
          await api.input({ type: 'swipe', x1: center.x, y1: center.y, x2: center.x, y2: center.y, durationMs });
          const recorded = recordControlStep(instanceId, { action: 'longPress', code, durationMs }, body);
          sendJson(res, 200, { ok: true, action, code: target.code, durationMs, snapshotId: target.snapshotId, recorded });
          return;
        }
        throw new Error(`unsupported control action: ${action || '(missing)'}`);
      } catch (error) {
        sendJson(res, 400, {
          ok: false,
          error: error && error.message ? error.message : String(error),
          code: error && error.code ? error.code : null,
          candidates: error && error.candidates ? error.candidates : [],
          codebookCodes: error && error.codebookCodes ? error.codebookCodes : [],
        });
      }
    }

    async function handleSkillsRequest(req, res, instanceId, apiFactory) {
      if (req.method === 'GET') {
        const active = activeSkill(instanceId);
        sendJson(res, 200, {
          ok: true,
          instance: instanceId,
          skills: (await skillStore.list()).map(skillSummary),
          recording: active ? { ...skillSummary(active.skill), codebook: active.skill.codebook } : null,
        });
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase().replace(/-/g, '_');
      try {
        if (action === 'start') {
          const started = await skillRecorder.start(instanceId, {
            name: body.name || body.skillName,
            id: body.skillId || body.id,
            package: body.packageName || body.package,
            description: body.description,
            target: body.targetCode || body.target,
            codebook: body.codebook,
          });
          sendJson(res, 200, { ok: true, action, recording: started });
          return;
        }
        if (action === 'stop') {
          const saved = await skillRecorder.stop(instanceId, {
            name: body.name || body.skillName,
            package: body.packageName || body.package,
            description: body.description,
          });
          sendJson(res, 200, { ok: true, action, skill: skillSummary(saved), result: saved });
          return;
        }
        if (action === 'cancel') {
          const cancelled = skillRecorder.cancel(instanceId);
          sendJson(res, 200, { ok: true, action, cancelled });
          return;
        }
        if (action === 'save') {
          const source = body.skill && typeof body.skill === 'object' ? { ...body.skill } : { ...body };
          if (!source.id && body.skillId) source.id = body.skillId;
          if (!source.name && body.skillName) source.name = body.skillName;
          delete source.action;
          const saved = await skillStore.save(normalizeSkill(source));
          sendJson(res, 200, { ok: true, action, skill: skillSummary(saved), result: saved });
          return;
        }
        if (action === 'get') {
          const id = String(body.skillId || body.id || '').trim();
          if (!id) throw new Error('get requires skillId');
          const skill = await skillStore.get(id);
          if (!skill) throw new Error(`unknown Skill: ${id}`);
          sendJson(res, 200, { ok: true, action, result: skill });
          return;
        }
        if (action === 'delete') {
          const id = String(body.skillId || body.id || '').trim();
          if (!id) throw new Error('delete requires skillId');
          const removed = await skillStore.remove(id);
          sendJson(res, 200, { ok: true, action, removed });
          return;
        }
        if (action === 'codebook') {
          const id = String(body.skillId || body.id || '').trim();
          if (!id) throw new Error('codebook requires skillId (or use /apk-vm/controls while recording)');
          const skill = await skillStore.get(id);
          if (!skill) throw new Error(`unknown Skill: ${id}`);
          skill.codebook = normalizeCodebook(body.codebook || {});
          const saved = await skillStore.save(skill);
          sendJson(res, 200, { ok: true, action, skill: skillSummary(saved), codebook: saved.codebook });
          return;
        }
        if (action === 'run') {
          const id = String(body.skillId || body.id || '').trim();
          if (!id) throw new Error('run requires skillId');
          const skill = await skillStore.get(id);
          if (!skill) throw new Error(`unknown Skill: ${id}`);
          const api = apiFactory();
          await ensureToolApiReady(api, 'skill_run');
          const result = await runSkill(skill, api, {
            speed: body.speed,
            untilCode: body.untilCode || body.targetCode,
            variables: body.variables,
            dryRun: body.dryRun === true,
            timeoutMs: body.timeoutMs,
            package: body.packageName || body.package,
          });
          sendJson(res, 200, { ok: true, action, result });
          return;
        }
        throw new Error(`unsupported Skill action: ${action || '(missing)'}`);
      } catch (error) {
        sendJson(res, 400, {
          ok: false,
          error: error && error.message ? error.message : String(error),
          code: error && error.code ? error.code : null,
          candidates: error && error.candidates ? error.candidates : [],
          stepsRun: error && error.stepsRun,
          stepIndex: error && error.stepIndex,
          events: error && error.events ? error.events : [],
        });
      }
    }

    register('/apk-vm/flows', async (req, res) => {
      await handleFlowRequest(req, res, 'default', async (payload) => {
        const status = await vm.status();
        if (!isReady(status)) throw new Error(`VM is not ready (state: ${status.state})`);
        return vm.input(payload);
      });
    });

    register('/apk-vm/skills', async (req, res) => {
      await handleSkillsRequest(req, res, 'default', () => defaultToolApi());
    });

    register('/apk-vm/controls', async (req, res) => {
      await handleControlRequest(req, res, 'default', () => defaultToolApi());
    });

    register('/apk-vm/storage', async (req, res) => {
      const known = () => {
        const names = new Set();
        if (vm.avdName) names.add(vm.avdName);
        if (instanceManager) {
          for (const item of instanceManager.list()) if (item.avdName) names.add(item.avdName);
        }
        return [...names];
      };
      const active = () => {
        const names = new Set();
        if (vm.avdName && ['ready', 'booting', 'starting'].includes(vm._state)) names.add(vm.avdName);
        if (instanceManager) {
          for (const item of instanceManager.list()) {
            if (item.avdName && ['ready', 'booting', 'starting'].includes(item.state)) names.add(item.avdName);
          }
        }
        return [...names];
      };
      if (req.method === 'GET') {
        try {
          sendJson(
            res,
            200,
            await collectStorage({
              sdkRoot: storageSdkRoot(),
              avdRoot: avdRoot || undefined,
              knownAvds: known(),
              activeAvds: active(),
            }),
          );
        } catch (error) {
          sendError(res, 500, error.message);
        }
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      try {
        let result;
        if (action === 'temp') {
          result = await cleanTempFiles();
        } else if (action === 'snapshots') {
          if (body.confirm !== true) throw new Error('snapshot cleanup requires confirm:true');
          const name = String(body.avdName || vm.avdName || 'dsh_apk');
          if (active().includes(name)) throw new Error(`AVD ${name} is active; stop it before deleting snapshots`);
          result = await cleanSnapshots({ avdName: name, avdRoot: avdRoot || undefined });
        } else if (action === 'orphan-avds') {
          if (body.confirm !== true) throw new Error('orphan AVD cleanup requires confirm:true');
          result = await cleanOrphanAvds({ knownAvds: known(), activeAvds: active(), avdRoot: avdRoot || undefined });
        } else if (action === 'corrupt-snapshots') {
          if (body.confirm !== true) throw new Error('corrupt snapshot cleanup requires confirm:true');
          result = await cleanCorruptSnapshots({ activeAvds: active(), avdRoot: avdRoot || undefined });
        } else if (action === 'crash-dumps') {
          if (body.confirm !== true) throw new Error('crash dump cleanup requires confirm:true');
          result = await cleanCrashDumps();
        } else if (action === 'compress-avd' || action === 'decompress-avd') {
          result = await compactAvdFolder({
            avdRoot: avdRoot || undefined,
            decompress: action === 'decompress-avd',
          });
        } else if (action === 'compact-userdata') {
          if (body.confirm !== true) throw new Error('userdata overlay compaction requires confirm:true');
          result = await compactUserdataForPlugin(instanceManager, cfg, avdRoot || undefined, { compress: body.compress === true });
        } else if (action === 'build-shared-base') {
          if (body.confirm !== true) throw new Error('building the shared userdata base requires confirm:true');
          result = await buildSharedUserdataBaseForPlugin(instanceManager, cfg, avdRoot || undefined, body.instance || "default");
        } else {
          throw new Error(`unsupported storage action: ${action || '(missing)'}`);
        }
        sendJson(res, 200, result);
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/state', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET only');
        return;
      }
      const body = await stateBody();
      sendJson(res, 200, body);
      maybeAutoSetup('state');
    });

    register('/apk-vm/version', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET only');
        return;
      }
      const force = requestQuery(req).get('force') === '1';
      try {
        const value = await checkPluginVersion(force);
        sendJson(res, 200, { ok: true, value });
      } catch (error) {
        sendJson(res, 200, { ok: true, value: { ...pluginUpdateState, failed: true, error: String(error && error.message || error) } });
      }
    });

    register('/apk-vm/settings', async (req, res) => {
      if (req.method === 'GET' || req.method === 'HEAD') {
        sendJson(res, 200, collectPluginSettings());
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      try {
        const body = await readJsonBody(req);
        const patch = body && typeof body === 'object' && body.patch && typeof body.patch === 'object' ? body.patch : body;
        const clean = validatePluginSettingsPatch(patch);
        const currentValues = loadPluginSettings(pluginSettingsFile).values || {};
        const values = { ...currentValues, ...clean };
        if (!savePluginSettings(pluginSettingsFile, values)) throw new Error('could not persist plugin settings');
        const { applied, pendingRestart } = applyPluginRuntimeSettings(clean);
        sendJson(res, 200, {
          ok: true,
          value: {
            saved: Object.keys(clean),
            applied,
            pendingRestart,
            restartRequired: pendingRestart.length > 0,
            hotKeys: [...HOT_SETTING_KEYS],
            settings: collectPluginSettings(),
          },
        });
      } catch (error) {
        sendJson(res, 400, { ok: false, error: String(error && error.message || error) });
      }
    });

    register('/apk-vm/setup', async (req, res) => {
      if (req.method === 'GET') {
        const url = new URL(req.url || '/', 'http://localhost');
        const report = await loadSetup(url.searchParams.get('force') === '1');
        sendJson(res, 200, { ...report, autoSetup: activeAutoSetup().status(), autoSetupEnabled });
        maybeAutoSetup('setup');
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      if (action === 'auto-setup') {
        if (!autoSetupEnabled && body.confirmDownload !== true) {
          sendError(res, 403, 'automatic environment setup is disabled; set autoSetup: true or pass confirmDownload: true');
          return;
        }
        if (!autoSetupEnabled && !autoSetupOverride) autoSetupOverride = buildAutoSetup(true);
        const runner = activeAutoSetup();
        // Do not await: a full JDK + SDK download can take minutes. The caller
        // polls /apk-vm/state (or GET /apk-vm/setup) for progress.
        void runner.start('api').catch(() => {});
        sendJson(res, 200, { ok: true, autoSetup: runner.status() });
        return;
      }
      if (action === 'cancel-auto-setup') {
        const runner = activeAutoSetup();
        runner.cancel();
        sendJson(res, 200, { ok: true, autoSetup: runner.status() });
        return;
      }
      if (action === 'refresh') {
        sendJson(res, 200, { ok: true, setup: await loadSetup(true) });
        return;
      }
      if (action === 'create-avd') {
        const result = await createAvd({
          sdkRoot: cfg.sdkRoot || undefined,
          jdkRoot: configuredJdkRoot,
          emulatorPath: cfg.emulatorPath || undefined,
          avdName: body.avdName || cfg.avdName || 'dsh_apk',
          avdHome: avdRoot || undefined,
          systemImage: systemImage,
        });
        setupCache = null;
        sendJson(res, 200, { ok: result.ok === true, action, result });
        return;
      }
      if (action === 'install-image') {
        if (cfg.allowSetupDownloads !== true && body.confirmDownload !== true) {
          sendError(res, 403, 'downloading Android system images is disabled; set allowSetupDownloads: true to enable it');
          return;
        }
        const result = await installSystemImage({
          sdkRoot: cfg.sdkRoot || undefined,
          jdkRoot: configuredJdkRoot,
          systemImage: systemImage,
          acceptLicenses: true,
          ...provisionNetworkOptions(),
        });
        setupCache = null;
        sendJson(res, 200, { ok: result.ok === true, action, result });
        return;
      }
      if (action === 'install-tools') {
        if (cfg.allowSetupDownloads !== true && body.confirmDownload !== true) {
          sendError(res, 403, 'downloading Android SDK components is disabled; set allowSetupDownloads: true to enable it');
          return;
        }
        const image = String(systemImage);
        const apiLevel = (image.split(';')[1] || 'android-34').replace(/^android-/, '');
        const packages = Array.isArray(body.packages) && body.packages.length
          ? body.packages
          : ['platform-tools', 'emulator', `build-tools;${apiLevel}.0.0`, `platforms;android-${apiLevel}`];
        const result = await installSdkPackages({
          sdkRoot: cfg.sdkRoot || undefined,
          jdkRoot: configuredJdkRoot,
          packages,
          acceptLicenses: true,
          ...provisionNetworkOptions(),
        });
        setupCache = null;
        sendJson(res, 200, { ok: result.ok === true, action, result });
        return;
      }
      if (action === 'bootstrap-sdk') {
        if (cfg.allowSetupDownloads !== true && body.confirmDownload !== true) {
          sendError(res, 403, 'downloading Android SDK components is disabled; set allowSetupDownloads: true to enable it');
          return;
        }
        const result = await bootstrapSdk({
          sdkRoot: cfg.sdkRoot || undefined,
          jdkRoot: configuredJdkRoot,
          packages: Array.isArray(body.packages) ? body.packages : undefined,
          acceptLicenses: true,
          ...provisionNetworkOptions(),
        });
        setupCache = null;
        sendJson(res, 200, { ok: result.ok === true, action, result });
        return;
      }
      sendError(res, 400, `unsupported setup action: ${action || '(missing)'}`);
    });

    const handleBindingsRequest = async (req, res) => {
      if (!instanceManager) {
        sendJson(res, 503, { ok: false, error: 'multi-instance support is disabled; bindings are unavailable' });
        return;
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        const query = requestQuery(req);
        const instanceId = String(query.get('instanceId') || query.get('id') || 'default');
        sendJson(res, 200, {
          ok: true,
          instanceId,
          current: instanceManager.ownerInfo(instanceId),
          default: instanceManager.ownerInfo('default'),
          bindings: instanceManager.ownerList(),
        });
        return;
      }
      if (req.method !== 'POST') {
        sendJson(res, 405, { ok: false, error: 'GET or POST only' });
        return;
      }
      let body = {};
      try {
        body = await readJsonBody(req);
      } catch {
        body = {};
      }
      const action = String(body.action || 'bind').toLowerCase();
      const instanceId = String(body.instanceId || body.id || requestQuery(req).get('instanceId') || 'default');
      const sessionId = normalizeSessionId(body.sessionId || requestSessionId(req) || '');
      const owner = sessionId
        ? {
            key: sessionId,
            sessionId,
            scope: 'session',
            label: body.ownerLabel || body.label || sessionId,
            role: isLocalAdmin(req) ? 'admin' : 'user',
            source: 'panel',
          }
        : null;
      const force = body.force === true || takeoverRequested(req);
      try {
        if (action === 'bind' || action === 'claim') {
          if (!owner) throw new BindingError(instanceId, 'vm-expired', 'bind requires a session id (x-apk-vm-session)');
          const result = instanceManager.claimOwner(instanceId, owner, { force });
          recordOwnershipAction(result.previous ? 'takeover' : 'bind', instanceId, owner, result.previous || null);
          sendJson(res, 200, { ok: true, value: { action: 'bind', instanceId, binding: instanceManager.ownerInfo(instanceId), previous: result.previous || null } });
          return;
        }
        if (action === 'release') {
          const released = instanceManager.releaseOwner(instanceId, owner, { force: force || isLocalAdmin(req) });
          recordOwnershipAction('release', instanceId, owner, released || null);
          sendJson(res, 200, { ok: true, value: { action: 'release', instanceId, binding: null, previous: released || null } });
          return;
        }
        if (action === 'takeover') {
          if (!owner) throw new BindingError(instanceId, 'vm-bound', 'takeover requires a session id (x-apk-vm-session)');
          const result = instanceManager.claimOwner(instanceId, owner, { force: true });
          recordOwnershipAction('takeover', instanceId, owner, result.previous || null);
          sendJson(res, 200, { ok: true, value: { action: 'takeover', instanceId, binding: instanceManager.ownerInfo(instanceId), previous: result.previous || null } });
          return;
        }
        if (action === 'lock') {
          instanceManager.lockOwner(instanceId, owner, { force: false });
          recordOwnershipAction('lock', instanceId, owner, instanceManager.ownerInfo(instanceId));
          sendJson(res, 200, { ok: true, value: { action: 'lock', instanceId, binding: instanceManager.ownerInfo(instanceId) } });
          return;
        }
        if (action === 'unlock') {
          instanceManager.unlockOwner(instanceId, owner, { force: isLocalAdmin(req) });
          recordOwnershipAction('unlock', instanceId, owner, instanceManager.ownerInfo(instanceId));
          sendJson(res, 200, { ok: true, value: { action: 'unlock', instanceId, binding: instanceManager.ownerInfo(instanceId) } });
          return;
        }
        sendJson(res, 400, { ok: false, error: `unsupported bindings action: ${action}` });
      } catch (error) {
        sendBindingFailure(res, error);
      }
    };
    register('/apk-vm/bindings', handleBindingsRequest);
    register('/apk-vm/ownership', handleBindingsRequest);

    register('/apk-vm/instances', async (req, res) => {
      if (!instanceManager) {
        sendError(res, 503, 'multi-instance support is disabled');
        return;
      }
      if (req.method === 'GET') {
        const defaultStatus = await vm.status();
        const defaultOwnerInfo = instanceManager ? instanceManager.ownerInfo('default') : null;
        if (instanceManager) {
          for (const instance of instanceManager.instances.values()) {
            try {
              ensureExtraRouteSet(instance.id);
            } catch {
              /* route registration is best effort */
            }
          }
        }
        sendJson(res, 200, {
          ok: true,
          maxInstances: instanceManager.maxInstances,
          instances: [
            {
              id: 'default',
              kind: 'default',
              avdName: defaultStatus.avd || vm.avdName || null,
              name: instanceManager ? instanceManager.nameFor('default', defaultStatus.avd || vm.avdName) : defaultStatus.avd || vm.avdName || null,
              port: vm.port || null,
              state: defaultStatus.state,
              serial: defaultStatus.serial || null,
              root: defaultStatus.root === true,
              apk: snapshotApk(),
              binding: defaultOwnerInfo,
              lastUsedAt: null,
              idleMs: null,
              videoClients: null,
            },
            ...instanceManager.list(),
          ],
        });
        return;
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        try {
          if (body && (body.action === 'rename' || body.rename !== undefined)) {
            const target = String(body.rename !== undefined && body.rename !== true ? body.rename : body.instance || 'default');
            const renamed = await instanceManager.rename(target, body.name);
            if (!renamed.ok) throw new Error(renamed.error || 'rename failed');
            sendJson(res, 200, { ok: true, instance: renamed.id, name: renamed.name, previous: renamed.previous || null });
            return;
          }
          const instance = await instanceManager.create({ name: body.name });
          registerInstanceRoutes?.(instance.id);
          const sessionId = normalizeSessionId(body.sessionId || requestSessionId(req) || '');
          if (sessionId) {
            instanceManager.claimOwner(instance.id, {
              key: sessionId,
              sessionId,
              scope: 'session',
              label: body.ownerLabel || body.label || sessionId,
              role: isLocalAdmin(req) ? 'admin' : 'user',
              source: 'panel',
            }, { force: body.force === true });
          }
          if (body.start === true) void instance.start();
          sendJson(res, 201, {
            ok: true,
            instance: {
              id: instance.id,
              kind: 'extra',
              avdName: instance.avdName,
              port: instance.port,
              state: instance.vm.state,
              serial: instance.vm._serialActive || null,
              binding: instanceManager.ownerInfo(instance.id),
            },
            maxInstances: instanceManager.maxInstances,
          });
        } catch (error) {
          sendError(res, error.status === 409 ? 409 : 400, error.message);
        }
        return;
      }
      sendError(res, 405, 'GET or POST only');
    });

    async function handleExtraRequest(req, res, forcedId, forcedRest) {
      if (!instanceManager) {
        sendError(res, 503, 'multi-instance support is disabled');
        return;
      }
      const url = new URL(req.url || '/', 'http://localhost');
      const id = String(forcedId || '');
      const rest = String(forcedRest || '');
      const instance = instanceManager.get(id);
      if (!instance) {
        sendError(res, 404, `unknown instance: ${id || '(missing)'}`);
        return;
      }
      if (req.method === 'POST' && !assertHttpOwner(req, res, id)) return;
      const ready = async () => {
        const status = await instance.status();
        if (status.state !== 'ready') {
          sendJson(res, 409, { ok: false, error: `instance ${id} is not ready (state: ${status.state})` });
          return false;
        }
        return true;
      };
      const instanceState = async () => {
        const status = await instance.status();
        let display = null;
        if (status.state === 'ready') {
          try {
            display = await instance.vm.screenSize();
          } catch {
            display = null;
          }
        }
        return {
          ok: true,
          pluginVersion: PLUGIN_VERSION,
          instance: { id: instance.id, kind: 'extra', avdName: instance.avdName, port: instance.port },
          vm: {
            state: status.state,
            serial: status.serial || null,
            avd: instance.avdName,
            bootMs: status.bootMs ?? null,
            bootKind: status.bootKind || null,
            quickBoot: true,
            snapshotName: instance.vm.snapshotName,
            snapshotAvailable: Boolean(instance.vm._snapshotPresent()),
            gpuMode: instance.vm.gpuMode,
            accel: instance.vm.accel?.available === false ? 'software' : 'hardware',
            root: status.root === true,
            debugPrepared: status.debugPrepared === true,
            error: status.error || null,
            logTail: Array.isArray(status.logTail) ? status.logTail.slice(-40) : [],
          },
          screen: display ? { width: display.width, height: display.height } : null,
          apk: instance.snapshotApk(),
          installing: Boolean(instance.installInFlight),
          origin: serverOrigin,
          stream: { fps: 2, hostFps: null, h264: instance.videoStatus ? instance.videoStatus() : { enabled: false, active: false, clients: 0, maxFps: 0 } },
          armTranslation: (() => {
            const identity = instance.vm && instance.vm._identity ? instance.vm._identity : null;
            return {
              enabled: armTranslation,
              systemImage,
              guestArmTranslation: Boolean(identity && identity.armTranslation),
              abilist: identity && Array.isArray(identity.abilist) ? identity.abilist : [],
              nativeBridge: (identity && identity.nativeBridge) || null,
            };
          })(),
        };
      };

      if (!rest) {
        if (req.method === 'DELETE') {
          const confirmed = url.searchParams.get('confirm') === '1' || url.searchParams.get('confirm') === 'true';
          if (!confirmed) {
            sendError(res, 400, `destroying instance ${id} requires ?confirm=1 (the instance AVD and its data are deleted)`);
            return;
          }
          await instanceManager.destroy(id);
          disposeInstanceRoutes?.(id);
          sendJson(res, 200, { ok: true, id, destroyed: true });
          return;
        }
        if (req.method === 'GET') {
          sendJson(res, 200, await instanceState());
          return;
        }
        sendError(res, 405, 'GET or DELETE only');
        return;
      }
      if (rest === 'state' && req.method === 'GET') {
        sendJson(res, 200, await instanceState());
        return;
      }
      if (rest === 'frame' && (req.method === 'GET' || req.method === 'HEAD')) {
        if (!(await ready())) return;
        const png = await instance.framePng();
        res.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': png.length,
          'Cache-Control': 'no-store, no-cache, must-revalidate',
          'X-Content-Type-Options': 'nosniff',
        });
        if (req.method === 'HEAD') res.end();
        else res.end(png);
        return;
      }
      if (rest === 'vm' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const action = String(body.action || '').toLowerCase();
        if (action === 'start' || action === 'warm') {
          void instance.start();
          sendJson(res, 202, { ok: true, action, accepted: true, instance: id });
          return;
        }
        if (action === 'stop') {
          const snapshot = await instance.stop();
          sendJson(res, 200, { ok: true, action, vm: snapshot, instance: id });
          return;
        }
        if (action === 'restart') {
          void instance.restart();
          sendJson(res, 202, { ok: true, action, accepted: true, instance: id });
          return;
        }
        if (action === 'snapshot') {
          sendJson(res, 200, { ok: true, action, ...(await instance.saveSnapshot(body.name)) });
          return;
        }
        sendError(res, 400, `unsupported action: ${action || '(missing)'}`);
        return;
      }
      if (rest === 'input' && req.method === 'POST') {
        if (!(await ready())) return;
        const body = await readJsonBody(req);
        flowRecorder.record(id, body);
        await instance.input(body);
        sendJson(res, 200, { ok: true });
        return;
      }
      if (rest === 'flows') {
        await handleFlowRequest(req, res, id, async (payload) => {
          const status = await instance.status();
          if (status.state !== 'ready') throw new Error(`instance ${id} is not ready (state: ${status.state})`);
          return instance.input(payload);
        });
        return;
      }
      if (rest === 'skills') {
        await handleSkillsRequest(req, res, id, () => extraToolApi(instance));
        return;
      }
      if (rest === 'controls') {
        await handleControlRequest(req, res, id, () => extraToolApi(instance));
        return;
      }
      if (rest === 'snapshots') {
        if (req.method === 'GET') {
          sendJson(res, 200, instance.vm.listNamedSnapshots());
          return;
        }
        if (req.method !== 'POST') {
          sendError(res, 405, 'GET or POST only');
          return;
        }
        const body = await readJsonBody(req);
        const action = String(body.action || '').toLowerCase();
        try {
          if (action === 'save') sendJson(res, 200, await instance.vm.saveNamedSnapshot(body.name));
          else if (action === 'load') sendJson(res, 200, await instance.vm.loadNamedSnapshot(body.name));
          else if (action === 'delete') sendJson(res, 200, await instance.vm.deleteNamedSnapshot(body.name));
          else throw new Error(`unsupported snapshot action: ${action || '(missing)'}`);
        } catch (error) {
          sendError(res, 400, error.message);
        }
        return;
      }
      if (rest === 'network') {
        if (!(await ready())) return;
        if (req.method === 'GET') {
          sendJson(res, 200, await instance.vm.networkInfo());
          return;
        }
        if (req.method !== 'POST') {
          sendError(res, 405, 'GET or POST only');
          return;
        }
        const body = await readJsonBody(req);
        const action = String(body.action || '').toLowerCase();
        try {
          let result;
          if (action === 'mode') result = instance.vm.setNetworkMode(body.mode);
          else if (action === 'dns') result = await instance.vm.setDnsServers(body.servers);
          else if (action === 'hosts') result = await instance.vm.setHosts(body.entries);
          else if (action === 'test') result = await instance.vm.testNetwork(body);
          else if (action === 'validate') result = await instance.vm.networkValidation();
          else if (action === 'pcap') result = instance.vm.setTcpdumpPath(body.path);
          else if (action === 'forward-add') result = await instance.vm.addPortForward(body.localPort, body.remotePort, { shared: body.shared === true });
          else if (action === 'forward-remove') result = await instance.vm.removePortForward(body.localPort);
          else if (action === 'reverse-add') result = await instance.vm.addReverse(body.localPort, body.hostPort || body.remotePort);
          else if (action === 'reverse-remove') result = await instance.vm.removeReverse(body.localPort);
          else if (action === 'reverse-list') result = { ok: true, reverses: instance.vm.listReverseForwards() };
          else throw new Error(`unsupported network action: ${action || '(missing)'}`);
          sendJson(res, 200, result);
        } catch (error) {
          sendError(res, 400, error.message);
        }
        return;
      }
      if (rest === 'network/pcap') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          sendError(res, 405, 'GET or HEAD only');
          return;
        }
        const tcpdumpPath = instance.vm.tcpdumpPath;
        if (!tcpdumpPath || !existsSync(tcpdumpPath)) {
          sendError(res, 404, 'pcap capture is not configured or has no file yet');
          return;
        }
        const stat = await fsp.stat(tcpdumpPath);
        res.writeHead(200, {
          'Content-Type': 'application/vnd.tcpdump.pcap',
          'Content-Length': stat.size,
          'Cache-Control': 'no-store',
          'Content-Disposition': `attachment; filename="${path.basename(tcpdumpPath)}"`,
        });
        if (req.method === 'HEAD') res.end();
        else createReadStream(tcpdumpPath).pipe(res);
        return;
      }
      if (rest === 'touch' && req.method === 'POST') {
        const body = await readJsonBody(req);
        const action = String(body.action || '').toLowerCase();
        if (!['down', 'move', 'up', 'cancel'].includes(action)) {
          sendError(res, 400, 'action must be down|move|up|cancel');
          return;
        }
        await instance.sendTouch({ action, pointerId: body.pointerId, x: body.x, y: body.y });
        sendJson(res, 200, { ok: true });
        return;
      }
      if (rest === 'clipboard' && (req.method === 'GET' || req.method === 'POST')) {
        if (req.method === 'GET') {
          try {
            sendJson(res, 200, { ok: true, text: await instance.getClipboard() });
          } catch (error) {
            sendError(res, 504, error && error.message ? error.message : String(error));
          }
          return;
        }
        const body = await readJsonBody(req);
        if (typeof body.text !== 'string') {
          sendError(res, 400, 'text must be a string');
          return;
        }
        const result = await instance.setClipboard(body.text, body.paste === true);
        sendJson(res, 200, { ok: true, ...result });
        return;
      }
      if (rest === 'install' && req.method === 'POST') {
        if (!(await ready())) return;
        const body = await readJsonBody(req);
        const apkPath = resolveApkPath(body.path, rootsFor());
        const meta = await instance.installApk(apkPath);
        rememberInstalledApp(apkPath, meta, instance.id);
        sendJson(res, 200, { ok: true, ...meta });
        return;
      }
      if (rest === 'upload' && req.method === 'POST') {
        if (!(await ready())) return;
        let name = 'upload.apk';
        try {
          name = decodeURIComponent(String(req.headers['x-apk-name'] || 'upload.apk'));
        } catch {
          name = 'upload.apk';
        }
        name = path.basename(name).replace(/[^A-Za-z0-9._-]+/g, '_') || 'upload.apk';
        if (!/\.(?:apk|aab)$/i.test(name)) name += '.apk';
        const data = await readRawBody(req, UPLOAD_LIMIT_BYTES);
        if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) {
          sendError(res, 400, 'uploaded file is not a ZIP/APK');
          return;
        }
        const dir = await prepareUploadDir();
        const target = path.join(dir, `${Date.now()}-${randomUUID().slice(0, 8)}-${name}`);
        await fsp.writeFile(target, data);
        const meta = await instance.installApk(target);
        const archived = await persistUploadedApk(target, meta);
        rememberInstalledApp(archived || target, meta, instance.id);
        sendJson(res, 200, { ok: true, ...meta, upload: { fileName: name, bytes: data.length } });
        return;
      }
      if (rest.startsWith('debug/')) {
        const op = rest.slice('debug/'.length);
        if (op === 'info' && req.method === 'GET') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.deviceInfo());
          return;
        }
        if (op === 'shell' && req.method === 'POST') {
          if (!(await ready())) return;
          const body = await readJsonBody(req);
          sendJson(res, 200, await instance.shell(body.command, { timeoutMs: body.timeoutMs, root: body.root !== false }));
          return;
        }
        if (op === 'logcat' && req.method === 'GET') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.logcat({ lines: url.searchParams.get('lines'), filter: url.searchParams.get('filter') || '', buffer: url.searchParams.get('buffer') || '' }));
          return;
        }
        if (op === 'prop') {
          if (!(await ready())) return;
          if (req.method === 'GET') {
            sendJson(res, 200, await instance.getprop(url.searchParams.get('name') || ''));
            return;
          }
          if (req.method === 'POST') {
            const body = await readJsonBody(req);
            sendJson(res, 200, await instance.setprop(body.name, body.value));
            return;
          }
        }
        if (op === 'packages' && req.method === 'GET') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.listPackages({ thirdPartyOnly: url.searchParams.get('all') !== '1' }));
          return;
        }
        if (op === 'root' && req.method === 'POST') {
          if (!(await ready())) return;
          sendJson(res, 200, { ok: await instance.ensureRoot(), root: instance.vm._root === true });
          return;
        }
        if (op === 'rotate' && req.method === 'POST') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.rotate((await readJsonBody(req)).orientation || 'landscape'));
          return;
        }
        if (op === 'ui' && req.method === 'GET') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.uiDump());
          return;
        }
        if (op === 'inspect' && req.method === 'GET') {
          if (!(await ready())) return;
          const dump = await instance.uiDump();
          let screen = null;
          try {
            screen = await instance.vm.screenSize();
          } catch {
            screen = null;
          }
          sendJson(res, 200, buildInspectorPayload(dump, screen));
          return;
        }
        if (op === 'proxy' && ['GET', 'POST', 'DELETE'].includes(req.method)) {
          if (!(await ready())) return;
          try {
            if (req.method === 'GET') sendJson(res, 200, await instance.vm.getProxy());
            else if (req.method === 'DELETE') sendJson(res, 200, await instance.vm.setProxy({ enabled: false }));
            else sendJson(res, 200, await instance.vm.setProxy(await readJsonBody(req)));
          } catch (error) {
            sendError(res, 400, error.message);
          }
          return;
        }
        if (op === 'ca' && req.method === 'POST') {
          if (!(await ready())) return;
          try {
            const body = await readJsonBody(req);
            sendJson(res, 200, await instance.vm.installCaCertificate(body.path));
          } catch (error) {
            sendError(res, 400, error.message);
          }
          return;
        }
        if (op === 'record' && req.method === 'POST') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.screenRecord({ seconds: (await readJsonBody(req)).seconds }));
          return;
        }
        if (op === 'perf' && req.method === 'GET') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.perfSnapshot());
          return;
        }
        if (op === 'screenshot' && req.method === 'GET') {
          if (!(await ready())) return;
          const png = await instance.screenshot();
          res.writeHead(200, {
            'Content-Type': 'image/png',
            'Content-Length': png.length,
            'Cache-Control': 'no-store',
            'Content-Disposition': `attachment; filename="apk-vm-${id}-${Date.now()}.png"`,
          });
          res.end(png);
          return;
        }
        if (op === 'action' && req.method === 'POST') {
          if (!(await ready())) return;
          const body = await readJsonBody(req);
          const action = String(body.action || '').toLowerCase();
          let result;
          if (action === 'force-stop') result = await instance.forceStop(body.packageName);
          else if (action === 'clear-data') result = await instance.clearData(body.packageName);
          else if (action === 'uninstall') result = await instance.uninstall(body.packageName);
          else if (action === 'launch') result = await instance.vm.launchPackage(body.packageName, body.activity);
          else if (action === 'open-url') result = await instance.vm.openUrl(body.url);
          else if (action === 'grant') result = await instance.vm.setPermission(body.packageName, body.permission, true);
          else if (action === 'revoke') result = await instance.vm.setPermission(body.packageName, body.permission, false);
          else {
            sendError(res, 400, `unsupported debug action: ${action || '(missing)'}`);
            return;
          }
          sendJson(res, 200, { ok: result.ok === true, action, result });
          return;
        }
        if (op === 'push' && req.method === 'POST') {
          if (!(await ready())) return;
          const body = await readJsonBody(req);
          const local = resolveDebugLocal(body.localPath, true);
          sendJson(res, 200, await instance.pushFile(local, body.remotePath));
          return;
        }
        if (op === 'pull' && req.method === 'POST') {
          if (!(await ready())) return;
          const body = await readJsonBody(req);
          const local = resolveDebugLocal(body.localPath, false);
          sendJson(res, 200, await instance.pullFile(body.remotePath, local));
          return;
        }
        if (op === 'reboot' && req.method === 'POST') {
          if (!(await ready())) return;
          sendJson(res, 200, await instance.reboot((await readJsonBody(req)).mode || ''));
          return;
        }
        sendError(res, 404, `unsupported extra-instance debug endpoint: ${op}`);
        return;
      }
      sendError(res, 404, `unsupported extra-instance endpoint: ${rest}`);
    }

    const extraRouteDisposers = new Map();
    function ensureExtraRouteSet(id) {
      if (extraRouteDisposers.has(id)) return;
      const suffixes = [
        '',
        'state',
        'frame',
        'vm',
        'input',
        'touch',
        'clipboard',
        'install',
        'upload',
        'debug/info',
        'debug/shell',
        'debug/logcat',
        'debug/prop',
        'debug/packages',
        'debug/root',
        'debug/rotate',
        'debug/ui',
        'debug/inspect',
        'debug/proxy',
        'debug/ca',
        'debug/record',
        'debug/perf',
        'debug/screenshot',
        'debug/action',
        'debug/push',
        'debug/pull',
        'debug/reboot',
        'flows',
        'skills',
        'controls',
        'network',
        'network/pcap',
        'snapshots',
      ];
      const disposers = [];
      for (const suffix of suffixes) {
        const pathname = `/apk-vm/instances/${id}${suffix ? `/${suffix}` : ''}`;
        disposers.push(
          webServer.register({
            kind: 'exact',
            path: pathname,
            auth: 'anonymous',
            handler: wrapHandler(
              (req, res) => handleExtraRequest(req, res, id, suffix),
              (req) =>
                userActivitySpec(
                  suffix ? `/apk-vm/${suffix}` : '/apk-vm/state',
                  req,
                  req._apkvmJsonBody || {},
                  requestQuery(req),
                  id,
                ),
            ),
          }),
        );
      }
      disposers.push(
        webServer.registerUpgrade({
          path: `/apk-vm/instances/${id}/ws`,
          auth: 'anonymous',
          handler: (req, socket, head) => {
            if (!isSameOrigin(req)) {
              try {
                socket.destroy();
              } catch {
                /* ignore */
              }
              return;
            }
            const instance = instanceManager && instanceManager.get(id);
            if (!instance) {
              try {
                socket.destroy();
              } catch {
                /* ignore */
              }
              return;
            }
            const client = acceptWebSocket(req, socket, head);
            if (!client) return;
            instance.handleVideoClient(client);
          },
        }),
      );
      extraRouteDisposers.set(id, disposers);
    }
    function disposeExtraRouteSet(id) {
      const disposers = extraRouteDisposers.get(id);
      if (!disposers) return;
      extraRouteDisposers.delete(id);
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          /* ignore */
        }
      }
    }
    registerInstanceRoutes = ensureExtraRouteSet;
    disposeInstanceRoutes = disposeExtraRouteSet;
    if (instanceManager) {
      for (const instance of instanceManager.instances.values()) ensureExtraRouteSet(instance.id);
    }

    register('/apk-vm/avds', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      const avds = await vm.listAvds();
      sendJson(res, 200, { ok: true, current: vm.avdName, avds });
    });

    register('/apk-vm/avd', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const avds = await vm.listAvds();
      const target = String(body.avdName || '').trim();
      if (!avds.includes(target)) {
        sendError(res, 400, `unknown AVD: ${target || '(missing)'}`);
        return;
      }
      await stopScrcpy();
      const result = await vm.setAvd(target);
      autoStartKicked = true;
      void ensureStarted();
      sendJson(res, 202, { ok: true, action: 'switch-avd', ...result, accepted: true });
    });

    register('/apk-vm/client-report', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
      lastClientReport = {
        version: text(body.version, 40),
        mode: text(body.mode, 20),
        webCodecs: body.webCodecs === true,
        h264Supported: body.h264Supported === true,
        h264Error: text(body.h264Error, 500),
        codec: text(body.codec, 80),
        decoderError: text(body.decoderError, 500),
        userAgent: text(body.userAgent, 300),
        location: text(body.location, 300),
        receivedAt: Date.now(),
      };
      vm._pushLog(
        `[client] v=${lastClientReport.version} mode=${lastClientReport.mode || '?'} ` +
          `webCodecs=${lastClientReport.webCodecs} h264=${lastClientReport.h264Supported}` +
          (lastClientReport.h264Error ? ` error=${lastClientReport.h264Error}` : ''),
      );
      sendJson(res, 200, { ok: true });
    });

    // ---- Agent activity log ------------------------------------------------
    // One prefix route: the host router matches exact paths literally, and the
    // panel needs /activity, /activity/<id>/shot and /activity/clear.
    const activityPrefix = '/apk-vm/activity';
    disposers.push(
      webServer.register({
        kind: 'prefix',
        path: activityPrefix,
        auth: 'anonymous',
        handler: wrapHandler(async (req, res) => {
          const pathname = new URL(String(req.url || '/'), 'http://localhost').pathname;
          const rest = pathname.slice(activityPrefix.length).replace(/^\/+/, '');
          try {
            if (req.method === 'POST' && rest === 'clear') {
              sendJson(res, 200, { ok: true, action: 'clear', ...(await activityLog.clear()) });
              return;
            }
            if (req.method !== 'GET') {
              sendError(res, 405, 'GET only (POST /apk-vm/activity/clear clears the log)');
              return;
            }
            if (rest === '' || rest === 'list') {
              const query = requestQuery(req);
              const okParam = query.get('ok');
              const page = await activityLog.list({
                limit: query.get('limit') ? Number(query.get('limit')) : undefined,
                beforeId: query.get('beforeId') || undefined,
                action: query.get('action') || undefined,
                instanceId: query.get('instanceId') || undefined,
                source: query.get('source') || undefined,
                ok:
                  okParam === null || okParam === ''
                    ? undefined
                    : okParam === 'true' || okParam === '1',
              });
              sendJson(res, 200, { ok: true, enabled: true, ...page });
              return;
            }
            const shotMatch = /^([A-Za-z0-9_-]{1,128})\/shot$/.exec(rest);
            if (shotMatch) {
              const shot = await activityLog.shot(shotMatch[1]);
              if (!shot) {
                sendError(res, 404, 'activity shot not found');
                return;
              }
              res.writeHead(200, {
                'content-type': shot.mediaType || 'image/png',
                'content-length': shot.buffer.length,
                'cache-control': 'no-store',
                'x-content-type-options': 'nosniff',
              });
              res.end(shot.buffer);
              return;
            }
            const entryMatch = /^([A-Za-z0-9_-]{1,128})$/.exec(rest);
            if (entryMatch) {
              const entry = await activityLog.get(entryMatch[1]);
              if (!entry) {
                sendError(res, 404, 'activity entry not found');
                return;
              }
              sendJson(res, 200, { ok: true, entry });
              return;
            }
            sendError(res, 404, `unknown activity route: /apk-vm/activity/${rest}`);
          } catch (error) {
            sendError(res, 500, `activity log failed: ${(error && error.message) || error}`);
          }
        }),
      }),
    );

    register('/apk-vm/apk-info', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      const url = new URL(req.url || '/', 'http://localhost');
      const apkPath = resolveApkPath(url.searchParams.get('path'), rootsFor());
      const info = await vm.inspectApk(apkPath);
      sendJson(res, 200, { ok: true, path: apkPath, ...info });
    });

    register('/apk-vm/apk-icon', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET or HEAD only');
        return;
      }
      const url = new URL(req.url || '/', 'http://localhost');
      const apkPath = resolveApkPath(url.searchParams.get('path'), rootsFor());
      const icon = await vm.inspectApkIcon(apkPath);
      res.writeHead(200, {
        'content-type': icon.mime,
        'content-length': icon.data.length,
        'cache-control': 'no-store',
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      res.end(icon.data);
    });

    register('/apk-vm/apks', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      const roots = rootsFor();
      const apks = await vm.listApks(roots);
      sendJson(res, 200, { ok: true, roots, apks });
    });

    register('/apk-vm/devices', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      sendJson(res, 200, { ok: true, ...(await vm.listDevices()), vm: await vm.status() });
    });

    register('/apk-vm/device', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const serial = typeof body.serial === 'string' ? body.serial.trim() : '';
      await stopScrcpy();
      if (!serial) {
        await vm.detachDevice();
        frame.at = 0;
        frame.buffer = null;
        sendJson(res, 200, { ok: true, detached: true, vm: await vm.status(), devices: await vm.listDevices() });
        return;
      }
      try {
        await vm.attachDevice(serial);
      } catch (error) {
        sendJson(res, 400, { ok: false, error: error && error.message ? error.message : String(error), devices: await vm.listDevices() });
        return;
      }
      frame.at = 0;
      frame.buffer = null;
      sendJson(res, 200, { ok: true, attached: serial, vm: await vm.status(), devices: await vm.listDevices() });
    });

    // ---------------------------------------------------------------------
    // Virtual camera + microphone settings for the local default VM.
    //
    // The emulator only accepts these flags on (re)launch, so `save` persists
    // the settings and `apply` arms them for the next boot; `restart:true`
    // reboots the default VM immediately.
    // ---------------------------------------------------------------------
    register('/apk-vm/camera', async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, mediaStateBody());
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      try {
        const body = await readJsonBody(req);
        const action = String(body.action || 'save').toLowerCase();
        if (action !== 'save' && action !== 'apply') {
          sendError(res, 400, `unsupported action: ${action}`);
          return;
        }
        const cameraSource =
          body.config && typeof body.config === 'object'
            ? body.config
            : body.camera && typeof body.camera === 'object'
              ? body.camera
              : body;
        mediaSettings.camera = normalizeCameraConfig(cameraSource);
        // Fail fast on missing/unreadable posters: the emulator would otherwise only print a
        // cryptic -virtualscene-poster error on the next (re)launch. Checked here so both
        // `save` and `apply` report the offending poster path.
        for (const poster of mediaSettings.camera.posters) {
          const checked = await checkPosterFile(poster.path);
          if (!checked || checked.ok !== true) {
            throw new Error(`camera poster "${poster.name}" is unavailable: ${(checked && checked.reason) || 'unknown error'}`);
          }
        }
        const saved = await persistMediaSettings();
        if (!saved.ok) throw new Error(saved.error);
        const applied = action === 'apply';
        if (applied) applyMediaSettingsToDefaultVm();
        const restarted = applied && body.restart === true;
        if (restarted) await restartDefaultVmForMedia();
        sendJson(res, 200, { ...mediaStateBody(), saved: true, applied, restarted });
      } catch (error) {
        sendError(res, 400, error && error.message ? error.message : String(error));
      }
    });

    register('/apk-vm/mic', async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, mediaStateBody());
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      try {
        const body = await readJsonBody(req);
        const action = String(body.action || 'save').toLowerCase();
        if (action !== 'save' && action !== 'apply') {
          sendError(res, 400, `unsupported action: ${action}`);
          return;
        }
        const micSource =
          body.config && typeof body.config === 'object'
            ? body.config
            : body.mic && typeof body.mic === 'object'
              ? body.mic
              : body;
        mediaSettings.mic = normalizeMicConfig(micSource);
        const saved = await persistMediaSettings();
        if (!saved.ok) throw new Error(saved.error);
        const applied = action === 'apply';
        if (applied) applyMediaSettingsToDefaultVm();
        const restarted = applied && body.restart === true;
        if (restarted) await restartDefaultVmForMedia();
        const warnings = [];
        if (!applied && mediaSettings.mic.mode === 'file' && process.platform === 'win32') {
          warnings.push('file-loop microphone input is only available on Linux/remote PulseAudio hosts; use host passthrough or an OBS/VB-Audio device on Windows');
        }
        if (applied && mediaSettings.mic.mode === 'file' && process.platform === 'win32') {
          warnings.push('file-loop microphone input is only available on Linux/remote PulseAudio hosts; use host passthrough or an OBS/VB-Audio device on Windows');
        }
        sendJson(res, 200, { ...mediaStateBody(), saved: true, applied, restarted, warnings });
      } catch (error) {
        sendError(res, 400, error && error.message ? error.message : String(error));
      }
    });

    // ---------------------------------------------------------------------
    // Remote VM hosts over SSH.
    //
    // Every session is one SSH tunnel to a remote emulator's adb port plus one
    // remote instance registered in the same list as local extras. With
    // `launch` the fixed headless emulator command starts over SSH first; the
    // virtual camera posters and the virtual microphone payload travel with it.
    // Profiles are stored in <profile>/.apk-vm/remote-profiles.json (no keys).
    // ---------------------------------------------------------------------
    register('/apk-vm/remote', async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, await remoteState());
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || 'connect').toLowerCase();
      try {
        if (action === 'status') {
          sendJson(res, 200, await remoteState());
          return;
        }
        if (action === 'save-profile') {
          const saved = await remoteManager.saveProfile(
            body.profile && typeof body.profile === 'object' ? body.profile : body,
            { id: body.id, name: body.name },
          );
          sendJson(res, 200, { ...(await remoteState()), saved: true, profileFile: saved.file });
          return;
        }
        if (action === 'forget-profile') {
          let removed = [];
          if (body.id) {
            const out = await remoteManager.forgetProfile(String(body.id));
            removed = out.removed || [];
          } else {
            const listed = await remoteManager.listProfiles().catch(() => ({ profiles: [] }));
            const profiles = Array.isArray(listed && listed.profiles) ? listed.profiles : [];
            for (const profile of profiles) {
              const out = await remoteManager.forgetProfile(String(profile.id));
              removed = removed.concat(out.removed || []);
            }
          }
          sendJson(res, 200, { ...(await remoteState()), saved: false, removed });
          return;
        }
        if (action === 'disconnect' || action === 'remove-session') {
          const sessions = await remoteManager.list();
          const ids = body.id ? [String(body.id)] : (sessions || []).map((session) => session.id);
          const removed = [];
          for (const sessionId of ids) {
            removed.push(action === 'remove-session'
              ? await remoteManager.removeSession(sessionId, { killRemote: body.stopEmulator === true })
              : await remoteManager.disconnectSession(sessionId, { killRemote: body.stopEmulator === true, remove: body.remove === true }));
            if (remoteMicSessions.has(sessionId)) {
              remoteMicSessions.delete(sessionId);
              const session = remoteManager.getSession(sessionId);
              if (session && session.profile) {
                await runSshCommand(session.profile, buildRemoteMicStopCommand(), { timeoutMs: 15000 }).catch(() => {});
              }
            }
          }
          if (body.detachDevice !== false) await vm.detachDevice().catch(() => {});
          frame.buffer = null;
          frame.at = 0;
          sendJson(res, 200, { ...(await remoteState()), detached: true, removed });
          return;
        }
        if (action !== 'connect') throw new Error(`unsupported remote action: ${action}`);

        const profileInput = body.profile && typeof body.profile === 'object'
          ? body.profile
          : (body.profileId ? String(body.profileId) : body);
        let launchConfig = mediaSettings;
        const mediaNotes = [];
        let micPrepared = false;
        let launchPlan = { extraEmulatorArgs: [], enableAudio: false, warnings: [] };
        const launchRequested = body.launch === true;
        if (launchRequested) {
          let profileForUpload = null;
          try {
            const wanted = profileInput && typeof profileInput === 'object' && profileInput.host
              ? profileInput
              : (typeof profileInput === 'string' ? { id: profileInput } : profileInput);
            if (wanted && typeof wanted === 'object' && wanted.host) {
              profileForUpload = normalizeRemoteProfile(wanted);
            } else {
              const wantedId = typeof profileInput === 'string' ? profileInput : (body.profileId || null);
              if (wantedId) {
                const found = await remoteManager.getProfile(String(wantedId));
                if (found && found.ok && found.profile) profileForUpload = normalizeRemoteProfile(found.profile);
              }
            }
          } catch (error) {
            throw new Error(`remote profile is not usable: ${error.message}`);
          }
          if (profileForUpload) {
            const posters = Array.isArray(mediaSettings.camera && mediaSettings.camera.posters)
              ? mediaSettings.camera.posters
              : [];
            const remotePosters = [];
            for (const poster of posters.slice(0, 8)) {
              if (!poster || !poster.path) continue;
              try {
                const name = poster.name || 'poster';
                const rawExtension = (path.extname(poster.path).slice(1) || 'png').toLowerCase();
                const extension = rawExtension === 'jpg' || rawExtension === 'jpeg' ? rawExtension : 'png';
                const remotePath = remotePosterPath(dataRoot, name, extension);
                await uploadToRemote(profileForUpload, poster.path, remotePath);
                remotePosters.push({ name, path: remotePath });
                mediaNotes.push(`uploaded camera poster ${name}`);
              } catch (error) {
                launchPlan.warnings.push(`camera poster upload failed: ${error.message}`);
              }
            }
            if (remotePosters.length) {
              launchConfig = { ...mediaSettings, camera: { ...mediaSettings.camera, posters: remotePosters } };
            }
            const mic = mediaSettings.mic || { mode: 'off' };
            if (mic.mode === 'file' && mic.filePath) {
              try {
                const remoteAudio = remoteAudioPath(dataRoot, path.basename(mic.filePath));
                await uploadToRemote(profileForUpload, mic.filePath, remoteAudio);
                const started = await runSshCommand(profileForUpload, buildRemoteMicStartCommand(remoteAudio), { timeoutMs: 30000 });
                if (!started.ok) throw new Error((started.stderr || started.error || 'ssh command failed').slice(0, 300));
                micPrepared = true;
                mediaNotes.push(`started virtual microphone ${micSourceName(dataRoot)}`);
              } catch (error) {
                launchPlan.warnings.push(`virtual microphone setup failed: ${error.message}`);
              }
            }
          }
          launchPlan = { ...remoteLaunchMedia(launchConfig), warnings: launchPlan.warnings.concat(remoteLaunchMedia(launchConfig).warnings) };
        }
        const created = await remoteManager.createSession({
          profile: profileInput,
          options: {
            launch: launchRequested,
            avdName: body.avdName || undefined,
            consolePort: body.consolePort || undefined,
            remotePort: body.remotePort || undefined,
            localPort: body.localPort || undefined,
            extraEmulatorArgs: launchPlan.extraEmulatorArgs,
            enableAudio: launchPlan.enableAudio,
            attachInBackground: body.attachInBackground !== false,
            connectTimeoutMs: body.connectTimeoutMs || undefined,
          },
        });
        if (body.saveProfile !== false) {
          try {
            await remoteManager.saveProfile(profileInput);
          } catch (error) {
            launchPlan.warnings.push(`could not save the remote profile: ${error.message}`);
          }
        }
        if (micPrepared) remoteMicSessions.add(created.id);
        frame.buffer = null;
        frame.at = 0;
        sendJson(res, 202, { ...(await remoteState()), session: created, media: mediaNotes, warnings: launchPlan.warnings });
        return;
      } catch (error) {
        sendError(res, 400, error && error.message ? error.message : String(error));
      }
    });

    // ---------------------------------------------------------------------
    // Emulator inventory: every AVD/device this plugin can drive — local
    // AVDs + android devices + saved remote hosts — merged into one list.
    // ---------------------------------------------------------------------
    register('/apk-vm/emulators', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      try {
        const running = (instanceManager ? instanceManager.list() : []).map((instance) => ({
          id: instance.id,
          avdName: instance.avdName,
          serial: instance.serial,
          kind: instance.kind || 'extra',
          state: instance.state,
        }));
        const local = await collectLocalInventory({
          emulatorPath: vm.emulatorPath || cfg.emulatorPath || undefined,
          adbPath: vm.adbPath || undefined,
          sdkRoot: vm.sdkRoot || cfg.sdkRoot || undefined,
          avdHome: avdRoot || undefined,
          ...(avdRoot ? { env: { ...process.env, ANDROID_AVD_HOME: avdRoot } } : {}),
          runningInstances: running,
        });
        const listed = await remoteManager.listProfiles().catch(() => ({ profiles: [] }));
        const profiles = Array.isArray(listed && listed.profiles) ? listed.profiles : [];
        const remotes = [];
        for (const profile of profiles) {
          remotes.push(await collectRemoteInventory({ profile }));
        }
        const inventory = buildEmulatorInventory({ local, remotes });
        if (instanceManager && typeof instanceManager.memory === 'function') {
          try {
            inventory.memory = instanceManager.memory();
          } catch {
            inventory.memory = null;
          }
        }
        sendJson(res, 200, inventory);
      } catch (error) {
        sendError(res, 500, error && error.message ? error.message : String(error));
      }
    });

    // ---------------------------------------------------------------------
    // Agent playbook: the same docs/AGENTS.md the tool exposes through
    // action=guide, so scripts and panels can read it without the tool.
    // ---------------------------------------------------------------------
    register('/apk-vm/guide', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET only');
        return;
      }
      const markdown = readAgentGuide();
      if (markdown === null) {
        sendError(res, 404, 'agent guide is not bundled with this build (docs/AGENTS.md is missing)');
        return;
      }
      const body = Buffer.from(markdown, 'utf8');
      res.writeHead(200, {
        'Content-Type': 'text/markdown; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
      });
      if (req.method === 'HEAD') res.end();
      else res.end(body);
    });

    register('/apk-vm/vm', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      if (action === 'start' || action === 'warm') {
        autoStartKicked = true;
        void ensureStarted();
        sendJson(res, 202, { ok: true, action, accepted: true, warm: true });
        maybeAutoSetup('vm-start');
        return;
      }
      if (action === 'stop') {
        await stopScrcpy();
        const snapshot = await vm.stop();
        frame.buffer = null;
        frame.at = 0;
        screen.value = null;
        sendJson(res, 200, { ok: true, action, vm: snapshot });
        return;
      }
      if (action === 'restart') {
        await stopScrcpy();
        await vm.stop();
        frame.buffer = null;
        frame.at = 0;
        screen.value = null;
        autoStartKicked = true;
        void ensureStarted();
        sendJson(res, 202, { ok: true, action, accepted: true, warm: true });
        return;
      }
      if (action === 'snapshot') {
        try {
          const saved = await vm.saveSnapshot(body.name);
          sendJson(res, 200, { ok: true, action, ...saved });
        } catch (error) {
          sendError(res, 500, error.message);
        }
        return;
      }
      sendError(res, 400, `unsupported action: ${action || '(missing)'}`);
    });

    register('/apk-vm/install', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      if (installInFlight) {
        sendError(res, 409, 'another APK install is already running');
        return;
      }
      installInFlight = installApkFromPath(body.path);
      try {
        const installed = await installInFlight;
        sendJson(res, 200, { ok: true, ...installed });
      } catch (error) {
        sendError(res, 500, error.message);
      } finally {
        installInFlight = null;
      }
    });

    register('/apk-vm/upload', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (installInFlight) {
        sendError(res, 409, 'another APK install is already running');
        return;
      }
      let rawName = '';
      try {
        rawName = decodeURIComponent(String(req.headers['x-apk-name'] || ''));
      } catch {
        rawName = String(req.headers['x-apk-name'] || '');
      }
      let safeName = path.basename(rawName || 'upload.apk').replace(/[^A-Za-z0-9._-]+/g, '_');
      if (!safeName) safeName = 'upload.apk';
      if (!/\.(?:apk|apks|xapk|aab)$/i.test(safeName)) safeName += '.apk';
      let data;
      try {
        data = await readRawBody(req, UPLOAD_LIMIT_BYTES);
      } catch (error) {
        const tooLarge = /exceeds/.test(String(error && error.message));
        sendError(res, tooLarge ? 413 : 400, tooLarge ? 'APK upload is too large' : String(error && error.message));
        return;
      }
      if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b) {
        sendError(res, 400, 'uploaded file is not a ZIP/APK');
        return;
      }
      const dir = await prepareUploadDir();
      const target = path.join(dir, `${Date.now()}-${randomUUID().slice(0, 8)}-${safeName}`);
      await fsp.writeFile(target, data);
      installInFlight = installApkFromPath(target, { trustedPath: true });
      try {
        const installed = await installInFlight;
        sendJson(res, 200, {
          ok: true,
          ...installed,
          upload: { fileName: safeName, bytes: data.length },
        });
      } catch (error) {
        sendError(res, 500, error.message);
      } finally {
        installInFlight = null;
      }
    });

    register('/apk-vm/frame', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET only');
        return;
      }
      const status = await vm.status();
      if (!isReady(status)) {
        maybeAutoStart(status);
        sendJson(res, 409, { ok: false, error: `VM is not ready (state: ${status.state})` });
        return;
      }
      const png = await getFrame();
      frame.receivedAt.push(Date.now());
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'no-store, no-cache, must-revalidate',
        'X-Apk-Vm-Serial': status.serial || '',
        'X-Apk-Vm-Fps': String(streamFps),
      });
      if (req.method === 'HEAD') res.end();
      else res.end(png);
    });

    register('/apk-vm/input', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const status = await vm.status();
      if (!isReady(status)) {
        sendError(res, 409, `VM is not ready (state: ${status.state})`);
        return;
      }
      flowRecorder.record('default', body);
      await vm.input(body);
      sendJson(res, 200, { ok: true });
    });

    register('/apk-vm/touch', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const session = scrcpyState && scrcpyState.session;
      if (!session || session.state !== 'running') {
        sendError(res, 409, 'H.264 control stream is not running; connect the video stream first');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      if (!['down', 'move', 'up', 'cancel'].includes(action)) {
        sendError(res, 400, 'action must be down|move|up|cancel');
        return;
      }
      const x = Number(body.x);
      const y = Number(body.y);
      if (!Number.isFinite(x) || !Number.isFinite(y)) {
        sendError(res, 400, 'x and y must be finite numbers');
        return;
      }
      const pointerId = body.pointerId === undefined ? undefined : Number(body.pointerId);
      if (pointerId !== undefined && !Number.isInteger(pointerId)) {
        sendError(res, 400, 'pointerId must be an integer');
        return;
      }
      await session.sendTouch({ action, pointerId, x, y });
      sendJson(res, 200, { ok: true });
    });

    register('/apk-vm/clipboard', async (req, res) => {
      if (req.method === 'GET') {
        let session;
        try {
          session = await ensureControlSession();
        } catch (error) {
          sendError(res, 409, error && error.message ? error.message : String(error));
          return;
        }
        try {
          const text = await session.requestClipboard(2000);
          sendJson(res, 200, { ok: true, text });
        } catch (error) {
          sendError(res, 504, error && error.message ? error.message : String(error));
        } finally {
          scheduleScrcpyIdleStop();
        }
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      let body;
      try {
        body = await readJsonBody(req);
      } catch (error) {
        sendError(res, 400, error && error.message ? error.message : String(error));
        return;
      }
      if (typeof body.text !== 'string') {
        sendError(res, 400, 'text must be a string');
        return;
      }
      try {
        const session = await ensureControlSession();
        try {
          const result = await session.setClipboard(body.text, { paste: body.paste === true });
          sendJson(res, 200, { ok: true, ...result });
        } finally {
          scheduleScrcpyIdleStop();
        }
      } catch (error) {
        sendError(res, 409, error && error.message ? error.message : String(error));
      }
    });

    register('/apk-vm/stream', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const next = Number(body.fps);
      if (!Number.isFinite(next)) {
        sendError(res, 400, 'fps must be a number between 1 and 10');
        return;
      }
      streamFps = Math.min(10, Math.max(1, Math.round(next)));
      sendJson(res, 200, { ok: true, fps: streamFps });
    });

    register('/apk-vm/stream/quality', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      try {
        sendJson(res, 200, await setStreamQuality(body.preset));
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    /* ---- rooted debug surface ---------------------------------------- *
     * These routes (and the `apk_vm` Agent tool) expose the guest's root
     * shell and low-level device operations to DSH. They are local-only,
     * same-origin routes; paths and output are bounded.                    */

    async function ensureDebugReady(res) {
      const status = await vm.status();
      if (!isReady(status)) {
        sendError(res, 409, `VM is not ready (state: ${status.state})`);
        return false;
      }
      return true;
    }

    register('/apk-vm/debug/info', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      sendJson(res, 200, await vm.deviceInfo());
    });

    register('/apk-vm/debug/env', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      try {
        if (action === 'capture') {
          sendJson(res, 200, { ok: true, snapshot: await vm.captureEnv() });
        } else if (action === 'restore') {
          if (!body.envSnapshot || typeof body.envSnapshot !== 'object') throw new Error('restore requires envSnapshot');
          sendJson(res, 200, await vm.restoreEnv(body.envSnapshot));
        } else {
          throw new Error('action must be capture or restore');
        }
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/debug/shell', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      const result = await vm.shell(body.command, {
        timeoutMs: body.timeoutMs,
        root: body.root !== false,
      });
      sendJson(res, 200, result);
    });

    register('/apk-vm/debug/logcat', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const url = new URL(req.url || '/', 'http://localhost');
      sendJson(
        res,
        200,
        await vm.logcat({
          lines: url.searchParams.get('lines'),
          filter: url.searchParams.get('filter') || '',
          buffer: url.searchParams.get('buffer') || '',
        }),
      );
    });

    register('/apk-vm/debug/prop', async (req, res) => {
      if (!(await ensureDebugReady(res))) return;
      if (req.method === 'GET') {
        const url = new URL(req.url || '/', 'http://localhost');
        sendJson(res, 200, await vm.getprop(url.searchParams.get('name') || ''));
        return;
      }
      if (req.method === 'POST') {
        const body = await readJsonBody(req);
        sendJson(res, 200, await vm.setprop(body.name, body.value));
        return;
      }
      sendError(res, 405, 'GET or POST only');
    });

    register('/apk-vm/ui-test', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      const name = String(body.name || 'ui-check').slice(0, 80);
      const started = Date.now();
      try {
        const dump = await vm.uiDump();
        const assertions = runAssertions(dump.xml, Array.isArray(body.assertions) ? body.assertions : []);
        const png = await vm.screenshot();
        const visual = await compareScreenshot(
          png,
          path.join(os.tmpdir(), 'dsh-apk-vm-baselines'),
          name,
          { update: body.updateBaseline === true },
        );
        const report = createTestReport({
          name,
          instanceId: 'default',
          assertions,
          visual,
          durationMs: Date.now() - started,
        });
        const reportBody = report && report.report ? report.report : report;
        sendJson(res, 200, {
          ok: assertions.ok !== false && visual.ok !== false,
          report: reportBody,
          markdown: (report && report.markdown) || reportMarkdown(reportBody),
        });
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/debug/packages', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const url = new URL(req.url || '/', 'http://localhost');
      sendJson(res, 200, await vm.listPackages({ thirdPartyOnly: url.searchParams.get('all') !== '1' }));
    });

    register('/apk-vm/debug/root', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const ok = await vm.ensureRoot();
      sendJson(res, 200, { ok, root: ok, debug: vm.debugStatus() });
    });

    register('/apk-vm/debug/push', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      const localPath = resolveDebugLocal(body.localPath, true);
      sendJson(res, 200, await vm.pushFile(localPath, body.remotePath));
    });

    register('/apk-vm/debug/pull', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      const localPath = resolveDebugLocal(body.localPath, false);
      sendJson(res, 200, await vm.pullFile(body.remotePath, localPath));
    });

    register('/apk-vm/debug/reboot', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      sendJson(res, 200, await vm.reboot(body.mode || ''));
    });

    register('/apk-vm/debug/action', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      const packageName = body.packageName;
      let result;
      if (action === 'force-stop') result = await vm.forceStop(packageName);
      else if (action === 'clear-data') result = await vm.clearData(packageName);
      else if (action === 'uninstall') result = await vm.uninstall(packageName);
      else if (action === 'launch') result = await vm.launchPackage(packageName, body.activity);
      else if (action === 'open-url') result = await vm.openUrl(body.url);
      else if (action === 'grant') result = await vm.setPermission(packageName, body.permission, true);
      else if (action === 'revoke') result = await vm.setPermission(packageName, body.permission, false);
      else {
        sendError(res, 400, `unsupported debug action: ${action || '(missing)'}`);
        return;
      }
      sendJson(res, 200, { ok: result.ok === true, action, result });
    });

    register('/apk-vm/snapshots', async (req, res) => {
      if (req.method === 'GET') {
        sendJson(res, 200, vm.listNamedSnapshots());
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      try {
        if (action === 'save') sendJson(res, 200, await vm.saveNamedSnapshot(body.name));
        else if (action === 'load') sendJson(res, 200, await vm.loadNamedSnapshot(body.name));
        else if (action === 'delete') sendJson(res, 200, await vm.deleteNamedSnapshot(body.name));
        else throw new Error(`unsupported snapshot action: ${action || '(missing)'}`);
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/debug/rotate', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      sendJson(res, 200, await vm.rotate(body.orientation || 'landscape'));
    });

    register('/apk-vm/debug/ui', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      sendJson(res, 200, await vm.uiDump());
    });

    register('/apk-vm/debug/inspect', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const dump = await vm.uiDump();
      let screen = null;
      try {
        screen = await vm.screenSize();
      } catch {
        screen = null;
      }
      sendJson(res, 200, buildInspectorPayload(dump, screen));
    });

    register('/apk-vm/debug/proxy', async (req, res) => {
      if (!['GET', 'POST', 'DELETE'].includes(req.method)) {
        sendError(res, 405, 'GET, POST or DELETE only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      try {
        if (req.method === 'GET') {
          sendJson(res, 200, await vm.getProxy());
          return;
        }
        if (req.method === 'DELETE') {
          sendJson(res, 200, await vm.setProxy({ enabled: false }));
          return;
        }
        const body = await readJsonBody(req);
        sendJson(res, 200, await vm.setProxy(body));
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/debug/ca', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      try {
        const body = await readJsonBody(req);
        sendJson(res, 200, await vm.installCaCertificate(body.path));
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/network/har', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      const body = await readJsonBody(req);
      try {
        const loaded = await readHarFile(body.path);
        const entries = filterHar(loaded.entries, {
          method: body.method,
          status: body.status,
          domain: body.domain,
          search: body.search,
        });
        const sliced = entries.slice(0, 500).map((entry) => ({
          ...entry,
          curl: toCurl(entry),
        }));
        sendJson(res, 200, {
          ok: true,
          path: loaded.file,
          bytes: loaded.bytes,
          summary: summarizeHar(loaded.entries),
          filtered: entries.length,
          entries: sliced,
        });
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/network', async (req, res) => {
      if (req.method === 'GET') {
        if (!(await ensureDebugReady(res))) return;
        try {
          sendJson(res, 200, await vm.networkInfo());
        } catch (error) {
          sendError(res, 400, error.message);
        }
        return;
      }
      if (req.method !== 'POST') {
        sendError(res, 405, 'GET or POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      const action = String(body.action || '').toLowerCase();
      try {
        let result;
        if (action === 'mode') result = vm.setNetworkMode(body.mode);
        else if (action === 'dns') result = await vm.setDnsServers(body.servers);
        else if (action === 'hosts') result = await vm.setHosts(body.entries);
        else if (action === 'test') result = await vm.testNetwork(body);
        else if (action === 'validate') result = await vm.networkValidation();
        else if (action === 'pcap') result = vm.setTcpdumpPath(body.path);
        else if (action === 'forward-add') result = await vm.addPortForward(body.localPort, body.remotePort, { shared: body.shared === true });
        else if (action === 'forward-remove') result = await vm.removePortForward(body.localPort);
        else if (action === 'reverse-add') result = await vm.addReverse(body.localPort, body.hostPort || body.remotePort);
        else if (action === 'reverse-remove') result = await vm.removeReverse(body.localPort);
        else if (action === 'reverse-list') result = { ok: true, reverses: vm.listReverseForwards() };
        else throw new Error(`unsupported network action: ${action || '(missing)'}`);
        sendJson(res, 200, result);
      } catch (error) {
        sendError(res, 400, error.message);
      }
    });

    register('/apk-vm/network/pcap', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET or HEAD only');
        return;
      }
      if (!vm.tcpdumpPath || !existsSync(vm.tcpdumpPath)) {
        sendError(res, 404, 'pcap capture is not configured or has no file yet');
        return;
      }
      const stat = await fsp.stat(vm.tcpdumpPath);
      res.writeHead(200, {
        'Content-Type': 'application/vnd.tcpdump.pcap',
        'Content-Length': stat.size,
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="${path.basename(vm.tcpdumpPath)}"`,
      });
      if (req.method === 'HEAD') res.end();
      else createReadStream(vm.tcpdumpPath).pipe(res);
    });

    register('/apk-vm/debug/record', async (req, res) => {
      if (req.method !== 'POST') {
        sendError(res, 405, 'POST only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      const body = await readJsonBody(req);
      sendJson(res, 200, await vm.screenRecord({ seconds: body.seconds }));
    });

    register('/apk-vm/artifacts', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET or HEAD only');
        return;
      }
      const url = new URL(req.url || '/', 'http://localhost');
      const name = String(url.searchParams.get('name') || '');
      // Only files this plugin wrote into the OS temp dir; never arbitrary paths.
      if (!/^(apk-vm-shot-|dsh-apk-vm-record-)[A-Za-z0-9._-]+\.(png|mp4)$/.test(name)) {
        sendError(res, 400, 'invalid artifact name');
        return;
      }
      const target = path.join(os.tmpdir(), name);
      if (path.dirname(target) !== os.tmpdir() || !existsSync(target)) {
        sendError(res, 404, 'artifact not found');
        return;
      }
      const stat = await fsp.stat(target);
      res.writeHead(200, {
        'content-type': name.endsWith('.mp4') ? 'video/mp4' : 'image/png',
        'content-length': stat.size,
        'cache-control': 'no-store',
        'content-disposition': `attachment; filename="${name}"`,
      });
      if (req.method === 'HEAD') {
        res.end();
        return;
      }
      createReadStream(target).pipe(res);
    });

    register('/apk-vm/debug/perf', async (req, res) => {
      if (req.method !== 'GET') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      sendJson(res, 200, await vm.perfSnapshot());
    });

    register('/apk-vm/debug/screenshot', async (req, res) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') {
        sendError(res, 405, 'GET only');
        return;
      }
      if (!(await ensureDebugReady(res))) return;
      let png = await vm.screenshot();
      try {
        const url = new URL(req.url || '/', 'http://127.0.0.1');
        if (url.searchParams.get('overlay') === '1') {
          const dump = await vm.uiDump();
          png = annotateScreenshot(png, parseUiHierarchy(dump.xml).nodes).buffer;
        }
      } catch {
        /* keep the plain screenshot on overlay failure */
      }
      res.writeHead(200, {
        'Content-Type': 'image/png',
        'Content-Length': png.length,
        'Cache-Control': 'no-store',
        'Content-Disposition': `attachment; filename="apk-vm-${Date.now()}.png"`,
      });
      if (req.method === 'HEAD') res.end();
      else res.end(png);
    });

    disposers.push(
      webServer.registerUpgrade({
        path: '/apk-vm/ws',
        auth: 'anonymous',
        handler: (req, socket, head) => {
          if (!isSameOrigin(req)) {
            try {
              socket.destroy();
            } catch {
              /* ignore */
            }
            return;
          }
          const client = acceptWebSocket(req, socket, head);
          if (!client) return;
          handleScrcpyClient(client);
        },
      }),
    );

    disposers.push(
      webServer.registerUpgrade({
        path: '/apk-vm/instances/ws',
        auth: 'anonymous',
        handler: (req, socket, head) => {
          if (!isSameOrigin(req)) {
            try {
              socket.destroy();
            } catch {
              /* ignore */
            }
            return;
          }
          const client = acceptWebSocket(req, socket, head);
          if (!client) return;
          client.sendText(
            JSON.stringify({
              type: 'error',
              error: 'extra instances use the PNG preview fallback; H.264 is currently reserved for the default VM',
            }),
          );
          client.close(1001, 'PNG fallback');
        },
      }),
    );

    return () => {
      activeAutoSetup().cancel();
      void stopScrcpy();
      void cleanupUploads();
      for (const id of [...extraRouteDisposers.keys()]) disposeExtraRouteSet(id);
      for (const bridge of cdpBridges.values()) void bridge.close().catch(() => {});
      cdpBridges.clear();
      void remoteManager.dispose().catch(() => {});
      void instanceManager?.dispose?.();
      for (const dispose of disposers.reverse()) {
        try {
          dispose();
        } catch {
          /* already disposed */
        }
      }
      void vm.dispose().catch(() => {});
    };
  }

  ctx.inject(['webServer'], (host) => {
    host.effect(() => mountRoutes(host.webServer, host), 'dsh-apk-vm: http routes');
  });

  // Optional warm start: boot the VM right after the plugin activates so the
  // first panel/tab open lands on a running (or nearly booted) device. This is
  // what makes the visible "open the VM" step effectively instant; opt in with
  // `prewarm: true` because it consumes CPU/GPU while the plugin is loaded.
  if (cfg.prewarm === true && (vm.emulatorPath || vm.serial)) {
    ctx.effect(() => {
      const delay = Number.isFinite(cfg.prewarmDelayMs) && cfg.prewarmDelayMs >= 0 ? cfg.prewarmDelayMs : 3000;
      const timer = setTimeout(() => {
        autoStartKicked = true;
        void ensureStarted();
      }, delay);
      if (typeof timer.unref === 'function') timer.unref();
      return () => clearTimeout(timer);
    }, 'dsh-apk-vm: prewarm timer');
  }

  // Idle reaper for extra multi-agent instances: a VM whose owner/panel has
  // not touched it for `instanceIdleMs` is stopped (AVD kept for reuse). The
  // default VM is managed by the normal prewarm/auto-start lifecycle.
  if (instanceManager) {
    ctx.effect(() => {
      const intervalMs = Math.max(30_000, Number(cfg.instanceReapIntervalMs) || 60_000);
      const timer = setInterval(() => {
        void instanceManager.reapIdle().catch(() => {});
        void instanceManager.reconcileShared().catch(() => {});
      }, intervalMs);
      if (typeof timer.unref === 'function') timer.unref();
      return () => clearInterval(timer);
    }, 'dsh-apk-vm: instance idle reaper');
  }

  /* ---- Agent tool: the same rooted debug surface the UI/HTTP use ---- *
   * Registered globally through the Host tools registry, so every DSH agent
   * can call `apk_vm` for root shell / logcat / props / packages / APK install
   * / push-pull / reboot, without duplicating plugin logic.                 */

  function cdpFor(api) {
    const key = `${api.kind}:${api.id}`;
    let bridge = cdpBridges.get(key);
    if (!bridge) {
      bridge = new CdpBridge({
        adb: (args, options) => api.adb(args, options),
        serial: () => api.serial(),
        timeoutMs: 15_000,
      });
      cdpBridges.set(key, bridge);
    }
    return bridge;
  }

  function webviewDescriptor(value) {
    if (value == null || value === '') return null;
    if (typeof value === 'number') return value >= 1 ? value - 1 : value;
    const text = String(value).trim();
    if (/^\d+$/.test(text)) return Math.max(0, Number(text) - 1);
    if (/^(https?|file|about):/i.test(text)) return { urlContains: text };
    return text;
  }

  async function withCdpSession(api, options, fn) {
    const bridge = cdpFor(api);
    const session = await bridge.open(webviewDescriptor(options && options.target));
    try {
      return await fn(session, bridge);
    } finally {
      session.close();
    }
  }

  function webviewApi(api) {
    return {
      webviewTargets: () => cdpFor(api).targets(),
      webviewQuery: (selector, options) => cdpFor(api).query(selector, {
        target: webviewDescriptor(options && options.target),
      }),
      webviewEval: (script, options) => withCdpSession(api, options, (session) => session.evaluateJson(script)),
      webviewClick: (selector, options) => withCdpSession(api, options, (session) => session.click(selector)),
      webviewWaitFor: (selector, options) => withCdpSession(api, options, (session) => session.waitFor(selector, {
        timeoutMs: options && options.timeoutMs,
      })),
      webviewInsertText: (text, options) => withCdpSession(api, options, (session) => session.insertText(text, {
        selector: options && options.selector,
      })),
    };
  }

  function defaultToolApi() {
    return {
      kind: 'default',
      id: 'default',
      status: () => vm.status(),
      start: () => vm.start(),
      stop: () => vm.stop(),
      deviceInfo: () => vm.deviceInfo(),
      ensureRoot: () => vm.ensureRoot(),
      shell: (command, options) => vm.shell(command, options),
      logcat: (options) => vm.logcat(options),
      getprop: (name) => vm.getprop(name),
      setprop: (name, value) => vm.setprop(name, value),
      listPackages: (options) => vm.listPackages(options),
      input: (payload) => {
        flowRecorder.record('default', payload);
        return vm.input(payload);
      },
      getClipboard: async () => {
        const session = await ensureControlSession();
        try {
          return await session.requestClipboard(2000);
        } finally {
          scheduleScrcpyIdleStop();
        }
      },
      setClipboard: async (text, paste) => {
        const session = await ensureControlSession();
        try {
          return await session.setClipboard(text, { paste: paste === true });
        } finally {
          scheduleScrcpyIdleStop();
        }
      },
      typeText: async (text) => {
        const session = await ensureControlSession();
        try {
          const count = await session.sendText(String(text));
          return { ok: true, chars: String(text).length, messages: count };
        } finally {
          scheduleScrcpyIdleStop();
        }
      },
      install: (apkPath) => installApkFromPath(apkPath),
      pushFile: (local, remote) => vm.pushFile(local, remote),
      pullFile: (remote, local) => vm.pullFile(remote, local),
      reboot: (mode, options) => vm.reboot(mode, options),
      forceStop: (pkg) => vm.forceStop(pkg),
      clearData: (pkg) => vm.clearData(pkg),
      uninstall: (pkg) => vm.uninstall(pkg),
      rotate: (orientation) => vm.rotate(orientation),
      hideKeyboard: () => vm.hideKeyboard(),
      uiDump: () => vm.uiDump(),
      screenSize: () => vm.screenSize(),
      getProxy: () => vm.getProxy(),
      setProxy: (options) => vm.setProxy(options),
      installCaCertificate: (certPath) => vm.installCaCertificate(certPath),
      networkInfo: () => vm.networkInfo(),
      networkValidation: () => vm.networkValidation(),
      setNetworkMode: (mode) => vm.setNetworkMode(mode),
      setTcpdumpPath: (filePath) => vm.setTcpdumpPath(filePath),
      setDnsServers: (servers) => vm.setDnsServers(servers),
      setHosts: (entries) => vm.setHosts(entries),
      testNetwork: (options) => vm.testNetwork(options),
      addPortForward: (local, remote, options) => vm.addPortForward(local, remote, options),
      removePortForward: (local) => vm.removePortForward(local),
      addReverse: (local, host) => vm.addReverse(local, host),
      removeReverse: (local) => vm.removeReverse(local),
      listReverse: () => vm.listReverseForwards(),
      captureEnv: () => vm.captureEnv(),
      restoreEnv: (snapshot) => vm.restoreEnv(snapshot),
      adb: (args, options) => vm.adb(args, options),
      screenRecord: (options) => vm.screenRecord(options),
      perfSnapshot: () => vm.perfSnapshot(),
      screenshotBuffer: () => vm.screenshot(),
      ...webviewApi({
        kind: 'default',
        id: 'default',
        adb: (args, options) => vm.adb(args, options),
        serial: () => vm.serial,
      }),
      screenshot: async () => {
        const buffer = await vm.screenshot();
        const target = path.join(os.tmpdir(), `apk-vm-shot-${Date.now()}.png`);
        await fsp.writeFile(target, buffer);
        return { path: target, bytes: buffer.length };
      },
      screenshotAnnotated: async () => {
        const [buffer, dump] = await Promise.all([vm.screenshot(), vm.uiDump()]);
        const nodes = parseUiHierarchy(dump.xml).nodes;
        const annotated = annotateScreenshot(buffer, nodes);
        const target = path.join(os.tmpdir(), `apk-vm-shot-overlay-${Date.now()}.png`);
        await fsp.writeFile(target, annotated.buffer);
        return {
          path: target,
          bytes: annotated.buffer.length,
          width: annotated.width,
          height: annotated.height,
          nodes: nodes.length,
          boxes: annotated.boxes,
        };
      },
    };
  }

  function extraToolApi(instance) {
    return {
      kind: 'extra',
      id: instance.id,
      status: () => instance.status(),
      start: () => instance.start(),
      stop: () => instance.stop(),
      deviceInfo: () => instance.deviceInfo(),
      ensureRoot: () => instance.ensureRoot(),
      shell: (command, options) => instance.shell(command, options),
      logcat: (options) => instance.logcat(options),
      getprop: (name) => instance.getprop(name),
      setprop: (name, value) => instance.setprop(name, value),
      listPackages: (options) => instance.listPackages(options),
      input: (payload) => {
        flowRecorder.record(instance.id, payload);
        return instance.input(payload);
      },
      getClipboard: () => instance.getClipboard(),
      setClipboard: (text, paste) => instance.setClipboard(text, paste),
      typeText: (text) => instance.sendText(text),
      install: async (apkPath) => {
        const resolved = resolveApkPath(apkPath, rootsFor());
        const meta = await instance.installApk(resolved);
        rememberInstalledApp(resolved, meta, instance.id);
        return meta;
      },
      pushFile: (local, remote) => instance.pushFile(local, remote),
      pullFile: (remote, local) => instance.pullFile(remote, local),
      reboot: (mode, options) => instance.reboot(mode, options),
      forceStop: (pkg) => instance.forceStop(pkg),
      clearData: (pkg) => instance.clearData(pkg),
      uninstall: (pkg) => instance.uninstall(pkg),
      rotate: (orientation) => instance.rotate(orientation),
      hideKeyboard: () => (typeof instance.vm.hideKeyboard === 'function' ? instance.vm.hideKeyboard() : instance.hideKeyboard()),
      uiDump: () => instance.uiDump(),
      screenSize: () => instance.vm.screenSize(),
      getProxy: () => instance.vm.getProxy(),
      setProxy: (options) => instance.vm.setProxy(options),
      installCaCertificate: (certPath) => instance.vm.installCaCertificate(certPath),
      networkInfo: () => instance.vm.networkInfo(),
      networkValidation: () => instance.vm.networkValidation(),
      setNetworkMode: (mode) => instance.vm.setNetworkMode(mode),
      setTcpdumpPath: (filePath) => instance.vm.setTcpdumpPath(filePath),
      setDnsServers: (servers) => instance.vm.setDnsServers(servers),
      setHosts: (entries) => instance.vm.setHosts(entries),
      testNetwork: (options) => instance.vm.testNetwork(options),
      addPortForward: (local, remote, options) => instance.vm.addPortForward(local, remote, options),
      removePortForward: (local) => instance.vm.removePortForward(local),
      addReverse: (local, host) => instance.vm.addReverse(local, host),
      removeReverse: (local) => instance.vm.removeReverse(local),
      listReverse: () => instance.vm.listReverseForwards(),
      captureEnv: () => instance.vm.captureEnv(),
      restoreEnv: (snapshot) => instance.vm.restoreEnv(snapshot),
      adb: (args, options) => instance.vm.adb(args, options),
      screenRecord: (options) => instance.screenRecord(options),
      perfSnapshot: () => instance.perfSnapshot(),
      screenshotBuffer: () => instance.screenshot(),
      ...webviewApi({
        kind: 'extra',
        id: instance.id,
        adb: (args, options) => instance.vm.adb(args, options),
        serial: () => instance.vm.serial,
      }),
      screenshot: async () => {
        const buffer = await instance.screenshot();
        const target = path.join(os.tmpdir(), `apk-vm-shot-${instance.id}-${Date.now()}.png`);
        await fsp.writeFile(target, buffer);
        return { path: target, bytes: buffer.length };
      },
      screenshotAnnotated: async () => {
        const [buffer, dump] = await Promise.all([instance.screenshot(), instance.uiDump()]);
        const nodes = parseUiHierarchy(dump.xml).nodes;
        const annotated = annotateScreenshot(buffer, nodes);
        const target = path.join(os.tmpdir(), `apk-vm-shot-overlay-${instance.id}-${Date.now()}.png`);
        await fsp.writeFile(target, annotated.buffer);
        return {
          path: target,
          bytes: annotated.buffer.length,
          width: annotated.width,
          height: annotated.height,
          nodes: nodes.length,
          boxes: annotated.boxes,
        };
      },
    };
  }

  function toolOwnerContext(args, exec) {
    const session = exec && exec.agent ? exec.agent.session : null;
    const header = session && session.header ? session.header : {};
    const rawSessionId = normalizeSessionId(
      header.id || header.sessionId || (session && session.id) ||
      (exec && (exec.sessionId || exec.agentId || (exec.agent && exec.agent.id))) || '',
    );
    const workspace = header.cwd || (exec && exec.agent && exec.agent.cwd) || (exec && exec.cwd) || null;
    if (!rawSessionId) {
      return { key: SHARED_OWNER_ID, sessionId: null, scope: 'shared', workspace, label: 'shared', role: 'user', source: 'tool' };
    }
    // APK VM Operator: an operator child works on behalf of the session that
    // dispatched it. Resolve its owner to the nearest non-subagent ancestor so
    // the operator inherits the parent's VM binding, lock and activity owner
    // instead of claiming a VM of its own.
    let ownerSessionId = rawSessionId;
    let ownerWorkspace = workspace;
    let operatorChild = false;
    if (operatorInheritBinding && isSubagentCaller(header) && isOperatorSession(header, operatorPreset)) {
      operatorChild = true;
      try {
        const sessions = typeof ctx.get === 'function' ? ctx.get('sessions') : null;
        const lookup = (id) => {
          if (!sessions || typeof sessions.get !== 'function') return null;
          const found = sessions.get(id);
          return found && found.header ? found.header : found || null;
        };
        const resolved = resolveOperatorOwnerHeader(header, lookup, { maxDepth: OPERATOR_MAX_DEPTH });
        if (resolved && resolved.header && resolved.header.id) {
          ownerSessionId = normalizeSessionId(resolved.header.id);
          ownerWorkspace = resolved.header.cwd || ownerWorkspace;
        }
      } catch {
        /* fall back to the raw session identity */
      }
    }
    return {
      key: ownerSessionId,
      sessionId: ownerSessionId,
      scope: 'session',
      workspace: ownerWorkspace,
      label: (args && (args.ownerLabel || args.owner_label)) || ownerSessionId,
      role: 'user',
      source: 'tool',
      ...(operatorChild ? { operatorFor: rawSessionId } : {}),
    };
  }

  function ownerTakeoverRequested(args) {
    return Boolean(args && (args.ownerForce === true || args.takeover === true || args.force === true));
  }

  async function resolveToolApi(args, exec) {
    const requested = String((args && args.instance) || '').trim();
    const action = String((args && args.action) || '');
    if (action === 'owner_status' || action === 'list_instances') {
      if (requested && requested !== 'default') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const instance = instanceManager.get(requested);
        if (!instance) throw new Error(`unknown apk_vm instance: ${requested}`);
        return extraToolApi(instance);
      }
      return defaultToolApi();
    }
    const owner = toolOwnerContext(args, exec);
    const force = ownerTakeoverRequested(args);
    const previousDefaultOwner = instanceManager ? instanceManager.ownerInfo('default') : null;
    const assertBinding = (id) => {
      if (!instanceManager || lockEnforcement === 'off') return;
      const binding = instanceManager.ownerInfo(id);
      if (!binding) return;
      if (binding.kind === 'shared') return;
      if (owner.key && binding.ownerId === owner.key) return;
      if (binding.locked) {
        throw new BindingError(id, 'vm-locked', `VM ${id} is locked by ${binding.label}; unlock it first`, binding);
      }
      if (binding.kind === 'orphan') {
        throw new BindingError(id, 'vm-expired', `VM ${id} was released and is waiting for cleanup; bind it again to resume it`, binding);
      }
      throw new BindingError(id, 'vm-bound', `VM ${id} is bound to ${binding.label}; pass force:true to take it over`, binding);
    };
    const claimInstance = (id) => {
      const claim = instanceManager ? instanceManager.claimOwner(id, owner, { force }) : null;
      if (claim && claim.previous) recordOwnershipAction('takeover', id, owner, claim.previous);
      return claim;
    };
    const defaultBinding = instanceManager ? instanceManager.ownerInfo('default') : null;
    if (requested) {
      if (requested === 'default') {
        if (!defaultBinding) {
          claimInstance('default');
        } else if (owner.key && defaultBinding.ownerId === owner.key) {
          instanceManager.touchOwner('default', owner.key);
        } else if (defaultBinding.kind !== 'shared') {
          claimInstance('default');
        }
        assertBinding('default');
        const api = defaultToolApi();
        if (exec && exec.agent) void restoreSharedDesktop(api, owner, previousDefaultOwner);
        return api;
      }
      if (!instanceManager) throw new Error('multi-instance support is disabled');
      const instance = instanceManager.get(requested);
      if (!instance) throw new Error(`unknown apk_vm instance: ${requested}`);
      claimInstance(instance.id);
      assertBinding(instance.id);
      return extraToolApi(instance);
    }
    if (instanceManager && exec && (exec.agent || owner.sessionId)) {
      const assigned = await instanceManager.forOwner(owner, { force });
      assertBinding(assigned && assigned.default === true ? 'default' : assigned && assigned.id);
      if (assigned && assigned.default === true) {
        const api = defaultToolApi();
        if (exec && exec.agent) void restoreSharedDesktop(api, owner, previousDefaultOwner);
        return api;
      }
      if (assigned && assigned.id) registerInstanceRoutes?.(assigned.id);
      return extraToolApi(assigned);
    }
    assertBinding('default');
    return defaultToolApi();
  }

  /** Reject a promise that takes too long, with a structured, actionable error. */
  function withToolTimeout(promise, timeoutMs, message) {
    let timer;
    const timeout = new Promise((_resolve, reject) => {
      timer = setTimeout(() => {
        const error = new Error(message);
        error.code = 'vm-long-wait';
        reject(error);
      }, timeoutMs);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    return Promise.race([Promise.resolve(promise), timeout]).finally(() => clearTimeout(timer));
  }

  const TOOL_READY_WAIT_MS = 120 * 1000;
  const TOOL_START_WAIT_MS = 180 * 1000;
  async function ensureToolApiReady(api, action) {
    let status = await api.status();
    if (isReady(status)) return status;
    if (action !== 'stop' && action !== 'start') {
      // Tool calls are expected to operate on a running VM; boot on demand, but
      // never block the agent forever: a foreign/wedged emulator can keep the VM
      // in booting for the full 1200s boot timeout, which reads as a hang.
      const budget = TOOL_READY_WAIT_MS;
      try {
        await withToolTimeout(
          Promise.resolve().then(() => api.start()),
          budget,
          `APK VM instance ${api.id} did not become ready within ${Math.round(budget / 1000)}s; it may be waiting for a foreign or wedged emulator. Check state/logTail, stop it if needed, then retry.`,
        );
      } catch (error) {
        if (error && error.code === 'vm-long-wait') {
          status = await api.status().catch(() => status);
          if (isReady(status)) return status;
          error.state = status && status.state;
          error.serial = status && status.serial;
        }
        throw error;
      }
      status = await api.status();
    }
    if (!isReady(status)) {
      const error = new Error(
        `APK VM instance ${api.id} is not ready (state: ${status.state}); it may still be starting. Check state/logTail, then retry or stop it.`,
      );
      error.code = 'vm-not-ready';
      error.state = status.state;
      throw error;
    }
    return status;
  }

  /** Parse UIAutomator XML into lightweight nodes for Agent UI assertions. */
  function parseUiNodes(xml) {
    const source = String(xml || '');
    const nodes = [];
    const nodeRe = /<node\b([^>]*?)\/?>/g;
    const attrRe = /([A-Za-z_:][-A-Za-z0-9_:.]*)\s*=\s*"([^"]*)"/g;
    let match;
    while ((match = nodeRe.exec(source))) {
      const attrs = {};
      let attr;
      while ((attr = attrRe.exec(match[1]))) {
        attrs[attr[1]] = attr[2]
          .replace(/&quot;/g, '"')
          .replace(/&apos;/g, "'")
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
          .replace(/&amp;/g, '&');
      }
      const bounds = /^\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]$/.exec(attrs.bounds || '');
      nodes.push({
        text: attrs.text || '',
        resourceId: attrs['resource-id'] || '',
        contentDesc: attrs['content-desc'] || '',
        className: attrs.class || '',
        clickable: attrs.clickable === 'true',
        enabled: attrs.enabled === 'true',
        bounds: bounds
          ? { x1: Number(bounds[1]), y1: Number(bounds[2]), x2: Number(bounds[3]), y2: Number(bounds[4]) }
          : null,
        center: bounds
          ? {
              x: Math.round((Number(bounds[1]) + Number(bounds[3])) / 2),
              y: Math.round((Number(bounds[2]) + Number(bounds[4])) / 2),
            }
          : null,
      });
    }
    return nodes;
  }

  function uiNodeMatches(node, args) {
    if (!node) return false;
    if (args.text && !String(node.text || '').includes(String(args.text))) return false;
    if (args.resourceId && !String(node.resourceId || '').includes(String(args.resourceId))) return false;
    if (args.contentDesc && !String(node.contentDesc || '').includes(String(args.contentDesc))) return false;
    if (args.className && !String(node.className || '').includes(String(args.className))) return false;
    return Boolean(args.text || args.resourceId || args.contentDesc || args.className);
  }

  function toolCodebook(instanceId, args) {
    const active = skillRecorder.active(instanceId);
    if (active) return active.skill.codebook;
    if (args && args.codebook) return normalizeCodebook(args.codebook);
    throw new Error('no active Skill codebook; start skill_start first or pass codebook');
  }

  async function toolResolveControl(api, codebook, code, options = {}) {
    const value = String(code || '').trim();
    if (!value) throw new Error('control code is required');
    const dump = await api.uiDump();
    const parsed = parseUiHierarchy(dump.xml);
    const wantsImage = options.withImage === true
      || (codebook.entries || []).some((entry) => entry.features && entry.features.image);
    if (wantsImage && typeof api.screenshotBuffer === 'function') {
      try {
        attachNodeImageFeatures(await api.screenshotBuffer(), parsed.nodes);
      } catch {
        // Image matching will report a clear "no screenshot image features" error.
      }
    }
    let screen = null;
    try {
      screen = await api.screenSize();
    } catch {
      screen = null;
    }
    const result = resolveControl(codebook, value, parsed.nodes, { screen });
    if (!result.node || !result.node.bounds || !result.node.bounds.center) {
      throw new Error(`control ${value} has no usable bounds on the current screen`);
    }
    return { ...result, snapshotId: snapshotIdForXml(dump.xml), screen };
  }

  function toolRecordControl(instanceId, step, args) {
    if (args && args.record === false) return false;
    if (!skillRecorder.active(instanceId)) return false;
    skillRecorder.add(instanceId, step);
    return true;
  }

  async function toolControlAction(api, action, args) {
    await ensureToolApiReady(api, action);
    if (action === 'control_ui') {
      const payload = buildInspectorPayload(await api.uiDump(), await api.screenSize().catch(() => null));
      return { ok: true, summary: `${payload.controls.length} control(s), snapshot ${payload.snapshotId || '?'}`, result: payload };
    }
    if (action === 'control_launch') {
      const pkg = String(args.packageName || args.package || '').trim();
      if (!pkg) throw new Error('control_launch requires packageName');
      const result = await api.launchPackage(pkg);
      const recorded = toolRecordControl(api.id, { action: 'launch', package: pkg }, args);
      return { ok: true, summary: `launched ${pkg}${recorded ? ' (recorded)' : ''}`, result: { package: pkg, result, recorded } };
    }
    if (action === 'control_codebook') {
      const active = skillRecorder.active(api.id);
      if (active) {
        const codebook = await skillRecorder.updateCodebook(api.id, args.codebook || {});
        return { ok: true, summary: `updated recording codebook (${codebook.entries.length} codes)`, result: { codebook } };
      }
      const id = String(args.skillId || '').trim();
      if (!id) throw new Error('control_codebook needs skillId when no recording is active');
      const skill = await skillStore.get(id);
      if (!skill) throw new Error(`unknown Skill: ${id}`);
      skill.codebook = normalizeCodebook(args.codebook || {});
      const saved = await skillStore.save(skill);
      return { ok: true, summary: `saved codebook for ${saved.name} (${saved.codebook.entries.length} codes)`, result: { skill: saved } };
    }
    const codebook = toolCodebook(api.id, args);
    if (action === 'control_features') {
      const code = String(args.code || '').trim();
      if (!code) throw new Error('control_features requires code');
      const target = await toolResolveControl(api, codebook, code, { withImage: true });
      const image = target.node && target.node.imageFeatures
        ? {
            name: String(args.imageName || code).slice(0, 120),
            hash: target.node.imageFeatures.hash,
            avgColor: target.node.imageFeatures.avgColor,
            dominantColor: target.node.imageFeatures.dominantColor,
            maxDistance: args.maxDistance,
            colorTolerance: args.colorTolerance,
          }
        : null;
      const entry = {
        code,
        ...(args.name ? { name: String(args.name) } : {}),
        features: { ...suggestFeatures(target.node), ...(image ? { image } : {}) },
      };
      return {
        ok: true,
        summary: `features for ${target.code}${image ? ` + image ${image.name}` : ''}`,
        result: {
          code: target.code,
          snapshotId: target.snapshotId,
          features: target.node.features || suggestFeatures(target.node),
          imageFeatures: target.node.imageFeatures || null,
          suggestedEntry: entry,
        },
      };
    }
    if (action === 'control_assert' || action === 'control_wait') {
      const code = String(args.code || '').trim();
      const exists = args.exists !== false;
      let target = null;
      let error = null;
      try {
        target = await toolResolveControl(api, codebook, code);
      } catch (caught) {
        error = caught;
      }
      if (exists && !target) throw error || new Error(`control ${code} is not visible`);
      if (!exists && target) throw new Error(`control ${code} is visible; exists=false assertion failed`);
      const recordAction = action === 'control_wait' ? 'waitFor' : 'assert';
      const recorded = toolRecordControl(api.id, { action: recordAction, code, ...(exists ? {} : { exists: false }) }, args);
      return {
        ok: true,
        summary: `${code} ${exists ? 'visible' : 'absent'}${recorded ? ' (recorded)' : ''}`,
        result: { code, exists, snapshotId: target ? target.snapshotId : null, recorded },
      };
    }
    if (action === 'control_swipe') {
      const fromCode = String(args.fromCode || '').trim();
      const toCode = String(args.toCode || '').trim();
      const from = fromCode ? await toolResolveControl(api, codebook, fromCode) : null;
      const to = toCode ? await toolResolveControl(api, codebook, toCode) : null;
      const x1 = from ? from.node.bounds.center.x : Number(args.x1);
      const y1 = from ? from.node.bounds.center.y : Number(args.y1);
      const x2 = to ? to.node.bounds.center.x : Number(args.x2);
      const y2 = to ? to.node.bounds.center.y : Number(args.y2);
      if (![x1, y1, x2, y2].every(Number.isFinite)) throw new Error('control_swipe needs fromCode/toCode or x1,y1,x2,y2');
      const durationMs = Math.max(1, Math.min(60000, Number(args.durationMs) || 300));
      await api.input({ type: 'swipe', x1, y1, x2, y2, durationMs });
      const step = fromCode || toCode
        ? { action: 'swipe', fromCode: fromCode || undefined, toCode: toCode || undefined, durationMs }
        : { action: 'swipe', x1, y1, x2, y2, durationMs };
      const recorded = toolRecordControl(api.id, step, args);
      return { ok: true, summary: `swiped ${fromCode || `${x1},${y1}`} -> ${toCode || `${x2},${y2}`}${recorded ? ' (recorded)' : ''}`, result: { x1, y1, x2, y2, recorded } };
    }
    const code = String(args.code || '').trim();
    const target = await toolResolveControl(api, codebook, code);
    const center = target.node.bounds.center;
    if (action === 'control_tap') {
      await api.input({ type: 'tap', x: center.x, y: center.y });
      const recorded = toolRecordControl(api.id, { action: 'tap', code }, args);
      return { ok: true, summary: `tapped ${target.code} at ${center.x},${center.y}${recorded ? ' (recorded)' : ''}`, result: { code: target.code, x: center.x, y: center.y, snapshotId: target.snapshotId, recorded } };
    }
    if (action === 'control_long_press') {
      const durationMs = Math.max(300, Math.min(60000, Number(args.durationMs) || 800));
      await api.input({ type: 'swipe', x1: center.x, y1: center.y, x2: center.x, y2: center.y, durationMs });
      const recorded = toolRecordControl(api.id, { action: 'longPress', code, durationMs }, args);
      return { ok: true, summary: `long-pressed ${target.code}${recorded ? ' (recorded)' : ''}`, result: { code: target.code, durationMs, recorded } };
    }
    if (action === 'control_input') {
      const text = args.text === undefined ? (args.value === undefined ? '' : String(args.value)) : String(args.text);
      const submit = args.submit === true;
      await api.input({ type: 'tap', x: center.x, y: center.y });
      await new Promise((resolve) => setTimeout(resolve, 120));
      if (text) await api.input({ type: 'text', text: text.slice(0, 4096) });
      if (submit) await api.input({ type: 'key', key: 'ENTER' });
      const recorded = toolRecordControl(api.id, { action: 'input', code, value: text, ...(submit ? { submit: true } : {}) }, args);
      return { ok: true, summary: `typed ${text.length} char(s) into ${target.code}${submit ? ' + ENTER' : ''}${recorded ? ' (recorded)' : ''}`, result: { code: target.code, chars: text.length, submit, recorded } };
    }
    throw new Error(`unsupported control action: ${action}`);
  }

  // Mutating actions get a best-effort frame in the activity timeline so the
  // panel can show what the screen looked like after the Agent's input.
  const ACTIVITY_SHOT_ACTIONS = new Set([
    'tap',
    'swipe',
    'long_press',
    'key',
    'text',
    'install',
    'type_text',
    'tap_selector',
    'tap_css',
    'control_tap',
    'control_input',
    'control_long_press',
    'control_swipe',
  ]);

  function activityArgsPreview(args) {
    try {
      const text = JSON.stringify(args && typeof args === 'object' ? args : {});
      return text.length > 700 ? `${text.slice(0, 700)}…` : text;
    } catch {
      return null;
    }
  }

  async function captureActivityShot(args) {
    const requested = String((args && args.instance) || '').trim();
    try {
      let png = null;
      if (requested && requested !== 'default') {
        const instance = instanceManager ? instanceManager.get(requested) : null;
        png = instance ? await instance.screenshot() : null;
      } else {
        png = await vm.screenshot();
      }
      return png && png.length ? Buffer.from(png) : null;
    } catch {
      return null;
    }
  }

  async function recordToolActivity(args, outcome, startedAt, exec = null) {
    try {
      const action = String((args && args.action) || '').toLowerCase() || '(missing)';
      // Reading the playbook is not a VM operation and its summary is the whole
      // Markdown document; keep the activity journal focused on real actions.
      if (action === 'guide') return;
      const ok = !(outcome && outcome.ok === false);
      const failure = outcome && outcome.result && outcome.result.error;
      let shot = null;
      if (ACTIVITY_SHOT_ACTIONS.has(action)) shot = await captureActivityShot(args);
      let owner = null;
      try {
        if (instanceManager) {
          const contextOwner = instanceManager.ownerFor(toolOwnerContext(args, exec));
          owner = {
            key: contextOwner.key,
            label: contextOwner.label,
            scope: contextOwner.scope,
            role: contextOwner.role,
          };
        }
      } catch {
        owner = null;
      }
      await activityLog.record({
        action,
        source: 'tool',
        tool: 'apk_vm',
        instanceId: String((exec && exec.apkvmInstanceId) || (args && args.instance) || 'default'),
        summary: outcome && outcome.summary ? String(outcome.summary).slice(0, 500) : ok ? 'ok' : 'failed',
        ok,
        error: failure ? String((failure && failure.message) || failure).slice(0, 800) : null,
        durationMs: Math.max(0, Date.now() - startedAt),
        argsPreview: activityArgsPreview(args),
        shot: shot || undefined,
        owner: owner || undefined,
      });
    } catch {
      /* activity logging must never break the tool */
    }
  }

  const apkVmTool = {
    name: 'apk_vm',
    description:
      'Operate the local rooted Android APK virtual machine (Android emulator) that the APK VM panel manages. ' +
      'The VM is usually already running (warm start); adbd runs as root once ready. ' +
      'Actions: info, shell, logcat, getprop, setprop, packages, install, push, pull, reboot, root, ' +
      'force_stop, clear_data, uninstall, rotate, ui_dump, inspect_ui, proxy, install_ca, network, record, perf, screenshot, tap, swipe, long_press, key, text, ' +
      'apk_info, find_ui, assert_text, tap_text, clipboard_get, clipboard_set, devices, attach_device, detach_device, start, stop, list_instances, create_instance, rename_instance, destroy_instance, owner_status, claim_vm, release_vm, flow_start, flow_stop, flow_list, flow_replay, storage, clean_storage, ' +
      'skill_list, skill_get, skill_save, skill_delete, skill_start, skill_stop, skill_cancel, skill_run, skill_codebook, control_ui, control_features, control_codebook, control_tap, control_input, control_long_press, control_swipe, control_assert, control_wait, control_launch, ' +
      'webview, tap_css, tap_selector, type_text, wait_for, hide_keyboard, env_snapshot, env_restore, adb. ' +
      'WebView actions use Chrome DevTools Protocol (CDP): webview list|eval|click|wait_for|insert_text over the app WebView. ' +
      'tap_selector clicks a DOM selector through CDP so CSS/dpr/status-bar math is not needed; type_text injects UTF-8 (including Chinese) through the scrcpy control stream. ' +
      'tap_selector/click/wait_for/insert_text return structured objects (click info: selector, tag, text, x, y, method; results never use bare booleans). ' +
      'webview list lists targetId/title/url; webview eval defaults to 4000 summary chars and writes the full JSON to resultPath when truncated; wait_for also accepts predicate JS or testid for WebView polling; ' +
      'screenshot, pull, logcat and webview eval accept saveTo/dest to write artifacts into the workspace; info.viewport reports the CSS viewport and info.keyboard the soft-keyboard state; hide_keyboard closes the IME. ' +
      'Host-only helper actions never touch a VM: save_artifact writes text (content) to a workspace path (saveTo); artifact_manifest writes manifest.json (path/bytes/sha256) for a directory (dir); operator_progress lets the VM Operator subagent send a checkpoint to its parent conversation. ' +
      'App-operation Skills use a persisted Control Codebook (stable codes such as LOGIN_BTN or A01) instead of raw coordinates; record once with skill_start + control_* then replay with skill_run to reach a page quickly. ' +
      'VM bindings: each extra VM is bound to exactly one conversation session, while the default VM is shared until a session binds it. The tool binds the calling session automatically. owner_status / claim_vm / release_vm inspect or change the binding, and lock_vm / unlock_vm turn it into a hard lock: while locked, every mutating request from another agent or the panel is rejected with vm-locked and ownerForce cannot steal it; only the lock owner can control it (a local admin can force-unlock from the panel). Conflicts return structured codes: vm-bound (another session holds the VM; pass force=true to take it over), vm-locked (unlock first), vm-expired (the previous binding expired; retry to bind again). Please use the guide action for the full model. ' +
      'Multi-instance: pass `instance` to target an isolated VM; omit it to use the calling Agent\'s ' +
      'assigned instance (first Agent gets the default VM, later Agents get isolated instances). ' +
      'Use shell for low-level Android commands, logcat for logs, ' +
      'setprop for system properties, packages to list apps, install to install+launch an APK by local path, ' +
      'push/pull to move files (under /data/local/tmp, /sdcard or /storage/emulated/0), reboot to restart the guest, ' +
      'rotate to lock orientation, ui_dump for the accessibility tree, record for a short MP4, perf for CPU/memory. ' +
      'Call action=guide to read the full agent playbook (docs/AGENTS.md) — it returns the Markdown itself: recommended workflow, coordinates/dpr, WebView and instance usage, and error handling. ' +
      'The first apk_vm call in a new conversation returns this guide once (forced onboarding) and executes nothing: read it, then repeat your call. ' +
      'The shared default VM is reused by every conversation until a session binds it: for long-lived debugging create_instance a dedicated VM instead of holding the shared one, and expect the guest to be reset to its home screen when another session takes it over.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          description: TOOL_ACTIONS.join('|'),
        },
        instance: { type: 'string', description: 'Target VM instance id (default or an extra instance from list_instances). Omit for the calling Agent\'s assigned instance.' },
            ownerLabel: { type: 'string', description: 'Optional human-readable owner label shown in the VM panel.' },
        ownerForce: { type: 'boolean', description: 'Explicitly take over a VM bound to another conversation session (default false; conflicts return vm-bound). force is accepted as an alias. Does not override a locked VM (vm-locked).' },
        force: { type: 'boolean', description: 'Alias for ownerForce: explicitly take over a VM bound to another conversation session. Does not override a locked VM (vm-locked).' },
        instanceName: { type: 'string', description: 'create_instance: optional name for the new isolated instance.' },
        start: { type: 'boolean', description: 'create_instance: start the new instance immediately when true.' },
        command: { type: 'string', description: 'Shell command for action=shell.' },
        timeoutMs: { type: 'integer', description: 'Optional shell timeout in ms (max 120000).' },
        lines: { type: 'integer', description: 'logcat line count (1-1000).' },
        filter: { type: 'string', description: 'Optional logcat filter/spec argument.' },
        buffer: { type: 'string', description: 'logcat buffer: main|system|crash|events|all (default main).' },
        name: { type: 'string', description: 'System property name for getprop/setprop.' },
        value: { type: 'string', description: 'System property value for setprop.' },
        path: { type: 'string', description: 'Local file path: APK for install, source for push, destination for pull.' },
        remotePath: { type: 'string', description: 'Device path for push/pull; must be under /data/local/tmp, /sdcard or /storage/emulated/0.' },
        packageName: { type: 'string', description: 'Package name for force_stop/clear_data/uninstall.' },
        mode: { type: 'string', description: 'Optional reboot mode (system|recovery|bootloader) or rotate orientation (portrait|landscape|left|right).' },
        seconds: { type: 'integer', description: 'record: clip length in seconds (1-60, default 5).' },
        all: { type: 'boolean', description: 'packages: include system packages when true.' },
        x: { type: 'integer', description: 'tap/long_press/swipe: device x coordinate.' },
        y: { type: 'integer', description: 'tap/long_press/swipe: device y coordinate.' },
        x1: { type: 'integer', description: 'swipe: start device x coordinate.' },
        y1: { type: 'integer', description: 'swipe: start device y coordinate.' },
        x2: { type: 'integer', description: 'swipe: end device x coordinate.' },
        y2: { type: 'integer', description: 'swipe: end device y coordinate.' },
        selector: { type: 'string', description: 'webview/tap_selector/type_text: CSS selector, or testid:VALUE for [data-testid="VALUE"]; open shadow roots are supported.' },
        script: { type: 'string', description: 'webview eval: single JavaScript expression evaluated in the page; returns result.value (values that do not survive JSON by value come back as a property snapshot). Use an IIFE to return a value from a sequence.' },
        targetId: { type: 'string', description: 'webview: optional DevTools target id from action=webview webviewAction=list.' },
        webviewAction: { type: 'string', description: 'webview: list|eval|click|wait_for|insert_text|info.' },
        webviewTarget: { type: 'string', description: 'webview: target id, URL substring, title substring, or 1-based index.' },
        dpr: { type: 'number', description: 'tap_css: optional devicePixelRatio override; defaults to info.coordinateMap.dpr.' },
        offsetX: { type: 'number', description: 'tap_css: optional device-pixel x offset of the page viewport; defaults to info.coordinateMap.offsetX.' },
        offsetY: { type: 'number', description: 'tap_css: optional device-pixel y offset of the page viewport; defaults to info.coordinateMap.offsetY.' },
        statusBar: { type: 'number', description: 'tap_css: optional status-bar height in device pixels; alias for offsetY.' },
        cssX: { type: 'number', description: 'tap_css: CSS x coordinate (viewport CSS pixels).' },
        cssY: { type: 'number', description: 'tap_css: CSS y coordinate (viewport CSS pixels).' },
        durationMs: { type: 'integer', description: 'swipe/long_press duration in ms (1-60000; long_press default 800).' },
        key: { type: 'string', description: 'key: Android keycode name or number, e.g. HOME, BACK, ENTER, 3.' },
        text: { type: 'string', description: 'text: text to type into the focused field (max 4096 chars).' },
        resourceId: { type: 'string', description: 'find_ui/assert_text/tap_text: substring of the Android resource-id.' },
        contentDesc: { type: 'string', description: 'find_ui/assert_text/tap_text: substring of content-desc.' },
        className: { type: 'string', description: 'find_ui: substring of the Android class name.' },
        paste: { type: 'boolean', description: 'clipboard_set: also paste immediately (scrcpy paste flag).' },
        serial: { type: 'string', description: 'attach_device: adb serial of an online physical/remote device; detach_device ignores it.' },
        host: { type: 'string', description: 'proxy: HTTP proxy host (the emulator host alias reaches the host machine).' },
        port: { type: 'integer', description: 'proxy: HTTP proxy port (1-65535).' },
        bypass: { type: 'string', description: 'proxy: optional no-proxy/exclusion list.' },
        flowId: { type: 'string', description: 'flow_replay: saved flow id from flow_list.' },
        storageAction: {
          type: 'string',
          description: 'clean_storage: temp|snapshots|orphan-avds|corrupt-snapshots|crash-dumps|compact-userdata|build-shared-base|compress-avd|decompress-avd. compact-userdata also accepts compress=true (zlib-compressed qcow2 clusters; usually a sub-1% gain on sparse Android images).',
        },
        avdName: { type: 'string', description: 'clean_storage snapshots: target AVD (defaults to the active AVD).' },
        confirm: {
          type: 'boolean',
          description:
            'Destructive actions require confirm=true: destroy_instance, and clean_storage snapshots/orphan-avds/corrupt-snapshots/crash-dumps/compact-userdata/build-shared-base/compress-avd/decompress-avd.',
        },
        networkAction: { type: 'string', description: 'network: info|mode|dns|hosts|test|validate|pcap|proxy|forward-add|forward-remove|reverse-add|reverse-remove|reverse-list.' },
        networkMode: { type: 'string', description: 'network mode: isolated|shared.' },
        localPort: { type: 'integer', description: 'port forward: host loopback port.' },
        remotePort: { type: 'integer', description: 'port forward: guest service port.' },
        envSnapshot: { type: 'object', additionalProperties: true, description: 'env_restore: snapshot returned by action=env_snapshot.' },
        adbArgs: { type: 'array', items: { type: 'string' }, description: 'adb: raw adb argument list, e.g. ["devices"] or ["-s","emulator-5554","shell","pidof","app"].' },
        adbCommand: { type: 'string', description: 'adb: convenience raw command string split on whitespace; prefer adbArgs for paths with spaces.' },
        restoreEnv: { type: 'boolean', description: 'reboot: capture and restore network/proxy/forwards after boot (default true).' },
        overlay: { type: 'boolean', description: 'screenshot: draw UIAutomator node boxes on the PNG and return boxes/labels.' },
        http: { type: 'string', description: 'wait_for: URL polled until any 2xx response.' },
        pollMs: { type: 'integer', description: 'wait_for: polling interval in ms (default 250).' },
        shared: { type: 'boolean', description: 'port forward: expose to other VMs through the emulator host alias (requires shared mode).' },
        servers: { type: 'array', items: { type: 'string' }, description: 'network DNS: up to 4 IPv4/IPv6 DNS servers.' },
        entries: { type: 'array', items: { type: 'string' }, description: 'network hosts: lines such as "1.2.3.4 api.example.com".' },
        testHost: { type: 'string', description: 'network test: host to ping/TCP-test (default: emulator host alias).' },
        testPort: { type: 'integer', description: 'network test: TCP port.' },
        pcapPath: { type: 'string', description: 'network pcap: host path ending in .pcap; capture starts on the next emulator start.' },
        code: { type: 'string', description: 'Control Codebook code or semantic name (e.g. A01, LOGIN_BTN); used by control_* and Skill steps.' },
        imageName: { type: 'string', description: 'control_features: human name for the captured image feature (e.g. star-icon).' },
        maxDistance: { type: 'number', description: 'control_features: optional image dHash distance tolerance (default 10).' },
        colorTolerance: { type: 'number', description: 'control_features: optional RGB colour tolerance (default 36).' },
        skillId: { type: 'string', description: 'Skill id for skill_get/skill_save/skill_delete/skill_run/skill_codebook.' },
        skillName: { type: 'string', description: 'Human name for skill_start/skill_stop.' },
        skillSteps: { type: 'array', description: 'skill_save: array of semantic steps (each uses code/selector, never raw coordinates).', items: { type: 'object', additionalProperties: true } },
        codebook: { type: 'object', description: 'Control Codebook: { entries: [{ code, name, aliases, features: {...} }] } or an entries array.', additionalProperties: true },
        targetCode: { type: 'string', description: 'Skill target code; skill_run stops successfully once it is visible.' },
        untilCode: { type: 'string', description: 'skill_run: alias for targetCode.' },
        fromCode: { type: 'string', description: 'control_swipe: code of the start control.' },
        toCode: { type: 'string', description: 'control_swipe: code of the end control.' },
        speed: { type: 'number', description: 'Skill replay delay multiplier (1 = recorded speed, 2 = twice as fast).' },
        variables: { type: 'object', description: 'Skill replay variables interpolated into {{name}} placeholders.', additionalProperties: true },
        dryRun: { type: 'boolean', description: 'skill_run: resolve checks without touching the device.' },
        exists: { type: 'boolean', description: 'control_assert: expected visibility (default true; false asserts absent).' },
        record: { type: 'boolean', description: 'control_*: record the step while a Skill recording is active (default true).' },
        description: { type: 'string', description: 'skill_start/skill_save: optional human description.' },
        maxChars: { type: 'integer', description: 'webview eval: maximum characters shown in the summary (default 4000; 0 = unlimited). The full value is written to resultPath when truncated (or when saveTo is given).' },
        settleMs: { type: 'integer', description: 'tap/swipe/long_press/tap_css/tap_selector/tap_text/webview click: optional settle delay after the input in ms (0-5000, default 0).' },
        hideKeyboard: { type: 'boolean', description: 'screenshot: hide the soft keyboard before capturing (same as action=hide_keyboard).' },
        saveTo: { type: 'string', description: 'screenshot/logcat/webview eval: save the artifact here (workspace-relative or absolute inside the workspace/roots/temp; parent directories are created).' },
        dest: { type: 'string', description: 'pull: destination host path (workspace-relative paths and the workspace working directory are allowed; directories are created).' },
        testid: { type: 'string', description: 'wait_for: wait until the WebView element with data-testid=VALUE is found (open shadow roots supported).' },
        predicate: { type: 'string', description: 'wait_for: JavaScript expression evaluated in the WebView until it returns a truthy value, e.g. "document.querySelectorAll(\'.item\').length >= 3".' },
        tag: { type: 'string', description: 'logcat: only lines from this tag (-s TAG).' },
        keyword: { type: 'string', description: 'logcat: keep only lines containing this substring.' },
        regex: { type: 'string', description: 'logcat: keep only lines matching this JavaScript regular expression.' },
        content: { type: 'string', description: 'save_artifact: UTF-8 text to write (required; up to 2,000,000 chars).' },
        dir: { type: 'string', description: 'artifact_manifest: artifact directory to index (writes manifest.json with path/bytes/sha256).' },
        summary: { type: 'string', description: 'operator_progress: one-line checkpoint summary for the parent conversation (required, <= 400 chars).' },
        phase: { type: 'string', description: 'operator_progress: short phase label, e.g. "audit" or "verify" (<= 80 chars).' },
        done: { type: 'integer', description: 'operator_progress: number of completed steps/pages (>= 0).' },
        total: { type: 'integer', description: 'operator_progress: total steps/pages when known (>= 0).' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          summary: { type: 'string' },
          result: { type: 'object' },
        },
        required: ['ok'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            (value && value.summary) ||
            JSON.stringify((value && value.result) || value, null, 2).slice(0, 20000),
        },
      ],
    },
    timeoutMs: 180000,
    async execute(args, exec) {
      const startedAt = Date.now();
      let outcome;
      try {
        outcome = losslessJson(await this.executeInner(args, exec));
      } catch (error) {
        // Tool results must survive a lossless JSON round-trip, so surface a
        // thrown failure as the structured { ok:false, summary, result } result
        // the host tool boundary (and the renderer) already understands.
        const action = String((args && args.action) || '').toLowerCase() || '(missing)';
        const failure = losslessJson(error);
        const message = (failure && failure.message) || String(failure);
        outcome = losslessJson({
          ok: false,
          summary: `apk_vm ${action} failed: ${message}`,
          result: { action, error: failure },
        });
      }
      // Fire-and-forget: the timeline must never slow down the Agent's call.
      void recordToolActivity(args, outcome, startedAt, exec);
      return outcome;
    },

    async executeInner(args, exec) {
      const action = String((args && args.action) || '').toLowerCase();

      // Reject unknown actions before any device/lease work: a typo must not
      // inherit a not-ready error or touch another session's VM.
      if (!TOOL_ACTIONS.includes(action)) {
        throw new Error(`unsupported apk_vm action: ${action}`);
      }

      // The playbook is a pure read of a packaged Markdown file: no VM handle
      // is resolved, so agents can read it even before the environment exists.
      if (action === 'guide') {
        const markdown = readAgentGuide();
        if (markdown === null) {
          return {
            ok: false,
            summary: 'the agent guide is not bundled with this build (docs/AGENTS.md is missing)',
            result: { path: 'docs/AGENTS.md' },
          };
        }
        const guideOwner = toolOwnerContext(args, exec);
        if (guideOwner && guideOwner.sessionId) markGuideSessionSeen(guideOwner.sessionId);
        return {
          ok: true,
          // DSH renders the tool summary as the model-visible text, so the
          // playbook itself must be the summary; result stays small/JSON-safe.
          summary: markdown,
          result: { path: 'docs/AGENTS.md', chars: markdown.length, bytes: Buffer.byteLength(markdown, 'utf8') },
        };
      }

      // Host-only helper actions: save artifacts, build a manifest and report
      // operator progress. They never resolve a VM handle or take a binding.
      if (action === 'save_artifact' || action === 'artifact_manifest' || action === 'operator_progress') {
        if (action === 'save_artifact') {
          const content = typeof args.content === 'string' ? args.content : '';
          if (!content) throw new Error('save_artifact requires non-empty content');
          if (content.length > OPERATOR_LIMITS.artifactChars) {
            throw new Error(`save_artifact content is too large (${content.length} > ${OPERATOR_LIMITS.artifactChars} chars)`);
          }
          const saveTo = typeof args.saveTo === 'string' ? args.saveTo.trim() : '';
          if (!saveTo) throw new Error('save_artifact requires saveTo (a workspace-relative path)');
          const saved = await saveArtifact(saveTo, exec, `apk-vm-artifact-${Date.now()}.md`, content);
          return {
            ok: true,
            summary: `artifact saved to ${saved.path} (${saved.bytes} bytes, sha256 ${saved.sha256.slice(0, 16)}...)`,
            result: { savedTo: saved.path, path: saved.path, bytes: saved.bytes, sha256: saved.sha256 },
          };
        }
        if (action === 'artifact_manifest') {
          const rawDir = typeof args.dir === 'string' ? args.dir.trim() : '';
          if (!rawDir) throw new Error('artifact_manifest requires dir (an artifact directory)');
          const dirAbs = resolveOutputLocal(rawDir, exec, '');
          const written = await writeArtifactManifest(dirAbs);
          return {
            ok: true,
            summary: `manifest written: ${written.manifestPath} (${written.files.length} file(s), ${written.manifest.totalBytes} bytes)`,
            result: {
              manifestPath: written.manifestPath,
              dir: dirAbs,
              count: written.files.length,
              totalBytes: written.manifest.totalBytes,
              files: written.files,
            },
          };
        }
        // operator_progress: the operator reports a checkpoint to its parent
        // conversation. The parent sees it as a message and can steer the
        // running operator with send_message.
        const pheader = (exec && exec.agent && exec.agent.session && exec.agent.session.header) || {};
        if (!isOperatorSession(pheader, operatorPreset)) {
          throw new Error('operator_progress is only available to the APK VM Operator subagent');
        }
        const progress = formatOperatorProgress(args || {});
        const parentId = pheader.parentSession ? String(pheader.parentSession) : '';
        if (!parentId) throw new Error('operator_progress: operator session has no parent session to report to');
        const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : null;
        if (!subagents || typeof subagents.sendMessage !== 'function') {
          throw new Error('ESUBAGENT_UNAVAILABLE: this DSH host cannot deliver operator progress');
        }
        const messageId = await subagents.sendMessage(
          exec.agent,
          parentId,
          [{ type: 'text', text: progress.text }],
          { signal: (exec && exec.signal) || new AbortController().signal },
        );
        return {
          ok: true,
          summary: `progress reported to parent (${progress.done}${progress.total ? `/${progress.total}` : ''}${progress.phase ? ` · ${progress.phase}` : ''})`,
          result: { ...progress, parentSession: parentId, messageId: messageId === undefined ? null : messageId },
        };
      }

      // Forced onboarding: the first apk_vm call in a fresh conversation
      // returns the playbook once and executes nothing (no VM handle, no
      // lease). Retrying the same action after reading it proceeds normally.
      if (cfg.guideOnNewSession !== false) {
        const ownerHint = toolOwnerContext(args, exec);
        const sessionId = ownerHint && ownerHint.sessionId;
        if (sessionId && !guideSessionSeen(sessionId)) {
          markGuideSessionSeen(sessionId);
          const markdown = readAgentGuide();
          if (markdown) {
            return {
              ok: true,
              summary:
                markdown +
                `\n\n---\n**One-time onboarding:** this guide was returned because this is the first apk_vm call in conversation \`${sessionId}\`; it is now marked as read. Your \`${action}\` call was not executed — repeat it to continue. The shared default VM is reused by every conversation until a session binds it: for long-lived debugging create_instance a dedicated VM.`,
              result: {
                guideRequired: true,
                guidePath: 'docs/AGENTS.md',
                requestedAction: action,
                sessionId,
                next: 'repeat the same apk_vm call after reading this guide',
              },
            };
          }
        }
      }

      // Resolve the VM handle lazily: only actions that actually reach the
      // device should trigger owner assignment/leasing.
      let toolApiPromise = null;
      const getToolApi = () => {
        if (!toolApiPromise) {
          toolApiPromise = resolveToolApi(args, exec).then((api) => {
            // The activity journal must name the VM that actually served the
            // call: implicit resolution may pick a different instance than the
            // requested/default id.
            if (api && exec) exec.apkvmInstanceId = api.id;
            // A default-VM tool call is real activity: keep the resident VM
            // awake instead of suspending it under an active agent.
            if (api && api.id === 'default' && instanceManager) instanceManager.noteSharedActivity();
            return api;
          });
        }
        return toolApiPromise;
      };

      if (action === 'list_instances') {
        const defaultStatus = await vm.status();
        const defaultOwnerInfo = instanceManager ? instanceManager.ownerInfo('default') : null;
        const instances = [
          {
            id: 'default',
            kind: 'default',
            avdName: defaultStatus.avd || vm.avdName || null,
            name: instanceManager ? instanceManager.nameFor('default', defaultStatus.avd || vm.avdName) : defaultStatus.avd || vm.avdName || null,
            port: vm.port || null,
            state: defaultStatus.state,
            serial: defaultStatus.serial || null,
            root: defaultStatus.root === true,
            binding: defaultOwnerInfo,
          },
          ...(instanceManager ? instanceManager.list() : []),
        ];
        return {
          ok: true,
          summary: instances.map((entry) => `${entry.name || entry.id}:${entry.state}${entry.serial ? '@' + entry.serial : ''}${entry.binding ? ' bound:' + entry.binding.label : ''}`).join(', '),
          result: { instances, maxInstances: instanceManager ? instanceManager.maxInstances : 1 },
        };
      }
      if (action === 'create_instance') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const instance = await instanceManager.create({ name: args.instanceName || args.name });
        registerInstanceRoutes?.(instance.id);
        const owner = toolOwnerContext(args, exec);
        if (owner.sessionId) instanceManager.claimOwner(instance.id, owner, { force: ownerTakeoverRequested(args) });
        if (args.start === true) void instance.start();
        const binding = instanceManager.ownerInfo(instance.id);
        return {
          ok: true,
          summary: `created instance ${instance.id} (avd=${instance.avdName}, port=${instance.port})${binding ? ' bound to ' + binding.label : ''}`,
          result: { id: instance.id, avdName: instance.avdName, port: instance.port, binding },
        };
      }
      if (action === 'rename_instance') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const id = String(args.instance || args.name || 'default');
        const result = await instanceManager.rename(id, args.name || args.instanceName || args.newName || args.label);
        if (!result.ok) throw new Error(result.error || 'rename failed');
        return { ok: true, summary: `renamed ${result.id} to ${result.name}`, result };
      }
      if (action === 'destroy_instance') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const id = args.instance || args.name;
        if (!id) throw new Error('destroy_instance requires instance');
        if (id === 'default') throw new Error('the default instance cannot be destroyed');
        if (args.confirm !== true) {
          throw new Error(
            `destroy_instance requires confirm=true: it deletes the instance AVD ${id} and all of its data. Inspect it first, then retry with confirm=true.`,
          );
        }
        const result = await instanceManager.destroy(id);
        disposeInstanceRoutes?.(id);
        return { ok: true, summary: `destroyed instance ${id}`, result };
      }

      if (action === 'env_snapshot') {
        const api = await getToolApi();
        const snapshot = await api.captureEnv();
        return {
          ok: true,
          summary: `env: mode=${snapshot.networkMode} forwards=${snapshot.forwards.length} reverses=${snapshot.reverses.length} dns=${snapshot.dnsServers.length} hosts=${snapshot.hostsEntries.length}`,
          result: snapshot,
        };
      }
      if (action === 'env_restore') {
        if (!args.envSnapshot || typeof args.envSnapshot !== 'object') throw new Error('env_restore requires envSnapshot');
        const api = await getToolApi();
        const result = await api.restoreEnv(args.envSnapshot);
        return { ok: result.ok === true, summary: `restored ${result.applied.length} env item(s)${result.errors.length ? `; ${result.errors.length} failed` : ''}`, result };
      }
      if (action === 'adb') {
        const adbArgs = Array.isArray(args.adbArgs)
          ? args.adbArgs.map(String)
          : String(args.adbCommand || '').trim().split(/\s+/).filter(Boolean);
        if (!adbArgs.length) throw new Error('adb requires adbArgs or adbCommand');
        const api = await getToolApi();
        const raw = await api.adb(adbArgs, { timeoutMs: Math.min(120000, Number(args.timeoutMs) || 30000), maxBytes: 2 * 1024 * 1024 });
        const asText = (value) => {
          if (value == null) return '';
          if (Buffer.isBuffer(value)) return value.toString('utf8');
          if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8');
          return String(value);
        };
        const stdout = asText(raw.stdout).slice(0, 200000);
        const stderr = asText(raw.stderr).slice(0, 20000);
        return {
          ok: raw.code === 0 && !raw.timedOut,
          summary: `adb ${adbArgs[0] || ''} exit ${raw.code}${raw.timedOut ? ' (timeout)' : ''}`,
          result: { code: raw.code, timedOut: raw.timedOut === true, stdout, stderr },
        };
      }

      if (action === 'apk_info') {
        if (!args.path) throw new Error('action=apk_info requires path (local .apk file)');
        const apkPath = resolveApkPath(args.path, rootsFor());
        const info = await vm.inspectApk(apkPath);
        return {
          ok: true,
          summary: `${info.label} (${info.packageName}) v${info.versionName || info.versionCode || '?'} targetSdk=${info.targetSdkVersion || '?'} permissions=${info.permissions.length}`,
          result: { path: apkPath, ...info },
        };
      }
      if (action === 'devices') {
        const listed = await vm.listDevices();
        return {
          ok: listed.ok !== false,
          summary: (listed.devices || []).map((entry) => `${entry.serial}:${entry.state}${entry.kind === 'physical' ? ' (physical)' : ''}`).join(', ') || '(no adb devices)',
          result: listed,
        };
      }
      if (action === 'attach_device') {
        if (!args.serial) throw new Error('action=attach_device requires serial');
        await stopScrcpy();
        await vm.attachDevice(args.serial);
        frame.at = 0;
        frame.buffer = null;
        return { ok: true, summary: `attached external device ${args.serial}`, result: await vm.status() };
      }
      if (action === 'detach_device') {
        await stopScrcpy();
        await vm.detachDevice();
        frame.at = 0;
        frame.buffer = null;
        return { ok: true, summary: 'detached external device; managed AVD identity restored', result: await vm.status() };
      }
      if (action === 'owner_status') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const bindings = instanceManager.ownerList();
        return {
          ok: true,
          summary: bindings.length
            ? bindings.map((entry) => `${entry.id}:${entry.label}`).join(', ')
            : 'no VM bindings',
          result: { default: instanceManager.ownerInfo('default'), bindings },
        };
      }
      if (action === 'claim_vm') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const id = String(args.instance || 'default');
        if (id !== 'default' && !instanceManager.get(id)) throw new Error(`unknown instance: ${id}`);
        const owner = toolOwnerContext(args, exec);
        if (id !== 'default' && !owner.sessionId) throw new Error('claim_vm for an extra instance requires a conversation session');
        const result = instanceManager.claimOwner(id, owner, { force: ownerTakeoverRequested(args) });
        if (result.previous) recordOwnershipAction('takeover', id, owner, result.previous);
        const binding = instanceManager.ownerInfo(id);
        return {
          ok: true,
          summary: `claimed ${id} for ${(binding && binding.label) || owner.label}${result.previous ? ` (took over from ${result.previous.label})` : ''}`,
          result: { instanceId: id, binding, previous: result.previous || null },
        };
      }
      if (action === 'release_vm') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        const id = String(args.instance || 'default');
        if (id !== 'default' && !instanceManager.get(id)) throw new Error(`unknown instance: ${id}`);
        const owner = toolOwnerContext(args, exec);
        const released = instanceManager.releaseOwner(id, owner, { force: ownerTakeoverRequested(args) });
        if (released) recordOwnershipAction('release', id, owner, released);
        return {
          ok: true,
          summary: released ? `released ${id} (was ${released.label || released.key})` : `${id} is not bound`,
          result: { instanceId: id, released },
        };
      }
      if (action === 'lock_vm') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        if (lockControl === 'user') throw new Error('vm-lock-restricted: only the user can lock a VM (use the panel Lock button); ask the user to lock it instead');
        const id = String(args.instance || 'default');
        if (id !== 'default' && !instanceManager.get(id)) throw new Error(`unknown instance: ${id}`);
        const owner = toolOwnerContext(args, exec);
        instanceManager.lockOwner(id, owner, { force: false });
        const locked = instanceManager.ownerInfo(id);
        recordOwnershipAction('lock', id, owner, locked);
        return {
          ok: true,
          summary: `locked ${id} for ${(locked && locked.label) || owner.label}; other agents and users are blocked until unlock_vm`,
          result: { instanceId: id, binding: locked },
        };
      }
      if (action === 'unlock_vm') {
        if (!instanceManager) throw new Error('multi-instance support is disabled');
        if (lockControl === 'user') throw new Error('vm-lock-restricted: only the user can unlock a VM (use the panel Unlock button); ask the user to unlock it instead');
        const id = String(args.instance || 'default');
        if (id !== 'default' && !instanceManager.get(id)) throw new Error(`unknown instance: ${id}`);
        const owner = toolOwnerContext(args, exec);
        instanceManager.unlockOwner(id, owner, { force: false });
        const unlocked = instanceManager.ownerInfo(id);
        recordOwnershipAction('unlock', id, owner, unlocked);
        return {
          ok: true,
          summary: `unlocked ${id}${unlocked && unlocked.locked ? '' : ' (already unlocked)'}`,
          result: { instanceId: id, binding: unlocked },
        };
      }

      const api = await getToolApi();
      if (action === 'flow_list') {
        return {
          ok: true,
          summary: `${(await flowRecorder.list(api.id)).length} saved flow(s) on ${api.id}`,
          result: { instance: api.id, recording: flowRecorder.isRecording(api.id), flows: await flowRecorder.list(api.id) },
        };
      }
      if (action === 'flow_start') {
        const flow = flowRecorder.start(api.id, args.name);
        return { ok: true, summary: `recording flow ${flow.name} (${flow.id}) on ${api.id}`, result: flow };
      }
      if (action === 'flow_stop') {
        const flow = await flowRecorder.stop(api.id);
        return { ok: true, summary: `saved flow ${flow.name} (${flow.id}, ${flow.events} events)`, result: flow };
      }
      if (action === 'flow_replay') {
        if (!args.flowId) throw new Error('action=flow_replay requires flowId from flow_list');
        await ensureToolApiReady(api, action);
        const replayed = await flowRecorder.replay(args.flowId, async (payload) => api.input(payload), {
          instanceId: api.id,
        });
        return { ok: true, summary: `replayed ${replayed.steps} step(s) from ${replayed.name}`, result: replayed };
      }
      if (action.startsWith('skill_')) {
        if (action === 'skill_list') {
          const skills = await skillStore.list();
          const active = skillRecorder.active(api.id);
          return {
            ok: true,
            summary: `${skills.length} Skill(s) on ${api.id}${active ? `; recording ${active.skill.name}` : ''}`,
            result: { instance: api.id, skills: skills.map(skillSummary), recording: active ? skillSummary(active.skill) : null },
          };
        }
        if (action === 'skill_get') {
          const id = String(args.skillId || '').trim();
          if (!id) throw new Error('skill_get requires skillId');
          const skill = await skillStore.get(id);
          if (!skill) throw new Error(`unknown Skill: ${id}`);
          return { ok: true, summary: `${skill.name}: ${skill.steps.length} step(s), ${skill.codebook.entries.length} code(s)`, result: skill };
        }
        if (action === 'skill_delete') {
          const id = String(args.skillId || '').trim();
          if (!id) throw new Error('skill_delete requires skillId');
          const removed = await skillStore.remove(id);
          return { ok: true, summary: `deleted Skill ${id}`, result: { removed } };
        }
        if (action === 'skill_start') {
          const started = await skillRecorder.start(api.id, {
            name: args.skillName || args.name,
            id: args.skillId,
            package: args.packageName,
            description: args.description,
            target: args.targetCode,
            codebook: args.codebook,
          });
          return { ok: true, summary: `recording Skill ${started.name}; use control_* with codes, then skill_stop`, result: started };
        }
        if (action === 'skill_stop') {
          const saved = await skillRecorder.stop(api.id, {
            name: args.skillName || args.name,
            package: args.packageName,
            description: args.description,
          });
          return { ok: true, summary: `saved Skill ${saved.name} (${saved.id}, ${saved.steps.length} steps)`, result: saved };
        }
        if (action === 'skill_cancel') {
          return { ok: true, summary: `cancelled recording on ${api.id}`, result: { cancelled: skillRecorder.cancel(api.id) } };
        }
        if (action === 'skill_save') {
          const id = String(args.skillId || '').trim();
          const existing = id ? await skillStore.get(id) : null;
          const source = {
            ...(existing || {}),
            ...(id ? { id } : {}),
            ...(args.skillName ? { name: args.skillName } : {}),
            ...(args.description ? { description: args.description } : {}),
            ...(args.packageName ? { package: args.packageName } : {}),
            ...(args.targetCode ? { target: args.targetCode } : {}),
            ...(args.codebook ? { codebook: args.codebook } : {}),
            ...(Array.isArray(args.skillSteps) ? { steps: args.skillSteps } : {}),
          };
          const saved = await skillStore.save(normalizeSkill(source));
          return { ok: true, summary: `saved Skill ${saved.name} (${saved.id}, ${saved.steps.length} steps)`, result: saved };
        }
        if (action === 'skill_codebook') {
          const active = skillRecorder.active(api.id);
          if (active) {
            const codebook = await skillRecorder.updateCodebook(api.id, args.codebook || {});
            return { ok: true, summary: `updated recording codebook (${codebook.entries.length} codes)`, result: { codebook } };
          }
          const id = String(args.skillId || '').trim();
          if (!id) throw new Error('skill_codebook requires skillId when no recording is active');
          const skill = await skillStore.get(id);
          if (!skill) throw new Error(`unknown Skill: ${id}`);
          skill.codebook = normalizeCodebook(args.codebook || {});
          const saved = await skillStore.save(skill);
          return { ok: true, summary: `saved codebook for ${saved.name} (${saved.codebook.entries.length} codes)`, result: saved };
        }
        if (action === 'skill_run') {
          const id = String(args.skillId || '').trim();
          if (!id) throw new Error('skill_run requires skillId');
          const skill = await skillStore.get(id);
          if (!skill) throw new Error(`unknown Skill: ${id}`);
          await ensureToolApiReady(api, action);
          const result = await runSkill(skill, api, {
            speed: args.speed,
            untilCode: args.untilCode || args.targetCode,
            variables: args.variables,
            dryRun: args.dryRun === true,
            timeoutMs: args.timeoutMs,
            package: args.packageName,
          });
          return {
            ok: true,
            summary: `ran ${skill.name}: ${result.stepsRun}/${result.stepsTotal} step(s) in ${result.durationMs}ms${result.reached ? `, reached ${result.untilCode}` : result.untilCode ? `, target ${result.untilCode} not reached` : ''}`,
            result,
          };
        }
        throw new Error(`unsupported skill action: ${action}`);
      }
      if (action.startsWith('control_')) {
        return toolControlAction(api, action, args);
      }
      if (action === 'storage') {
        const report = await collectStorage({
          sdkRoot: storageSdkRoot(),
          avdRoot: avdRoot || undefined,
          knownAvds: [
            vm.avdName,
            ...(instanceManager ? instanceManager.list().map((item) => item.avdName) : []),
          ].filter(Boolean),
          activeAvds: [
            ...(['ready', 'booting', 'starting'].includes(vm._state) ? [vm.avdName] : []),
            ...(instanceManager
              ? instanceManager
                  .list()
                  .filter((item) => ['ready', 'booting', 'starting'].includes(item.state))
                  .map((item) => item.avdName)
              : []),
          ].filter(Boolean),
        });
        return {
          ok: true,
          summary:
            `AVD ${formatBytes(report.totals.avdBytes)}, snapshots ` +
            `${formatBytes(report.totals.snapshotBytes)}, SDK ${formatBytes(report.totals.sdkBytes)}, ` +
            `temp ${formatBytes(report.totals.tempBytes)}, free ${formatBytes(report.totals.freeBytes)}`,
          result: report,
        };
      }
      if (action === 'clean_storage') {
        if (!args.storageAction) throw new Error('action=clean_storage requires storageAction');
        const storageAction = String(args.storageAction).toLowerCase();
        const knownAvds = [
          vm.avdName,
          ...(instanceManager ? instanceManager.list().map((item) => item.avdName) : []),
        ].filter(Boolean);
        const activeAvds = [
          ...(['ready', 'booting', 'starting'].includes(vm._state) ? [vm.avdName] : []),
          ...(instanceManager
            ? instanceManager
                .list()
                .filter((item) => ['ready', 'booting', 'starting'].includes(item.state))
                .map((item) => item.avdName)
            : []),
        ].filter(Boolean);
        let result;
        if (storageAction === 'temp') result = await cleanTempFiles();
        else if (storageAction === 'snapshots') {
          if (args.confirm !== true) throw new Error('clean_storage snapshots requires confirm=true');
          const target = String(args.avdName || vm.avdName || 'dsh_apk');
          if (activeAvds.includes(target)) throw new Error(`AVD ${target} is active; stop it first`);
          result = await cleanSnapshots({ avdName: target, avdRoot: avdRoot || undefined });
        } else if (storageAction === 'orphan-avds') {
          if (args.confirm !== true) throw new Error('clean_storage orphan-avds requires confirm=true');
          result = await cleanOrphanAvds({ knownAvds, activeAvds, avdRoot: avdRoot || undefined });
        } else if (storageAction === 'corrupt-snapshots') {
          if (args.confirm !== true) throw new Error('clean_storage corrupt-snapshots requires confirm=true');
          result = await cleanCorruptSnapshots({ activeAvds, avdRoot: avdRoot || undefined });
        } else if (storageAction === 'crash-dumps') {
          if (args.confirm !== true) throw new Error('clean_storage crash-dumps requires confirm=true');
          result = await cleanCrashDumps();
        } else if (storageAction === 'compress-avd' || storageAction === 'decompress-avd') {
          result = await compactAvdFolder({
            avdRoot: avdRoot || undefined,
            decompress: storageAction === 'decompress-avd',
          });
        } else if (storageAction === 'compact-userdata') {
          if (args.confirm !== true) throw new Error('clean_storage compact-userdata requires confirm=true');
          result = await compactUserdataForPlugin(instanceManager, cfg, avdRoot || undefined, { compress: args.compress === true });
        } else if (storageAction === 'build-shared-base') {
          if (args.confirm !== true) throw new Error('clean_storage build-shared-base requires confirm=true');
          result = await buildSharedUserdataBaseForPlugin(instanceManager, cfg, avdRoot || undefined, args.instance || "default");
        } else throw new Error(`unsupported storageAction: ${storageAction}`);
        return {
          ok: true,
          summary: `${storageAction}: freed ${formatBytes(result.freedBytes)}`,
          result,
        };
      }
      if (action === 'network') {
        const networkAction = String(args.networkAction || 'info').toLowerCase();
        // `proxy` already exists as a top-level action; accept it here too because
        // callers naturally try `action=network, networkAction=proxy`.
        if (networkAction === 'proxy') {
          if (args.enabled === false || args.clear === true) {
            const result = await api.setProxy({ enabled: false });
            return { ok: true, summary: 'proxy cleared', result };
          }
          const result = await api.setProxy({ host: args.host, port: args.port, bypass: args.bypass, enabled: true });
          return { ok: true, summary: result.proxy ? `proxy=${result.proxy}` : 'proxy set', result };
        }
        if (networkAction === 'mode') {
          const result = api.setNetworkMode(args.networkMode || args.mode);
          return { ok: true, summary: `network mode: ${result.mode}`, result };
        }
        if (networkAction === 'dns') {
          const servers = Array.isArray(args.servers) ? args.servers : String(args.servers || '').split(',');
          const result = await api.setDnsServers(servers);
          return { ok: true, summary: `DNS: ${(result.servers || []).join(', ') || '(default)'}`, result };
        }
        if (networkAction === 'pcap') {
          const result = api.setTcpdumpPath(args.pcapPath);
          return { ok: true, summary: result.enabled ? `pcap -> ${result.path}` : 'pcap disabled', result };
        }
        await ensureToolApiReady(api, action);
        if (networkAction === 'info') {
          const result = await api.networkInfo();
          return {
            ok: true,
            summary: `mode=${result.mode} proxy=${result.proxy || 'off'} forwards=${result.forwards.length} dns=${(result.dnsServers || []).join(',') || 'default'}`,
            result,
          };
        }
        if (networkAction === 'hosts') {
          const result = await api.setHosts(Array.isArray(args.entries) ? args.entries : []);
          return { ok: true, summary: `hosts applied: ${result.entries}`, result };
        }
        if (networkAction === 'test') {
          const result = await api.testNetwork({ host: args.testHost, port: args.testPort });
          return { ok: result.ok, summary: result.checks.map((item) => `${item.name}:${item.ok ? 'ok' : 'fail'}`).join(', '), result };
        }
        if (networkAction === 'forward-add') {
          if (!args.localPort || !args.remotePort) throw new Error('forward-add requires localPort and remotePort');
          const result = await api.addPortForward(args.localPort, args.remotePort, { shared: args.shared === true });
          return { ok: true, summary: `forward tcp:${result.localPort} -> ${result.remotePort}`, result };
        }
        if (networkAction === 'forward-remove') {
          if (!args.localPort) throw new Error('forward-remove requires localPort');
          const result = await api.removePortForward(args.localPort);
          return { ok: true, summary: `removed forward tcp:${result.localPort}`, result };
        }
        if (networkAction === 'reverse-add') {
          if (!args.localPort || !args.remotePort) throw new Error('reverse-add requires localPort (guest) and remotePort (host)');
          const result = await api.addReverse(args.localPort, args.remotePort);
          return { ok: true, summary: `reverse guest 127.0.0.1:${result.localPort} -> host 127.0.0.1:${result.hostPort}`, result };
        }
        if (networkAction === 'reverse-remove') {
          if (!args.localPort) throw new Error('reverse-remove requires localPort');
          const result = await api.removeReverse(args.localPort);
          return { ok: true, summary: `removed reverse tcp:${result.localPort}`, result };
        }
        if (networkAction === 'reverse-list') {
          const result = await api.listReverse();
          return { ok: true, summary: `${result.length} reverse forward(s)`, result: { reverses: result, count: result.length } };
        }
        if (networkAction === 'validate') {
          const result = await api.networkValidation();
          return { ok: result.validated === true, summary: result.validated ? 'network is VALIDATED' : 'network is not VALIDATED', result };
        }
        throw new Error(`unsupported networkAction: ${networkAction}`);
      }
      if (action === 'start') {
        const timeoutMs = Math.max(15000, Math.min(300000, Number(args.timeoutMs) || TOOL_START_WAIT_MS));
        const snapshot = await withToolTimeout(
          Promise.resolve().then(() => api.start()),
          timeoutMs,
          `APK VM instance ${api.id} did not finish starting within ${Math.round(timeoutMs / 1000)}s; it may be waiting for a foreign or wedged emulator. Check state/logTail, stop it if needed, then retry.`,
        );
        return { ok: true, summary: `started ${api.id}`, result: snapshot || {} };
      }
      if (action === 'stop') {
        const snapshot = await api.stop();
        return { ok: true, summary: `stopped ${api.id}`, result: snapshot || {} };
      }
      // Local push/pull paths are validated before the device readiness gate:
      // an outside-roots or missing local file must fail with an actionable
      // error even when the VM is stopped, booting or wedged.
      let prevalidatedLocalPath;
      if (action === 'push' || action === 'pull') {
        if (action === 'pull' && (args.dest !== undefined || args.saveTo !== undefined)) {
          prevalidatedLocalPath = resolveOutputLocal(
            args.dest !== undefined ? args.dest : args.saveTo,
            exec,
            path.basename(String(args.remotePath || 'pulled.bin')) || 'pulled.bin',
          );
        } else {
          prevalidatedLocalPath = resolveDebugLocal(args.path, action === 'push');
        }
      }
      const status = await ensureToolApiReady(api, action);
      switch (action) {
        case 'info': {
          const result = await api.deviceInfo();
          await api.ensureRoot();
          const vp = result.viewport || {};
          const kb = result.keyboard ? result.keyboard.visible : undefined;
          const extra =
            vp.cssW && vp.cssH
              ? ` | viewport ${vp.cssW}x${vp.cssH} CSS @${vp.dpr}x | keyboard=${kb === true ? 'visible' : kb === false ? 'hidden' : 'unknown'}`
              : '';
          return {
            ok: true,
            setup: { autoSetup: activeAutoSetup().status() },
            summary: `${api.id} ${status.serial}: Android ${result.identity?.release || '?'} root=${result.root}${extra}`,
            result,
          };
        }
        case 'shell': {
          if (!args.command) throw new Error('action=shell requires command');
          const result = await api.shell(args.command, { timeoutMs: Math.min(120000, Number(args.timeoutMs) || 30000) });
          return { ok: result.ok, summary: `$ ${args.command}\n${result.stdout || result.stderr || ''}`.slice(0, 20000), result };
        }
        case 'logcat': {
          const postFilter = Boolean(args.keyword || args.regex);
          const rawLines = postFilter ? Math.min(1000, Math.max(Number(args.lines) || 200, 200)) : args.lines;
          const tagFilter = args.tag ? `-s ${args.tag}` : '';
          const filter = [args.filter || '', tagFilter].filter(Boolean).join(' ');
          const result = await api.logcat({ lines: rawLines, filter, buffer: args.buffer || '' });
          const rawLinesOut = Array.isArray(result.lines) ? result.lines : [];
          let lines = rawLinesOut;
          if (args.keyword) lines = lines.filter((line) => String(line).includes(String(args.keyword)));
          if (args.regex) {
            let re;
            try {
              re = new RegExp(String(args.regex));
            } catch (error) {
              throw new Error(`logcat: invalid regex: ${error.message}`);
            }
            lines = lines.filter((line) => re.test(String(line)));
          }
          const filtered = Boolean(args.keyword || args.regex || args.tag);
          const text = lines.join('\n');
          let saved = null;
          if (args.saveTo) saved = await saveArtifact(args.saveTo, exec, `apk-vm-logcat-${Date.now()}.log`, text);
          const out = {
            ...result,
            lines,
            text,
            ...(filtered ? { filtered: true, rawLineCount: rawLinesOut.length } : {}),
            ...(saved ? { savedTo: saved.path } : {}),
          };
          const header = filtered ? `${lines.length} line(s) after filter (of ${rawLinesOut.length})\n` : '';
          return {
            ok: result.ok !== false,
            summary: `${header}${text.slice(-20000)}${saved ? `\n(saved to ${saved.path})` : ''}`.slice(0, 20000),
            result: out,
          };
        }
        case 'getprop': {
          const result = await api.getprop(args.name);
          return { ok: true, summary: `${result.name}=${result.value}`, result };
        }
        case 'setprop': {
          const result = await api.setprop(args.name, args.value);
          return { ok: true, summary: `set ${result.name}=${result.value} (root=${result.root})`, result };
        }
        case 'packages': {
          const result = await api.listPackages({ thirdPartyOnly: args.all !== true });
          return { ok: true, summary: `${result.packages.length} package(s): ${result.packages.slice(0, 20).map((p) => p.packageName).join(', ')}`, result };
        }
        case 'tap': {
          const x = Number(args.x);
          const y = Number(args.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('action=tap requires numeric x and y (device coordinates)');
          const result = await api.input({ type: 'tap', x, y });
          const settleMs = await settleDelay(args.settleMs);
          return {
            ok: result.ok,
            summary: `tap ${Math.round(x)},${Math.round(y)} on ${api.id}${settleMs ? ` (settled ${settleMs}ms)` : ''}`,
            result: { ...result, settleMs },
          };
        }
        case 'swipe': {
          const coords = [args.x1, args.y1, args.x2, args.y2].map(Number);
          if (!coords.every(Number.isFinite)) throw new Error('action=swipe requires numeric x1,y1,x2,y2');
          const durationMs = Math.max(1, Math.min(60000, Number(args.durationMs) || 300));
          const result = await api.input({ type: 'swipe', x1: coords[0], y1: coords[1], x2: coords[2], y2: coords[3], durationMs });
          const settleMs = await settleDelay(args.settleMs);
          return {
            ok: result.ok,
            summary: `swipe ${coords.slice(0, 2).join(',')} -> ${coords.slice(2).join(',')} (${durationMs}ms) on ${api.id}${settleMs ? ` (settled ${settleMs}ms)` : ''}`,
            result: { ...result, settleMs },
          };
        }
        case 'long_press': {
          const x = Number(args.x);
          const y = Number(args.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('action=long_press requires numeric x and y');
          const durationMs = Math.max(300, Math.min(60000, Number(args.durationMs) || 800));
          const result = await api.input({ type: 'swipe', x1: x, y1: y, x2: x, y2: y, durationMs });
          const settleMs = await settleDelay(args.settleMs);
          return {
            ok: result.ok,
            summary: `long-press ${Math.round(x)},${Math.round(y)} (${durationMs}ms) on ${api.id}${settleMs ? ` (settled ${settleMs}ms)` : ''}`,
            result: { ...result, settleMs },
          };
        }
        case 'key': {
          if (!args.key) throw new Error('action=key requires key (e.g. HOME, BACK, ENTER)');
          const result = await api.input({ type: 'key', key: args.key });
          return { ok: result.ok, summary: `key ${args.key} on ${api.id}`, result };
        }
        case 'hide_keyboard': {
          if (typeof api.hideKeyboard !== 'function') throw new Error('hide_keyboard: not supported on this VM');
          const result = await api.hideKeyboard();
          const summary = result.hidden
            ? `hid soft keyboard (${result.method}) on ${api.id}`
            : result.wasVisible === false
              ? `soft keyboard was not visible on ${api.id}`
              : `soft keyboard still visible on ${api.id}`;
          return { ok: true, summary, result };
        }
        case 'text': {
          if (typeof args.text !== 'string' || !args.text) throw new Error('action=text requires a non-empty text string');
          if (/[^\x00-\x7f]/.test(args.text) && typeof api.typeText === 'function') {
            const result = await api.typeText(args.text);
            return { ok: true, summary: `typed ${args.text.length} Unicode chars on ${api.id}`, result };
          }
          const result = await api.input({ type: 'text', text: args.text });
          return { ok: result.ok, summary: `typed ${args.text.length} chars on ${api.id}`, result };
        }
        case 'webview': {
          const action = String(args.webviewAction || 'list').toLowerCase();
          const target = args.webviewTarget || args.targetId;
          if (action === 'list' || action === 'info') {
            if (typeof api.webviewTargets !== 'function') throw new Error('webview: CDP bridge is unavailable');
            const rawTargets = await api.webviewTargets();
            const targets = (Array.isArray(rawTargets) ? rawTargets : []).map((item, index) => ({
              index,
              targetId: item.id,
              id: item.id,
              title: item.title || '',
              url: item.url || '',
              type: item.type || 'page',
            }));
            const listing = targets
              .map((item) => `[${item.index}] ${item.targetId} | ${item.title || '(untitled)'} | ${item.url} | ${item.type}`)
              .join('\n');
            return {
              ok: true,
              summary: `${targets.length} WebView target(s) on ${api.id}${listing ? `\n${listing}` : ''}`,
              result: {
                targets,
                count: targets.length,
                hint: 'Pass webviewTarget as targetId, 1-based index, URL substring, or title substring.',
              },
            };
          }
          if (action === 'eval') {
            if (!args.script) throw new Error('webview eval requires script');
            const value = await api.webviewEval(args.script, { target });
            const maxChars = args.maxChars === 0 ? 0 : Math.max(200, Math.min(200000, Number(args.maxChars) || 4000));
            let fullText;
            try {
              fullText = JSON.stringify(value, null, 2);
            } catch {
              fullText = String(value);
            }
            if (fullText === undefined) fullText = String(value);
            const totalChars = fullText.length;
            const truncated = maxChars > 0 && totalChars > maxChars;
            let resultPath = null;
            if (truncated || args.saveTo) {
              const saved = await saveArtifact(args.saveTo, exec, `apk-vm-eval-${Date.now()}.json`, fullText);
              resultPath = saved.path;
            }
            const preview = previewJsValue(value, maxChars === 0 ? Math.max(totalChars + 16, 1000) : maxChars);
            const isFn = value && typeof value === 'object' && value.__type === 'function';
            const hint = isFn
              ? `Hint: the expression evaluated to a function (${value.name || 'anonymous'}); call it instead, e.g. "(() => (${args.script})())()".`
              : undefined;
            const more = truncated
              ? ` ... [truncated: showing ${maxChars} of ${totalChars} chars${resultPath ? `; full JSON at ${resultPath}` : ''}]`
              : '';
            return {
              ok: true,
              summary: `evaluated JS in WebView on ${api.id} => ${preview}${more}${hint ? `\n${hint}` : ''}`,
              result: {
                value,
                totalChars,
                truncated,
                maxChars,
                ...(resultPath ? { resultPath } : {}),
                ...(hint ? { hint } : {}),
              },
            };
          }
          if (action === 'click') {
            if (!args.selector) throw new Error('webview click requires selector');
            const raw = await api.webviewClick(args.selector, { target });
            const clicked = raw === true ? { ok: true } : raw && typeof raw === 'object' ? raw : { ok: raw !== false };
            const settleMs = await settleDelay(args.settleMs);
            const detail = `${clicked.tag ? ` <${clicked.tag}>` : ''}${clicked.text ? ` "${clicked.text}"` : ''}`;
            return {
              ok: clicked.ok !== false,
              summary: `clicked WebView selector ${args.selector}${detail}${settleMs ? `, settled ${settleMs}ms` : ''}`,
              result: { ...clicked, selector: args.selector, settleMs },
            };
          }
          if (action === 'wait_for' || action === 'waitfor') {
            if (!args.selector) throw new Error('webview wait_for requires selector');
            const timeoutMs = Math.max(1, Math.min(120000, Number(args.timeoutMs) || 10000));
            const waited = await api.webviewWaitFor(args.selector, { target, timeoutMs });
            const detail = waited && typeof waited === 'object' && waited.waitedMs !== undefined ? ` after ${waited.waitedMs}ms` : ` within ${timeoutMs}ms`;
            return {
              ok: true,
              summary: `WebView selector ${args.selector} appeared${detail}`,
              result: { selector: args.selector, ...(waited && typeof waited === 'object' ? waited : {}) },
            };
          }
          if (action === 'insert_text' || action === 'inserttext' || action === 'type') {
            if (typeof args.text !== 'string' || !args.text) throw new Error('webview insert_text requires text');
            const inserted = await api.webviewInsertText(args.text, { target, selector: args.selector });
            return {
              ok: true,
              summary: `inserted ${args.text.length} chars into WebView on ${api.id}`,
              result: { chars: args.text.length, ...(inserted && typeof inserted === 'object' ? inserted : {}) },
            };
          }
          throw new Error(`webview: unknown webviewAction ${action}; use list|eval|click|wait_for|insert_text`);
        }
        case 'type_text': {
          if (typeof args.text !== 'string' || !args.text) throw new Error('action=type_text requires a non-empty text string');
          if (args.selector) {
            if (typeof api.webviewInsertText !== 'function') throw new Error('type_text with selector requires a CDP/WebView bridge');
            await api.webviewInsertText(args.text, { target: args.webviewTarget || args.targetId, selector: args.selector });
            return { ok: true, summary: `inserted ${args.text.length} Unicode chars into ${args.selector} on ${api.id}` };
          }
          if (typeof api.typeText === 'function') {
            const result = await api.typeText(args.text);
            return {
              ok: true,
              summary: `typed ${args.text.length} Unicode chars on ${api.id}`,
              result,
            };
          }
          throw new Error('type_text: H.264 control stream is unavailable; open the VM panel once to start streaming, or pass a WebView selector');
        }
        case 'tap_css': {
          const x = Number(args.cssX !== undefined ? args.cssX : args.x);
          const y = Number(args.cssY !== undefined ? args.cssY : args.y);
          if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('action=tap_css requires numeric cssX/cssY (viewport CSS pixels)');
          const info = await api.deviceInfo();
          const map = info.coordinateMap || {};
          const dpr = Number(args.dpr !== undefined ? args.dpr : map.dpr);
          const offsetX = Number(args.offsetX !== undefined ? args.offsetX : map.offsetX || 0);
          const offsetY = Number(
            args.offsetY !== undefined
              ? args.offsetY
              : args.statusBar !== undefined
                ? args.statusBar
                : map.offsetY || 0,
          );
          if (!Number.isFinite(dpr) || dpr <= 0) throw new Error('tap_css: devicePixelRatio is unknown; pass dpr explicitly');
          const dx = Math.round(x * dpr + offsetX);
          const dy = Math.round(y * dpr + offsetY);
          const result = await api.input({ type: 'tap', x: dx, y: dy });
          const settleMs = await settleDelay(args.settleMs);
          return {
            ok: result.ok,
            summary: `tap CSS ${x},${y} -> device ${dx},${dy} (dpr=${dpr}, offset=${offsetX},${offsetY}) on ${api.id}${settleMs ? ` (settled ${settleMs}ms)` : ''}`,
            result: { css: { x, y }, device: { x: dx, y: dy }, dpr, offset: { x: offsetX, y: offsetY }, input: result, settleMs },
          };
        }
        case 'tap_selector': {
          if (!args.selector) throw new Error('action=tap_selector requires selector');
          if (typeof api.webviewClick !== 'function') throw new Error('tap_selector: no CDP/WebView bridge is available');
          const raw = await api.webviewClick(args.selector, { target: args.webviewTarget || args.targetId });
          const clicked = raw === true ? { ok: true } : raw && typeof raw === 'object' ? raw : { ok: raw !== false };
          if (clicked.ok === false) throw new Error(`tap_selector failed: ${clicked.error || clicked.reason || 'click did not complete'}`);
          const settleMs = await settleDelay(args.settleMs);
          const detail = `${clicked.tag ? ` <${clicked.tag}>` : ''}${clicked.text ? ` "${clicked.text}"` : ''}${
            clicked.x !== undefined && clicked.x !== null ? ` at CSS ${Math.round(clicked.x)},${Math.round(clicked.y)}` : ''
          }${clicked.method ? ` via ${clicked.method}` : ''}`;
          return {
            ok: true,
            summary: `clicked selector ${args.selector}${detail}${settleMs ? `, settled ${settleMs}ms` : ''}`,
            result: { ...clicked, selector: args.selector, settleMs },
          };
        }
        case 'wait_for': {
          const timeoutMs = Math.max(0, Math.min(120000, Number(args.timeoutMs) || 10000));
          const pollMs = Math.max(25, Math.min(2000, Number(args.pollMs) || 250));
          const started = Date.now();
          const deadline = started + timeoutMs;
          const wt = args.webviewTarget || args.targetId;
          const mode = args.predicate ? 'predicate' : args.selector ? 'selector' : args.testid ? 'testid' : args.http ? 'http' : args.text ? 'text' : 'seconds';
          let last = null;
          if (mode === 'seconds') {
            const waitMs = Math.min(timeoutMs, Math.max(0, Number(args.seconds || 0) * 1000));
            await new Promise((resolve) => setTimeout(resolve, waitMs));
            return { ok: true, summary: `waited ${waitMs}ms on ${api.id}`, result: { mode: 'seconds', waitedMs: waitMs } };
          }
          while (Date.now() <= deadline) {
            try {
              if (mode === 'selector' || mode === 'testid') {
                const selector = mode === 'testid' ? `testid:${args.testid}` : args.selector;
                if (typeof api.webviewQuery === 'function') {
                  last = await api.webviewQuery(selector, { target: wt });
                  if (last && last.found) {
                    const waitedMs = Date.now() - started;
                    return {
                      ok: true,
                      summary: `selector appeared after ${waitedMs}ms: ${selector}${last.tag ? ` <${last.tag}>` : ''}${last.text ? ` "${last.text}"` : ''}`,
                      result: { mode, selector, waitedMs, ...last },
                    };
                  }
                }
              } else if (mode === 'predicate') {
                if (typeof api.webviewEval === 'function') {
                  const value = await api.webviewEval(String(args.predicate), { target: wt });
                  const truthy = !(
                    value === false ||
                    value === null ||
                    value === undefined ||
                    value === 0 ||
                    value === '' ||
                    (value && typeof value === 'object' && value.ok === false)
                  );
                  last = { value };
                  if (truthy) {
                    const waitedMs = Date.now() - started;
                    return {
                      ok: true,
                      summary: `predicate became truthy after ${waitedMs}ms`,
                      result: { mode, predicate: args.predicate, waitedMs, value },
                    };
                  }
                }
              } else if (mode === 'http') {
                const response = await fetch(String(args.http), { redirect: 'manual' });
                last = { status: response.status, ok: response.ok, url: response.url };
                if (response.ok) {
                  const waitedMs = Date.now() - started;
                  return { ok: true, summary: `HTTP ${response.status} after ${waitedMs}ms`, result: { mode, waitedMs, ...last } };
                }
              } else if (mode === 'text') {
                const dump = await api.uiDump();
                const needle = String(args.text);
                last = { nodes: dump.nodes, matched: String(dump.xml || '').includes(needle) };
                if (last.matched) {
                  const waitedMs = Date.now() - started;
                  return { ok: true, summary: `UI text appeared after ${waitedMs}ms`, result: { mode, waitedMs, ...last } };
                }
              }
            } catch (error) {
              last = { error: error.message };
            }
            if (Date.now() + pollMs > deadline) break;
            await new Promise((resolve) => setTimeout(resolve, pollMs));
          }
          throw new Error(`wait_for timed out after ${timeoutMs}ms (${mode}): ${JSON.stringify(last)}`);
        }
        case 'install': {
          const installed = await api.install(args.path);
          return { ok: true, summary: `${api.id}: installed ${installed.packageName} (${installed.label})`, result: installed };
        }
        case 'push': {
          const localPath = prevalidatedLocalPath || resolveDebugLocal(args.path, true);
          const result = await api.pushFile(localPath, args.remotePath);
          return { ok: true, summary: `pushed ${localPath} -> ${result.remotePath}`, result };
        }
        case 'pull': {
          const localPath = prevalidatedLocalPath || resolveDebugLocal(args.path, false);
          await fsp.mkdir(path.dirname(localPath), { recursive: true });
          const result = await api.pullFile(args.remotePath, localPath);
          return { ok: true, summary: `pulled ${args.remotePath} -> ${result.localPath}`, result };
        }
        case 'reboot': {
          const result = await api.reboot(args.mode || '', { restoreEnv: args.restoreEnv !== false });
          return {
            ok: true,
            summary: `rebooting ${api.id} (${result.mode})${result.restoreScheduled ? '; env restore scheduled' : ''}`,
            result,
          };
        }
        case 'root': {
          const ok = await api.ensureRoot();
          const debug = await api.status();
          return { ok, summary: `${api.id}: adb root ${ok ? 'enabled' : 'unavailable'}`, result: debug };
        }
        case 'force_stop': {
          const result = await api.forceStop(args.packageName);
          return { ok: result.ok, summary: `force-stopped ${args.packageName}`, result };
        }
        case 'clear_data': {
          const result = await api.clearData(args.packageName);
          return { ok: result.ok, summary: `cleared data ${args.packageName}`, result };
        }
        case 'uninstall': {
          const result = await api.uninstall(args.packageName);
          return { ok: result.ok, summary: `uninstalled ${args.packageName}`, result };
        }
        case 'screenshot': {
          if (args.hideKeyboard === true && typeof api.hideKeyboard === 'function') {
            try {
              await api.hideKeyboard();
            } catch {
              /* best effort */
            }
          }
          let result = args.overlay === true ? await api.screenshotAnnotated() : await api.screenshot();
          if (args.saveTo) {
            const target = resolveOutputLocal(args.saveTo, exec, `apk-vm-shot-${Date.now()}.png`);
            await fsp.mkdir(path.dirname(target), { recursive: true });
            await fsp.copyFile(result.path, target);
            const digest = await fileDigest(target);
            result = { ...result, sourcePath: result.path, savedTo: target, path: target, bytes: digest.bytes, sha256: digest.sha256 };
          }
          const kind = args.overlay === true ? `annotated screenshot (${result.nodes} nodes)` : `${api.id}: screenshot`;
          return {
            ok: true,
            summary: `${kind} saved to ${result.path} (${result.bytes} bytes${result.sha256 ? `, sha256 ${result.sha256.slice(0, 16)}…` : ''})`,
            result,
          };
        }
        case 'rotate': {
          const result = await api.rotate(args.mode || args.orientation || 'landscape');
          return { ok: true, summary: `rotation locked to ${result.rotation}`, result };
        }
        case 'ui_dump': {
          const result = await api.uiDump();
          return { ok: true, summary: `UI dump: ${result.nodes} nodes, ${result.bytes} bytes`, result };
        }
        case 'inspect_ui': {
          const dump = await api.uiDump();
          let screen = null;
          try {
            screen = await api.screenSize();
          } catch {
            screen = null;
          }
          const inspector = buildInspectorPayload(dump, screen);
          const interactive = inspector.nodes.filter((node) => node.interactive);
          return {
            ok: true,
            summary:
              `${inspector.nodes.length} UI node(s), ${interactive.length} interactive; ` +
              `screen ${screen ? `${screen.width}x${screen.height}` : '?'}`,
            result: inspector,
          };
        }
        case 'proxy': {
          if (args.enabled === false || args.clear === true) {
            const cleared = await api.setProxy({ enabled: false });
            return { ok: true, summary: 'HTTP proxy cleared', result: cleared };
          }
          if (args.host !== undefined) {
            const applied = await api.setProxy({ host: args.host, port: args.port, bypass: args.bypass, enabled: true });
            return { ok: true, summary: `HTTP proxy set to ${applied.proxy}`, result: applied };
          }
          return { ok: true, summary: 'current HTTP proxy settings', result: await api.getProxy() };
        }
        case 'install_ca': {
          if (!args.path) throw new Error('action=install_ca requires path to a .pem/.crt certificate');
          const installed = await api.installCaCertificate(args.path);
          return {
            ok: true,
            summary: `installed CA ${installed.fileName}${installed.systemCa ? ' (system+user)' : ' (user store)'}`,
            result: installed,
          };
        }
        case 'find_ui': {
          const dump = await api.uiDump();
          const matches = parseUiNodes(dump.xml).filter((node) => uiNodeMatches(node, args)).slice(0, 20);
          return {
            ok: matches.length > 0,
            summary: matches.length
              ? matches.map((node) => `${node.text || node.contentDesc || node.resourceId || node.className} @ ${node.center ? `${node.center.x},${node.center.y}` : '?'}`).join('\n')
              : 'no matching UI node',
            result: { count: matches.length, matches },
          };
        }
        case 'assert_text': {
          const dump = await api.uiDump();
          const matches = parseUiNodes(dump.xml).filter((node) => uiNodeMatches(node, args));
          const found = matches.length > 0;
          return {
            ok: found,
            summary: found ? `found ${matches.length} matching UI node(s)` : `assertion failed: no matching UI node for ${args.text || args.resourceId || args.contentDesc || args.className || '?'}`,
            result: { found, count: matches.length, matches: matches.slice(0, 20) },
          };
        }
        case 'tap_text': {
          const dump = await api.uiDump();
          const target = parseUiNodes(dump.xml).find((node) => uiNodeMatches(node, args) && node.center);
          if (!target) throw new Error(`tap_text: no matching UI node for ${args.text || args.resourceId || args.contentDesc || ''}`);
          const result = await api.input({ type: 'tap', x: target.center.x, y: target.center.y });
          const settleMs = await settleDelay(args.settleMs);
          return {
            ok: result.ok,
            summary: `tapped ${target.text || target.contentDesc || target.resourceId || target.className} at ${target.center.x},${target.center.y}${settleMs ? ` (settled ${settleMs}ms)` : ''}`,
            result: { target, input: result, settleMs },
          };
        }
        case 'clipboard_get': {
          const text = await api.getClipboard();
          return { ok: true, summary: `clipboard (${String(text).length} chars): ${String(text).slice(0, 2000)}`, result: { text } };
        }
        case 'clipboard_set': {
          if (typeof args.text !== 'string') throw new Error('action=clipboard_set requires text');
          const result = await api.setClipboard(args.text, args.paste === true);
          return { ok: true, summary: `clipboard set (${args.text.length} chars${args.paste === true ? ', paste' : ''})`, result };
        }
        case 'record': {
          const result = await api.screenRecord({ seconds: args.seconds });
          return { ok: true, summary: `recorded ${result.seconds}s to ${result.localPath}`, result };
        }
        case 'perf': {
          const result = await api.perfSnapshot();
          return { ok: true, summary: `load ${result.loadavg}, mem ${result.memFreeKb || '?'}/${result.memTotalKb || '?'} kB free`, result };
        }
        default:
          throw new Error(`unsupported apk_vm action: ${action || '(missing)'}`);
      }
    },

  };

  // ── APK VM Operator ────────────────────────────────────────────────────────
  // A dedicated operator subagent (preset `apk-vm-operator`, defined in
  // cordis.patch.yml) does the actual apk_vm work in its own context, so the
  // calling conversation only receives a short report. The dispatch is
  // non-blocking: the operator's final report arrives as the normal subagent
  // completion notice.
  const vmOperatorTool = {
    name: operatorToolName,
    description:
      'Delegate Android VM work to the APK VM Operator subagent: a specialist that runs apk_vm in its own context ' +
      '(install an APK, drive the UI, assert results, collect screenshots/logs). Write a self-contained task brief: goal, ' +
      'acceptance checks, constraints (what NOT to touch), the VM instance id if any, and where to save evidence. The ' +
      'operator has no history from this conversation and returns a short report (STATUS / DID / EVIDENCE / NOT_DONE / NEXT). ' +
      'Returns immediately after dispatch; the operator result arrives as a subagent completion notice. For a single quick ' +
      'status check, calling apk_vm directly is cheaper. Optional provider/model/reasoning_effort pick the operator LLM ' +
      'route (omit to inherit this session). For long tasks pass artifactDir so screenshots/report land in the workspace ' +
      '(the operator writes a manifest.json with bytes/sha256), checklist for required must-check items (answered item by ' +
      'item; blocked items are surfaced at the top), and attachments for reference files/images. The operator can report ' +
      'progress via apk_vm operator_progress; you may steer the running operator with send_message.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task: {
          type: 'string',
          description: 'Self-contained task brief: goal, acceptance checks, constraints (what NOT to touch), the VM instance id if any, and where to save evidence. The operator has no history from this conversation.',
        },
        name: { type: 'string', description: 'Optional operator name (for follow-ups / recognition).' },
        instance: { type: 'string', description: 'Optional VM instance id (default, extra, remote-…); passed to the operator as a hint.' },
        provider: { type: 'string', description: 'Optional LLM provider for the operator (must be paired with model).' },
        model: { type: 'string', description: 'Optional LLM model for the operator (must be paired with provider).' },
        reasoning_effort: { type: 'string', description: 'Optional reasoning effort id for the operator (requires provider and model to be set).' },
        artifactDir: {
          type: 'string',
          description: 'Optional workspace-relative directory for the operator\'s outputs (screenshots, report, manifest.json). Defaults to .apk-vm/operator/<stamp>-<label>. The operator must save screenshots/report there and call artifact_manifest; the report references file names relative to this directory.',
        },
        checklist: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional must-check items (max 30, each <= 300 chars). The operator must answer every item (covered / partially / blocked + evidence) in its CHECKLIST section and put any blocked item at the top.',
        },
        attachments: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional reference files from the host: workspace-relative or absolute paths under the workspace, allowed roots, or the temp dir (max 20). Text documents are inlined (capped); images are copied to <artifactDir>/attachments and a temp path is given so the operator can push them to the guest.',
        },
      },
      required: ['task'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          ok: { type: 'boolean' },
          summary: { type: 'string' },
          result: { type: 'object' },
        },
        required: ['ok', 'summary'],
      },
      render: (_args, value) => [
        {
          type: 'text',
          text:
            (value && value.summary) ||
            JSON.stringify((value && value.result) || value, null, 2).slice(0, 20000),
        },
      ],
    },
    timeoutMs: 180000,
    async execute(args, exec) {
      let outcome;
      try {
        outcome = losslessJson(await this.executeInner(args, exec));
      } catch (error) {
        const failure = losslessJson(error);
        const message = (failure && failure.message) || String(failure);
        outcome = losslessJson({
          ok: false,
          summary: `${operatorToolName} failed: ${message}`,
          result: { action: 'operator', error: failure },
        });
      }
      return outcome;
    },

    async executeInner(args, exec) {
      const task = typeof (args && args.task) === 'string' ? args.task.trim() : '';
      if (!task) throw new Error(`${operatorToolName} requires a non-empty task`);
      const parent = exec && exec.agent ? exec.agent : null;
      if (!parent) throw new Error(`${operatorToolName} requires a calling agent (no agent was attached to this tool call)`);
      const header = (parent.session && parent.session.header) || {};
      if (isSubagentCaller(header)) {
        throw new Error(`${operatorToolName} cannot be called from inside a subagent; call apk_vm directly, or return the request to the main session`);
      }
      const subagents = typeof ctx.get === 'function' ? ctx.get('subagents') : null;
      if (!subagents || typeof subagents.startActivation !== 'function') {
        throw new Error('ESUBAGENT_UNAVAILABLE: this DSH has no subagent runtime; continue with apk_vm directly');
      }
      if (typeof subagents.getProvider === 'function' && !subagents.getProvider(OPERATOR_PROVIDER)) {
        throw new Error(`ESUBAGENT_UNAVAILABLE: subagent provider "${OPERATOR_PROVIDER}" is not available; continue with apk_vm directly`);
      }
      const modelArgs = normalizeOperatorModelArgs(args || {});
      if (!modelArgs.ok) throw new Error(modelArgs.message);
      const instance = args && typeof args.instance === 'string' ? args.instance.trim() : '';
      const owner = toolOwnerContext({}, exec);
      const ownerKey = (owner && owner.key) || SHARED_OWNER_ID;
      const label = shortOperatorLabel(task, `${operatorToolName} task`);
      const workspaceDir = workspaceDirFor(exec);
      const rawArtifactDir = args && typeof args.artifactDir === 'string' ? args.artifactDir.trim() : '';
      const checklist = normalizeOperatorChecklist(args && args.checklist);
      const attachmentPaths = normalizeOperatorAttachments(args && args.attachments);
      let artifactDirRel = '';
      let artifactDirAbs = '';
      if (rawArtifactDir) {
        const cleaned = sanitizeOperatorArtifactDir(rawArtifactDir);
        if (!cleaned) {
          throw new Error(
            `${operatorToolName}: artifactDir must be a workspace-relative path (no absolute path, drive prefix, "~" or "..")`,
          );
        }
        artifactDirAbs = resolveOutputLocal(cleaned, exec, '');
        const wsAbs = workspaceDir ? path.resolve(workspaceDir) : '';
        artifactDirRel =
          wsAbs && artifactDirAbs === wsAbs
            ? '.'
            : wsAbs && artifactDirAbs.startsWith(wsAbs + path.sep)
              ? path.relative(wsAbs, artifactDirAbs).replace(/\\/g, '/')
              : cleaned;
      } else if (workspaceDir && existsSync(workspaceDir)) {
        artifactDirRel = defaultOperatorArtifactDir(label);
        artifactDirAbs = path.resolve(workspaceDir, artifactDirRel);
      }
      if (artifactDirAbs) await fsp.mkdir(artifactDirAbs, { recursive: true });
      const stamp = Date.now().toString(36);
      let attachments = [];
      if (attachmentPaths.length) {
        if (!artifactDirAbs) {
          artifactDirRel = defaultOperatorArtifactDir(label);
          artifactDirAbs = path.join(os.tmpdir(), 'apk-vm-operator', artifactDirRel.replace(/^\.apk-vm\/operator\//, ''));
          artifactDirRel = artifactDirAbs;
          await fsp.mkdir(artifactDirAbs, { recursive: true });
        }
        try {
          attachments = await prepareOperatorAttachments(attachmentPaths, exec, artifactDirAbs, stamp);
        } catch (error) {
          throw new Error(`${operatorToolName}: ${(error && error.message) || error}`);
        }
      }
      const promptText = buildOperatorPrompt(task, instance, {
        artifactDir: artifactDirRel,
        artifactDirAbs,
        attachments,
        checklist,
      });
      const slot = operatorSlots.reserve(ownerKey);
      if (!slot.ok) {
        const active = (slot.active || []).map((item) => item.name || item.childId || 'operator').join(', ');
        throw new Error(`EOPERATOR_BUSY: ${operatorToolName} is already running for this session (${active || 'active operator'}); wait for it to finish, or raise operatorMaxConcurrent (current ${operatorMaxConcurrent})`);
      }
      let activation;
      try {
        activation = await subagents.startActivation({
          provider: OPERATOR_PROVIDER,
          // The durable `subagent/descriptor` event stores `label`; it must be
          // a JSON string (the built-in tool passes `description` here).
          label,
          agentPreset: operatorPreset,
          prompt: [{ type: 'text', text: promptText }],
          parent,
          delivery: 'parent',
          // `signal` is a required part of SubagentActivationSpec; fall back
          // to a fresh, never-aborted signal when the tool call has none.
          signal: (exec && exec.signal) || new AbortController().signal,
          ...(args && typeof args.name === 'string' && args.name.trim() ? { name: args.name.trim() } : {}),
          ...(modelArgs.agentOptions ? { agentOptions: modelArgs.agentOptions } : {}),
        });
      } catch (error) {
        operatorSlots.release(ownerKey, slot.token);
        const message = (error && error.message) || String(error);
        throw new Error(`${operatorToolName} dispatch failed: ${message}`);
      }
      const name = activation && activation.name ? String(activation.name) : null;
      const childId = activation && activation.childId ? String(activation.childId) : null;
      operatorSlots.update(ownerKey, slot.token, { name, childId });
      // The operator reports back through the normal subagent completion notice.
      // Keep the concurrency slot until its run settles, and never reject here.
      if (activation && activation.result && typeof activation.result.then === 'function') {
        Promise.resolve(activation.result).then(
          () => operatorSlots.release(ownerKey, slot.token),
          () => operatorSlots.release(ownerKey, slot.token),
        );
      } else {
        operatorSlots.release(ownerKey, slot.token);
      }
      return {
        ok: true,
        summary:
          `APK VM Operator dispatched (${name || 'operator'})` +
          (artifactDirRel ? `; artifacts -> ${artifactDirRel}` : '') +
          (checklist.length ? `; checklist ${checklist.length} item(s)` : '') +
          (attachments.length ? `; ${attachments.length} attachment(s)` : ''),
        result: {
          kind: 'activation',
          name,
          ...(childId ? { childId } : {}),
          preset: operatorPreset,
          provider: OPERATOR_PROVIDER,
          label,
          ...(artifactDirRel ? { artifactDir: artifactDirRel, artifactDirAbs } : {}),
          ...(checklist.length ? { checklist } : {}),
          ...(attachments.length
            ? {
                attachments: attachments.map((a) => ({
                  name: a.name,
                  kind: a.kind,
                  bytes: a.bytes,
                  sha256: a.sha256,
                  ...(a.tempPath ? { tempPath: a.tempPath } : {}),
                })),
              }
            : {}),
          ...(modelArgs.agentOptions ? { agentOptions: modelArgs.agentOptions } : {}),
        },
      };
    },
  };

  ctx.inject(['tools'], (host) => {
    host.effect(() => {
      try {
        return host.tools.register(apkVmTool);
      } catch (error) {
        if (typeof console !== 'undefined' && typeof console.error === 'function') {
          console.error('[apk-vm] apk_vm tool registration failed', error);
        }
        throw error;
      }
    }, 'dsh-apk-vm: apk_vm tool');
  });

  if (operatorEnabled) {
    ctx.inject(['tools'], (host) => {
      host.effect(() => {
        try {
          return host.tools.register(vmOperatorTool);
        } catch (error) {
          if (typeof console !== 'undefined' && typeof console.error === 'function') {
            console.error(`[apk-vm] ${operatorToolName} tool registration failed`, error);
          }
          throw error;
        }
      }, `dsh-apk-vm: ${operatorToolName} tool`);
    });
  }
}
