/*
 * Chronic disease, population health, recalls, care plans, immunisation, maternity, screening.
 * PMS-06/07/08; RFC DC.1.6, DC.1.8.1–2, DC.1.8.7, DC.2.2, DC.2.5–2.6, §2.1, §2.5, §2.6, §2.12–2.13.
 * Statutory clinical/financial rules are versioned configuration marked "pending official specification".
 */
import type { CarePlan, Immunisation, Observation, ProgrammeEnrolment, ProgrammeReview, Recall, VaccineBatch } from '../types';
import { addDays, ageOn, type Tx } from '../platform';
import { TransitionError, ValidationError } from '../policy';
import { PROGRAMME_DEFINITIONS, CDM_CONDITION_LABEL } from '../../data/programmes';
import { enqueue, fictionalEnvelope, registerOutcomeHandler, xmlEscape } from './integration';
import { createDocument, createTask } from './documents';

const CDM = () => PROGRAMME_DEFINITIONS.find((p) => p.programme === 'CDM')!;
function addMonths(dateIso: string, m: number) { const d = new Date(dateIso); d.setUTCMonth(d.getUTCMonth() + m); return d.toISOString(); }

// ---------- Registers & protocol groups (AW-16-02…05) ----------
export function cdmRegister(t: Tx) {
  t.requireAny(['programme.review', 'report.view'], 'programme');
  const def = CDM();
  const out: { patientId: string; conditions: string[]; enrolment?: ProgrammeEnrolment }[] = [];
  const byPatient: Record<string, string[]> = {};
  t.list('problems', (p) => p.status === 'active' && def.conditions.includes(p.code.code) && p.code.system === 'ICPC-2').forEach((p) => { (byPatient[p.patientId] ??= []).includes(p.code.code) || byPatient[p.patientId].push(p.code.code); });
  for (const [pid, conds] of Object.entries(byPatient)) {
    const pt = t.db.patients[pid];
    if (!pt || pt.status !== 'active' || pt.tenantId !== t.ctx.tenantId) continue;
    out.push({ patientId: pid, conditions: conds, enrolment: t.list('enrolments', (e) => e.patientId === pid && e.programme === 'CDM')[0] });
  }
  return out;
}

export function enrol(t: Tx, patientId: string, programme: 'CDM', conditions: string[]): ProgrammeEnrolment {
  t.require('programme.review', 'enrolment');
  const p = t.get('patients', patientId);
  const existing = t.list('enrolments', (e) => e.patientId === patientId && e.programme === programme && e.status === 'enrolled');
  if (existing.length) throw new ValidationError('Already enrolled');
  // Programme enrolment is separate from diagnosis; eligibility via PCRS registration check (mock)
  const gms = p.identifiers.find((i) => i.type === 'GMS' || i.type === 'GPVC');
  const reg = !gms ? 'not_registered' : t.db.meta.offline ? 'unavailable' : 'registered';
  const id = t.id('ENR');
  const e = t.insert('enrolments', { id, patientId, programme, definitionVersion: CDM().id, conditions, status: reg === 'registered' ? 'enrolled' : 'eligible', pcrsRegistrationChecked: { at: t.now, status: reg }, nextReviewDue: t.now.slice(0, 10) });
  t.audit('enrol', 'enrolment', id, { patientId, after: { conditions, pcrs: reg } });
  return e;
}

export function setEnrolmentStatus(t: Tx, enrolmentId: string, status: 'excluded' | 'withdrawn' | 'declined' | 'enrolled', reason: string) {
  t.require('programme.review', 'enrolment');
  if (status !== 'enrolled' && !reason) throw new ValidationError('Reason required');
  const e = t.update('enrolments', enrolmentId, { status, exclusionReason: reason });
  t.audit('status', 'enrolment', enrolmentId, { patientId: e.patientId, after: status, reason });
}

