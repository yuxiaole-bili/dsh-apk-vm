/**
 * Persisted overrides for the plugin settings page.
 *
 * The DSH plugin manager stores plugin rows in `cordis.patch.yml`, but editing
 * that file through the config editor restarts the plugin (and therefore the
 * Android VM). Most of our settings only affect future decisions, so we keep a
 * small overlay file in the plugin state directory instead and apply the safe
 * subset in place. The file lives next to the other plugin state:
 *
 *   <dataDir>/.apk-vm/plugin-settings.json
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const PLUGIN_SETTINGS_VERSION = 1;

/** Path of the plugin settings overlay for a profile data directory. */
export function pluginSettingsPath(stateDir) {
  return path.join(String(stateDir || process.cwd()), '.apk-vm', 'plugin-settings.json');
}

/** Read the overlay; missing/corrupt files fall back to an empty value map. */
export function loadPluginSettings(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const values = parsed && typeof parsed === 'object' && parsed.values && typeof parsed.values === 'object'
      ? parsed.values
      : {};
    return { version: PLUGIN_SETTINGS_VERSION, values };
  } catch {
    return { version: PLUGIN_SETTINGS_VERSION, values: {} };
  }
}

/** Atomically persist the overlay. Returns false when the write fails. */
export function savePluginSettings(file, values) {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const payload = JSON.stringify({
      version: PLUGIN_SETTINGS_VERSION,
      savedAt: new Date().toISOString(),
      values: values && typeof values === 'object' ? values : {},
    }, null, 2);
    const temporary = `${file}.${process.pid}.${Date.now().toString(36)}.tmp`;
    writeFileSync(temporary, payload, 'utf8');
    renameSync(temporary, file);
    return true;
  } catch {
    return false;
  }
}

/** Merge a settings overlay over the row config (overlay wins). */
export function mergePluginSettings(config, values) {
  const base = config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  const overlay = values && typeof values === 'object' && !Array.isArray(values) ? values : {};
  return { ...base, ...overlay };
}
