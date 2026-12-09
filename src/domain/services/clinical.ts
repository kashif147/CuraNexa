/*
 * Practice encounters, signed notes, measurements, prescribing/repeats and labelled AI drafts.
 * PMS-03, PMS-04, PMS-14; RFC DC.1.5, DC.1.7.1, DC.1.8.4–1.8.5, DC.1.9, DC.2.3 (AW-06-11…AW-09-08, AW-13-08…AW-15-06, AW-17-01…AW-17-08).
 * Drug catalogue and all warnings are FICTIONAL — no dosing or interaction advice.
 */
import type { AiDraft, CatalogueItem, Encounter, EncounterType, NoteVersion, Observation, Prescription, PrescriptionItem, RepeatRequest, RepeatSeries } from '../types';
import { ageOn, demoHash, stableStringify, WATERMARK, type Tx } from '../platform';
import { AccessDenied, TransitionError, ValidationError, isPrescriber } from '../policy';
import { CATALOGUE } from '../../data/catalogue';
import { enqueue, fictionalEnvelope, xmlEscape } from './integration';
import { createDocument } from './documents';

// ---------- Encounters ----------
export interface EncounterInput { patientId: string; type: EncounterType; appointmentId?: string; serviceDate?: string; backEntryReason?: string; presentingComplaint?: string; responsibleClinicianId?: string }

export function createEncounter(t: Tx, input: EncounterInput): Encounter {
  t.require('encounter.create', 'encounter');
  const p = t.get('patients', input.patientId);
  if (p.status === 'merged') throw new ValidationError('Patient record merged; use survivor');
  const isAdmin = input.type === 'admin';
  if (!isAdmin && !t.has('note.write')) throw new AccessDenied('Only clinicians may open clinical encounters (administrative encounters allowed)');
  const serviceDate = input.serviceDate ?? t.now;
  const backEntry = serviceDate.slice(0, 10) < t.now.slice(0, 10) || !!input.backEntryReason;
  if (backEntry && !input.backEntryReason) throw new ValidationError('Back-entry (offline/downtime) requires a reason; actual service date and entry date are both retained');
  if (serviceDate > t.now) throw new ValidationError('Service date cannot be in the future');
  const id = t.id('ENC');
  const enc: Encounter = t.insert('encounters', {
    id, patientId: input.patientId, mode: 'practice', type: input.type, appointmentId: input.appointmentId, clinicianId: t.ctx.userId,
    responsibleClinicianId: input.responsibleClinicianId ?? t.ctx.userId, status: 'open', serviceDate, entryDate: t.now, backEntry, backEntryReason: input.backEntryReason,
    presentingComplaint: input.presentingComplaint,
  });
  t.insert('notes', { id: t.id('NOTE'), encounterId: id, patientId: input.patientId, seq: 1, kind: 'original', content: {}, status: 'draft', authorId: t.ctx.userId, contributors: [t.ctx.userId] });
  if (input.appointmentId) {
    const a = t.get('appointments', input.appointmentId);
    if (['arrived', 'waiting'].includes(a.status)) t.update('appointments', a.id, (x: any) => { x.status = 'in_consultation'; x.statusHistory.push({ status: 'in_consultation', at: t.now, by: t.ctx.userId }); });
  }
  t.audit(backEntry ? 'create_back_entry' : 'create', 'encounter', id, { patientId: input.patientId, reason: input.backEntryReason, after: { serviceDate, entryDate: t.now } });
  return enc;
}

export function currentDraft(t: Tx, encounterId: string) { return t.list('notes', (n) => n.encounterId === encounterId && n.status === 'draft')[0]; }