/** Calculator stubs: shows inputs that would auto-populate; NO score is produced (licensing/validation pending). */
export function calculatorInputs(t: Tx, patientId: string, calc: 'QRISK' | 'CHA2DS2-VASc') {
  const p = t.get('patients', patientId);
  const age = ageOn(p.dob, new Date(t.now));
  const latest = (c: Observation['code']) => t.list('observations', (o) => o.patientId === patientId && o.code === c && !o.enteredInError).sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
  const probs = t.list('problems', (x) => x.patientId === patientId && x.status === 'active').map((x) => x.code.code);
  const inputs: Record<string, string> = { age: String(age?.years ?? 'unknown'), sex: p.gender };
  if (calc === 'QRISK') Object.assign(inputs, { systolicBP: String(latest('BP_SYS')?.value ?? 'missing'), bmi: String(latest('BMI')?.value ?? 'missing'), smoking: p.smoking?.status ?? 'missing', diabetes: probs.includes('T90') ? 'yes' : 'no' });
  else Object.assign(inputs, { heartFailure: probs.includes('K77') ? 'yes' : 'no', strokeHistory: probs.includes('K90') ? 'yes' : 'no', diabetes: probs.includes('T90') ? 'yes' : 'no', vascular: probs.includes('K74') ? 'yes' : 'no' });
  return { calculator: calc, inputs, score: null, note: 'Licensed, validated calculator required. Prototype shows auto-populated inputs only and does not compute a risk score.' };
}

export function auditCoverage(t: Tx) {
  const reg = cdmRegister(t);
  const enrolled = reg.filter((r) => r.enrolment?.status === 'enrolled');
  const reviewedRecently = enrolled.filter((r) => r.enrolment?.lastReviewAt && r.enrolment.lastReviewAt > addMonths(t.now, -CDM().reviewIntervalMonths));
  return { denominator: reg.length, enrolled: enrolled.length, reviewedInInterval: reviewedRecently.length, definition: `Denominator: active patients with active ICPC-2 CDM condition codes (${CDM().conditions.join(', ')}). Reviewed = review completed within ${CDM().reviewIntervalMonths} months (demo definition).` };
}

export function patientsOnDrug(t: Tx, catalogueId: string) {
  t.requireAny(['report.view', 'clinical.read'], 'medication');
  return t.list('medications', (m) => m.catalogueId === catalogueId && m.status === 'current').map((m) => m.patientId);
}

// ---------- CDM review with prefill ----------
const FIELD_OBS: Record<string, Observation['code']> = { bp_sys: 'BP_SYS', bp_dia: 'BP_DIA', weight: 'WEIGHT', height: 'HEIGHT', bmi: 'BMI', chol: 'CHOL', egfr: 'EGFR', hba1c_if_diabetes: 'HBA1C' };

export function startReview(t: Tx, enrolmentId: string, period: string): ProgrammeReview {
  t.require('programme.review', 'review');
  const e = t.get('enrolments', enrolmentId);
  if (e.status !== 'enrolled') throw new ValidationError('Patient must be enrolled (PCRS registration confirmed) before review');
  const def = CDM();
  const windowStart = addMonths(t.now, -def.labWindowMonths);
  const fields: ProgrammeReview['fields'] = {};
  const p = t.get('patients', e.patientId);
  for (const f of def.requiredFields) {
    const code = FIELD_OBS[f];
    if (code) {
      if (f === 'hba1c_if_diabetes' && !e.conditions.includes('T90')) { fields[f] = { value: 'N/A (no diabetes)', source: 'rule', confirmed: true }; continue; }
      const o = t.list('observations', (x) => x.patientId === e.patientId && x.code === code && !x.enteredInError && x.takenAt >= windowStart).sort((a, b) => b.takenAt.localeCompare(a.takenAt))[0];
      fields[f] = o ? { value: String(o.value), source: o.source, at: o.takenAt, confirmed: false } : { value: '', source: '', confirmed: false };
    } else if (f === 'smoking') fields[f] = p.smoking ? { value: p.smoking.status, source: 'patient record', at: p.smoking.recordedAt, confirmed: false } : { value: '', source: '', confirmed: false };
    else if (f === 'diagnosis_confirmed') fields[f] = { value: e.conditions.map((c) => CDM_CONDITION_LABEL[c]).join(', '), source: 'problem list', confirmed: false };
    else fields[f] = { value: '', source: '', confirmed: false };
  }
  const id = t.id('REV');
  const r = t.insert('reviews', { id, patientId: e.patientId, enrolmentId, definitionVersion: def.id, period, fields, status: 'draft', clinicianId: t.ctx.userId, returnMessageIds: [], idempotencyKey: `CDM-${e.patientId}-${period}` });
  t.audit('create', 'review', id, { patientId: e.patientId, after: { prefilled: Object.values(fields).filter((f) => f.value).length } });
  return r;
}

