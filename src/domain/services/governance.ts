/*
 * Governance, reporting, export, transfers, roster, admin config, migration, downtime/restore.
 * PMS-11, PMS-12, PMS-13, FR-10, FR-12, FR-13 (RFC S.2, IN.1–IN.7; AW-20-04…AW-31-02).
 */
import type { AuditEvent, Lookup, MigrationBatch, Patient, Role, Shift, TransferPackage } from '../types';
import { addDays, ageOn, demoHash, overlaps, verifyAuditChain, type Tx } from '../platform';
import { AccessDenied, TransitionError, ValidationError, ROLE_PERMISSIONS } from '../policy';
import { createDocument, createTask } from './documents';
import { parseCsv } from './finance';
import { PRIORITY_RANK } from './ooh';
import REPORT_NAMES from '../../data/ooh-report-names.json';

// ---------- Audit (AW-28-03…AW-29-03) ----------
export function auditQuery(t: Tx, f: { patientId?: string; entityId?: string; actorId?: string; action?: string; outcome?: string; limit?: number } = {}): AuditEvent[] {
  t.require('audit.view', 'audit');
  const rows = t.db.audit.filter((a) => a.tenantId === t.ctx.tenantId && (!f.patientId || a.patientId === f.patientId) && (!f.entityId || a.entityId === f.entityId) && (!f.actorId || a.actorId === f.actorId) && (!f.action || a.action === f.action) && (!f.outcome || a.outcome === f.outcome));
  t.audit('read', 'audit', undefined, { reason: `audit query ${JSON.stringify(f)}` });
  return rows.slice(-(f.limit ?? 500)).reverse();
}
export function auditIntegrity(t: Tx) { t.require('audit.view', 'audit'); return { brokenAt: verifyAuditChain(t.db.audit), length: t.db.audit.length }; }

// ---------- Export (AW-29-04…10; PMS-T18) ----------
function csvRow(v: unknown[]) { return v.map((x) => { const s = x === undefined || x === null ? '' : String(x); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; }).join(','); }

export function exportPatient(t: Tx, patientId: string) {
  t.require('patient.export', 'export');
  const p = t.get('patients', patientId);
  const col = <C extends Parameters<Tx['list']>[0]>(c: C) => t.list(c, (r: any) => r.patientId === patientId);
  const notes = col('notes'); const docs = col('documents');
  const audit = t.db.audit.filter((a) => a.tenantId === t.ctx.tenantId && a.patientId === patientId);
  const text = [
    `PATIENT RECORD EXPORT — SYNTHETIC DATA — ${t.now}`, `Patient: ${p.given} ${p.family} DOB ${p.dob} (${p.id})`, `Identifiers: ${p.identifiers.map((i) => `${i.type}:${i.value}`).join('; ')}`,
    '', '== Problems ==', ...col('problems').map((x: any) => `${x.code.system} ${x.code.code} ${x.code.display} [${x.status}] onset ${x.onset ?? ''}`),
    '', '== Allergies ==', `Status: ${p.allergyStatus}`, ...col('allergies').map((x: any) => `${x.substance} ${x.type} ${x.reaction} active=${x.active}`),
    '', '== Medications ==', ...col('medications').map((x: any) => `${x.name} ${x.dose} ${x.route} ${x.frequency} [${x.status}]`),
    '', '== Notes (all versions) ==', ...notes.map((n: any) => `${n.encounterId} v${n.seq} ${n.kind} ${n.status} by ${n.signedBy ?? n.authorId} ${n.signedAt ?? ''}: ${JSON.stringify(n.content)}`),
    '', '== Immunisations ==', ...col('immunisations').map((x: any) => `${x.givenAt.slice(0, 10)} ${x.product} batch ${x.batch} ${x.status}`),
    '', '== Results ==', ...col('results').map((x: any) => `${x.collectedAt.slice(0, 10)} ${x.testGroup}: ${x.analytes.map((a: any) => `${a.name} ${a.value}${a.unit}`).join('; ')}`),
    '', '== Attachments ==', ...docs.map((d: any) => `${d.id} ${d.kind} "${d.title}" hash ${d.contentHash}`),
    '', '== Audit trail ==', ...audit.map((a) => `${a.at} ${a.actorId} ${a.action} ${a.entity} ${a.entityId ?? ''} ${a.outcome}`),
  ].join('\n');
  const csv = [csvRow(['record_type', 'id', 'date', 'code', 'description', 'status']),
    ...col('problems').map((x: any) => csvRow(['problem', x.id, x.onset, x.code.code, x.code.display, x.status])),
    ...col('medications').map((x: any) => csvRow(['medication', x.id, x.startDate, x.catalogueId, x.name, x.status])),
    ...col('observations').map((x: any) => csvRow(['observation', x.id, x.takenAt, x.code, `${x.value} ${x.unit}`, x.source])),
    ...col('immunisations').map((x: any) => csvRow(['immunisation', x.id, x.givenAt, x.batch, x.product, x.status])),
    ...col('encounters').map((x: any) => csvRow(['encounter', x.id, x.serviceDate, x.diagnosis?.code, x.type, x.status])),
  ].join('\n');
  const manifest = { exportedAt: t.now, by: t.ctx.userId, patientId, files: { 'record.txt': demoHash(text), 'record.csv': demoHash(csv) }, attachments: docs.length, auditEvents: audit.length, format: 'Prototype text + CSV (field layout to be agreed per RFC IN.2)' };
  createDocument(t, { patientId, kind: 'export', title: `Patient export ${t.now.slice(0, 10)}`, body: JSON.stringify(manifest, null, 2) });
  t.audit('export', 'patient', patientId, { patientId, after: manifest });
  return { text, csv, manifest };
}

