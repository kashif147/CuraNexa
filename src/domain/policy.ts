/*
 * Access policy and provider feature registry.
 * MOCK POLICY ENFORCEMENT: this runs in the same process as the UI (browser) and is
 * NOT production security. It is written as a server-portable service layer so the
 * same guards can run behind an authenticated API later. Every guard is enforced in
 * domain services, not only by hiding buttons.
 */
import type { Ctx, Db, ProviderProfile, Role, Tenant } from './types';

export type Permission =
  | 'patient.read' | 'patient.register' | 'patient.update' | 'patient.merge' | 'patient.inactivate' | 'patient.export'
  | 'clinical.read' | 'clinical.write'
  | 'case.view' | 'case.intake' | 'case.direct_transmit' | 'case.triage' | 'case.despatch' | 'case.retriage'
  | 'case.arrive' | 'case.consult' | 'case.close' | 'case.cancel' | 'case.unlock' | 'case.flag'
  | 'diary.view' | 'diary.book' | 'diary.edit_sessions' | 'diary.block_request' | 'diary.block_approve' | 'diary.override'
  | 'encounter.create' | 'note.write' | 'note.sign' | 'note.amend'
  | 'rx.prepare' | 'rx.approve' | 'rx.transmit' | 'repeat.request' | 'repeat.approve'
  | 'order.create' | 'specimen.collect' | 'waitlist.manage' | 'waitlist.prioritise' | 'result.review' | 'result.signoff' | 'result.match'
  | 'referral.create' | 'referral.submit'
  | 'task.manage' | 'document.upload' | 'document.read'
  | 'vaccine.administer' | 'vaccine.stock'
  | 'programme.review' | 'programme.return'
  | 'claim.manage' | 'claim.submit' | 'finance.payment' | 'finance.refund_approve' | 'finance.view'
  | 'eligibility.check' | 'panel.import'
  | 'report.view' | 'report.deidentified' | 'audit.view'
  | 'admin.config' | 'admin.access' | 'roster.manage' | 'roster.view'
  | 'integration.view' | 'integration.operate'
  | 'transfer.send' | 'transfer.receive' | 'migration.run' | 'downtime.run'
  | 'sickcert.issue' | 'maternity.manage' | 'screening.manage'
  | 'alerts.ack' | 'ai.draft' | 'complaint.manage';

const P = (...p: Permission[]) => p;

const READ_CLIN = P('patient.read', 'clinical.read', 'document.read', 'case.view', 'diary.view', 'alerts.ack', 'roster.view');