export function updateReviewField(t: Tx, reviewId: string, field: string, value: string, confirmed = true) {
  t.require('programme.review', 'review');
  const r = t.get('reviews', reviewId);
  if (r.status !== 'draft') throw new TransitionError('Review no longer editable');
  if (!(field in r.fields)) throw new ValidationError(`Unknown field ${field}`);
  if (['height', 'weight'].includes(field) && value) {
    const n = Number(value);
    if (!Number.isFinite(n) || (field === 'height' && (n < 30 || n > 250)) || (field === 'weight' && (n < 0.5 || n > 350))) throw new ValidationError(`${field} value ${value} fails data-entry validation`);
  }
  t.update('reviews', reviewId, (x: ProgrammeReview) => { const prev = x.fields[field]; x.fields[field] = { value, source: prev.value === value && prev.source ? prev.source : 'clinician entry', at: prev.value === value ? prev.at : t.now, confirmed }; });
}

export function reviewMissing(r: ProgrammeReview) { return Object.entries(r.fields).filter(([, f]) => !f.value?.trim() || !f.confirmed).map(([k]) => k); }

export function completeReview(t: Tx, reviewId: string): ProgrammeReview {
  t.require('programme.review', 'review');
  const r = t.get('reviews', reviewId);
  const missing = reviewMissing(r);
  if (missing.length) throw new ValidationError(`Incomplete dataset — return blocked (no partial returns): ${missing.join(', ')}`, missing);
  t.update('reviews', reviewId, { status: 'complete' });
  const def = CDM();
  t.update('enrolments', r.enrolmentId, { lastReviewAt: t.now, nextReviewDue: addMonths(t.now, def.reviewIntervalMonths).slice(0, 10) });
  t.list('recalls', (x) => x.patientId === r.patientId && x.programme === 'CDM' && ['due', 'invited', 'booked'].includes(x.status)).forEach((x) => t.update('recalls', x.id, { status: 'completed' }));
  t.audit('complete', 'review', reviewId, { patientId: r.patientId });
  return t.get('reviews', reviewId);
}