export function exportPractice(t: Tx) {
  t.require('patient.export', 'export');
  const pts = t.list('patients', (p) => p.status !== 'merged');
  const csv = [csvRow(['id', 'given', 'family', 'dob', 'gender', 'address', 'eircode', 'identifiers', 'status']), ...pts.map((p) => csvRow([p.id, p.given, p.family, p.dob, p.gender, p.addressLines.join(' '), p.eircode, p.identifiers.map((i) => `${i.type}:${i.value}`).join(' '), p.status]))].join('\n');
  t.audit('export', 'practice', t.ctx.tenantId, { reason: `${pts.length} patients` });
  return { csv, count: pts.length, manifest: { exportedAt: t.now, count: pts.length, hash: demoHash(csv) } };
}

// ---------- De-identified reporting (AW-21-04…06, AW-23-10…AW-24-03) ----------
export function deidentifiedDataset(t: Tx, f: { from: string; to: string; diagnosisCode?: string; include?: ('symptoms' | 'medications' | 'referrals')[] }) {
  t.require('report.deidentified', 'report');
  const encs = t.list('encounters', (e) => e.status === 'signed' && e.serviceDate >= f.from && e.serviceDate <= f.to && (!f.diagnosisCode || e.diagnosis?.code === f.diagnosisCode));
  const salt = demoHash(t.ctx.tenantId + f.from + f.to);
  const rows = encs.map((e) => {
    const p = t.db.patients[e.patientId];
    const age = ageOn(p.dob, new Date(e.serviceDate))?.years;
    const r: Record<string, string | number | undefined> = {
      pseudo_id: demoHash(salt + p.id), age_band: age === undefined ? 'unknown' : `${Math.floor(age / 5) * 5}-${Math.floor(age / 5) * 5 + 4}`, sex: p.gender,
      gms_status: p.identifiers.some((i) => i.type === 'GMS') ? 'GMS' : 'private', county: p.county ?? 'unknown', consultation_date: e.serviceDate.slice(0, 10),
      diagnosis_code: e.diagnosis?.code, diagnosis_text: e.diagnosis?.display,
    };
    if (f.include?.includes('symptoms')) r.reason_for_encounter = e.presentingComplaint;
    if (f.include?.includes('medications')) r.medications = t.list('prescriptions', (x) => x.encounterId === e.id).flatMap((x) => x.items.map((i) => i.name)).join('|');
    if (f.include?.includes('referrals')) r.referrals = t.list('referrals', (x) => x.encounterId === e.id).length;
    return r;
  });
  const n = t.tenant.config.smallCohortThreshold;
  const suppressed = rows.length > 0 && rows.length < n;
  t.audit('report', 'deidentified', undefined, { reason: `rows=${rows.length} suppressed=${suppressed}` });
  return { rows: suppressed ? [] : rows, suppressed, note: suppressed ? `Cohort < ${n}: suppressed (proposed small-cohort safeguard)` : `Pseudonymised with per-query salt; denominator = signed encounters in range${f.diagnosisCode ? ' with diagnosis ' + f.diagnosisCode : ''}.` };
}

