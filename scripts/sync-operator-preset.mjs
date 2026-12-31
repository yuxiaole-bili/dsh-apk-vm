#!/usr/bin/env node
// Regenerate the `preset-apk-vm-operator` block in cordis.patch.yml from
// OPERATOR_PERSONA in lib/vm-operator.js. Run after editing the persona:
//   node scripts/sync-operator-preset.mjs
// `--check` exits 1 when cordis.patch.yml is out of date (used by tests).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { OPERATOR_PERSONA, OPERATOR_PRESET_ID } from '../lib/vm-operator.js';

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const patchPath = path.join(root, 'cordis.patch.yml');
export const OPERATOR_START_MARKER = '# >>> apk-vm-operator preset (generated from lib/vm-operator.js by scripts/sync-operator-preset.mjs)';
export const OPERATOR_END_MARKER = '# <<< apk-vm-operator preset';

const indentBlock = (text, spaces) =>
  String(text)
    .replace(/\r\n/g, '\n')
    .replace(/\n+$/, '')
    .split('\n')
    .map((line) => (line.length ? ' '.repeat(spaces) + line : ''))
    .join('\n');

/** The generated YAML block that declares the operator agent preset. */
export function operatorPresetBlock(persona = OPERATOR_PERSONA, presetId = OPERATOR_PRESET_ID) {
  return [
    OPERATOR_START_MARKER,
    '# APK VM Operator: a dedicated subagent preset (row id preset-apk-vm-operator).',
    '# vm_operator (index.js) spawns it through the `spawn` subagent provider: a',
    '# fresh child session with the operator persona and only the apk_vm tool',
    '# visible (tool-registry-native allow list). Its apk_vm calls inherit the',
    "# calling session's VM binding via toolOwnerContext() in index.js.",
    '- insert:',
    '    - id: preset-apk-vm-operator',
    "      name: '@deepseek-ai/dsh-agent-preset'",
    '      config:',
    `        id: ${presetId}`,
    '        name: APK VM Operator',
    '        description: Dedicated Android VM operator subagent dispatched by vm_operator; runs apk_vm in its own context and returns a short evidence report.',
    '        order: 20',
    '        plugins:',
    '          - id: persona',
    "            name: '@deepseek-ai/dsh-persona'",
    '            config:',
    '              prefix: |-',
    indentBlock(persona, 16),
    '          - id: tool-registry-native',
    "            name: '@deepseek-ai/dsh-tool-registry-native'",
    '            config:',
    '              allow: [apk_vm]',
    '          - id: compaction',
    '            name: cordis:group',
    '            group: true',
    '            isolate:',
    '              compaction: true',
    '              toolResultPruner: true',
    '            config:',
    '              - id: compaction-basic',
    "                name: '@deepseek-ai/dsh-compaction-basic'",
    '              - id: tool-result-pruner',
    "                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'",
    '                config:',
    '                  thresholdChars: 8192',
    '                  headChars: 4096',
    '                  tailChars: 1024',
    OPERATOR_END_MARKER,
  ].join('\n');
}

/** Insert/replace the generated block in the patch text. */
export function upsertOperatorPreset(text, block = operatorPresetBlock()) {
  const start = text.indexOf(OPERATOR_START_MARKER);
  if (start >= 0) {
    const end = text.indexOf(OPERATOR_END_MARKER, start);
    if (end < 0) throw new Error('cordis.patch.yml has the operator start marker but no end marker');
    return text.slice(0, start) + block + text.slice(end + OPERATOR_END_MARKER.length);
  }
  return `${text.replace(/\s+$/, '')}\n\n${block}\n`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const current = readFileSync(patchPath, 'utf8');
  const next = upsertOperatorPreset(current);
  if (process.argv.includes('--check')) {
    if (next !== current) {
      console.error('cordis.patch.yml is out of date: run node scripts/sync-operator-preset.mjs');
      process.exit(1);
    }
    console.log('operator preset: in sync');
  } else if (next !== current) {
    writeFileSync(patchPath, next, 'utf8');
    console.log('operator preset: updated cordis.patch.yml');
  } else {
    console.log('operator preset: already in sync');
  }
}