/** Two parallel returns: PCRS demographic/payment and HSE anonymised clinical (RFC §2.12 narrative; formats FICTIONAL). */
export function submitReturns(t: Tx, reviewId: string) {
  t.require('programme.return', 'review');
  const r = t.get('reviews', reviewId);
  if (r.status === 'returned' || r.status === 'acked') throw new ValidationError('Return already submitted for this period (duplicate prevented)');
  if (r.status !== 'complete' && r.status !== 'return_rejected') throw new ValidationError('Review must be complete before return');
  const prior = t.list('reviews', (x) => x.id !== r.id && x.enrolmentId === r.enrolmentId && (x.status === 'returned' || x.status === 'acked') && x.period === r.period);
  if (prior.length) throw new ValidationError(`A return for period ${r.period} already exists (${prior[0].id}) — schedule/duplicate rule`);
  const p = t.get('patients', r.patientId);
  const e = t.get('enrolments', r.enrolmentId);
  if (e.pcrsRegistrationChecked?.status !== 'registered') throw new ValidationError('PCRS registration not confirmed — check registration before return');
  const gms = p.identifiers.find((i) => i.type === 'GMS' || i.type === 'GPVC')?.value ?? '';
  const attempt = r.returnMessageIds.length / 2 + 1;
  const pay = enqueue(t, { partner: 'PCRS', messageType: 'CDM_PAYMENT', idempotencyKey: `${r.idempotencyKey}-PCRS-${attempt}`, patientId: p.id, relatedEntity: { kind: 'cdm_return', id: r.id },
    payload: fictionalEnvelope('CDM_PAYMENT', '2.4-FICTIONAL', `  <Patient card="${gms}" dob="${p.dob}">${xmlEscape(p.family)}</Patient><Period>${r.period}</Period><Programme version="${r.definitionVersion}"/>`, `${r.id}-P${attempt}`) });
  const clinBody = Object.entries(r.fields).map(([k, f]) => `  <Field name="${k}">${xmlEscape(f.value)}</Field>`).join('\n');
  const clin = enqueue(t, { partner: 'HSE-CDM', messageType: 'CDM_CLINICAL_ANON', idempotencyKey: `${r.idempotencyKey}-HSE-${attempt}`, relatedEntity: { kind: 'cdm_return', id: r.id },
    payload: fictionalEnvelope('CDM_CLINICAL_ANON', '2.4-FICTIONAL', `  <!-- anonymised: no name, address, PPSN or card number -->\n  <Subject ageBand="${Math.floor((ageOn(p.dob, new Date(t.now))?.years ?? 0) / 10) * 10}s" sex="${p.gender}"/>\n${clinBody}`, `${r.id}-C${attempt}`) });
  t.update('reviews', reviewId, (x: ProgrammeReview) => { x.status = 'returned'; x.returnMessageIds.push(pay.id, clin.id); });
  const claimKey = `CLAIM-CDM-${p.id}-${r.period}`;
  if (!t.list('claims', (c) => c.idempotencyKey === claimKey).length) {
    t.insert('claims', { id: t.id('CLM'), patientId: p.id, scheme: 'CDM', itemCode: 'CDM-REVIEW-DEMO', serviceDate: t.now.slice(0, 10), amount: 0, status: 'submitted', idempotencyKey: claimKey, errors: [], messageIds: [pay.id], history: [{ at: t.now, by: t.ctx.userId, status: 'submitted', note: 'via CDM PCRS return (fee pending official schedule)' }] });
  }
  t.audit('submit_return', 'review', reviewId, { patientId: p.id });
  return { paymentMessage: pay, clinicalMessage: clin };
}

registerOutcomeHandler('cdm_return', (t, msg, outcome) => {
  const r = msg.relatedEntity && t.db.reviews[msg.relatedEntity.id];
  if (!r) return;
  const msgs = r.returnMessageIds.slice(-2).map((id) => t.db.messages[id]);
  if (outcome === 'rejected' || outcome === 'failed') r.status = 'return_rejected';
  else if (msgs.every((m) => m?.status === 'acked')) r.status = 'acked';
});

// ---------- Recalls ----------
export function generateRecalls(t: Tx): Recall[] {
  t.requireAny(['programme.review', 'report.view'], 'recall');
  const out: Recall[] = [];
  t.list('enrolments', (e) => e.status === 'enrolled' && !!e.nextReviewDue && e.nextReviewDue <= addDays(t.now, 30).slice(0, 10)).forEach((e) => {
    if (t.list('recalls', (r) => r.patientId === e.patientId && r.programme === e.programme && ['due', 'invited', 'booked'].includes(r.status)).length) return;
    out.push(t.insert('recalls', { id: t.id('RCL'), patientId: e.patientId, programme: e.programme, reason: `${e.programme} periodic review`, dueDate: e.nextReviewDue, status: 'due', attempts: [] }));
  });
  t.audit('generate', 'recall', undefined, { reason: `${out.length} recalls` });
  return out;
}

export function recallInvite(t: Tx, recallId: string, method: 'sms' | 'letter' | 'phone') {
  t.requireAny(['programme.review', 'diary.book'], 'recall');
  const r = t.get('recalls', recallId);
  if (method === 'sms') enqueue(t, { partner: 'SMS', messageType: 'RECALL', idempotencyKey: `RECALL-${r.id}-${r.attempts.length}`, patientId: r.patientId, payload: fictionalEnvelope('SMS', 'FICTIONAL', `  <Text>Please contact the practice to book your review. Synthetic demo.</Text>`, r.id) });
  if (method === 'letter') createDocument(t, { patientId: r.patientId, kind: 'letter', title: 'Recall letter', body: `You are due a ${r.reason}. Please contact the practice.` });
  t.update('recalls', recallId, (x: Recall) => { x.status = 'invited'; x.attempts.push({ at: t.now, method, by: t.ctx.userId }); });
  t.audit('invite', 'recall', recallId, { patientId: r.patientId });
}