// ---------- Practice reports (PMS-11) ----------
export function practiceDashboard(t: Tx) {
  t.require('report.view', 'report');
  const today = t.now.slice(0, 10);
  const pts = t.list('patients', (p) => p.status === 'active' && p.registrationStatus === 'registered');
  return {
    panelCount: pts.length,
    gmsCount: pts.filter((p) => p.identifiers.some((i) => i.type === 'GMS')).length,
    recallsDue: t.list('recalls', (r) => ['due', 'invited'].includes(r.status)).length,
    recallsOverdue: t.list('recalls', (r) => ['due', 'invited'].includes(r.status) && r.dueDate < today).length,
    resultsAwaitingSignOff: t.list('results', (r) => r.reviewStatus !== 'signed_off' && r.matchStatus !== 'quarantined').length,
    quarantined: t.list('results', (r) => r.matchStatus === 'quarantined').length,
    referralsAwaitingAck: t.list('referrals', (r) => r.status === 'submitted').length,
    repeatRequestsOpen: t.list('repeatRequests', (r) => r.status === 'requested').length,
    vaccinationsThisMonth: t.list('immunisations', (i) => i.givenAt.slice(0, 7) === today.slice(0, 7) && i.status === 'given').length,
    dnaLast30: t.list('appointments', (a) => a.status === 'dna' && a.start >= addDays(t.now, -30)).length,
    claimsRejected: t.list('claims', (c) => c.status === 'rejected').length,
    claimsSubmitted: t.list('claims', (c) => ['submitted', 'acknowledged'].includes(c.status)).length,
    openTasks: t.list('tasks', (k) => ['created', 'pended'].includes(k.status)).length,
    definitions: 'Panel = active registered patients. Results awaiting sign-off excludes quarantined. DNA = appointments marked DNA in last 30 days.',
  };
}