export const ROLE_PERMISSIONS: Record<Role, Permission[]> = {
  receptionist: P('waitlist.manage', 'patient.read', 'patient.register', 'patient.update', 'diary.view', 'diary.book', 'diary.block_request',
    'repeat.request', 'eligibility.check', 'finance.payment', 'finance.view', 'document.upload', 'task.manage', 'alerts.ack', 'encounter.create', 'roster.view'),
  practice_nurse: P(...READ_CLIN, 'specimen.collect', 'waitlist.manage', 'clinical.write', 'encounter.create', 'note.write', 'note.sign', 'note.amend', 'diary.book',
    'vaccine.administer', 'vaccine.stock', 'programme.review', 'order.create', 'result.review', 'task.manage', 'document.upload',
    'rx.prepare', 'repeat.request', 'maternity.manage', 'screening.manage', 'referral.create', 'ai.draft'),
  gp: P(...READ_CLIN, 'waitlist.manage', 'waitlist.prioritise', 'clinical.write', 'patient.update', 'encounter.create', 'note.write', 'note.sign', 'note.amend', 'diary.book',
    'rx.prepare', 'rx.approve', 'rx.transmit', 'repeat.request', 'repeat.approve', 'order.create', 'result.review', 'result.signoff',
    'result.match', 'referral.create', 'referral.submit', 'task.manage', 'document.upload', 'vaccine.administer', 'programme.review',
    'programme.return', 'sickcert.issue', 'maternity.manage', 'screening.manage', 'patient.export', 'transfer.send', 'transfer.receive',
    'ai.draft', 'report.view'),
  practice_manager: P('waitlist.manage', 'waitlist.prioritise', 'patient.read', 'patient.register', 'patient.update', 'patient.inactivate', 'patient.merge', 'diary.view', 'diary.book',
    'diary.edit_sessions', 'diary.override', 'diary.block_approve', 'finance.view', 'finance.payment', 'finance.refund_approve',
    'claim.manage', 'claim.submit', 'eligibility.check', 'panel.import', 'report.view', 'report.deidentified', 'roster.manage', 'roster.view',
    'task.manage', 'alerts.ack', 'vaccine.stock', 'transfer.receive', 'complaint.manage', 'migration.run', 'downtime.run'),
  claims_officer: P('patient.read', 'finance.view', 'claim.manage', 'claim.submit', 'eligibility.check', 'panel.import', 'report.view', 'task.manage', 'alerts.ack'),
  clinical_lead: P(...READ_CLIN, 'clinical.write', 'result.review', 'result.signoff', 'result.match', 'task.manage', 'audit.view',
    'report.view', 'report.deidentified', 'admin.config', 'patient.merge', 'patient.export', 'complaint.manage', 'transfer.receive'),
  sysadmin: P('admin.config', 'admin.access', 'audit.view', 'integration.view', 'integration.operate', 'report.view', 'migration.run',
    'downtime.run', 'roster.view', 'alerts.ack'), // deliberately no clinical.read
  call_taker: P('patient.read', 'patient.register', 'patient.update', 'case.view', 'case.intake', 'case.direct_transmit', 'diary.view',
    'diary.book', 'eligibility.check', 'alerts.ack', 'roster.view'),
  triage_nurse: P(...READ_CLIN, 'clinical.write', 'case.intake', 'case.triage', 'case.flag', 'diary.book', 'encounter.create', 'note.write', 'note.sign', 'referral.create'),
  tc_nurse: P(...READ_CLIN, 'clinical.write', 'encounter.create', 'note.write', 'note.sign', 'case.arrive', 'vaccine.administer'),
  despatcher: P('patient.read', 'case.view', 'case.despatch', 'case.retriage', 'diary.view', 'diary.book', 'diary.block_approve',
    'case.consult', 'alerts.ack', 'roster.view', 'case.intake', 'case.triage'),
  ooh_receptionist: P('patient.read', 'case.view', 'case.arrive', 'diary.view', 'diary.block_request', 'finance.payment', 'finance.view',
    'case.consult', 'alerts.ack', 'roster.view', 'case.intake'),
  ooh_gp: P(...READ_CLIN, 'clinical.write', 'case.consult', 'case.close', 'encounter.create', 'note.write', 'note.sign', 'note.amend',
    'rx.prepare', 'rx.approve', 'rx.transmit', 'referral.create', 'referral.submit', 'sickcert.issue', 'order.create', 'finance.payment', 'transfer.send'),
  phlebotomist: P('patient.read', 'diary.view', 'diary.book', 'document.read', 'alerts.ack', 'roster.view', 'specimen.collect', 'task.manage'),
  ooh_admin: P('patient.read', 'case.view', 'case.unlock', 'case.cancel', 'diary.view', 'diary.edit_sessions', 'diary.block_approve',
    'admin.config', 'admin.access', 'audit.view', 'report.view', 'report.deidentified', 'roster.manage', 'roster.view', 'finance.view',
    'integration.view', 'integration.operate', 'alerts.ack', 'complaint.manage', 'transfer.send'),
};

/** Roles that are clinicians able to receive delegated result review. */
export const CLINICAL_ROLES: Role[] = ['gp', 'practice_nurse', 'clinical_lead', 'triage_nurse', 'tc_nurse', 'ooh_gp'];

export const ROLE_LABEL: Record<Role, string> = {
  receptionist: 'Practice receptionist', practice_nurse: 'Practice nurse', gp: 'GP', practice_manager: 'Practice manager',
  claims_officer: 'Claims officer', clinical_lead: 'Clinical lead', sysadmin: 'System administrator', call_taker: 'Call taker (OOH)',
  triage_nurse: 'Triage nurse (OOH)', tc_nurse: 'Treatment centre nurse (OOH)', despatcher: 'Despatcher (OOH)',
  ooh_receptionist: 'Receptionist / driver (OOH)', ooh_gp: 'GP (OOH)', ooh_admin: 'Administrator (OOH)', phlebotomist: 'Phlebotomist',
};