export function recallList(t: Tx) {
  t.requireAny(['programme.review', 'report.view', 'diary.book'], 'recall');
  const today = t.now.slice(0, 10);
  return t.list('recalls', (r) => ['due', 'invited', 'booked'].includes(r.status)).map((r) => ({ ...r, overdue: r.dueDate < today }));
}

// ---------- Care plans (AW-08-01…04) ----------
export const CARE_PLAN_TEMPLATES: Record<string, { goals: string[]; selfManagement: string; followUp: string }> = {
  'Diabetes (template demo-1)': { goals: ['Agree personal targets with clinician', 'Attend scheduled reviews'], selfManagement: 'Self-management education per practice protocol (placeholder).', followUp: 'Review per programme schedule.' },
  'Asthma (template demo-1)': { goals: ['Written action plan agreed'], selfManagement: 'Inhaler technique reviewed (placeholder).', followUp: 'Review per programme schedule.' },
};

export function createCarePlan(t: Tx, patientId: string, title: string, fromTemplate?: string, custom?: { goals: string[]; selfManagement: string; followUp: string }): CarePlan {
  t.require('programme.review', 'care_plan');
  const base = fromTemplate ? CARE_PLAN_TEMPLATES[fromTemplate] : custom;
  if (!base) throw new ValidationError('Template or content required');
  const id = t.id('CPL');
  const cp = t.insert('carePlans', { id, patientId, title, versions: [{ seq: 1, at: t.now, by: t.ctx.userId, ...base, fromTemplate }] });
  t.audit('create', 'care_plan', id, { patientId });
  return cp;
}

export function updateCarePlan(t: Tx, planId: string, change: { goals: string[]; selfManagement: string; followUp: string }) {
  t.require('programme.review', 'care_plan');
  const cp = t.update('carePlans', planId, (x: CarePlan) => { x.versions.push({ seq: x.versions.length + 1, at: t.now, by: t.ctx.userId, ...change }); });
  t.audit('update', 'care_plan', planId, { patientId: cp.patientId, after: { version: cp.versions.length } });
}

export function printCarePlan(t: Tx, planId: string) {
  const cp = t.get('carePlans', planId);
  const v = cp.versions[cp.versions.length - 1];
  const p = t.get('patients', cp.patientId);
  return createDocument(t, { patientId: p.id, kind: 'care_plan', title: `Care plan v${v.seq}: ${cp.title}`, body: `CARE PLAN for ${p.given} ${p.family}\nVersion ${v.seq} (${v.at.slice(0, 10)})\nGoals:\n- ${v.goals.join('\n- ')}\nSelf-management: ${v.selfManagement}\nFollow-up: ${v.followUp}`, linkedTo: { kind: 'care_plan', id: cp.id } });
}

// ---------- Immunisation stock & administration (PMS-T14) ----------
export function addBatch(t: Tx, b: Omit<VaccineBatch, keyof import('../types').Base | 'active'>): VaccineBatch {
  t.require('vaccine.stock', 'vaccine_batch');
  if (!b.batch || !b.expiry || !b.manufacturer || b.quantity < 0) throw new ValidationError('Product, manufacturer, batch, expiry and quantity required');
  const id = t.id('VB');
  const rec = t.insert('vaccineBatches', { id, ...b, active: b.expiry >= t.now.slice(0, 10) });
  t.audit('create', 'vaccine_batch', id, { after: b });
  return rec;
}

