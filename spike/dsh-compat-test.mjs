// Keep the DSH compatibility claims enforced by the plugin manager and shown by
// the marketplace in sync. The host evaluates engines.dsh with semver
// (includePrerelease); dsh.compatibility.dshReleases is its tested-release table.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const client = fs.readFileSync(path.join(root, 'client.js'), 'utf8');

const tested = ['0.2.1-rc.3', '0.2.2-rc.1', '0.3.0-rc.4', '0.4.0-rc.1', '0.4.0-rc.2'];
const clauses = pkg.engines.dsh.split('||').map((clause) => clause.trim());
assert.deepEqual(
  clauses,
  tested.map((release) => `>=${release}`),
  'engines.dsh lists every tested DSH release',
);

const releases = pkg.dsh?.compatibility?.dshReleases;
assert.ok(releases && typeof releases === 'object', 'dsh.compatibility.dshReleases exists');
assert.equal(releases['0.4.0-rc.1+'], 'compatible', 'DSH 0.4.0-rc.1 is marked compatible');
assert.equal(releases['0.4.0-rc.2+'], 'compatible', 'DSH 0.4.0-rc.2 is marked compatible');
for (const [release, status] of Object.entries(releases)) {
  assert.ok(release.endsWith('+'), `${release} is a release baseline`);
  assert.equal(status, 'compatible', `${release} is marked compatible`);
  assert.ok(
    clauses.includes(`>=${release.slice(0, -1)}`),
    `${release} has a matching engines.dsh clause`,
  );
}

assert.equal(pkg.version, '0.17.1', 'adaptation has a release version');
assert.equal(pkg.dsh?.bundle?.patch, './cordis.patch.yml', 'bundle patch declaration remains');
assert.equal(pkg.dsh?.client?.platform, 'web', 'client platform remains web');
assert.equal(pkg.dsh?.client?.immediately, true, 'client remains an immediately-loaded row');
assert.deepEqual(
  pkg.dsh?.client?.inject,
  ['@deepseek-ai/dsh-client-ui-slots', '@deepseek-ai/dsh-client-locale'],
  'client still injects the slots and locale packages',
);
assert.ok(
  client.includes(`var CLIENT_VERSION = '${pkg.version}';`),
  'client version matches the package version',
);

console.log(`PASS DSH compatibility manifest: ${tested.join(', ')}`);
console.log('DSH COMPATIBILITY TESTS PASS');
