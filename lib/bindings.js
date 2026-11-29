/**
 * VM binding model (RFC 0.15).
 *
 * A binding answers one question: "which session owns the right to control
 * instance X right now?" It replaces the old lease/scope/reservation/lock
 * stack (lib/vm-ownership.js, lib/lease-store.js, lib/http-owner.js).
 *
 * Records:
 *   { instanceId, kind: 'shared'|'session'|'orphan', ownerId, since, expiresAt, locked, lockedAt }
 *
 * - kind 'shared'  : only the default instance, ownerId 'shared', any session may operate.
 * - kind 'session' : owned by exactly one session id; TTL refreshed by touch().
 * - kind 'orphan'  : extra instance stopped after its session binding ended; kept until
 *                    expiresAt, then the reaper deletes it. ownerId is null.
 *
 * All methods are synchronous and single-threaded. Callers that need to guard
 * long async work should resolve the target binding first and then act on it.
 */

import fs from 'node:fs';
import path from 'node:path';

export const BINDINGS_VERSION = 2;
export const DEFAULT_BIND_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_ORPHAN_TTL_MS = 2 * 60 * 60 * 1000;
export const SHARED_OWNER_ID = 'shared';
const MAX_SESSION_ID_LENGTH = 128;

/** Canonicalise a session id (`session-…`, `ci-1234`, …). Returns null when unusable. */
export function normalizeSessionId(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > MAX_SESSION_ID_LENGTH) return null;
  if (/[\u0000-\u001f\u007f]/.test(text)) return null;
  return text;
}

export function bindingsPath(stateDir) {
  return path.join(String(stateDir), 'bindings.json');
}

export function loadBindings(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const entries = Array.isArray(raw) ? raw : Array.isArray(raw.bindings) ? raw.bindings : [];
    return entries.filter((entry) => entry && typeof entry.instanceId === 'string' && entry.instanceId.length > 0);
  } catch {
    return [];
  }
}

/** Atomic write; returns false instead of throwing so callers can keep running. */
export function saveBindings(file, bindings) {
  const target = String(file);
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const tmp = `${target}.${process.pid}.${Date.now().toString(36)}.tmp`;
    const payload = { version: BINDINGS_VERSION, savedAt: new Date().toISOString(), bindings };
    fs.writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    fs.renameSync(tmp, target);
    return true;
  } catch {
    return false;
  }
}

/** 409 conflicts use exactly three codes (RFC §3.3). */
export class BindingError extends Error {
  constructor(instanceId, code, message, binding = null) {
    super(message);
    this.name = 'BindingError';
    this.instanceId = instanceId;
    this.code = code;
    this.status = 409;
    this.binding = binding ? publicBinding(binding) : null;
  }
}

export function bindingOwnerLabel(binding) {
  if (!binding) return 'another session';
  if (binding.kind === 'shared') return 'shared';
  if (binding.kind === 'orphan') return 'orphan';
  return String(binding.ownerId || 'another session');
}

export function bindingConflictMessage(instanceId, binding) {
  const until = Number.isFinite(binding && binding.expiresAt) ? new Date(binding.expiresAt).toISOString() : 'unknown';
  if (binding && binding.locked) {
    return `VM ${instanceId} is locked by ${bindingOwnerLabel(binding)}; only the lock owner can unlock it`;
  }
  if (binding && binding.kind === 'orphan') {
    return `VM ${instanceId} was released and is waiting for cleanup until ${until}; resume it to bind it again`;
  }
  return `VM ${instanceId} is bound to ${bindingOwnerLabel(binding)} until ${until}; take it over to control it`;
}

export function publicBinding(binding) {
  if (!binding) return null;
  return {
    instanceId: binding.instanceId,
    kind: binding.kind,
    ownerId: binding.ownerId ?? null,
    ownerLabel: bindingOwnerLabel(binding),
    since: binding.since ?? null,
    expiresAt: binding.expiresAt ?? null,
    locked: binding.locked === true,
    lockedAt: binding.lockedAt ?? null,
  };
}

