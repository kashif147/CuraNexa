import { FixedClock, MemoryAdapter, Platform } from '../src/domain/platform';
import { seed, DEMO_TENANTS } from '../src/data/seed';
import type { Ctx, Role } from '../src/domain/types';

export const T = DEMO_TENANTS;
export const NOW = new Date('2026-12-09T20:00:00.000Z'); // Wednesday evening (Europe/Dublin = UTC in December)

export function makePlatform(now = NOW) {
  const clock = new FixedClock(new Date(now));
  const adapter = new MemoryAdapter();
  const p = Platform.load(adapter, clock, (d) => seed(d));
  return { p, clock, adapter };
}

export function ctx(userId: string, tenantId: string, role: Role, siteId?: string): Ctx {
  return { userId, tenantId, role, siteId, workstation: 'test-ws' };
}

export const U = {
  gpA: 'U-dr-aoife', gpB: 'U-dr-ciaran', nurseR: 'U-nurse-niamh', nurseR2: 'U-nurse-peadar', recep: 'U-reception-roisin', pm: 'U-manager-padraig',
  claims: 'U-claims-clara', lead: 'U-lead-ellis', sysadmin: 'U-sysadmin-sam', gpH: 'U-dr-harbour', recepH: 'U-reception-harbour',
  mwCall: 'U-mw-calltaker', mwN1: 'U-mw-nurse1', mwN2: 'U-mw-nurse2', mwN3: 'U-mw-nurse3', mwDesp: 'U-mw-despatcher', mwRecep: 'U-mw-reception', mwGp1: 'U-mw-gp1', mwGp2: 'U-mw-gp2', mwAdmin: 'U-mw-admin',
  sCall: 'U-s-calltaker', sN1: 'U-s-nurse1', sGp1: 'U-s-gp1', sGp2: 'U-s-gp2', sRecep: 'U-s-reception', sDesp: 'U-s-despatcher', sAdmin: 'U-s-admin',
  wCall: 'U-w-calltaker', wN1: 'U-w-nurse1', wGp1: 'U-w-gp1', wGp2: 'U-w-gp2', wRecep: 'U-w-reception', wDesp: 'U-w-despatcher',
  lkGp: 'U-lk-gp', lkRecep: 'U-lk-reception', lkCall: 'U-lk-calltaker', lkNurse: 'U-lk-nurse', lkDesp: 'U-lk-despatcher', lkMgr: 'U-lk-manager',
};

export function sitesOf(p: Platform, tenantId: string) { return Object.values(p.db.sites).filter((s) => s.tenantId === tenantId); }
export function centres(p: Platform, tenantId: string) { return sitesOf(p, tenantId).filter((s) => s.kind === 'treatment_centre'); }
export function patientByName(p: Platform, tenantId: string, given: string, family: string) {
  return Object.values(p.db.patients).find((x) => x.tenantId === tenantId && x.given === given && x.family === family)!;
}