export function saveNote(t: Tx, encounterId: string, content: NoteVersion['content'], expectedVersion?: number) {
  t.require('note.write', 'note');
  const enc = t.get('encounters', encounterId);
  if (enc.status === 'entered_in_error') throw new TransitionError('Encounter entered in error');
  const d = currentDraft(t, encounterId);
  if (!d) throw new TransitionError('No draft — signed notes are immutable; use amend or addendum');
  t.update('notes', d.id, (n: NoteVersion) => { n.content = { ...n.content, ...content }; if (!n.contributors.includes(t.ctx.userId)) n.contributors.push(t.ctx.userId); }, expectedVersion);
  t.audit('save_draft', 'note', d.id, { patientId: enc.patientId });
  return t.get('notes', d.id);
}

export function updateEncounter(t: Tx, encounterId: string, patch: Pick<Partial<Encounter>, 'diagnosis' | 'safetyNet' | 'followUp' | 'presentingComplaint'>) {
  t.require('note.write', 'encounter');
  const enc = t.get('encounters', encounterId);
  if (enc.status !== 'open') throw new TransitionError('Encounter is signed; amend via note amendment');
  t.update('encounters', encounterId, patch);
  t.audit('update', 'encounter', encounterId, { patientId: enc.patientId, after: patch });
}

export function signNote(t: Tx, encounterId: string): NoteVersion {
  t.require('note.sign', 'note');
  const enc = t.get('encounters', encounterId);
  const d = currentDraft(t, encounterId);
  if (!d) throw new TransitionError('Nothing to sign');
  const hasContent = Object.values(d.content).some((v) => typeof v === 'string' && v.trim());
  if (!hasContent) throw new ValidationError('Cannot sign an empty note');
  if (d.aiDraftId && !d.contributors.includes(t.ctx.userId)) throw new ValidationError('AI draft content must be reviewed/edited by the signing clinician');
  const hash = demoHash(stableStringify(d.content));
  t.update('notes', d.id, { status: 'signed', signedBy: t.ctx.userId, signedAt: t.now, contentHash: hash });
  if (enc.status === 'open') t.update('encounters', encounterId, { status: 'signed' });
  if (enc.appointmentId) { const a = t.db.appointments[enc.appointmentId]; if (a?.status === 'in_consultation') t.update('appointments', a.id, (x: any) => { x.status = 'completed'; x.statusHistory.push({ status: 'completed', at: t.now, by: t.ctx.userId }); }); }
  t.audit('sign', 'note', d.id, { patientId: enc.patientId, after: { hash } });
  return t.get('notes', d.id);
}

/** Amendment creates a new signed version; the original stays immutable and visible. */
export function amendNote(t: Tx, encounterId: string, content: NoteVersion['content'], reason: string, kind: 'amendment' | 'addendum' = 'amendment'): NoteVersion {
  t.require('note.amend', 'note');
  if (!reason?.trim()) throw new ValidationError('Amendment reason required');
  const enc = t.get('encounters', encounterId);
  const versions = t.list('notes', (n) => n.encounterId === encounterId && n.status === 'signed').sort((a, b) => a.seq - b.seq);
  const last = versions[versions.length - 1];
  if (!last) throw new TransitionError('No signed note to amend');
  const id = t.id('NOTE');
  const newContent = kind === 'addendum' ? { freeText: content.freeText ?? '' } : { ...last.content, ...content };
  const rec = t.insert('notes', { id, encounterId, patientId: enc.patientId, seq: last.seq + 1, kind, content: newContent, status: 'signed', authorId: t.ctx.userId, contributors: [t.ctx.userId], signedBy: t.ctx.userId, signedAt: t.now, amendReason: reason, previousVersionId: last.id, contentHash: demoHash(stableStringify(newContent)) });
  t.audit(kind, 'note', id, { patientId: enc.patientId, reason, before: { versionId: last.id, hash: last.contentHash }, after: { versionId: id } });
  return rec;
}

export function verifyNoteIntegrity(n: NoteVersion): boolean { return n.status !== 'signed' || n.contentHash === demoHash(stableStringify(n.content)); }