function cloneBinding(binding) {
  return binding ? { ...binding } : null;
}

function newBinding({ instanceId, kind, ownerId, now, expiresAt, locked = false }) {
  return {
    instanceId,
    kind,
    ownerId,
    since: now,
    expiresAt,
    locked: locked === true,
    lockedAt: locked ? now : null,
  };
}

export class BindingBook {
  constructor({ file = null, ttlMs = DEFAULT_BIND_TTL_MS, orphanTtlMs = DEFAULT_ORPHAN_TTL_MS, now = Date.now, onChange = null } = {}) {
    this.file = file ? String(file) : null;
    this.ttlMs = Number(ttlMs) > 0 ? Number(ttlMs) : DEFAULT_BIND_TTL_MS;
    this.orphanTtlMs = Number(orphanTtlMs) > 0 ? Number(orphanTtlMs) : DEFAULT_ORPHAN_TTL_MS;
    this.now = typeof now === 'function' ? now : Date.now;
    this.onChange = typeof onChange === 'function' ? onChange : null;
    this.bindings = new Map();
    if (this.file) this.restore(loadBindings(this.file));
  }

  _emit(reason, detail = {}) {
    if (!this.onChange) return;
    try {
      this.onChange(reason, detail);
    } catch {
      /* observers must never break binding operations */
    }
  }

  _persist(reason) {
    if (!this.file) return false;
    const saved = saveBindings(this.file, this.snapshot());
    if (!saved) this._emit('persist-failed', { reason });
    return saved;
  }

  _commit(reason, detail) {
    this._persist(reason);
    this._emit(reason, detail);
  }

  nowMs() {
    return typeof this.now === 'function' ? this.now() : Date.now();
  }

  /** Drop expired bindings (and orphan records). Returns removed ids. */
  expire(at = this.nowMs()) {
    const removed = [];
    for (const [id, binding] of this.bindings) {
      if (Number.isFinite(binding.expiresAt) && at > binding.expiresAt) {
        this.bindings.delete(id);
        removed.push(id);
      }
    }
    if (removed.length > 0) this._commit('expire', { ids: removed });
    return removed;
  }

  list() {
    return [...this.bindings.values()].map(publicBinding);
  }

  rawList() {
    return [...this.bindings.values()].map(cloneBinding);
  }

  get(instanceId, { expire = true } = {}) {
    const id = String(instanceId);
    const binding = this.bindings.get(id);
    if (!binding) return null;
    if (expire && Number.isFinite(binding.expiresAt) && this.nowMs() > binding.expiresAt) {
      this.bindings.delete(id);
      this._commit('expire', { ids: [id] });
      return null;
    }
    return publicBinding(binding);
  }

  findForOwner(ownerId) {
    const owner = normalizeSessionId(ownerId) || (ownerId === SHARED_OWNER_ID ? SHARED_OWNER_ID : null);
    if (!owner) return null;
    for (const binding of this.bindings.values()) {
      if (binding.ownerId === owner && binding.kind === 'session') return publicBinding(binding);
    }
    return null;
  }

  /** Bind an instance to a session (or to the shared owner for default). */
  bind({ instanceId, sessionId, kind = 'session', ttlMs = this.ttlMs } = {}) {
    const id = String(instanceId);
    const at = this.nowMs();
    const requestedKind = kind === 'shared' ? 'shared' : 'session';
    const ownerId = requestedKind === 'shared' ? SHARED_OWNER_ID : normalizeSessionId(sessionId);
    if (!ownerId) throw new BindingError(id, 'vm-expired', `VM ${id} needs a valid session id (x-apk-vm-session) to be bound`);
    const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : this.ttlMs;
    const existing = this.bindings.get(id);
    if (existing) {
      if (existing.locked && existing.ownerId !== ownerId) {
        throw new BindingError(id, 'vm-locked', bindingConflictMessage(id, existing), existing);
      }
      if (existing.ownerId !== ownerId) {
        throw new BindingError(id, 'vm-bound', bindingConflictMessage(id, existing), existing);
      }
      // Same owner: refresh instead of recreating.
      existing.since = Number.isFinite(existing.since) ? existing.since : at;
      existing.expiresAt = at + ttl;
      existing.kind = requestedKind;
      this._commit('touch', { instanceId: id, ownerId, binding: publicBinding(existing) });
      return { binding: publicBinding(existing), previous: null, created: false };
    }
    if (this.findForOwner(ownerId) && requestedKind === 'session') {
      throw new BindingError(id, 'vm-bound', `session ${ownerId} already has an active VM binding`);
    }
    const binding = newBinding({ instanceId: id, kind: requestedKind, ownerId, now: at, expiresAt: at + ttl });
    this.bindings.set(id, binding);
    this._commit('bind', { instanceId: id, ownerId, binding: publicBinding(binding) });
    return { binding: publicBinding(binding), previous: null, created: true };
  }