// ---------- OOH KPIs (FR-13) ----------
export function oohKpis(t: Tx, from: string, to: string, filters: { centreId?: string } = {}) {
  t.require('report.view', 'report');
  const cases = t.list('cases', (c) => c.callReceivedAt >= from && c.callReceivedAt <= to && !c.isTest && (!filters.centreId || c.centreId === filters.centreId));
  const ev = (c: string, k: string) => t.list('caseEvents', (e) => e.caseId === c && e.kind === k).sort((a, b) => a.at.localeCompare(b.at))[0];
  const triage = cases.map((c) => t.list('triage', (x) => x.caseId === c.id && x.status === 'completed')[0]).filter(Boolean);
  const responseTimes = cases.map((c) => { const s = ev(c.id, 'triage_started'); return s ? (Date.parse(s.at) - Date.parse(c.callReceivedAt)) / 60000 : undefined; }).filter((x): x is number => x !== undefined);
  const triageDur = triage.map((x) => x.endedAt ? (Date.parse(x.endedAt) - Date.parse(x.startedAt)) / 60000 : undefined).filter((x): x is number => x !== undefined);
  const consults = cases.map((c) => { const s = ev(c.id, 'consultation_started'); const e = ev(c.id, 'case_closed'); return s && e ? (Date.parse(e.at) - Date.parse(s.at)) / 60000 : undefined; }).filter((x): x is number => x !== undefined);
  const avg = (a: number[]) => a.length ? Math.round((a.reduce((s, x) => s + x, 0) / a.length) * 10) / 10 : null;
  const count = (k: (c: any) => string) => cases.reduce<Record<string, number>>((m, c) => { const key = k(c); m[key] = (m[key] ?? 0) + 1; return m; }, {});
  const msgs = t.list('messages', (m) => m.direction === 'outbound' && m.createdAt >= from && m.createdAt <= to);
  const symptoms = count((c) => c.presentingComplaint.split(/[ ,]/)[0].toLowerCase());
  return {
    totalCalls: cases.length,
    byPriority: count((c) => c.intakePriority === 'Priority Review' ? c.originalPriority : c.intakePriority),
    byCaseType: count((c) => c.caseType),
    byCentre: count((c) => t.db.sites[c.centreId ?? '']?.name ?? 'Unassigned'),
    byRoute: count((c) => c.route),
    active: cases.filter((c) => !['closed', 'cancelled'].includes(c.state)).length,
    avgCallToTriageMin: avg(responseTimes), avgTriageDurationMin: avg(triageDur), avgConsultationMin: avg(consults),
    triagePerNurse: triage.reduce<Record<string, number>>((m, x) => { const n = t.db.staff[x.nurseId]?.name ?? x.nurseId; m[n] = (m[n] ?? 0) + 1; return m; }, {}),
    outcomes: count((c) => c.outcome ?? '(open)'),
    topSymptoms: Object.entries(symptoms).sort((a, b) => b[1] - a[1]).slice(0, 5),
    messageDelivery: msgs.reduce<Record<string, number>>((m, x) => { m[x.status] = (m[x.status] ?? 0) + 1; return m; }, {}),
    definitions: { wait: 'now − queue entry', triageDuration: 'triage end − triage start (completed)', callToTriage: 'first triage start − call receipt', consultation: 'case closed − consultation started', denominator: 'non-test cases with call received in range' },
  };
}

const DEFINED_REPORTS: Record<string, string> = {
  CallResponseTimeReport: 'avgCallToTriageMin', CallPrioritiesReport: 'byPriority', EmergencyCallsReport: 'byPriority[Emergency]', CasebyCaseType: 'byCaseType',
  CallTypeCountReport: 'byCaseType', AverageCallsbyTriageNurse: 'triagePerNurse', AverageConsultationReport: 'avgConsultationMin', DoctorClinicalOutComeReport: 'outcomes',
  AppointmentReport: 'appointments', ReconciliationReport: 'shiftReconciliation', GMSValidationHistory: 'eligibility checks', HealthLinkFaxStatReport: 'messageDelivery',
  DashboardKPI: 'dashboard KPIs', SymptomsSurveillance: 'topSymptoms', RapidTriageReport: 'triage mode=rapid count', DutyStationRota: 'roster', Antimicrobial: 'antimicrobial capture',
  CancelledCasesReport: 'cases state=cancelled', userlogons: 'audit action=login',
};
export function reportCatalogue() {
  return (REPORT_NAMES as string[]).map((name) => ({ name, status: DEFINED_REPORTS[name] ? 'defined (proposed formula)' : 'Definition pending', metric: DEFINED_REPORTS[name] }));
}

// ---------- Transfers / own-GP handover (PMS-T19, PMS-T21) ----------
export function inboundTransfers(t: Tx) { t.require('transfer.receive', 'transfer'); return t.list('transfers', (x) => x.toTenantId === t.ctx.tenantId); }