export function markEncounterEnteredInError(t: Tx, encounterId: string, reason: string) {
  t.require('note.amend', 'encounter');
  if (!reason?.trim()) throw new ValidationError('Reason required');
  const enc = t.get('encounters', encounterId);
  t.update('encounters', encounterId, { status: 'entered_in_error', enteredInErrorReason: reason });
  t.audit('entered_in_error', 'encounter', encounterId, { patientId: enc.patientId, reason });
}

export function recordInstructions(t: Tx, encounterId: string, text: string) {
  t.require('note.write', 'encounter');
  const enc = t.get('encounters', encounterId);
  if (!text.trim()) throw new ValidationError('Instruction text required');
  const doc = createDocument(t, { patientId: enc.patientId, kind: 'instructions', title: 'Patient instructions', body: text, linkedTo: { kind: 'encounter', id: encounterId } });
  t.update('encounters', encounterId, { instructionsGiven: { text, documentId: doc.id, at: t.now } });
  t.audit('instructions_given', 'encounter', encounterId, { patientId: enc.patientId });
  return doc;
}

// ---------- Measurements (AW-13-09…13-11; height/weight validation AW-31-08) ----------
const RANGES: Partial<Record<Observation['code'], [number, number, string]>> = {
  BP_SYS: [50, 260, 'mmHg'], BP_DIA: [30, 160, 'mmHg'], PULSE: [25, 250, 'bpm'], TEMP: [30, 44, '°C'], RR: [4, 70, '/min'], PAIN: [0, 10, '/10'],
  HEIGHT: [30, 250, 'cm'], WEIGHT: [0.5, 350, 'kg'], SPO2: [50, 100, '%'], HBA1C: [15, 200, 'mmol/mol'], CHOL: [1, 20, 'mmol/L'], EGFR: [1, 200, 'mL/min/1.73m²'], PEFR: [50, 900, 'L/min'],
};

export function recordObservations(t: Tx, patientId: string, values: Partial<Record<Observation['code'], number>>, encounterId?: string, takenAt?: string): Observation[] {
  t.require('clinical.write', 'observation');
  t.get('patients', patientId);
  const errs: string[] = [];
  for (const [k, v] of Object.entries(values)) {
    const r = RANGES[k as Observation['code']];
    if (v === undefined || v === null || Number.isNaN(v)) continue;
    if (r && (v < r[0] || v > r[1])) errs.push(`${k} ${v} outside plausible input range ${r[0]}–${r[1]} ${r[2]} (data-entry validation only, not clinical interpretation)`);
  }
  if (errs.length) throw new ValidationError(errs.join(' | '), errs);
  const out: Observation[] = [];
  const at = takenAt ?? t.now;
  for (const [k, v] of Object.entries(values)) {
    if (v === undefined || v === null || Number.isNaN(v)) continue;
    out.push(t.insert('observations', { id: t.id('OBS'), patientId, encounterId, code: k, value: v, unit: RANGES[k as Observation['code']]?.[2] ?? '', takenAt: at, source: 'clinician entry' }));
  }
  if (values.HEIGHT && values.WEIGHT) {
    const bmi = Math.round((values.WEIGHT / Math.pow(values.HEIGHT / 100, 2)) * 10) / 10;
    out.push(t.insert('observations', { id: t.id('OBS'), patientId, encounterId, code: 'BMI', value: bmi, unit: 'kg/m²', takenAt: at, source: 'derived from height/weight entered' }));
  }
  t.audit('create', 'observation', undefined, { patientId, after: values });
  return out;
}

export function toImperial(code: Observation['code'], v: number): string {
  if (code === 'HEIGHT') { const inches = v / 2.54; return `${Math.floor(inches / 12)} ft ${Math.round(inches % 12)} in`; }
  if (code === 'WEIGHT') { const lb = v * 2.20462; return `${Math.floor(lb / 14)} st ${Math.round(lb % 14)} lb`; }
  return String(v);
}

