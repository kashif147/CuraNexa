/*
 * Documents, scanning, templates, tasks, sick certificates. PMS-09 (RFC DC.1.1.3, DC.1.8.5, DC.3.1–3.2, S.1.10; AW-18-08…AW-19-09, AW-22-10…AW-23-04, AW-35-06…09).
 * Originals are immutable (hash recorded); correction = entered-in-error status, never deletion. Every rendered document is watermarked.
 */
import type { ClinicalTask, CodedConcept, Document, SickCert, TaskStatus } from '../types';
import { addDays, demoHash, WATERMARK, type Tx } from '../platform';
import { TransitionError, ValidationError } from '../policy';
import { enqueue, fictionalEnvelope, xmlEscape } from './integration';

export interface DocInput { patientId?: string; kind: Document['kind']; title: string; body: string; linkedTo?: { kind: string; id: string }; mimeType?: string; scanned?: Document['scanned'] }

export function createDocument(t: Tx, d: DocInput): Document {
  const content = `[${WATERMARK}]\n${d.body}\n[${WATERMARK}]`;
  const id = t.id('DOC');
  const rec = t.insert('documents', { id, patientId: d.patientId, kind: d.kind, title: d.title, content, contentHash: demoHash(content), mimeType: d.mimeType ?? 'text/plain', scanned: d.scanned, linkedTo: d.linkedTo, status: 'current', watermark: WATERMARK });
  t.audit('create', 'document', id, { patientId: d.patientId, after: { kind: d.kind, title: d.title } });
  return rec;
}

export function scanDocument(t: Tx, patientId: string, s: { fileName: string; format: 'TIFF' | 'JPEG' | 'PDF'; letterType: string; consultant?: string; institution?: string; description: string }) {
  t.require('document.upload', 'document');
  if (!/\.(tiff?|jpe?g|pdf)$/i.test(s.fileName)) throw new ValidationError('Only TIFF, JPEG or PDF scans accepted');
  t.get('patients', patientId);
  return createDocument(t, { patientId, kind: 'scanned', title: `${s.letterType}: ${s.fileName}`, body: `Scanned image placeholder (synthetic). ${s.description}`, mimeType: s.format === 'PDF' ? 'application/pdf' : `image/${s.format.toLowerCase()}`, scanned: { fileName: s.fileName, format: s.format, consultant: s.consultant, institution: s.institution, scannedBy: t.ctx.userId, letterType: s.letterType } });
}

export function readDocument(t: Tx, docId: string): Document {
  t.require('document.read', 'document');
  const d = t.get('documents', docId);
  t.audit('read', 'document', docId, { patientId: d.patientId });
  return d;
}

export function printDocument(t: Tx, docId: string): string {
  t.requireAny(['document.read', 'finance.payment'], 'document');
  const d = t.get('documents', docId);
  t.audit('print', 'document', docId, { patientId: d.patientId });
  return d.content;
}

export function markDocumentError(t: Tx, docId: string, reason: string) {
  t.require('clinical.write', 'document');
  if (!reason) throw new ValidationError('Reason required');
  const d = t.update('documents', docId, { status: 'entered_in_error' });
  t.audit('entered_in_error', 'document', docId, { patientId: d.patientId, reason });
}

export function verifyDocument(d: Document) { return demoHash(d.content) === d.contentHash; }

// ---------- Templates (merge fields) ----------
export const TEMPLATES: Record<string, { title: string; kind: Document['kind']; body: string; version: string }> = {
  referral_letter: { title: 'Referral letter (HIQA/ICGP-style headings — verify current template)', kind: 'letter', version: 'demo-1', body: 'Dear {{recipient}},\nRe: {{patient.name}}, DOB {{patient.dob}}, {{patient.address}}\nReason: {{reason}}\nRelevant history: {{history}}\nCurrent medication: {{medications}}\nAllergies: {{allergies}}\nYours sincerely,\n{{clinician}}' },
  summary: { title: 'Patient summary', kind: 'summary', version: 'demo-1', body: 'Patient summary for {{patient.name}} (DOB {{patient.dob}})\nProblems: {{problems}}\nMedications: {{medications}}\nAllergies: {{allergies}}\nImmunisations: {{immunisations}}' },
  a_and_e_letter: { title: 'A&E letter', kind: 'a_and_e_letter', version: 'demo-1', body: 'To: Emergency Department\nPatient: {{patient.name}} DOB {{patient.dob}}\nTriage: {{triage}}\nConsultation: {{consultation}}\nFrom: {{clinician}}' },
  medical_cert: { title: 'Medical certificate', kind: 'medical_cert', version: 'demo-1', body: 'This is to certify that {{patient.name}} was seen on {{date}} and is unfit for work/school from {{from}} to {{to}}.\nClinician: {{clinician}} IMC {{imc}}' },
};