export function matchTransfer(t: Tx, transferId: string, patientId: string) {
  t.require('transfer.receive', 'transfer');
  const tr = t.get('transfers', transferId) as TransferPackage;
  const p = t.get('patients', patientId);
  if (demoHash(tr.summary) !== tr.provenance.hash) throw new ValidationError('Provenance hash mismatch — transfer content altered');
  createDocument(t, { patientId: p.id, kind: 'transfer', title: `OOH handover from ${tr.provenance.sourceSystem}`, body: `${tr.summary}\n\nProvenance: ${tr.provenance.sourceSystem}, author ${tr.provenance.author}, ${tr.provenance.at}, hash ${tr.provenance.hash}\nLegal basis: ${tr.legalBasis}\nNote: receiving practice has NO access to the source tenant chart.`, linkedTo: { kind: 'transfer', id: tr.id } });
  createTask(t, { title: 'Review OOH handover', patientId: p.id, link: { kind: 'document', id: tr.id }, ownerId: p.registeredGpId, priority: 'normal' }, true);
  t.update('transfers', transferId, { status: 'matched', matchedPatientId: p.id });
  t.audit('match', 'transfer', transferId, { patientId: p.id });
}

/** Attempt to read the source chart of a transfer — always denied (no implicit cross-tenant access). */
export function attemptSourceChartAccess(t: Tx, transferId: string) {
  const tr = t.get('transfers', transferId);
  t.lastEntity = 'patients'; t.lastEntityId = tr.sourcePatientId;
  throw new AccessDenied(`Transfer grants no access to source tenant ${tr.fromTenantId} chart ${tr.sourcePatientId}`);
}

// ---------- Access administration (AW-25-04…AW-26-01) ----------
export function grantRole(t: Tx, staffId: string, role: Role, siteIds: string[]) {
  t.require('admin.access', 'access');
  const s = t.db.staff[staffId];
  if (!s) throw new ValidationError('Unknown staff');
  if (s.assignments.some((a) => a.tenantId === t.ctx.tenantId && a.role === role)) throw new ValidationError('Already assigned');
  s.assignments.push({ tenantId: t.ctx.tenantId, role, siteIds });
  t.audit('permission_grant', 'staff', staffId, { after: { role, siteIds } });
}
export function revokeRole(t: Tx, staffId: string, role: Role, reason: string) {
  t.require('admin.access', 'access');
  if (!reason) throw new ValidationError('Reason required');
  const s = t.db.staff[staffId];
  if (staffId === t.ctx.userId && role === t.ctx.role) throw new ValidationError('Cannot revoke your own active role');
  const before = s.assignments.length;
  s.assignments = s.assignments.filter((a) => !(a.tenantId === t.ctx.tenantId && a.role === role));
  if (s.assignments.length === before) throw new ValidationError('No such assignment');
  t.audit('permission_revoke', 'staff', staffId, { before: role, reason });
}
export function setStaffActive(t: Tx, staffId: string, active: boolean) {
  t.require('admin.access', 'access');
  const s = t.db.staff[staffId];
  if (!s.assignments.some((a) => a.tenantId === t.ctx.tenantId)) throw new AccessDenied('Staff not in this tenant');
  s.active = active;
  t.audit(active ? 'activate' : 'inactivate', 'staff', staffId);
}
export function permissionMatrix() { return ROLE_PERMISSIONS; }
export function staffDirectory(t: Tx) {
  return Object.values(t.db.staff).filter((s) => s.assignments.some((a) => a.tenantId === t.ctx.tenantId)).map((s) => ({ id: s.id, name: s.name, profession: s.profession, imc: s.imcNumber, nmbi: s.nmbiNumber, active: s.active, roles: s.assignments.filter((a) => a.tenantId === t.ctx.tenantId).map((a) => a.role) }));
}