  /** Extend an existing binding (heartbeat). */
  touch(instanceId, sessionId = null) {
    const id = String(instanceId);
    const binding = this.bindings.get(id);
    if (!binding) return null;
    if (sessionId !== null && binding.ownerId !== sessionId) return null;
    const at = this.nowMs();
    binding.expiresAt = at + this.ttlMs;
    this._commit('touch', { instanceId: id, ownerId: binding.ownerId, binding: publicBinding(binding) });
    return publicBinding(binding);
  }

  /** Explicit takeover: replaces the owner and clears the lock. */
  takeover(instanceId, { sessionId } = {}) {
    const id = String(instanceId);
    const ownerId = normalizeSessionId(sessionId);
    if (!ownerId) throw new BindingError(id, 'vm-expired', `VM ${id} needs a valid session id to be taken over`);
    this.expire();
    const existing = this.bindings.get(id);
    const at = this.nowMs();
    const previous = existing ? publicBinding(existing) : null;
    // A session owns at most one VM: moving a takeover in releases the new owner's other binding.
    for (const [otherId, other] of this.bindings) {
      if (otherId !== id && other.kind === 'session' && other.ownerId === ownerId) {
        this.bindings.delete(otherId);
        this._emit('release', { instanceId: otherId, ownerId, binding: publicBinding(other), reason: 'takeover-moved' });
      }
    }
    const binding = newBinding({ instanceId: id, kind: 'session', ownerId, now: at, expiresAt: at + this.ttlMs });
    this.bindings.set(id, binding);
    this._commit('takeover', { instanceId: id, previous, ownerId, binding: publicBinding(binding) });
    return { previous, binding: publicBinding(binding) };
  }

  release(instanceId, { sessionId = null, force = false } = {}) {
    const id = String(instanceId);
    const existing = this.bindings.get(id);
    if (!existing) return null;
    const ownerId = normalizeSessionId(sessionId);
    if (existing.ownerId !== ownerId && !force) {
      throw new BindingError(id, existing.locked ? 'vm-locked' : 'vm-bound', bindingConflictMessage(id, existing), existing);
    }
    this.bindings.delete(id);
    this._commit('release', { instanceId: id, ownerId: existing.ownerId, binding: publicBinding(existing) });
    return publicBinding(existing);
  }

  /** Mark a released extra instance as orphan; the reaper deletes it after expiresAt. */
  orphan(instanceId, { ttlMs = this.orphanTtlMs } = {}) {
    const id = String(instanceId);
    const at = this.nowMs();
    const ttl = Number(ttlMs) > 0 ? Number(ttlMs) : this.orphanTtlMs;
    const existing = this.bindings.get(id);
    const binding = newBinding({ instanceId: id, kind: 'orphan', ownerId: null, now: at, expiresAt: at + ttl });
    binding.previousOwnerId = existing ? existing.ownerId : null;
    this.bindings.set(id, binding);
    this._commit('orphan', { instanceId: id, binding: publicBinding(binding) });
    return publicBinding(binding);
  }