export const OOH_ROLES: Role[] = ['call_taker', 'triage_nurse', 'tc_nurse', 'despatcher', 'ooh_receptionist', 'ooh_gp', 'ooh_admin'];
export const PRACTICE_ROLES: Role[] = ['receptionist', 'practice_nurse', 'gp', 'practice_manager', 'claims_officer', 'clinical_lead', 'sysadmin', 'phlebotomist'];

// ---------- Feature registry (provider flags) ----------
// Source: Spectrum workbook role sheets; values copied from original workbook columns E/F/G
// (ShannonDoc/SouthDoc/WestDoc). See docs/decision-log.md for conflicts.
export type FeatureKey =
  | 'callTakerDirectTransmit' | 'nursePreferredCentre' | 'gpBillingReceipt' | 'gpConsumables' | 'gpSpecialServices'
  | 'gpMedicalCertificate' | 'gpPrivateGmsPrint' | 'gpDiagnostics' | 'antimicrobial' | 'callTakerEmailMenu'
  | 'callTakerChangeShiftType' | 'ecgIntegration' | 'billingPopupOnClosure' | 'citForm' | 'telephony3cx'
  | 'practiceMode' | 'oohMode';

export interface FeatureDef { key: FeatureKey; label: string; source: string; values: Record<'shannondoc' | 'southdoc' | 'westdoc', boolean> }

export const OOH_FEATURES: FeatureDef[] = [
  { key: 'callTakerDirectTransmit', label: 'Call taker direct transmission to treatment centre', source: 'Spectrum CallTaker row 138 (E/F/G = Yes/Yes/No)', values: { shannondoc: true, southdoc: true, westdoc: false } },
  { key: 'nursePreferredCentre', label: 'Preferred centre in nurse form', source: 'Spectrum Nurse sheet; master Annex A §6', values: { shannondoc: true, southdoc: false, westdoc: false } },
  { key: 'gpBillingReceipt', label: 'GP billing receipt/invoice', source: 'Spectrum GP row 129 (Yes/No/Yes)', values: { shannondoc: true, southdoc: false, westdoc: true } },
  { key: 'gpConsumables', label: 'GP consumables', source: 'Master Annex A §6 / GP sheet', values: { shannondoc: true, southdoc: false, westdoc: false } },
  { key: 'gpSpecialServices', label: 'GP special services', source: 'Master Annex A §6 / GP sheet', values: { shannondoc: false, southdoc: false, westdoc: true } },
  { key: 'gpMedicalCertificate', label: 'GP medical certificate', source: 'Master Annex A §6 / GP sheet', values: { shannondoc: false, southdoc: true, westdoc: true } },
  { key: 'gpPrivateGmsPrint', label: 'GP private/GMS print', source: 'Master Annex A §6 / GP sheet', values: { shannondoc: false, southdoc: true, westdoc: true } },
  { key: 'gpDiagnostics', label: 'GP diagnostics (mock results)', source: 'Master Annex A §6 / GP sheet', values: { shannondoc: false, southdoc: true, westdoc: false } },
  { key: 'antimicrobial', label: 'Antimicrobial closure question', source: 'Spectrum Administration row 12 (No/Yes/No)', values: { shannondoc: false, southdoc: true, westdoc: false } },
  { key: 'callTakerEmailMenu', label: 'Call taker email menu', source: 'Master Annex A §6', values: { shannondoc: false, southdoc: false, westdoc: true } },
  { key: 'callTakerChangeShiftType', label: 'Call taker change shift type', source: 'Master Annex A §6', values: { shannondoc: false, southdoc: false, westdoc: true } },
  { key: 'ecgIntegration', label: 'ECG integration (simulated)', source: 'Spectrum Integration sheet row 3 "ECG Only for SouthDoc"', values: { shannondoc: false, southdoc: true, westdoc: false } },
  { key: 'billingPopupOnClosure', label: 'Billing popup on closure (Locum/Associate, not Non-attender)', source: 'Master FR-09; GP sheet workflow', values: { shannondoc: true, southdoc: false, westdoc: false } },
  { key: 'citForm', label: 'CIT form (optional)', source: 'Master FR-08', values: { shannondoc: true, southdoc: false, westdoc: false } },
  { key: 'telephony3cx', label: '3CX telephony (simulated)', source: 'Spectrum Integration sheet row 2', values: { shannondoc: false, southdoc: true, westdoc: false } },
];