export function setRestrictedSections(t: Tx, patientId: string, sections: string[]) {
  t.require('clinical.write', 'patient');
  t.update('patients', patientId, { restrictedSections: sections });
  t.audit('mask', 'patient', patientId, { patientId, after: sections });
}

// ---------- Admin lookups (FR-12; referenced-delete guard) ----------
export function upsertLookup(t: Tx, l: Omit<Lookup, 'tenantId'> & { tenantId?: string }) {
  t.require('admin.config', 'lookup');
  if (!l.value?.trim()) throw new ValidationError('Value required');
  const existing = t.db.lookups[l.id];
  if (existing && existing.tenantId !== t.ctx.tenantId) throw new AccessDenied('Cross-tenant lookup');
  t.db.lookups[l.id] = { ...existing, ...l, tenantId: t.ctx.tenantId } as Lookup;
  t.audit(existing ? 'update' : 'create', 'lookup', l.id, { before: existing, after: l });
}
export function lookupInUse(t: Tx, id: string) {
  return t.list('cases', (c) => c.prioritySubcategoryId === id).length + t.list('cases', (c) => (c as any).triageNoteId === id).length;
}
export function deleteLookup(t: Tx, id: string) {
  t.require('admin.config', 'lookup');
  const l = t.db.lookups[id];
  if (!l || l.tenantId !== t.ctx.tenantId) throw new ValidationError('Not found');
  const n = lookupInUse(t, id);
  if (n) throw new ValidationError(`Lookup "${l.value}" is referenced by ${n} record(s) — deactivate instead of deleting`);
  delete t.db.lookups[id];
  t.audit('delete', 'lookup', id, { before: l });
}
export function updateTenantConfig(t: Tx, patch: Partial<import('../types').TenantConfig>) {
  t.require('admin.config', 'config');
  const before = { ...t.tenant.config };
  Object.assign(t.db.tenants[t.ctx.tenantId].config, patch);
  t.audit('configure', 'tenant', t.ctx.tenantId, { before, after: patch });
}
export function setSiteStatus(t: Tx, siteId: string, status: 'in' | 'out' | 'restricted') {
  t.requireAny(['admin.config', 'case.despatch'], 'site');
  const s = t.get('sites', siteId);
  t.update('sites', siteId, { status });
  t.audit('status', 'site', siteId, { before: s.status, after: status });
}
export function setDiaryMode(t: Tx, siteId: string, mode: 'single' | 'multiple', capacity?: number) {
  t.require('admin.config', 'site');
  const active = t.list('appointments', (a) => a.siteId === siteId && ['booked', 'arrived'].includes(a.status) && a.start >= t.now);
  if (active.length) throw new ValidationError(`Cannot switch diary mode with ${active.length} future bookings (exactly one mode per centre)`);
  t.update('sites', siteId, { diaryMode: mode, capacity: mode === 'single' ? capacity ?? 2 : undefined });
  t.audit('configure', 'site', siteId, { after: { mode, capacity } });
}

// ---------- Roster (FR-10; AT16) ----------
export function addShift(t: Tx, s: Pick<Shift, 'staffId' | 'siteId' | 'start' | 'end' | 'shiftType'> & { source?: Shift['source'] }): Shift {
  t.require('roster.manage', 'shift');
  if (s.end <= s.start) throw new ValidationError('Shift end must be after start (use separate end date for overnight shifts)');
  const clash = t.list('shifts', (x) => x.staffId === s.staffId && overlaps(x.start, x.end, s.start, s.end));
  if (clash.length) throw new ValidationError(`Overlapping shift for this clinician at ${t.db.sites[clash[0].siteId]?.name} (${clash[0].start} – ${clash[0].end})`);
  const id = t.id('SHF');
  const rec = t.insert('shifts', { id, ...s, source: s.source ?? 'manual' });
  t.audit('create', 'shift', id, { after: s });
  return rec;
}