export function renderTemplate(t: Tx, key: keyof typeof TEMPLATES, patientId: string, vars: Record<string, string> = {}): string {
  const p = t.get('patients', patientId);
  const meds = t.list('medications', (m) => m.patientId === patientId && m.status === 'current').map((m) => `${m.name} ${m.dose} ${m.frequency}`).join('; ') || 'none recorded';
  const alg = p.allergyStatus === 'nkda' ? 'NKDA' : p.allergyStatus === 'unknown' ? 'Unknown' : t.list('allergies', (a) => a.patientId === patientId && a.active).map((a) => `${a.substance} (${a.reaction})`).join('; ');
  const problems = t.list('problems', (x) => x.patientId === patientId && x.status === 'active').map((x) => `${x.code.display} [${x.code.system} ${x.code.code}]`).join('; ') || 'none';
  const imms = t.list('immunisations', (i) => i.patientId === patientId && i.status !== 'not_given').map((i) => `${i.product} ${i.givenAt.slice(0, 10)} batch ${i.batch}`).join('; ') || 'none';
  const all: Record<string, string> = { 'patient.name': `${p.given} ${p.family}`, 'patient.dob': p.dob ?? 'unknown', 'patient.address': p.addressLines.join(', '), medications: meds, allergies: alg, problems, immunisations: imms, clinician: t.me.name, imc: t.me.imcNumber ?? '', date: t.now.slice(0, 10), ...vars };
  return TEMPLATES[key].body.replace(/\{\{([^}]+)\}\}/g, (_, k) => all[k] ?? `[${k}]`);
}

// ---------- Tasks (AW-18-08…AW-19-06) ----------
export interface TaskInput { title: string; detail?: string; patientId?: string; link?: ClinicalTask['link']; priority?: ClinicalTask['priority']; ownerId?: string; ownerRole?: ClinicalTask['ownerRole']; due?: string }

export function createTask(t: Tx, i: TaskInput, automated = false): ClinicalTask {
  if (!automated) t.require('task.manage', 'task');
  if (!i.title?.trim()) throw new ValidationError('Task title required');
  const id = t.id('TSK');
  const rec = t.insert('tasks', { id, ...i, priority: i.priority ?? 'normal', status: 'created', automated, history: [{ at: t.now, by: t.ctx.userId, status: 'created' }] });
  t.audit('create', 'task', id, { patientId: i.patientId });
  return rec;
}

const TASK_FLOW: Record<TaskStatus, TaskStatus[]> = {
  created: ['performed', 'held', 'cancelled', 'pended', 'denied', 'resolved'],
  pended: ['performed', 'held', 'cancelled', 'resolved', 'created'],
  held: ['created', 'cancelled', 'pended'],
  performed: ['resolved'],
  denied: [], cancelled: [], resolved: [],
};

export function setTaskStatus(t: Tx, taskId: string, status: TaskStatus, note?: string) {
  t.require('task.manage', 'task');
  const k = t.get('tasks', taskId);
  if (!TASK_FLOW[k.status].includes(status)) throw new TransitionError(`Task ${k.status} → ${status} not allowed`);
  t.update('tasks', taskId, (x: ClinicalTask) => { x.status = status; x.history.push({ at: t.now, by: t.ctx.userId, status, note }); });
  t.audit('status', 'task', taskId, { patientId: k.patientId, before: k.status, after: status, reason: note });
}