export function inactivateExpiredBatches(t: Tx): number {
  let n = 0;
  t.list('vaccineBatches', (b) => b.active && b.expiry < t.now.slice(0, 10)).forEach((b) => { t.update('vaccineBatches', b.id, { active: false, inactiveReason: 'expired' }); n++; });
  if (n) t.audit('inactivate_expired', 'vaccine_batch', undefined, { reason: `${n} batches` });
  return n;
}

export interface AdministerInput {
  patientId: string; batchId: string; site: string; route: string; dose: string; doseSequence: number; primaryOrBooster: 'primary' | 'booster';
  consent: 'given' | 'objected'; noPpsConfirmed?: boolean; acknowledgeExpired?: string; notGivenReason?: string; observations?: string;
}

export function administerVaccine(t: Tx, i: AdministerInput): Immunisation {
  t.require('vaccine.administer', 'immunisation');
  const p = t.get('patients', i.patientId);
  const b = t.get('vaccineBatches', i.batchId);
  if (i.consent === 'objected') {
    const id = t.id('IMM');
    const rec = t.insert('immunisations', { id, patientId: p.id, batchId: b.id, product: b.product, manufacturer: b.manufacturer, batch: b.batch, expiry: b.expiry, site: '', route: '', dose: '', doseSequence: i.doseSequence, primaryOrBooster: i.primaryOrBooster, givenAt: t.now, administeredBy: t.ctx.userId, status: 'not_given', notGivenReason: i.notGivenReason ?? 'Consent objected', consent: 'objected' });
    t.audit('not_given', 'immunisation', id, { patientId: p.id, reason: 'objection' });
    return rec;
  }
  const missing = (['site', 'route', 'dose'] as const).filter((k) => !i[k]);
  if (missing.length) throw new ValidationError(`Missing ${missing.join(', ')}`);
  const ppsn = p.identifiers.find((x) => x.type === 'PPSN');
  if (!ppsn && !i.noPpsConfirmed) throw new ValidationError('PPSN required, or explicitly confirm patient has no PPS number');
  const expired = b.expiry < t.now.slice(0, 10);
  if (expired && !i.acknowledgeExpired) throw new ValidationError(`EXPIRED BATCH ${b.batch} (expiry ${b.expiry}) — administration blocked. If an expired dose was ACTUALLY given, record it with acknowledgement so an incident review is raised.`);
  if (!expired && !b.active) throw new ValidationError('Batch inactive');
  if (b.quantity <= 0) throw new ValidationError('No stock remaining for batch');
  const allergyWarn = t.list('allergies', (a) => a.patientId === p.id && a.active && a.category === 'non_drug' && /vaccin|egg|latex/i.test(a.substance));
  const id = t.id('IMM');
  let incidentTaskId: string | undefined;
  if (expired) {
    incidentTaskId = createTask(t, { title: `INCIDENT: expired vaccine administered (${b.batch})`, detail: i.acknowledgeExpired, patientId: p.id, link: { kind: 'vaccine', id }, ownerRole: 'clinical_lead', priority: 'urgent' }, true).id;
    t.insert('alerts', { id: t.id('ALT'), kind: 'expired_vaccine', targetStaffIds: [], targetRole: 'clinical_lead', patientId: p.id, message: `Expired vaccine batch ${b.batch} administered — incident review required`, resolved: false });
  }
  const rec = t.insert('immunisations', { id, patientId: p.id, batchId: b.id, product: b.product, manufacturer: b.manufacturer, batch: b.batch, expiry: b.expiry, site: i.site, route: i.route, dose: i.dose, doseSequence: i.doseSequence, primaryOrBooster: i.primaryOrBooster, givenAt: t.now, administeredBy: t.ctx.userId, status: 'given', consent: 'given', expiredAtAdministration: expired, incidentTaskId, adverseReaction: allergyWarn.length ? `Pre-administration check: recorded ${allergyWarn.map((a) => a.substance).join(', ')} (FICTIONAL demo check)` : undefined });
  t.update('vaccineBatches', b.id, { quantity: b.quantity - 1 });
  t.update('patients', p.id, (x: any) => { if (!x.consents.some((c: any) => c.kind === `vaccination:${b.vaccineType}` && c.status === 'given')) x.consents.push({ id: t.id('CON'), kind: `vaccination:${b.vaccineType}`, status: 'given', recordedAt: t.now, recordedBy: t.ctx.userId }); });
  const msg = enqueue(t, { partner: 'PCRS', messageType: 'VACCINATION_RETURN', idempotencyKey: `VACC-${id}`, patientId: p.id, relatedEntity: { kind: 'vaccine_return', id },
    payload: fictionalEnvelope('VACCINATION_RETURN', 'FICTIONAL', `  <Patient ppsn="${ppsn?.value ?? 'NO-PPS'}" dob="${p.dob}" mobile="${p.phones.mobile ?? ''}"/>\n  <Vaccine product="${xmlEscape(b.product)}" batch="${b.batch}" dose="${i.doseSequence}" site="${i.site}"/>`, id) });
  t.update('immunisations', id, { claimMessageId: msg.id });
  t.audit(expired ? 'administer_expired' : 'administer', 'immunisation', id, { patientId: p.id, reason: i.acknowledgeExpired });
  return t.get('immunisations', id);
}