// ---------- Prescribing ----------
export function searchCatalogue(q: string, formulary?: string[]): CatalogueItem[] {
  const s = q.trim().toLowerCase();
  return CATALOGUE.filter((c) => (!formulary || formulary.includes(c.id)) && (c.generic.toLowerCase().includes(s) || (c.brand ?? '').toLowerCase().includes(s)));
}

/** FICTIONAL warning engine. Real allergy/interaction/dosing checks require a licensed, validated knowledge base. */
export function fictionalWarnings(t: Tx, patientId: string, items: PrescriptionItem[]): string[] {
  const w: string[] = [];
  const allergies = t.list('allergies', (a) => a.patientId === patientId && a.active);
  const p = t.get('patients', patientId);
  const current = t.list('medications', (m) => m.patientId === patientId && m.status === 'current');
  if (p.allergyStatus === 'unknown') w.push('Allergy status UNKNOWN — confirm before prescribing (FICTIONAL demo prompt)');
  for (const it of items) {
    const cat = CATALOGUE.find((c) => c.id === it.catalogueId);
    if (!cat) continue;
    for (const a of allergies) if (a.substanceClass && a.substanceClass === cat.drugClass) w.push(`FICTIONAL ALLERGY FLAG: ${cat.generic} is in class "${cat.drugClass}" recorded as ${a.type} (${a.reaction}). Demo only — not clinical advice.`);
    for (const m of current) {
      const mc = CATALOGUE.find((c) => c.id === m.catalogueId);
      if (mc && cat.fictionalInteractsWith?.includes(mc.drugClass)) w.push(`FICTIONAL INTERACTION FLAG: ${cat.generic} × ${mc.generic}. Demo only — not clinical advice.`);
      if (mc && mc.drugClass === cat.drugClass && mc.id !== cat.id) w.push(`FICTIONAL DUPLICATE-THERAPY FLAG: ${cat.generic} and ${mc.generic} share class ${cat.drugClass}.`);
    }
    for (const o of items) { const oc = CATALOGUE.find((c) => c.id === o.catalogueId); if (oc && oc !== cat && cat.fictionalInteractsWith?.includes(oc.drugClass)) w.push(`FICTIONAL INTERACTION FLAG: ${cat.generic} × ${oc.generic} (same script).`); }
    if (cat.ost) w.push('OST product: cannot be generated for electronic transfer (RFC §2.10); use proper pad workflow — PSI/legal verification pending.');
  }
  return [...new Set(w)];
}

export interface DraftRxInput { patientId: string; encounterId?: string; caseId?: string; scheme: 'GMS' | 'private'; kind: 'acute' | 'repeat'; items: Omit<PrescriptionItem, 'warnings' | 'name' | 'strength' | 'form'>[]; repeatSeriesId?: string }

export function draftPrescription(t: Tx, input: DraftRxInput): Prescription {
  t.require('rx.prepare', 'prescription');
  if (t.ctx.role === 'ooh_receptionist' || t.ctx.role === 'call_taker') throw new AccessDenied('Non-clinical role cannot prepare prescriptions');
  if (!input.items.length) throw new ValidationError('At least one item');
  const items: PrescriptionItem[] = input.items.map((i) => {
    const c = CATALOGUE.find((x) => x.id === i.catalogueId);
    if (!c) throw new ValidationError(`Unknown catalogue item ${i.catalogueId}`);
    const miss = (['dose', 'route', 'frequency', 'quantity'] as const).filter((f) => !String(i[f] ?? '').trim());
    if (!i.durationDays || i.durationDays <= 0) miss.push('durationDays' as any);
    if (miss.length) throw new ValidationError(`${c.generic}: missing ${miss.join(', ')}`, miss);
    return { ...i, name: c.brand ? `${c.generic} (${c.brand})` : c.generic, strength: c.strength, form: c.form, warnings: [] };
  });
  const warnings = fictionalWarnings(t, input.patientId, items);
  items.forEach((it) => { it.warnings = warnings.filter((w) => w.includes(it.name.split(' (')[0]) || w.startsWith('Allergy status')); });
  const id = t.id('RX');
  const rx = t.insert('prescriptions', { id, patientId: input.patientId, encounterId: input.encounterId, caseId: input.caseId, items, scheme: input.scheme, kind: input.kind, repeatSeriesId: input.repeatSeriesId, status: 'draft', preparedBy: t.ctx.userId, idempotencyKey: `RX-${id}`, events: [{ at: t.now, by: t.ctx.userId, kind: 'drafted' }] });
  t.audit('create', 'prescription', id, { patientId: input.patientId, after: { items: items.map((i) => i.name), warnings: warnings.length } });
  return rx;
}

