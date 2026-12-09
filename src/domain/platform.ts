/*
 * Platform kernel: repository, transactions, persistence, audit chain, ids and clock.
 * Every service call runs inside `tx` which validates the principal, clones state,
 * applies the mutation atomically and persists on success (all-or-nothing).
 */
import type { AuditEvent, Collection, Ctx, Db } from './types';
import { AccessDenied, NotFound, can, validateCtx, type Permission } from './policy';

export interface StorageAdapter {
  load(): string | null;
  save(data: string): void;
  clear(): void;
}

export class MemoryAdapter implements StorageAdapter {
  data: string | null = null;
  load() { return this.data; }
  save(d: string) { this.data = d; }
  clear() { this.data = null; }
}

export class LocalStorageAdapter implements StorageAdapter {
  constructor(private key = 'cnx-db-v1') {}
  load() { return globalThis.localStorage?.getItem(this.key) ?? null; }
  save(d: string) { globalThis.localStorage?.setItem(this.key, d); }
  clear() { globalThis.localStorage?.removeItem(this.key); }
}

export interface Clock { now(): Date }
export const systemClock: Clock = { now: () => new Date() };
export class FixedClock implements Clock {
  constructor(public t: Date) {}
  now() { return new Date(this.t.getTime()); }
  advanceMinutes(m: number) { this.t = new Date(this.t.getTime() + m * 60000); }
  advanceDays(d: number) { this.advanceMinutes(d * 1440); }
}

/** Deterministic PRNG (mulberry32) so seeds and emergency random choice are reproducible. */
export function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 32-bit — integrity DEMO hash only, not cryptographic. Production would use SHA-256 + signing. */
export function demoHash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function stableStringify(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return '[' + v.map(stableStringify).join(',') + ']';
  const o = v as Record<string, unknown>;
  return '{' + Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stableStringify(o[k])).join(',') + '}';
}

export const WATERMARK = 'SYNTHETIC DEMO — NOT A VALID CLINICAL DOCUMENT — NOT FOR CLINICAL USE';

export function emptyDb(now: string): Db {
  return {
    schemaVersion: 1,
    meta: { seq: 1, seededAt: now, auditSeq: 0, lastAuditHash: '00000000', offline: false, partnerModes: {} },
    tenants: {}, sites: {}, staff: {}, patients: {}, problems: {}, allergies: {}, medications: {}, diaries: {}, waitlist: {}, sessions: {}, appointments: {},
    blocks: {}, blockRequests: {}, shifts: {}, cases: {}, caseEvents: {}, triage: {}, nurseStates: {}, alerts: {}, encounters: {},
    notes: {}, observations: {}, prescriptions: {}, repeatSeries: {}, repeatRequests: {}, orders: {}, results: {}, referrals: {},
    tasks: {}, documents: {}, enrolments: {}, reviews: {}, carePlans: {}, recalls: {}, vaccineBatches: {}, immunisations: {},
    pregnancies: {}, screenings: {}, sickCerts: {}, eligibility: {}, panelImports: {}, claims: {}, claimBatches: {}, invoices: {},
    payments: {}, messages: {}, audit: [], transfers: {}, migrations: {}, lookups: {}, directory: {}, complaints: {}, aiDrafts: {}, backups: [],
  };
}

type Listener = () => void;

export class Platform {
  db: Db;
  private listeners = new Set<Listener>();
  random: () => number;

  constructor(db: Db, public adapter: StorageAdapter = new MemoryAdapter(), public clock: Clock = systemClock, seed = 42) {
    this.db = db;
    this.random = rng(seed);
  }

  static load(adapter: StorageAdapter, clock: Clock, seedFn: (now: Date) => Db): Platform {
    const raw = adapter.load();
    let db: Db;
    if (raw) {
      try { db = JSON.parse(raw) as Db; } catch { db = seedFn(clock.now()); }
    } else db = seedFn(clock.now());
    const p = new Platform(db, adapter, clock);
    if (!raw) p.persist();
    return p;
  }

  subscribe(l: Listener) { this.listeners.add(l); return () => { this.listeners.delete(l); }; }
  rev = 0;
  private emit() { this.rev++; this.listeners.forEach((l) => l()); }
  persist() { this.adapter.save(JSON.stringify(this.db)); }