export function immunisationReport(t: Tx, from: string, to: string) {
  t.requireAny(['report.view', 'vaccine.administer'], 'immunisation');
  return t.list('immunisations', (i) => i.givenAt >= from && i.givenAt <= to);
}

// ---------- Maternity (PMS-T15) ----------
export function startPregnancy(t: Tx, patientId: string, edd: string, gravida: number, parity: number, obstetricHistory: string) {
  t.require('maternity.manage', 'pregnancy');
  const p = t.get('patients', patientId);
  if (p.gender !== 'female') throw new ValidationError('Maternity episode requires a female patient record (verify demographics)');
  if (!edd) throw new ValidationError('Estimated delivery date required');
  const id = t.id('PRG');
  const rec = t.insert('pregnancies', { id, patientId, edd, gravida, parity, obstetricHistory, status: 'antenatal', visits: [] });
  t.audit('create', 'pregnancy', id, { patientId });
  return rec;
}

export function addAntenatalVisit(t: Tx, pregnancyId: string, v: { gestationWeeks: number; bp?: string; urine?: string; fundalHeight?: string; notes?: string }) {
  t.require('maternity.manage', 'pregnancy');
  if (!(v.gestationWeeks > 0 && v.gestationWeeks < 45)) throw new ValidationError('Gestation weeks 1–44');
  const pr = t.update('pregnancies', pregnancyId, (x: any) => { x.visits.push({ ...v, at: t.now, by: t.ctx.userId }); });
  t.audit('visit', 'pregnancy', pregnancyId, { patientId: pr.patientId });
}

export function maternityClaim(t: Tx, pregnancyId: string) {
  t.require('maternity.manage', 'pregnancy');
  const pr = t.get('pregnancies', pregnancyId);
  if (!pr.visits.length) throw new ValidationError('No visits recorded for claim');
  const p = t.get('patients', pr.patientId);
  const meds = t.list('medications', (m) => m.patientId === p.id && m.startDate >= addDays(t.now, -365).slice(0, 10)).map((m) => m.name);
  const vacc = t.list('immunisations', (i) => i.patientId === p.id && i.givenAt >= addDays(t.now, -365)).map((i) => i.product);
  const doc = createDocument(t, { patientId: p.id, kind: 'maternity_claim', title: 'Maternity & infant care claim (sample — RFC Table 9 reference; verify current form)', body: `Patient ${p.given} ${p.family} DOB ${p.dob}\nEDD ${pr.edd} G${pr.gravida}P${pr.parity}\nVisits: ${pr.visits.map((v) => `${v.at.slice(0, 10)} (${v.gestationWeeks}w)`).join(', ')}\nMedication past year: ${meds.join(', ') || 'none'}\nVaccinations past year: ${vacc.join(', ') || 'none'}` });
  const key = `CLAIM-MAT-${pr.id}`;
  const existing = t.list('claims', (c) => c.idempotencyKey === key)[0];
  if (!existing) t.insert('claims', { id: t.id('CLM'), patientId: p.id, scheme: 'MATERNITY', itemCode: 'MAT-DEMO', serviceDate: t.now.slice(0, 10), amount: 0, status: 'draft', idempotencyKey: key, errors: [], messageIds: [], history: [{ at: t.now, by: t.ctx.userId, status: 'draft' }] });
  t.update('pregnancies', pregnancyId, { claimDocumentId: doc.id });
  return doc;
}