/** RMS import: Duty station ref #, Start Time, Start Date, End Time, End Date, Doctor ref #, Payment Band ref #. Preview only unless commit. */
export function rmsImport(t: Tx, csv: string, commit: boolean) {
  t.require('roster.manage', 'shift');
  const rows = parseCsv(csv);
  const out = rows.map((r, i) => {
    const errors: string[] = [];
    const site = t.list('sites', (s) => (s as any).ref === r['Duty station ref #'] || s.id === r['Duty station ref #'])[0];
    const staff = Object.values(t.db.staff).find((s) => (s as any).ref === r['Doctor ref #'] || s.id === r['Doctor ref #']);
    if (!site) errors.push('unknown duty station');
    if (!staff) errors.push('unknown doctor');
    const start = `${r['Start Date']}T${r['Start Time']}:00Z`; const end = `${r['End Date']}T${r['End Time']}:00Z`;
    if (isNaN(Date.parse(start)) || isNaN(Date.parse(end))) errors.push('invalid date/time');
    else if (end <= start) errors.push('end before start');
    const dupInFile = rows.findIndex((x, j) => j < i && x['Doctor ref #'] === r['Doctor ref #'] && x['Start Date'] === r['Start Date'] && x['Start Time'] === r['Start Time']);
    if (dupInFile >= 0) errors.push(`duplicate of line ${dupInFile + 2}`);
    if (!errors.length && staff && t.list('shifts', (x) => x.staffId === staff.id && overlaps(x.start, x.end, start, end)).length) errors.push('overlaps existing shift');
    return { line: i + 2, raw: r, errors, start, end, siteId: site?.id, staffId: staff?.id };
  });
  let created = 0;
  if (commit) out.filter((r) => !r.errors.length).forEach((r) => { addShift(t, { staffId: r.staffId!, siteId: r.siteId!, start: r.start, end: r.end, shiftType: 'RMS', source: 'rms_import' }); created++; });
  return { rows: out, created };
}

// ---------- Downtime, backup, restore (PMS-T20; AW-27-05…08) ----------
export function setOffline(t: Tx, offline: boolean) {
  t.require('downtime.run', 'downtime');
  t.db.meta.offline = offline;
  t.audit(offline ? 'downtime_start' : 'downtime_end', 'system', undefined);
}
export function takeBackup(t: Tx) {
  t.require('downtime.run', 'backup');
  const { backups, ...rest } = t.db;
  const snapshot = JSON.stringify({ ...rest, backups: [] });
  const b = { id: `BKP-${t.db.backups.length + 1}`, at: t.now, by: t.ctx.userId, size: snapshot.length, snapshot };
  t.db.backups.push(b);
  if (t.db.backups.length > 3) t.db.backups.shift();
  t.audit('backup', 'system', b.id, { reason: `${Math.round(b.size / 1024)} KB` });
  return { id: b.id, at: b.at, size: b.size };
}
export function backEntryReconciliation(t: Tx) {
  t.requireAny(['downtime.run', 'report.view'], 'encounter');
  return t.list('encounters', (e) => e.backEntry).map((e) => ({ id: e.id, patientId: e.patientId, serviceDate: e.serviceDate, entryDate: e.entryDate, reason: e.backEntryReason, status: e.status }));
}

