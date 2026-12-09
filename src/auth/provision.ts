import type { Db, Staff } from '../domain/types';
import type { principalsFromClaims } from './projectshell';

/**
 * Upsert the ProjectShell-authenticated user as platform staff so domain guards (validateCtx) work unchanged.
 * Identity, roles and permissions remain owned by ProjectShell user-service; this is a local projection only.
 */
export function upsertProjectShellStaff(db: Db, p: ReturnType<typeof principalsFromClaims>, displayName?: string) {
  if (!db.tenants[p.tenantId]) throw new Error(`ProjectShell tenant not mapped to a platform tenant (${p.tenantId}). Set VITE_PS_TENANT_MAP.`);
  const existing = db.staff[p.userId];
  const assignments = p.roles.map((role) => ({ tenantId: p.tenantId, role, siteIds: [] as string[] }));
  const s: Staff = {
    id: p.userId, name: displayName ?? p.email ?? p.userId, profession: p.roles.some((r) => ['gp', 'ooh_gp', 'clinical_lead'].includes(r)) ? 'gp' : p.roles.some((r) => r.includes('nurse')) ? 'nurse' : 'admin',
    active: true, email: p.email ?? '', assignments, ...(existing ? { imcNumber: existing.imcNumber, nmbiNumber: existing.nmbiNumber, nursePrescriber: existing.nursePrescriber } : {}),
  };
  db.staff[p.userId] = s;
  return s;
}