/** Clinical approval by a licensed prescriber; warnings need recorded override rationale. */
export function approvePrescription(t: Tx, rxId: string, overrides: Record<number, string> = {}): Prescription {
  t.require('rx.prepare', 'prescription');
  if (!isPrescriber(t.db, t.ctx)) throw new AccessDenied('Only GPs or registered nurse prescribers may approve prescriptions');
  const rx = t.get('prescriptions', rxId);
  if (rx.status !== 'draft') throw new TransitionError('Only drafts can be approved');
  rx.items.forEach((it, i) => { if (it.warnings.length && !overrides[i]?.trim()) throw new ValidationError(`Override rationale required for warnings on item ${i + 1} (${it.name})`); });
  const me = t.me;
  t.update('prescriptions', rxId, (r: Prescription) => {
    r.items.forEach((it, i) => { if (overrides[i]) it.overrideReason = overrides[i]; });
    r.status = 'approved'; r.prescriberId = me.id; r.approvedAt = t.now; r.events.push({ at: t.now, by: me.id, kind: 'approved', detail: Object.keys(overrides).length ? 'with override rationale' : undefined });
  });
  t.audit('approve', 'prescription', rxId, { patientId: rx.patientId, reason: Object.values(overrides).join('; ') || undefined });
  return t.get('prescriptions', rxId);
}

export function renderPrescription(t: Tx, rx: Prescription): string {
  const p = t.db.patients[rx.patientId];
  const pr = rx.prescriberId ? t.db.staff[rx.prescriberId] : undefined;
  const age = ageOn(p.dob, new Date(t.now));
  const gms = p.identifiers.find((i) => i.type === 'GMS')?.value;
  const ageLine = age && age.years < 12 ? `Age: ${age.years} years ${age.months} months` : '';
  return [
    `*** ${WATERMARK} ***`, `${rx.scheme} ${rx.kind.toUpperCase()} PRESCRIPTION — SAMPLE OUTPUT, NOT DISPENSABLE`,
    `Patient: ${p.given} ${p.family}   DOB: ${p.dob ?? 'unknown'}   ${ageLine}`, `Address: ${p.addressLines.join(', ')}`, gms ? `GMS no: ${gms}` : 'Private',
    '', ...rx.items.map((i, n) => `${n + 1}. ${i.name} ${i.strength} ${i.form} — ${i.dose} ${i.route} ${i.frequency} × ${i.durationDays} days. Qty: ${i.quantity}${i.instructions ? '. ' + i.instructions : ''}`),
    '', `Prescriber: ${pr?.name ?? '—'}   IMC/NMBI (fictional): ${pr?.imcNumber ?? pr?.nmbiNumber ?? '—'}`, `Practice: ${t.tenant.name}`, `Date: ${rx.approvedAt?.slice(0, 10) ?? ''}`,
    `*** ${WATERMARK} ***`,
  ].filter((l) => l !== '').join('\n');
}