// ---------- Cervical screening (PMS-T16) ----------
export function screeningAction(t: Tx, input: { patientId: string; episodeId?: string; action: 'invite' | 'consent' | 'decline' | 'sample' | 'result' | 'colposcopy' | 'complete'; result?: string; note?: string }) {
  t.require('screening.manage', 'screening');
  const p = t.get('patients', input.patientId);
  let ep = input.episodeId ? t.get('screenings', input.episodeId) : t.list('screenings', (s) => s.patientId === p.id && !['completed', 'declined'].includes(s.status))[0];
  if (!ep) ep = t.insert('screenings', { id: t.id('SCR'), patientId: p.id, programme: 'cervical', status: 'due', history: [{ at: t.now, by: t.ctx.userId, status: 'due' }] });
  const flow: Record<string, string[]> = { due: ['invite', 'consent', 'decline'], invited: ['consent', 'decline'], consented: ['sample'], sample_taken: ['result'], result_received: ['colposcopy', 'complete'], colposcopy_referred: ['complete'] };
  if (!flow[ep.status]?.includes(input.action)) throw new TransitionError(`Screening ${ep.status}: action ${input.action} not allowed`);
  const map: Record<string, any> = { invite: 'invited', consent: 'consented', decline: 'declined', sample: 'sample_taken', result: 'result_received', colposcopy: 'colposcopy_referred', complete: 'completed' };
  const patch: any = { status: map[input.action] };
  if (input.action === 'consent') patch.consent = 'given';
  if (input.action === 'decline') patch.consent = 'declined';
  if (input.action === 'sample') { patch.sampleTakenAt = t.now; createDocument(t, { patientId: p.id, kind: 'letter', title: 'Screening request form (sample — verify current CervicalCheck form)', body: `Cervical screening request for ${p.given} ${p.family} DOB ${p.dob}. Sample taken ${t.now.slice(0, 10)}.` }); }
  if (input.action === 'result') { if (!input.result) throw new ValidationError('Result text required'); patch.result = input.result; }
  if (input.action === 'colposcopy') patch.followUp = 'Colposcopy referral (tracked)';
  if (input.action === 'complete') {
    const def = PROGRAMME_DEFINITIONS.find((d) => d.programme === 'CERVICAL')!;
    t.insert('recalls', { id: t.id('RCL'), patientId: p.id, programme: 'CERVICAL', reason: 'Cervical screening recall (interval pending CervicalCheck spec)', dueDate: addMonths(t.now, def.reviewIntervalMonths).slice(0, 10), status: 'due', attempts: [] });
  }
  t.update('screenings', ep.id, (x: any) => { Object.assign(x, patch); x.history.push({ at: t.now, by: t.ctx.userId, status: patch.status, note: input.note }); });
  t.audit(`screening_${input.action}`, 'screening', ep.id, { patientId: p.id });
  return t.get('screenings', ep.id);
}

/** Preventive prompts (AW-18-04…06) — placeholder rules, clinician-confirmed. */
export function preventivePrompts(t: Tx, patientId: string): string[] {
  const p = t.get('patients', patientId);
  const out: string[] = [];
  const yearAgo = addDays(t.now, -365);
  if (!p.smoking || p.smoking.recordedAt < yearAgo) out.push('Smoking status not recorded in the last 12 months');
  const due = t.list('recalls', (r) => r.patientId === patientId && ['due', 'invited'].includes(r.status));
  due.forEach((r) => out.push(`Recall due: ${r.reason} (${r.dueDate})`));
  const scr = t.list('screenings', (s) => s.patientId === patientId && ['due', 'invited'].includes(s.status));
  if (scr.length) out.push('Cervical screening due (eligibility per configured placeholder rules — verify)');
  return out;
}