// ---------- Migration (PMS-11) ----------
export function stageMigration(t: Tx, sourceSystem: string, csv: string, mapping: Record<string, string>): MigrationBatch {
  t.require('migration.run', 'migration');
  const rows = parseCsv(csv).map((raw, i) => {
    const errors: string[] = [];
    const g = (k: string) => raw[mapping[k]] ?? '';
    if (!g('given') || !g('family')) errors.push('name');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(g('dob'))) errors.push('dob');
    if (!g('address1') || !g('address2')) errors.push('address lines');
    return { line: i + 2, raw, errors };
  });
  const id = t.id('MIG');
  const rec = t.insert('migrations', { id, sourceSystem, status: 'staged', mapping, rows, createdPatientIds: [] });
  t.audit('stage', 'migration', id);
  return rec;
}
export function trialLoad(t: Tx, migId: string) {
  t.require('migration.run', 'migration');
  const m = t.get('migrations', migId);
  const ok = m.rows.filter((r) => !r.errors.length || r.resolved);
  t.update('migrations', migId, { status: 'trial_loaded', reconciliation: { staged: m.rows.length, loaded: ok.length, exceptions: m.rows.length - ok.length } });
  return t.get('migrations', migId);
}
export function resolveMigrationRow(t: Tx, migId: string, line: number, fix: Record<string, string>) {
  t.require('migration.run', 'migration');
  t.update('migrations', migId, (m: MigrationBatch) => { const r = m.rows.find((x) => x.line === line)!; Object.assign(r.raw, fix); r.errors = []; r.resolved = true; });
}
export function commitMigration(t: Tx, migId: string, gpId: string) {
  t.require('migration.run', 'migration');
  const m = t.get('migrations', migId);
  if (m.status !== 'trial_loaded') throw new TransitionError('Run a trial load first');
  const created: string[] = [];
  for (const r of m.rows.filter((x) => !x.errors.length)) {
    const g = (k: string) => r.raw[m.mapping[k]] ?? '';
    const id = t.id('PAT');
    t.insert('patients', { id, given: g('given'), family: g('family'), dob: g('dob'), gender: (g('gender') || 'unknown') as Patient['gender'], addressLines: [g('address1'), g('address2')], phones: {}, identifiers: [{ type: 'LOCAL', value: id, issuer: t.tenant.name, verified: true, provenance: 'system' }, { type: 'LOCAL', value: g('legacy_id'), issuer: m.sourceSystem, verified: false, provenance: `migration ${migId}` }], registeredGpId: gpId, registrationStatus: 'registered', status: 'active', consents: [], allergyStatus: 'unknown', flags: ['migrated'], specialNotes: [], linkedRecordIds: [], restrictedSections: [], synthetic: true });
    created.push(id);
  }
  t.update('migrations', migId, { status: 'committed', createdPatientIds: created });
  t.audit('commit', 'migration', migId, { reason: `${created.length} created` });
  return t.get('migrations', migId);
}
export function rollbackMigration(t: Tx, migId: string) {
  t.require('migration.run', 'migration');
  const m = t.get('migrations', migId);
  if (m.status !== 'committed') throw new TransitionError('Only committed migrations can be rolled back');
  m.createdPatientIds.forEach((id) => { const used = t.list('encounters', (e) => e.patientId === id).length; if (used) t.update('patients', id, { status: 'inactive', inactiveReason: 'migration rolled back' }); else delete (t.db.patients as any)[id]; });
  t.update('migrations', migId, { status: 'rolled_back' });
  t.audit('rollback', 'migration', migId);
}

// ---------- Complaints & messenger ----------
export function addComplaint(t: Tx, subject: string, detail: string, caseId?: string) {
  t.require('complaint.manage', 'complaint');
  const id = t.id('CMP');
  return t.insert('complaints', { id, subject, detail, caseId, status: 'open', actions: [] });
}
export function complaintAction(t: Tx, id: string, text: string, close = false) {
  t.require('complaint.manage', 'complaint');
  t.update('complaints', id, (c: any) => { c.actions.push({ at: t.now, by: t.ctx.userId, text }); if (close) c.status = 'closed'; });
}
export function sendInternalMessage(t: Tx, toStaffIds: string[], text: string) {
  if (!text.trim() || !toStaffIds.length) throw new ValidationError('Recipient and text required');
  const a = t.insert('alerts', { id: t.id('ALT'), kind: 'general', targetStaffIds: toStaffIds, message: `${t.me.name}: ${text}`, resolved: false });
  t.audit('message', 'alert', a.id);
  return a;
}

export const _rank = PRIORITY_RANK;