export function issuePrescription(t: Tx, rxId: string, channel: 'print' | 'healthmail', pharmacyId?: string): Prescription {
  const rx = t.get('prescriptions', rxId);
  if (rx.status !== 'approved') throw new TransitionError('Prescription must be clinically approved before issue/transmission');
  if (channel === 'healthmail') {
    t.require('rx.transmit', 'prescription');
    if (!isPrescriber(t.db, t.ctx)) throw new AccessDenied('Healthmail prescription transfer only by licensed prescriber signed in (AW-34-09)');
    if (rx.items.some((i) => CATALOGUE.find((c) => c.id === i.catalogueId)?.ost)) throw new ValidationError('OST prescriptions cannot be sent by electronic transfer');
    if (!pharmacyId) throw new ValidationError('Select pharmacy from Healthmail directory');
    const ph = t.db.directory[pharmacyId];
    if (!ph || ph.kind !== 'pharmacy' || !ph.healthmail) throw new ValidationError('Pharmacy has no (fictional) Healthmail address');
  } else t.requireAny(['rx.prepare', 'rx.approve'], 'prescription');
  const text = renderPrescription(t, rx);
  const doc = createDocument(t, { patientId: rx.patientId, kind: 'prescription', title: `${rx.scheme} prescription ${rx.id}`, body: text, linkedTo: { kind: 'prescription', id: rx.id } });
  let msgId: string | undefined;
  if (channel === 'healthmail') {
    msgId = enqueue(t, { partner: 'Healthmail', messageType: 'EPRESCRIPTION_TRANSFER', idempotencyKey: rx.idempotencyKey, payload: fictionalEnvelope('HEALTHMAIL_RX', 'FICTIONAL', `  <To>${xmlEscape(t.db.directory[pharmacyId!].healthmail!)}</To>\n  <Attachment>${xmlEscape(text)}</Attachment>`, rx.id), patientId: rx.patientId, relatedEntity: { kind: 'prescription', id: rx.id } }).id;
  }
  t.update('prescriptions', rxId, (r: Prescription) => { r.status = channel === 'healthmail' ? 'transmitted' : 'issued'; r.issuedAt = t.now; r.channel = channel; r.pharmacyId = pharmacyId; r.documentId = doc.id; r.events.push({ at: t.now, by: t.ctx.userId, kind: channel === 'healthmail' ? 'queued_healthmail' : 'printed', detail: msgId }); });
  // update medication list
  for (const it of rx.items) {
    const existing = t.list('medications', (m) => m.patientId === rx.patientId && m.catalogueId === it.catalogueId && m.status === 'current');
    if (!existing.length) t.insert('medications', { id: t.id('MED'), patientId: rx.patientId, catalogueId: it.catalogueId, name: it.name, dose: it.dose, route: it.route, frequency: it.frequency, quantity: it.quantity, startDate: t.now.slice(0, 10), status: 'current', origin: 'prescribed_here', prescriberId: rx.prescriberId, repeatSeriesId: rx.repeatSeriesId });
  }
  if (rx.repeatSeriesId) t.update('repeatSeries', rx.repeatSeriesId, (s: RepeatSeries) => { s.issuesCount += 1; });
  t.audit(channel === 'healthmail' ? 'transmit' : 'print', 'prescription', rxId, { patientId: rx.patientId, after: { channel, workstation: t.ctx.workstation ?? 'demo-workstation' } });
  return t.get('prescriptions', rxId);
}

export function markPrescriptionError(t: Tx, rxId: string, reason: string) {
  t.require('rx.prepare', 'prescription');
  if (!reason) throw new ValidationError('Reason required');
  const rx = t.update('prescriptions', rxId, (r: Prescription) => { r.status = 'entered_in_error'; r.errorReason = reason; r.events.push({ at: t.now, by: t.ctx.userId, kind: 'entered_in_error', detail: reason }); });
  t.audit('entered_in_error', 'prescription', rxId, { patientId: rx.patientId, reason });
}