export function reassignTask(t: Tx, taskId: string, ownerId: string, note: string) {
  t.require('task.manage', 'task');
  t.update('tasks', taskId, (x: ClinicalTask) => { x.ownerId = ownerId; x.history.push({ at: t.now, by: t.ctx.userId, status: x.status, note: `delegated to ${ownerId}: ${note}` }); });
  t.audit('delegate', 'task', taskId);
}

export function escalateOverdueTasks(t: Tx): number {
  let n = 0;
  t.list('tasks', (k) => !!k.due && k.due < t.now && ['created', 'pended'].includes(k.status) && !k.escalated).forEach((k) => {
    t.update('tasks', k.id, { escalated: true, priority: 'urgent' });
    t.insert('alerts', { id: t.id('ALT'), kind: 'general', targetStaffIds: k.ownerId ? [k.ownerId] : [], targetRole: 'clinical_lead', patientId: k.patientId, message: `Overdue task escalated: ${k.title}`, resolved: false });
    n++;
  });
  return n;
}

export function myTasks(t: Tx) {
  return t.list('tasks', (k) => !['resolved', 'cancelled', 'denied'].includes(k.status) && (k.ownerId === t.ctx.userId || (!k.ownerId && k.ownerRole === t.ctx.role)));
}

// ---------- Sick certificates (DSP; AW-35-06…09) ----------
export function issueSickCert(t: Tx, input: { patientId: string; weeks: number; startDate: string; diagnosis: CodedConcept }): SickCert {
  t.require('sickcert.issue', 'sick_cert');
  if (!input.weeks || input.weeks < 1 || input.weeks > 52) throw new ValidationError('Duration in weeks (1–52) required');
  if (input.diagnosis.system !== 'ICD-10') throw new ValidationError('Sickness certificate diagnosis must be ICD-10 coded (checklist AW-30-01)');
  const p = t.get('patients', input.patientId);
  const ppsn = p.identifiers.find((i) => i.type === 'PPSN')?.value;
  const endDate = addDays(input.startDate + 'T00:00:00Z', input.weeks * 7 - 1).slice(0, 10);
  const me = t.me;
  const full = createDocument(t, { patientId: p.id, kind: 'sick_cert', title: `Social welfare sickness certificate (${input.weeks} weeks)`, body: `SICKNESS CERTIFICATE (sample layout — confirm current DSP requirements)\nPatient: ${p.given} ${p.family}, DOB ${p.dob}, PPSN ${ppsn ?? 'NOT RECORDED'}\nUnfit for work from ${input.startDate} to ${endDate} (${input.weeks} weeks)\nDiagnosis: ${input.diagnosis.code} ${input.diagnosis.display}\nCertifying clinician: ${me.name} IMC ${me.imcNumber}\nPatient guidance: follow current DSP claim process (e.g. IB1 guidance per RFC; verify current).` });
  const employer = createDocument(t, { patientId: p.id, kind: 'sick_cert_employer', title: 'Sickness certificate — employer copy', body: `EMPLOYER COPY — clinical reason intentionally omitted\nEmployee: ${p.given} ${p.family}\nUnfit for work from ${input.startDate} to ${endDate} (${input.weeks} weeks)\nCertifying clinician: ${me.name} IMC ${me.imcNumber}` });
  const id = t.id('SCT');
  const msg = enqueue(t, { partner: 'DSP', messageType: 'SICK_CERT', idempotencyKey: `SCT-${id}`, payload: fictionalEnvelope('SICK_CERT', '2.4-FICTIONAL', `  <Patient ppsn="${ppsn ?? ''}">${xmlEscape(p.family)}</Patient><Weeks>${input.weeks}</Weeks><From>${input.startDate}</From><Diagnosis code="${input.diagnosis.code}"/>`, id), patientId: p.id, relatedEntity: { kind: 'sick_cert', id } });
  const rec = t.insert('sickCerts', { id, patientId: p.id, clinicianId: me.id, weeks: input.weeks, startDate: input.startDate, endDate, diagnosis: input.diagnosis, status: 'issued', documentId: full.id, employerDocumentId: employer.id, messageId: msg.id });
  t.audit('issue', 'sick_cert', id, { patientId: p.id, after: { weeks: input.weeks } });
  return rec;
}