export function featureEnabled(tenant: Tenant, key: FeatureKey): boolean {
  if (key === 'practiceMode') return tenant.modes.includes('practice');
  if (key === 'oohMode') return tenant.modes.includes('ooh');
  if (!tenant.modes.includes('ooh') || !tenant.oohProfile) return false;
  const def = OOH_FEATURES.find((f) => f.key === key);
  if (!def) return false;
  const base = def.values[tenant.oohProfile];
  if (key === 'callTakerDirectTransmit') return base && tenant.config.directTransferToTc;
  return base;
}

export const PROFILE_LABEL: Record<ProviderProfile, string> = {
  gp_practice: 'GP practice', shannondoc: 'OOH — ShannonDoc profile', southdoc: 'OOH — SouthDoc profile', westdoc: 'OOH — WestDoc profile', hybrid: 'Hybrid (practice + OOH)',
};

// ---------- Errors ----------
export class AccessDenied extends Error {
  constructor(message: string, public readonly permission?: string) { super(message); this.name = 'AccessDenied'; }
}
export class ValidationError extends Error {
  constructor(message: string, public readonly fields: string[] = []) { super(message); this.name = 'ValidationError'; }
}
export class ConflictError extends Error {
  constructor(message: string, public readonly conflicts: string[] = []) { super(message); this.name = 'ConflictError'; }
}
export class TransitionError extends Error {
  constructor(message: string) { super(message); this.name = 'TransitionError'; }
}
export class NotFound extends Error {
  constructor(message: string) { super(message); this.name = 'NotFound'; }
}

export function can(role: Role, perm: Permission, granted?: string[]): boolean {
  if (!ROLE_PERMISSIONS[role].includes(perm)) return false;
  // ProjectShell mode: the JWT's permission list must ALSO contain the canonical permission (intersection).
  return !granted || granted.includes(toCanonical(perm));
}

/**
 * ProjectShell user-service canonical permission string. user-service lowercases codes and turns "_" into ":"
 * (helpers/jwt.js normalizePermission), so codes are namespaced "pc-<resource>:<action>" with hyphens, never underscores.
 */
export function toCanonical(perm: Permission): string {
  const [res, act] = perm.split('.');
  return `pc-${res}:${act.replace(/_/g, '-')}`;
}
export function allPermissions(): Permission[] {
  return [...new Set(Object.values(ROLE_PERMISSIONS).flat())].sort();
}

/** Validates that the demo principal really holds the claimed role in the claimed tenant. */
export function validateCtx(db: Db, ctx: Ctx): void {
  const staff = db.staff[ctx.userId];
  if (!staff || !staff.active) throw new AccessDenied('Unknown or inactive user');
  const ok = staff.assignments.some((a) => a.tenantId === ctx.tenantId && a.role === ctx.role && (!ctx.siteId || a.siteIds.length === 0 || a.siteIds.includes(ctx.siteId)));
  if (!ok) throw new AccessDenied(`User has no ${ctx.role} assignment in tenant ${ctx.tenantId}${ctx.siteId ? ' / site ' + ctx.siteId : ''}`);
}

export function isPrescriber(db: Db, ctx: Ctx): boolean {
  const s = db.staff[ctx.userId];
  if (!s) return false;
  if (!can(ctx.role, 'rx.approve') && !(ctx.role === 'practice_nurse' && s.nursePrescriber)) return false;
  return s.profession === 'gp' || (s.profession === 'nurse' && !!s.nursePrescriber);
}