/** Re-order from medication list without re-entering data. */
export function reorderFromMedication(t: Tx, medId: string, scheme: 'GMS' | 'private') {
  const m = t.get('medications', medId);
  if (!m.catalogueId) throw new ValidationError('External/handwritten medication has no catalogue link; prescribe new');
  return draftPrescription(t, { patientId: m.patientId, scheme, kind: 'acute', items: [{ catalogueId: m.catalogueId, dose: m.dose, route: m.route, frequency: m.frequency, durationDays: 28, quantity: m.quantity }] });
}

// ---------- Repeats (PMS-T04) ----------
export function createRepeatSeries(t: Tx, patientId: string, item: Omit<PrescriptionItem, 'warnings' | 'name' | 'strength' | 'form'>, scheme: 'GMS' | 'private', maxIssues: number, reviewDate: string): RepeatSeries {
  t.require('repeat.approve', 'repeat_series');
  const c = CATALOGUE.find((x) => x.id === item.catalogueId);
  if (!c) throw new ValidationError('Unknown item');
  if (maxIssues < 1) throw new ValidationError('Max issues must be ≥1');
  const id = t.id('RPS');
  const s = t.insert('repeatSeries', { id, patientId, item: { ...item, name: c.generic, strength: c.strength, form: c.form, warnings: [] }, scheme, maxIssues, issuesCount: 0, reviewDate, active: true });
  t.audit('create', 'repeat_series', id, { patientId });
  return s;
}

export function repeatFlags(t: Tx, s: RepeatSeries): string[] {
  const f: string[] = [];
  if (s.issuesCount >= s.maxIssues) f.push(`Maximum repeat issues reached (${s.issuesCount}/${s.maxIssues})`);
  if (s.reviewDate <= t.now.slice(0, 10)) f.push(`Medication review date reached (${s.reviewDate})`);
  if (!s.active) f.push('Series inactive');
  return f;
}

export function requestRepeat(t: Tx, seriesId: string, source: RepeatRequest['source']): RepeatRequest {
  t.require('repeat.request', 'repeat_request');
  const s = t.get('repeatSeries', seriesId);
  const id = t.id('RPR');
  const r = t.insert('repeatRequests', { id, patientId: s.patientId, seriesId, source, status: 'requested', requestedBy: t.ctx.userId, flags: repeatFlags(t, s) });
  t.insert('tasks', { id: t.id('TSK'), title: `Repeat request: ${s.item.name}`, patientId: s.patientId, link: { kind: 'repeat', id }, priority: r.flags.length ? 'high' : 'normal', ownerRole: 'gp', status: 'created', automated: true, history: [{ at: t.now, by: t.ctx.userId, status: 'created' }] });
  t.audit('create', 'repeat_request', id, { patientId: s.patientId, after: { flags: r.flags } });
  return r;
}

export function decideRepeat(t: Tx, requestId: string, approve: boolean, reason: string, opts: { newReviewDate?: string; extendIssues?: number } = {}): RepeatRequest {
  t.require('repeat.approve', 'repeat_request');
  if (!isPrescriber(t.db, t.ctx)) throw new AccessDenied('Only a prescriber can approve repeats');
  const r = t.get('repeatRequests', requestId);
  if (r.status !== 'requested' && r.status !== 'reviewed') throw new TransitionError('Already decided');
  const s = t.get('repeatSeries', r.seriesId);
  if (approve) {
    const flags = repeatFlags(t, s);
    if (flags.length && !(opts.newReviewDate || opts.extendIssues)) throw new ValidationError(`Review required before approval: ${flags.join('; ')}. Record review (new review date / extend issues).`);
    if (opts.newReviewDate || opts.extendIssues) t.update('repeatSeries', s.id, (x: RepeatSeries) => { if (opts.newReviewDate) x.reviewDate = opts.newReviewDate; if (opts.extendIssues) x.maxIssues += opts.extendIssues; });
  } else if (!reason) throw new ValidationError('Rejection reason required');
  t.update('repeatRequests', requestId, { status: approve ? 'approved' : 'rejected', reviewedBy: t.ctx.userId, decisionReason: reason });
  let rxId: string | undefined;
  if (approve) {
    const s2 = t.get('repeatSeries', s.id);
    const { name, strength, form, warnings, ...item } = s2.item;
    const rx = draftPrescription(t, { patientId: s.patientId, scheme: s.scheme, kind: 'repeat', items: [item], repeatSeriesId: s.id });
    const ov: Record<number, string> = {}; if (rx.items[0].warnings.length) ov[0] = `Reviewed at repeat approval: ${reason || 'approved'}`;
    approvePrescription(t, rx.id, ov);
    issuePrescription(t, rx.id, 'print');
    rxId = rx.id;
    t.update('repeatRequests', requestId, { status: 'issued', prescriptionId: rxId });
  }
  t.list('tasks', (k) => k.link?.kind === 'repeat' && k.link.id === requestId && k.status === 'created').forEach((k) => t.update('tasks', k.id, (x: any) => { x.status = 'resolved'; x.history.push({ at: t.now, by: t.ctx.userId, status: 'resolved' }); }));
  t.audit(approve ? 'approve' : 'reject', 'repeat_request', requestId, { patientId: r.patientId, reason });
  return t.get('repeatRequests', requestId);
}