  nowIso() { return this.clock.now().toISOString(); }

  /** Atomic transaction. On failure the working copy is discarded; denials are still audited. */
  tx<T>(ctx: Ctx, fn: (t: Tx) => T): T {
    try { validateCtx(this.db, ctx); } catch (e) {
      this.appendAuditDirect(ctx, { action: 'denied', entity: 'session', outcome: 'denied', reason: (e as Error).message });
      this.persist();
      throw e;
    }
    const work: Db = structuredClone(this.db);
    const t = new Tx(this, work, ctx);
    try {
      const out = fn(t);
      this.db = work;
      this.persist();
      this.emit();
      return out;
    } catch (e) {
      if (e instanceof AccessDenied) {
        this.appendAuditDirect(ctx, { action: 'denied', entity: t.lastEntity ?? 'unknown', entityId: t.lastEntityId, outcome: 'denied', reason: e.message });
        this.persist();
        this.emit();
      }
      throw e;
    }
  }

  /** Read-only query (no persistence) with principal validation. */
  read<T>(ctx: Ctx, fn: (t: Tx) => T): T {
    validateCtx(this.db, ctx);
    const t = new Tx(this, this.db, ctx, true);
    try { return fn(t); } catch (e) {
      if (e instanceof AccessDenied) {
        this.appendAuditDirect(ctx, { action: 'denied', entity: t.lastEntity ?? 'unknown', entityId: t.lastEntityId, outcome: 'denied', reason: e.message });
        this.persist();
      }
      throw e;
    }
  }

  private appendAuditDirect(ctx: Ctx, e: Omit<AuditEvent, 'id' | 'seq' | 'at' | 'tenantId' | 'actorId' | 'role' | 'prevHash' | 'hash'>) {
    appendAudit(this.db, this.nowIso(), ctx, e);
  }

  /** Simulated restore from backup (downtime/restore drill). */
  restore(snapshot: string) {
    const backups = this.db.backups;
    const restored = JSON.parse(snapshot) as Db;
    restored.backups = backups;
    this.db = restored;
    this.persist();
    this.emit();
  }

  replaceDb(db: Db) { this.db = db; this.persist(); this.emit(); }
}

export function appendAudit(db: Db, at: string, ctx: Ctx, e: Omit<AuditEvent, 'id' | 'seq' | 'at' | 'tenantId' | 'actorId' | 'role' | 'prevHash' | 'hash'>) {
  const seq = ++db.meta.auditSeq;
  const base = { ...e, id: `AUD-${seq}`, seq, at, tenantId: ctx.tenantId, actorId: ctx.userId, role: ctx.role, workstation: ctx.workstation, prevHash: db.meta.lastAuditHash };
  const hash = demoHash(stableStringify(base));
  const ev: AuditEvent = { ...base, hash } as AuditEvent;
  db.audit.push(ev);
  db.meta.lastAuditHash = hash;
  return ev;
}

/** Verifies the append-only audit hash chain. Returns index of first broken link or -1. */
export function verifyAuditChain(audit: AuditEvent[]): number {
  let prev = '00000000';
  for (let i = 0; i < audit.length; i++) {
    const { hash, ...rest } = audit[i];
    if (rest.prevHash !== prev) return i;
    if (demoHash(stableStringify(rest)) !== hash) return i;
    prev = hash;
  }
  return -1;
}

export class Tx {
  lastEntity?: string;
  lastEntityId?: string;
  constructor(public p: Platform, public db: Db, public ctx: Ctx, public readonly readonly = false) {}

  get now() { return this.p.nowIso(); }
  get tenant() { return this.db.tenants[this.ctx.tenantId]; }
  get me() { return this.db.staff[this.ctx.userId]; }

  id(prefix: string) { return `${prefix}-${(this.db.meta.seq++).toString().padStart(5, '0')}`; }

  has(perm: Permission) { return can(this.ctx.role, perm, this.ctx.grantedPermissions); }

  requireAny(perms: Permission[], what?: string) {
    this.lastEntity = what ?? perms.join('|');
    if (!perms.some((p) => can(this.ctx.role, p, this.ctx.grantedPermissions))) throw new AccessDenied(`Role ${this.ctx.role} lacks any of ${perms.join(', ')}`, perms.join('|'));
  }

