/*
 * PMS-01 registration/identity, PMS-02 summary lists. RFC DC.1.1–DC.1.4 (AW-03-13 … AW-07-06).
 */
import type { Allergy, Collection, Consent, MedicationStatement, Patient, PatientIdentifier, Problem } from '../types';
import type { Tx } from '../platform';
import { AccessDenied, ValidationError } from '../policy';

// ---------- IHI (fictional algorithm pending HSE specification) ----------
/** Mod-11 check over 9 core digits (weights 10..2). DEMO ONLY — real algorithm per HSE IHI spec. */
export function ihiMod11(core9: string): number | null {
  let sum = 0;
  for (let i = 0; i < 9; i++) sum += Number(core9[i]) * (10 - i);
  const r = 11 - (sum % 11);
  if (r === 11) return 0;
  if (r === 10) return null; // not issuable
  return r;
}
/** GS1 mod-10 check digit over the first 17 digits. */
export function gs1Check(d17: string): number {
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += Number(d17[16 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}
export function validateIhi(v: string): { ok: boolean; error?: string } {
  if (!/^\d{18}$/.test(v)) return { ok: false, error: 'IHI must be 18 digits stored in a single field' };
  const m = ihiMod11(v.slice(7, 16));
  if (m === null || m !== Number(v[16])) return { ok: false, error: 'Position 17 modulus-11 check digit invalid' };
  if (gs1Check(v.slice(0, 17)) !== Number(v[17])) return { ok: false, error: 'Position 18 GS1 check digit invalid' };
  return { ok: true };
}
/** Display core number (positions 8–17) as 3-3-4. Full 18 digits retained for approved exchange. */
export function displayIhi(v: string) { const c = v.slice(7, 17); return `${c.slice(0, 3)}-${c.slice(3, 6)}-${c.slice(6)}`; }
export function makeFictionalIhi(n: number): string {
  for (let k = n; ; k++) {
    const core = String(100000000 + (k * 7919) % 899999999).slice(0, 9);
    const m = ihiMod11(core);
    if (m === null) continue;
    const d17 = '9990000' + core + m; // 999 prefix = fictional
    return d17 + gs1Check(d17);
  }
}

// ---------- Search ----------
export interface SearchQuery { text?: string; dob?: string; status?: Patient['status'] | 'any'; includeMerged?: boolean }
export function searchPatients(t: Tx, q: SearchQuery): Patient[] {
  t.require('patient.read', 'patient');
  const text = (q.text ?? '').trim().toLowerCase();
  const digits = text.replace(/[^0-9a-z]/g, '');
  const res = t.list('patients', (p) => {
    if (!q.includeMerged && p.status === 'merged') return false;
    if (q.status && q.status !== 'any' && p.status !== q.status) return false;
    if (q.dob && p.dob !== q.dob) return false;
    if (!text) return true;
    const hay = [p.given, p.family, `${p.given} ${p.family}`, ...p.addressLines, p.eircode ?? '', p.phones.mobile ?? '', p.phones.home ?? '', p.phones.other ?? '', p.dob ?? '']
      .join(' | ').toLowerCase();
    if (hay.includes(text)) return true;
    return p.identifiers.some((i) => {
      const v = i.value.toLowerCase();
      return v === digits || v.includes(digits) && digits.length >= 4 || (i.type === 'IHI' && displayIhi(i.value).replace(/-/g, '') === digits);
    });
  });
  // case number search (OOH)
  if (text.startsWith('c') || /^\d{4,}$/.test(text)) {
    const cases = t.list('cases', (c) => c.caseNumber.toLowerCase() === text);
    cases.forEach((c) => { const p = t.db.patients[c.patientId]; if (p && p.tenantId === t.ctx.tenantId && !res.includes(p)) res.push(p); });
  }
  t.audit('search', 'patient', undefined, { reason: `query="${q.text ?? ''}" dob=${q.dob ?? ''} results=${res.length}` });
  return res.sort((a, b) => a.family.localeCompare(b.family) || a.given.localeCompare(b.given)).slice(0, 200);
}

export function findDuplicates(t: Tx, p: Pick<Patient, 'given' | 'family' | 'dob' | 'identifiers'>): Patient[] {
  return t.list('patients', (x) => x.status !== 'merged' && (
    (!!p.dob && x.dob === p.dob && x.family.toLowerCase() === p.family.toLowerCase()) ||
    p.identifiers.some((i) => x.identifiers.some((j) => j.type === i.type && j.value === i.value))));
}

// ---------- Registration ----------
export interface RegisterInput extends Partial<Patient> {
  given: string; family: string; gender: Patient['gender'];
  confirmNotDuplicate?: boolean;
  context?: 'practice' | 'ooh';
}

export function registerPatient(t: Tx, input: RegisterInput): Patient {
  t.require('patient.register', 'patient');
  const ctxMode = input.context ?? (t.tenant.modes.includes('practice') ? 'practice' : 'ooh');
  const missing: string[] = [];
  if (input.unknownIdentity) {
    if (ctxMode !== 'ooh') throw new ValidationError('Unknown-identity registration is only permitted for OOH call capture');
  } else {
    if (!input.given?.trim()) missing.push('given');
    if (!input.family?.trim()) missing.push('family');
    if (!input.gender) missing.push('gender');
    if (ctxMode === 'practice') {
      // RFC Table / AW-04-06 minimum: first/family name, DOB, gender, 2 address lines, registered doctor
      if (!input.dob) missing.push('dob');
      if (!input.addressLines || input.addressLines.filter((l) => l?.trim()).length < 2) missing.push('addressLines');
      if ((input.registrationStatus ?? 'registered') === 'registered' && !input.registeredGpId) missing.push('registeredGpId');
    } else if (!input.dob && input.ageYears === undefined) missing.push('dob or ageYears');
  }
  if (missing.length) throw new ValidationError(`Minimum registration data missing: ${missing.join(', ')}`, missing);
  for (const i of input.identifiers ?? []) {
    if (i.type === 'IHI') { const v = validateIhi(i.value); if (!v.ok) throw new ValidationError(v.error!, ['IHI']); }
  }
  const dups = input.unknownIdentity ? [] : findDuplicates(t, { given: input.given, family: input.family, dob: input.dob, identifiers: input.identifiers ?? [] });
  if (dups.length && !input.confirmNotDuplicate) {
    throw new ValidationError(`Possible duplicate of ${dups.map((d) => `${d.given} ${d.family} (${d.id})`).join(', ')}. Review before creating.`, ['duplicate']);
  }
  const id = t.id('PAT');
  const p: Patient = t.insert('patients', {
    id,
    given: input.unknownIdentity ? 'Unknown' : input.given.trim(),
    family: input.unknownIdentity ? 'Unknown' : input.family.trim(),
    dob: input.dob, dobApproximate: input.dobApproximate, ageYears: input.ageYears, gender: input.gender ?? 'unknown',
    addressLines: (input.addressLines ?? []).filter(Boolean), eircode: input.eircode, county: input.county, currentLocation: input.currentLocation,
    phones: input.phones ?? {}, email: input.email,
    identifiers: [{ type: 'LOCAL', value: id, issuer: t.tenant.name, verified: true, provenance: 'system' }, ...(input.identifiers ?? [])],
    registeredGpId: input.registeredGpId, registrationStatus: input.registrationStatus ?? (ctxMode === 'practice' ? 'registered' : 'ooh_only'),
    status: 'active', unknownIdentity: !!input.unknownIdentity, nok: input.nok, carer: input.carer, language: input.language,
    religion: input.religion, ethnicity: input.ethnicity, contactPreference: input.contactPreference, consents: [],
    allergyStatus: 'unknown', flags: [], specialNotes: [], linkedRecordIds: [], restrictedSections: [], ownGpSurgeryId: input.ownGpSurgeryId,
    insurance: input.insurance, synthetic: true,
  });
  t.audit('create', 'patient', id, { patientId: id, after: { given: p.given, family: p.family, dob: p.dob }, reason: dups.length ? 'duplicate warning acknowledged' : undefined });
  return p;
}

export function updateDemographics(t: Tx, patientId: string, patch: Partial<Patient>, expectedVersion?: number): Patient {
  t.require('patient.update', 'patient');
  const before = { ...t.get('patients', patientId) };
  const forbidden = ['id', 'tenantId', 'identifiers', 'status', 'mergedInto', 'synthetic'] as const;
  forbidden.forEach((f) => { if (f in patch) throw new ValidationError(`Field ${f} cannot be edited here`); });
  const p = t.update('patients', patientId, patch, expectedVersion);
  const changed = Object.keys(patch).reduce<Record<string, unknown>>((a, k) => { a[k] = (before as any)[k]; return a; }, {});
  t.audit('update', 'patient', patientId, { patientId, before: changed, after: patch });
  return p;
}

export function addIdentifier(t: Tx, patientId: string, ident: PatientIdentifier) {
  t.require('patient.update', 'patient');
  if (ident.type === 'IHI') { const v = validateIhi(ident.value); if (!v.ok) throw new ValidationError(v.error!); }
  const clash = t.list('patients', (p) => p.id !== patientId && p.status !== 'merged' && p.identifiers.some((i) => i.type === ident.type && i.value === ident.value));
  if (clash.length && ident.type !== 'LOCAL') throw new ValidationError(`${ident.type} already assigned to ${clash[0].id}; review for duplicate`);
  t.update('patients', patientId, (p: Patient) => { p.identifiers.push(ident); });
  t.audit('add_identifier', 'patient', patientId, { patientId, after: { type: ident.type, issuer: ident.issuer } });
}

/** Purge all seeded IHI numbers (RFC IHI §2.7 / AW-33-03). */
export function purgeIhis(t: Tx): number {
  t.require('admin.config', 'patient');
  let n = 0;
  t.list('patients').forEach((p) => {
    if (p.identifiers.some((i) => i.type === 'IHI')) {
      t.update('patients', p.id, (x: Patient) => { x.identifiers = x.identifiers.filter((i) => i.type !== 'IHI'); }); n++;
    }
  });
  t.audit('purge_ihi', 'patient', undefined, { reason: `${n} records` });
  return n;
}

const PATIENT_LINKED: Collection[] = ['problems', 'allergies', 'medications', 'appointments', 'cases', 'encounters', 'notes', 'observations', 'prescriptions',
  'repeatSeries', 'repeatRequests', 'orders', 'results', 'referrals', 'tasks', 'documents', 'enrolments', 'reviews', 'carePlans', 'recalls', 'immunisations',
  'pregnancies', 'screenings', 'sickCerts', 'eligibility', 'claims', 'invoices'];

/** Controlled merge: re-points history to survivor, marks source merged, keeps full audit. */
export function mergePatients(t: Tx, survivorId: string, duplicateId: string, reason: string) {
  t.require('patient.merge', 'patient');
  if (!reason?.trim()) throw new ValidationError('Merge reason required');
  if (survivorId === duplicateId) throw new ValidationError('Cannot merge a record into itself');
  const s = t.get('patients', survivorId); const d = t.get('patients', duplicateId);
  if (d.status === 'merged') throw new ValidationError('Duplicate already merged');
  const moved: Record<string, string[]> = {};
  for (const col of PATIENT_LINKED) {
    for (const r of t.list(col, (x: any) => x.patientId === duplicateId)) {
      (moved[col] ??= []).push((r as any).id);
      t.update(col, (r as any).id, (x: any) => { x.patientId = survivorId; x.mergedFromPatientId = duplicateId; });
    }
  }
  t.update('patients', survivorId, (p: Patient) => {
    d.identifiers.forEach((i) => { if (!p.identifiers.some((j) => j.type === i.type && j.value === i.value)) p.identifiers.push({ ...i, provenance: `merged from ${duplicateId}` }); });
    p.linkedRecordIds.push(duplicateId);
    if (p.allergyStatus === 'unknown' && d.allergyStatus !== 'unknown') p.allergyStatus = d.allergyStatus;
  });
  t.update('patients', duplicateId, { status: 'merged', mergedInto: survivorId, inactiveReason: reason });
  t.audit('merge', 'patient', survivorId, { patientId: survivorId, reason, before: { duplicateId, duplicate: { given: d.given, family: d.family, dob: d.dob } }, after: moved });
  return { survivor: s, moved };
}

/** Wrong-patient correction: move a single record to the correct patient, preserving audit of the original. */
export function correctPatientAttribution(t: Tx, col: Collection, recordId: string, toPatientId: string, reason: string) {
  t.require('clinical.write', col);
  if (!reason?.trim()) throw new ValidationError('Reason required for wrong-patient correction');
  t.get('patients', toPatientId);
  const rec: any = t.get(col, recordId);
  const from = rec.patientId;
  t.update(col, recordId, (x: any) => { x.patientId = toPatientId; (x.correctionHistory ??= []).push({ at: t.now, by: t.ctx.userId, from, to: toPatientId, reason }); });
  t.audit('wrong_patient_correction', col, recordId, { patientId: toPatientId, before: { patientId: from }, after: { patientId: toPatientId }, reason });
}

export function setPatientStatus(t: Tx, patientId: string, status: 'active' | 'inactive' | 'deceased' | 'transferred', reason: string) {
  t.require('patient.inactivate', 'patient');
  if (status !== 'active' && !reason) throw new ValidationError('Reason required');
  const before = t.get('patients', patientId).status;
  t.update('patients', patientId, { status, inactiveReason: reason });
  t.audit('status_change', 'patient', patientId, { patientId, before, after: status, reason });
}

export function recordConsent(t: Tx, patientId: string, c: Omit<Consent, 'id' | 'recordedAt' | 'recordedBy'>) {
  t.require('patient.update', 'patient');
  if (c.givenBy && !c.relationship) throw new ValidationError('Relationship of person giving consent is required');
  const consent: Consent = { ...c, id: t.id('CON'), recordedAt: t.now, recordedBy: t.ctx.userId };
  t.update('patients', patientId, (p: Patient) => { p.consents.push(consent); });
  t.audit('consent', 'patient', patientId, { patientId, after: consent });
  return consent;
}

// ---------- Chart access ----------
export interface ChartView {
  patient: Patient;
  problems: Problem[]; allergies: Allergy[]; medications: MedicationStatement[];
  masked: string[];
}

/** Clinical chart read: audited, tenant-scoped, sensitive sections masked unless break-glass. */
export function readChart(t: Tx, patientId: string): ChartView {
  t.require('clinical.read', 'chart');
  const patient = t.get('patients', patientId);
  let masked = [...patient.restrictedSections];
  if (masked.length && t.ctx.breakGlass) {
    t.audit('break_glass', 'chart', patientId, { patientId, reason: t.ctx.breakGlass.reason });
    masked = [];
  }
  const problems = t.list('problems', (p) => p.patientId === patientId && !(masked.includes('mental_health') && p.code.code.startsWith('P')));
  const allergies = t.list('allergies', (a) => a.patientId === patientId);
  const medications = t.list('medications', (m) => m.patientId === patientId);
  t.audit('read', 'chart', patientId, { patientId });
  return { patient, problems, allergies, medications, masked };
}

export function addProblem(t: Tx, patientId: string, p: Pick<Problem, 'code' | 'status' | 'onset' | 'kind'> & { source?: string }) {
  t.require('clinical.write', 'problem');
  t.get('patients', patientId);
  if (!p.code?.code) throw new ValidationError('Coded problem required');
  const id = t.id('PRB');
  const rec = t.insert('problems', { id, patientId, ...p, source: p.source ?? 'clinician entry', history: [{ at: t.now, by: t.ctx.userId, change: 'created' }] });
  t.audit('create', 'problem', id, { patientId, after: p });
  return rec as Problem;
}

export function setProblemStatus(t: Tx, problemId: string, status: Problem['status'], note: string) {
  t.require('clinical.write', 'problem');
  const before = t.get('problems', problemId).status;
  t.update('problems', problemId, (x: Problem) => { x.status = status; x.history.push({ at: t.now, by: t.ctx.userId, change: `${before} → ${status}: ${note}` }); });
  t.audit('update', 'problem', problemId, { before, after: status, reason: note });
}

export function setAllergyStatus(t: Tx, patientId: string, status: Patient['allergyStatus']) {
  t.require('clinical.write', 'allergy');
  const active = t.list('allergies', (a) => a.patientId === patientId && a.active);
  if (status === 'nkda' && active.length) throw new ValidationError('Cannot record NKDA while active allergies exist; inactivate them with a reason first');
  const before = t.get('patients', patientId).allergyStatus;
  t.update('patients', patientId, { allergyStatus: status });
  t.audit('allergy_status', 'patient', patientId, { patientId, before, after: status });
}

export function addAllergy(t: Tx, patientId: string, a: Omit<Allergy, keyof import('../types').Base | 'patientId' | 'active' | 'recordedDate'> & { recordedDate?: string }) {
  t.require('clinical.write', 'allergy');
  if (!a.substance || !a.reaction) throw new ValidationError('Substance and reaction type required');
  const id = t.id('ALG');
  const rec = t.insert('allergies', { id, patientId, ...a, recordedDate: a.recordedDate ?? t.now.slice(0, 10), active: true });
  t.update('patients', patientId, { allergyStatus: 'has_allergies' });
  t.audit('create', 'allergy', id, { patientId, after: a });
  return rec as Allergy;
}

export function inactivateAllergy(t: Tx, allergyId: string, reason: string) {
  t.require('clinical.write', 'allergy');
  if (!reason) throw new ValidationError('Reason required to inactivate allergy');
  const a = t.update('allergies', allergyId, { active: false, inactiveReason: reason });
  t.audit('inactivate', 'allergy', allergyId, { patientId: a.patientId, reason });
}

export function addExternalMedication(t: Tx, patientId: string, m: Pick<MedicationStatement, 'name' | 'dose' | 'route' | 'frequency' | 'quantity' | 'startDate'> & { origin: 'external' | 'handwritten'; prescriberName?: string }) {
  t.require('clinical.write', 'medication');
  if (!m.name || !m.dose || !m.route) throw new ValidationError('Name, dose and route required');
  const id = t.id('MED');
  const rec = t.insert('medications', { id, patientId, ...m, status: 'current' });
  t.audit('create', 'medication', id, { patientId, after: m });
  return rec as MedicationStatement;
}

export function discontinueMedication(t: Tx, medId: string, reason: string, enteredInError = false) {
  t.require('clinical.write', 'medication');
  if (!reason) throw new ValidationError('Reason required');
  const m = t.update('medications', medId, { status: enteredInError ? 'entered_in_error' : 'past', endDate: t.now.slice(0, 10), discontinuedReason: reason });
  t.audit(enteredInError ? 'entered_in_error' : 'discontinue', 'medication', medId, { patientId: m.patientId, reason });
}

export function recordSmoking(t: Tx, patientId: string, status: string) {
  t.require('clinical.write', 'patient');
  t.update('patients', patientId, { smoking: { status, recordedAt: t.now } });
  t.insert('observations', { id: t.id('OBS'), patientId, code: 'SMOKING', value: status, unit: '', takenAt: t.now, source: 'clinician entry' });
  t.audit('update', 'patient', patientId, { patientId, after: { smoking: status } });
}

export function ensureSameTenantPatient(t: Tx, patientId: string) {
  const p = t.db.patients[patientId];
  if (!p) throw new ValidationError('Patient not found');
  if (p.tenantId !== t.ctx.tenantId) throw new AccessDenied('Cross-tenant patient reference denied');
  return p;
}