  lock(instanceId, { sessionId = null, force = false } = {}) {
    const id = String(instanceId);
    const binding = this.bindings.get(id);
    if (!binding) throw new BindingError(id, 'vm-expired', `VM ${id} is not bound; bind it before locking`);
    const ownerId = normalizeSessionId(sessionId);
    if (binding.ownerId !== ownerId && !force) {
      throw new BindingError(id, binding.locked ? 'vm-locked' : 'vm-bound', bindingConflictMessage(id, binding), binding);
    }
    const at = this.nowMs();
    binding.locked = true;
    binding.lockedAt = at;
    binding.expiresAt = at + this.ttlMs;
    this._commit('lock', { instanceId: id, ownerId: binding.ownerId, binding: publicBinding(binding) });
    return publicBinding(binding);
  }

  unlock(instanceId, { sessionId = null, force = false } = {}) {
    const id = String(instanceId);
    const binding = this.bindings.get(id);
    if (!binding) return null;
    const ownerId = normalizeSessionId(sessionId);
    if (binding.ownerId !== ownerId && !force) {
      throw new BindingError(id, 'vm-locked', `VM ${id} is locked by ${bindingOwnerLabel(binding)}; only its owner or an admin can unlock it`, binding);
    }
    binding.locked = false;
    binding.lockedAt = null;
    this._commit('unlock', { instanceId: id, ownerId: binding.ownerId, binding: publicBinding(binding) });
    return publicBinding(binding);
  }

  snapshot() {
    return this.rawList();
  }

  restore(entries = []) {
    this.bindings.clear();
    const at = this.nowMs();
    let restored = 0;
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (!entry || typeof entry.instanceId !== 'string') continue;
      const kind = entry.kind === 'shared' || entry.kind === 'orphan' ? entry.kind : 'session';
      const expiresAt = Number.isFinite(entry.expiresAt) ? entry.expiresAt : at + this.ttlMs;
      if (expiresAt <= at) continue;
      const ownerId = kind === 'shared' ? SHARED_OWNER_ID : kind === 'orphan' ? null : normalizeSessionId(entry.ownerId);
      if (kind !== 'orphan' && !ownerId) continue;
      this.bindings.set(entry.instanceId, {
        instanceId: entry.instanceId,
        kind,
        ownerId,
        since: Number.isFinite(entry.since) ? entry.since : at,
        expiresAt,
        locked: entry.locked === true,
        lockedAt: Number.isFinite(entry.lockedAt) ? entry.lockedAt : null,
        previousOwnerId: entry.previousOwnerId ?? null,
      });
      restored += 1;
    }
    if (restored > 0) this._emit('restore', { count: restored });
    return restored;
  }

  clear() {
    if (this.bindings.size === 0) return;
    this.bindings.clear();
    this._commit('clear', {});
  }
}

/**
 * One-way migration from the 0.14 `leases.json` v1 records.
 * Shared/conversation/project all collapse into shared/session bindings; the
 * 24h `reservedUntil` concept is dropped (anything expired by now is skipped).
 */
export function migrateLeases(leases = [], { now = Date.now(), ttlMs = DEFAULT_BIND_TTL_MS } = {}) {
  const out = [];
  for (const lease of Array.isArray(leases) ? leases : []) {
    if (!lease || typeof lease.id !== 'string') continue;
    const expiresAt = Number.isFinite(lease.reservedUntil) ? lease.reservedUntil
      : Number.isFinite(lease.lastSeenAt) ? lease.lastSeenAt + ttlMs
        : now + ttlMs;
    if (expiresAt <= now) continue;
    const scope = lease.scope === 'shared' ? 'shared' : 'session';
    const rawOwner = lease.sessionId || lease.ownerKey || lease.key || '';
    const ownerId = scope === 'shared'
      ? SHARED_OWNER_ID
      : normalizeSessionId(String(rawOwner).replace(/^session:/, '').replace(/^shared:/, ''));
    if (scope !== 'shared' && !ownerId) continue;
    out.push({
      instanceId: lease.id,
      kind: scope,
      ownerId,
      since: Number.isFinite(lease.since) ? lease.since : now,
      expiresAt,
      locked: lease.locked === true,
      lockedAt: Number.isFinite(lease.lockedAt) ? lease.lockedAt : null,
    });
  }
  return out;
}
