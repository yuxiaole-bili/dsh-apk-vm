#!/usr/bin/env node
/**
 * Hermetic tests for the 0.15 binding model (no emulator, no network).
 *
 *   node spike/bindings-test.mjs
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  BINDINGS_VERSION,
  DEFAULT_BIND_TTL_MS,
  DEFAULT_ORPHAN_TTL_MS,
  SHARED_OWNER_ID,
  BindingBook,
  BindingError,
  bindingConflictMessage,
  bindingsPath,
  loadBindings,
  migrateLeases,
  normalizeSessionId,
  publicBinding,
  saveBindings,
} from '../lib/bindings.js';

let checks = 0;
const ok = (value, message) => { checks += 1; assert.ok(value, message); };
const eq = (actual, expected, message) => { checks += 1; assert.deepEqual(actual, expected, message); };
const throws = (fn, code, message) => {
  checks += 1;
  assert.throws(fn, (error) => {
    assert.ok(error instanceof BindingError, message);
    assert.equal(error.code, code, message);
    assert.equal(error.status, 409, message);
    return true;
  }, message);
};

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'apkvm-bindings-'));

try {
  console.log('bindings: helpers');
  eq(normalizeSessionId('  session-abc  '), 'session-abc');
  eq(normalizeSessionId('ci-1234'), 'ci-1234');
  eq(normalizeSessionId('   '), null);
  eq(normalizeSessionId(null), null);
  eq(normalizeSessionId('x'.repeat(129)), null);
  eq(normalizeSessionId('bad\u0000id'), null);
  eq(BINDINGS_VERSION, 2);
  eq(DEFAULT_BIND_TTL_MS, 30 * 60 * 1000);
  eq(DEFAULT_ORPHAN_TTL_MS, 2 * 60 * 60 * 1000);

  console.log('bindings: store');
  const file = bindingsPath(path.join(temp, 'state'));
  ok(file.endsWith('bindings.json'), 'storage file name');
  eq(loadBindings(file), []);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ not json', 'utf8');
  eq(loadBindings(file), []);
  const saved = saveBindings(file, [{ instanceId: 'default', kind: 'shared', ownerId: 'shared', expiresAt: Date.now() + 1000 }]);
  ok(saved === true, 'saveBindings writes atomically');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  eq(raw.version, 2);
  ok(typeof raw.savedAt === 'string' && raw.savedAt.length > 10, 'savedAt present');
  eq(raw.bindings.length, 1);
  const badFile = path.join(temp, 'not-a-dir');
  fs.writeFileSync(badFile, 'x', 'utf8');
  eq(saveBindings(path.join(badFile, 'bindings.json'), []), false);

  console.log('bindings: shared and session');
  let now = 1_000_000;
  const book = new BindingBook({ now: () => now, ttlMs: 60_000, orphanTtlMs: 120_000 });
  const shared = book.bind({ instanceId: 'default', kind: 'shared' });
  eq(shared.binding.kind, 'shared');
  eq(shared.binding.ownerId, SHARED_OWNER_ID);
  eq(shared.binding.expiresAt, now + 60_000);
  ok(shared.created === true, 'first bind creates');
  const again = book.bind({ instanceId: 'default', kind: 'shared' });
  eq(again.created, false);
  now += 1_000;
  book.bind({ instanceId: 'default', kind: 'shared' });
  eq(book.get('default').expiresAt, now + 60_000, 'same owner refreshes');

  const session = book.bind({ instanceId: 'extra:a1', sessionId: 'session-a' });
  eq(session.binding.kind, 'session');
  eq(session.binding.ownerId, 'session-a');
  throws(() => book.bind({ instanceId: 'extra:a1', sessionId: 'session-b' }), 'vm-bound', 'second session is rejected');
  const conflict = (() => { try { book.bind({ instanceId: 'extra:a1', sessionId: 'session-b' }); } catch (error) { return error; } })();
  ok(conflict.binding && conflict.binding.ownerLabel === 'session-a', 'conflict carries the current binding');
  book.bind({ instanceId: 'extra:b0', sessionId: 'session-b' });
  throws(() => book.bind({ instanceId: 'extra:a2', sessionId: 'session-b' }), 'vm-bound', 'one session has one VM binding');
  eq(book.findForOwner('session-a').instanceId, 'extra:a1');
  eq(book.findForOwner('session-c'), null);

  console.log('bindings: takeover and lock');
  now += 2_000;
  const taken = book.takeover('extra:a1', { sessionId: 'session-b' });
  eq(taken.previous.ownerId, 'session-a');
  eq(taken.binding.ownerId, 'session-b');
  eq(taken.binding.locked, false);
  eq(book.get('extra:b0'), null, 'takeover releases the incoming owner\'s previous binding');
  const lock = book.lock('extra:a1', { sessionId: 'session-b' });
  eq(lock.locked, true);
  eq(lock.lockedAt, now);
  throws(() => book.lock('extra:a1', { sessionId: 'session-a' }), 'vm-locked', 'foreign lock rejected');
  throws(() => book.bind({ instanceId: 'extra:a1', sessionId: 'session-a' }), 'vm-locked', 'locked binding cannot be stolen');
  throws(() => book.release('extra:a1', { sessionId: 'session-a' }), 'vm-locked', 'foreign release rejected');
  throws(() => book.unlock('extra:a1', { sessionId: 'session-a' }), 'vm-locked', 'foreign unlock rejected');
  eq(book.unlock('extra:a1', { sessionId: 'session-a', force: true }).locked, false);
  eq(book.release('extra:a1', { sessionId: 'session-b' }).ownerId, 'session-b');
  eq(book.get('extra:a1'), null);

  console.log('bindings: expiry, touch and orphan');
  now += 1_000;
  const extra = book.bind({ instanceId: 'extra:b1', sessionId: 'session-c' });
  eq(book.touch('extra:b1', 'session-c').expiresAt, now + 60_000);
  eq(book.touch('extra:b1', 'session-a'), null);
  eq(book.touch('missing', 'session-c'), null);
  now += 61_000;
  eq(book.get('extra:b1'), null, 'expired binding disappears');
  const expired = book.expire();
  ok(expired.includes('default'), 'expire() also drops an idle shared binding');
  eq(book.get('default'), null);
  const extra2 = book.bind({ instanceId: 'extra:b2', sessionId: 'session-d' });
  const orphan = book.orphan('extra:b2', { ttlMs: 120_000 });
  eq(orphan.kind, 'orphan');
  eq(orphan.ownerId, null);
  eq(orphan.expiresAt, now + 120_000);
  eq(book.get('extra:b2').kind, 'orphan');
  throws(() => book.bind({ instanceId: 'extra:b2', sessionId: 'session-e' }), 'vm-bound', 'orphan needs explicit cleanup');
  ok(book.release('extra:b2', { sessionId: 'session-e', force: true }) !== null, 'force release drops orphan record');
  eq(book.get('extra:b2'), null);

  console.log('bindings: snapshot, restore and clear');
  now += 1_000;
  book.bind({ instanceId: 'default', kind: 'shared' });
  book.bind({ instanceId: 'extra:c1', sessionId: 'session-f' });
  book.lock('extra:c1', { sessionId: 'session-f' });
  const snapshot = book.snapshot();
  ok(snapshot.length >= 2, 'snapshot has records');
  ok(snapshot.some((entry) => entry.instanceId === 'default' && entry.kind === 'shared'), 'shared binding in snapshot');
  const restoredBook = new BindingBook({ now: () => now });
  eq(restoredBook.restore(snapshot), snapshot.length);
  eq(restoredBook.get('extra:c1').locked, true);
  eq(restoredBook.get('default').kind, 'shared');
  const expiredBook = new BindingBook({ now: () => now + 10 * 60_000 });
  eq(expiredBook.restore(snapshot), 0);
  const broken = new BindingBook({ now: () => now });
  eq(broken.restore([{ instanceId: 'x', kind: 'session', ownerId: '' }]), 0);
  book.clear();
  eq(book.list().length, 0);

  console.log('bindings: migration');
  const leases = [
    { id: 'default', scope: 'shared', lastSeenAt: now - 1_000, reservedUntil: now + 10_000 },
    { id: 'extra:d1', scope: 'conversation', sessionId: 'session-g', lastSeenAt: now - 1_000, reservedUntil: now + 10_000 },
    { id: 'extra:d2', scope: 'project', ownerKey: 'session:session-h', lastSeenAt: now - 1_000 },
    { id: 'extra:d3', scope: 'conversation', sessionId: 'session-i', lastSeenAt: now - 10 * 60_000, reservedUntil: now - 1 },
    { id: 'extra:d4', scope: 'conversation', lastSeenAt: now - 1_000 },
  ];
  const migrated = migrateLeases(leases, { now, ttlMs: 60_000 });
  eq(migrated.length, 3);
  eq(migrated[0].kind, 'shared');
  eq(migrated[0].ownerId, SHARED_OWNER_ID);
  eq(migrated[1].kind, 'session');
  eq(migrated[1].ownerId, 'session-g');
  eq(migrated[2].ownerId, 'session-h');
  ok(migrated.every((entry) => !('reservedUntil' in entry)), 'reservedUntil is dropped');
  const migratedBook = new BindingBook({ now: () => now });
  eq(migratedBook.restore(migrated), 3);
  eq(migratedBook.get('default').kind, 'shared');

  console.log('bindings: messages and errors');
  const lockedBinding = { instanceId: 'default', kind: 'session', ownerId: 'session-z', expiresAt: now + 1000, locked: true };
  ok(bindingConflictMessage('default', lockedBinding).includes('locked by session-z'), 'locked message');
  const boundBinding = { instanceId: 'default', kind: 'session', ownerId: 'session-z', expiresAt: now + 1000, locked: false };
  ok(bindingConflictMessage('default', boundBinding).includes('is bound to session-z'), 'bound message');
  ok(bindingConflictMessage('default', boundBinding).includes(new Date(now + 1000).toISOString()), 'bound message has expiry');
  eq(publicBinding(null), null);
  const error = new BindingError('default', 'vm-bound', 'msg', boundBinding);
  eq(error.status, 409);
  eq(error.code, 'vm-bound');
  eq(error.binding.ownerLabel, 'session-z');

  console.log(`bindings: ${checks} checks passed`);
} finally {
  fs.rmSync(temp, { recursive: true, force: true });
}