  require(perm: Permission, what?: string) {
    this.lastEntity = what ?? perm;
    if (!can(this.ctx.role, perm, this.ctx.grantedPermissions)) throw new AccessDenied(`Role ${this.ctx.role} lacks permission ${perm}`, perm);
  }

  /** Tenant boundary: entity must belong to the active tenant. Guessing an ID from another tenant fails. */
  get<C extends Collection>(col: C, id: string): Db[C][string] {
    this.lastEntity = col; this.lastEntityId = id;
    const rec = (this.db[col] as Record<string, any>)[id];
    if (!rec) throw new NotFound(`${col} ${id} not found`);
    if (rec.tenantId !== undefined && rec.tenantId !== this.ctx.tenantId) {
      throw new AccessDenied(`Cross-tenant access to ${col}/${id} denied`);
    }
    return rec;
  }

  list<C extends Collection>(col: C, pred?: (r: Db[C][string]) => boolean): Db[C][string][] {
    return Object.values(this.db[col] as Record<string, any>).filter((r: any) => (r.tenantId === undefined || r.tenantId === this.ctx.tenantId) && (!pred || pred(r)));
  }

  insert<C extends Collection>(col: C, rec: any): any {
    if (this.readonly) throw new Error('read-only transaction');
    const full = { tenantId: this.ctx.tenantId, version: 1, createdAt: this.now, createdBy: this.ctx.userId, ...rec };
    (this.db[col] as Record<string, any>)[full.id] = full;
    return full;
  }

  /** Optimistic concurrency: pass expectedVersion to reject stale writes. */
  update<C extends Collection>(col: C, id: string, patch: Partial<Db[C][string]> | ((r: any) => void), expectedVersion?: number) {
    if (this.readonly) throw new Error('read-only transaction');
    const rec: any = this.get(col, id);
    if (expectedVersion !== undefined && rec.version !== expectedVersion) {
      throw new (class extends Error { name = 'ConcurrencyError'; })(`Record ${col}/${id} changed (v${rec.version}, expected v${expectedVersion}); reload and retry`);
    }
    if (typeof patch === 'function') patch(rec); else Object.assign(rec, patch);
    rec.version = (rec.version ?? 0) + 1;
    rec.updatedAt = this.now;
    return rec;
  }

  audit(action: string, entity: string, entityId?: string, extra: { patientId?: string; before?: unknown; after?: unknown; reason?: string } = {}) {
    if (this.readonly) {
      // read audits are written straight to the live db (reads must still be audited)
      appendAudit(this.p.db, this.now, this.ctx, { action, entity, entityId, outcome: 'success', ...extra });
      this.p.persist();
      return;
    }
    appendAudit(this.db, this.now, this.ctx, { action, entity, entityId, outcome: 'success', ...extra });
  }
}

export function ageOn(dob: string | undefined, at: Date): { years: number; months: number } | undefined {
  if (!dob) return undefined;
  const d = new Date(dob + 'T00:00:00Z');
  let months = (at.getUTCFullYear() - d.getUTCFullYear()) * 12 + (at.getUTCMonth() - d.getUTCMonth());
  if (at.getUTCDate() < d.getUTCDate()) months -= 1;
  return { years: Math.floor(months / 12), months: months % 12 };
}

export function addMinutes(iso: string, m: number) { return new Date(new Date(iso).getTime() + m * 60000).toISOString(); }
export function addDays(iso: string, d: number) { return addMinutes(iso, d * 1440); }
export function dateOnly(iso: string) { return iso.slice(0, 10); }
export function overlaps(aS: string, aE: string, bS: string, bE: string) { return aS < bE && bS < aE; }

export function fmtDublin(iso?: string, withTime = true) {
  if (!iso) return '';
  const d = new Date(iso);
  return d.toLocaleString('en-IE', { timeZone: 'Europe/Dublin', year: 'numeric', month: 'short', day: '2-digit', ...(withTime ? { hour: '2-digit', minute: '2-digit' } : {}) });
}
export function eur(cents: number) { return '€' + (cents / 100).toFixed(2); }