// ---------- AI drafts (PMS-14, PMS-T22) ----------
export const AI_LABEL = 'AI-GENERATED SYNTHETIC DRAFT — template-based, no external AI service called — requires clinician review and sign-off';

export function generateAiDraft(t: Tx, patientId: string, kind: AiDraft['kind'], encounterId?: string): AiDraft {
  t.require('ai.draft', 'ai_draft');
  if (!t.tenant.config.aiDraftsEnabled) throw new ValidationError('AI drafting is disabled for this tenant (default). Enable in configuration for synthetic demo.');
  const p = t.get('patients', patientId);
  const problems = t.list('problems', (x) => x.patientId === patientId && x.status === 'active');
  const meds = t.list('medications', (m) => m.patientId === patientId && m.status === 'current');
  const text = kind === 'summary'
    ? `Summary (synthetic draft) for ${p.given} ${p.family}: active problems — ${problems.map((x) => x.code.display).join(', ') || 'none recorded'}; current medications — ${meds.map((m) => m.name).join(', ') || 'none'}. Verify against the record.`
    : kind === 'letter'
      ? `Dear colleague,\n[Synthetic draft] Re: ${p.given} ${p.family}, DOB ${p.dob}. Active problems: ${problems.map((x) => x.code.display).join(', ') || 'none recorded'}. [Clinician to complete reason for referral.]`
      : `History: [clinician to complete]\nExamination: [clinician to complete]\nAssessment: [clinician to complete]\nPlan: [clinician to complete]\n(Context: ${problems.length} active problems, ${meds.length} current medications.)`;
  const id = t.id('AI');
  const d = t.insert('aiDrafts', { id, patientId, encounterId, kind, text, sources: [...problems.map((x) => x.id), ...meds.map((m) => m.id)], status: 'draft', label: AI_LABEL });
  t.audit('ai_draft', 'ai_draft', id, { patientId, reason: 'local template; no external call' });
  return d;
}

/** Insert an (edited) AI draft into the encounter's draft note. Never signs or sends. */
export function acceptAiDraftIntoNote(t: Tx, draftId: string, editedText: string) {
  t.require('note.write', 'ai_draft');
  const d = t.get('aiDrafts', draftId);
  if (!d.encounterId) throw new ValidationError('Draft not linked to an encounter');
  const n = saveNote(t, d.encounterId, { freeText: `[${AI_LABEL}]\n${editedText}` });
  t.update('notes', n.id, { aiDraftId: d.id });
  t.update('aiDrafts', draftId, { status: 'accepted_into_note', text: editedText });
  t.audit('ai_draft_accepted', 'ai_draft', draftId, { patientId: d.patientId });
}
