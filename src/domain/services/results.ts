/*
 * Orders, results, referrals, MN-CMS discharge. PMS-05 (RFC DC.1.7.2, DC.1.8.3, DC.2.4; AW-09-09…AW-13-07, AW-17-10, AW-18-01/02, AW-33-04…09).
 * Original inbound payload is frozen with a hash; display copies and annotations are separate. No automatic closure.
 */
import type { DiagnosticOrder, DiagnosticResult, Patient, Referral, ResultAnalyte } from '../types';
import { addDays, addMinutes, demoHash, type Tx } from '../platform';
import { AccessDenied, TransitionError, ValidationError } from '../policy';
import { attr, enqueue, fictionalEnvelope, recordInbound, registerOutcomeHandler, tag, xmlEscape } from './integration';
import { createDocument, createTask } from './documents';
import { displayIhi } from './patients';

// ---------- Orders ----------
export function createOrder(t: Tx, input: { patientId: string; encounterId?: string; category: 'lab' | 'radiology'; tests: string[]; clinicalContext: string }): DiagnosticOrder {
  t.require('order.create', 'order');
  if (!input.tests.length) throw new ValidationError('Select at least one test');
  if (!input.clinicalContext?.trim()) throw new ValidationError('Clinical context required');
  const p = t.get('patients', input.patientId);
  const id = t.id('ORD');
  const placer = `PON-${t.tenant.id.slice(-3).toUpperCase()}-${id.split('-')[1]}`;
  const label = createDocument(t, { patientId: p.id, kind: 'label', title: `Specimen label ${placer}`, body: `SPECIMEN LABEL (sample)\n${p.family.toUpperCase()}, ${p.given}  DOB ${p.dob}\nPlacer order: ${placer}\nTests: ${input.tests.join(', ')}\nRequested by: ${t.me.name}` });
  const ihi = p.identifiers.find((i) => i.type === 'IHI')?.value;
  const msg = enqueue(t, { partner: 'Healthlink', messageType: 'ORM_O01', idempotencyKey: `ORDER-${placer}`, patientId: p.id, relatedEntity: { kind: 'order', id },
    payload: fictionalEnvelope('ORM_O01', '2.4-FICTIONAL', `  <PID><Name>${xmlEscape(p.family)}^${xmlEscape(p.given)}</Name><DOB>${p.dob}</DOB>${ihi ? `<IHI>${ihi}</IHI>` : ''}</PID>\n  <ORC placerOrderNumber="${placer}"/>\n  <OBR tests="${input.tests.join('|')}">${xmlEscape(input.clinicalContext)}</OBR>`, placer) });
  const o = t.insert('orders', { id, patientId: p.id, encounterId: input.encounterId, placerOrderNumber: placer, category: input.category, tests: input.tests, clinicalContext: input.clinicalContext, status: 'ordered', requesterId: t.ctx.userId, labelDocumentId: label.id, messageId: msg.id });
  t.audit('create', 'order', id, { patientId: p.id, after: { placer, tests: input.tests } });
  return o;
}

export function setOrderStatus(t: Tx, orderId: string, status: 'collected' | 'sent' | 'cancelled') {
  t.require('order.create', 'order');
  const o = t.get('orders', orderId);
  const flow: Record<string, string[]> = { ordered: ['collected', 'cancelled'], collected: ['sent', 'cancelled'], sent: ['cancelled'] };
  if (!flow[o.status]?.includes(status)) throw new TransitionError(`Order ${o.status} → ${status} not allowed`);
  t.update('orders', orderId, { status });
  t.audit('status', 'order', orderId, { patientId: o.patientId, before: o.status, after: status });
}

registerOutcomeHandler('order', (t, msg, outcome) => {
  if (outcome === 'acked' && msg.relatedEntity) { const o = t.db.orders[msg.relatedEntity.id]; if (o && ['ordered', 'collected'].includes(o.status)) o.status = 'sent'; }
});

// ---------- Fictional inbound result builder (for workbench/seed) ----------
export function buildResultPayload(opts: { controlId: string; placer?: string; family: string; given: string; dob: string; ihi?: string; group: string; analytes: ResultAnalyte[]; collectedAt: string; sender?: string }) {
  const obx = opts.analytes.map((a) => `  <OBX code="${a.code}" name="${xmlEscape(a.name)}" value="${xmlEscape(a.value)}" unit="${a.unit ?? ''}" range="${a.range ?? ''}" flag="${a.abnormalFlag ?? ''}"/>`).join('\n');
  return fictionalEnvelope('ORU_R01', '2.4-FICTIONAL', `  <MSH sender="${opts.sender ?? 'Fictional Regional Lab'}"/>\n  <PID><Family>${xmlEscape(opts.family)}</Family><Given>${xmlEscape(opts.given)}</Given><DOB>${opts.dob}</DOB>${opts.ihi ? `<IHI>${opts.ihi}</IHI>` : ''}</PID>\n  <OBR placerOrderNumber="${opts.placer ?? ''}" group="${xmlEscape(opts.group)}" collected="${opts.collectedAt}"/>\n${obx}`, opts.controlId);
}

function parseAnalytes(payload: string): ResultAnalyte[] {
  const out: ResultAnalyte[] = [];
  const re = /<OBX ([^>]*)\/>/g; let m: RegExpExecArray | null;
  while ((m = re.exec(payload))) {
    const g = (k: string) => (m![1].match(new RegExp(`${k}="([^"]*)"`)) ?? [])[1] ?? '';
    const value = g('value').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
    const num = Number(value);
    out.push({ code: g('code'), name: g('name'), value, numeric: Number.isFinite(num) && value !== '' ? num : undefined, unit: g('unit'), range: g('range'), abnormalFlag: g('flag') as ResultAnalyte['abnormalFlag'] });
  }
  return out;
}

/** Match: placer order (1.0) → IHI (0.95) → surname+given+DOB exact (0.8) → else quarantine. */
export function matchResult(t: Tx, payload: string): { patientId?: string; orderId?: string; confidence: number } {
  const placer = attr(payload, 'OBR', 'placerOrderNumber');
  if (placer) { const o = t.list('orders', (x) => x.placerOrderNumber === placer)[0]; if (o) return { patientId: o.patientId, orderId: o.id, confidence: 1 }; }
  const ihi = tag(payload, 'IHI');
  if (ihi) { const p = t.list('patients', (x) => x.status !== 'merged' && x.identifiers.some((i) => i.type === 'IHI' && i.value === ihi)); if (p.length === 1) return { patientId: p[0].id, confidence: 0.95 }; }
  const fam = tag(payload, 'Family')?.toLowerCase(); const giv = tag(payload, 'Given')?.toLowerCase(); const dob = tag(payload, 'DOB');
  const cands = t.list('patients', (x) => x.status !== 'merged' && x.family.toLowerCase() === fam && x.given.toLowerCase() === giv && x.dob === dob);
  if (cands.length === 1) return { patientId: cands[0].id, confidence: 0.8 };
  return { confidence: cands.length > 1 ? 0.4 : 0 };
}

/** Inbound result (Healthlink mock). Duplicate control IDs are suppressed; low confidence → quarantine. */
export function ingestResult(t: Tx, payload: string): { result?: DiagnosticResult; duplicate: boolean } {
  const controlId = attr(payload, 'ORU_R01', 'controlId') ?? `X${demoHash(payload)}`;
  const { msg, duplicate } = recordInbound(t, 'Healthlink', 'ORU_R01', payload, controlId);
  if (duplicate) return { duplicate: true };
  const m = matchResult(t, payload);
  const analytes = parseAnalytes(payload);
  const abnormal = analytes.some((a) => a.abnormalFlag && a.abnormalFlag !== 'N');
  const patient = m.patientId ? t.db.patients[m.patientId] : undefined;
  const id = t.id('RES');
  const res: DiagnosticResult = t.insert('results', {
    id, patientId: m.confidence >= 0.8 ? m.patientId : undefined, orderId: m.orderId, messageId: msg.id, messageControlId: controlId,
    sender: attr(payload, 'MSH', 'sender') ?? 'unknown', collectedAt: attr(payload, 'OBR', 'collected') ?? t.now, receivedAt: t.now,
    testGroup: attr(payload, 'OBR', 'group') ?? 'Result', analytes, original: payload, originalHash: demoHash(payload), abnormal,
    matchStatus: m.confidence >= 0.8 ? 'auto_matched' : 'quarantined', matchConfidence: m.confidence,
    responsibleGpId: patient?.registeredGpId ?? (m.orderId ? t.db.orders[m.orderId].requesterId : undefined), reviewStatus: 'unreviewed', reviews: [], annotations: [],
  });
  t.update('messages', msg.id, { status: res.matchStatus === 'quarantined' ? 'quarantined' : 'matched', patientId: res.patientId, relatedEntity: { kind: 'result', id } });
  if (m.orderId) t.update('orders', m.orderId, { status: 'received' });
  if (res.patientId) {
    analytes.filter((a) => ['HBA1C', 'CHOL', 'EGFR'].includes(a.code) && a.numeric !== undefined).forEach((a) => {
      t.insert('observations', { id: t.id('OBS'), patientId: res.patientId, code: a.code, value: a.numeric, unit: a.unit ?? '', takenAt: res.collectedAt, source: `Healthlink result ${id}` });
    });
  }
  t.audit(res.matchStatus === 'quarantined' ? 'quarantine' : 'match', 'result', id, { patientId: res.patientId, after: { confidence: m.confidence } });
  return { result: res, duplicate: false };
}

export function manualMatchResult(t: Tx, resultId: string, patientId: string, reason: string) {
  t.require('result.match', 'result');
  if (!reason) throw new ValidationError('Reason required for manual match');
  const r = t.get('results', resultId);
  const p = t.get('patients', patientId);
  const before = { patientId: r.patientId, matchStatus: r.matchStatus };
  t.update('results', resultId, { patientId: p.id, matchStatus: 'manual_matched', responsibleGpId: p.registeredGpId ?? t.ctx.userId });
  t.update('messages', r.messageId, { status: 'matched', patientId: p.id });
  t.audit('manual_match', 'result', resultId, { patientId: p.id, before, after: { patientId: p.id }, reason });
}

export function verifyResultOriginal(r: DiagnosticResult) { return demoHash(r.original) === r.originalHash; }

export type ResultAction = 'seen' | 'signed_off' | 'delegate' | 'phone_patient' | 'letter_patient' | 'sms_patient' | 'repeat_test' | 'book_appointment' | 'visit_patient';

export function reviewResult(t: Tx, resultId: string, action: ResultAction, opts: { note?: string; delegateTo?: string; patientMessage?: 'normal' | 'needs_repeat' | 'needs_review_appointment' } = {}) {
  t.require('result.review', 'result');
  const r = t.get('results', resultId);
  if (r.matchStatus === 'quarantined') throw new TransitionError('Match result to a patient before review');
  if (action === 'signed_off') {
    t.require('result.signoff', 'result');
    const s = t.me;
    if (s.profession !== 'gp') throw new AccessDenied('Sign-off restricted to GP');
  }
  if (action === 'delegate') {
    if (!opts.delegateTo) throw new ValidationError('Delegate to named GP or practice nurse');
    const target = t.db.staff[opts.delegateTo];
    if (!target || !target.assignments.some((a) => a.tenantId === t.ctx.tenantId && ['gp', 'practice_nurse'].includes(a.role))) throw new ValidationError('Delegate must be a GP or practice nurse in this practice');
    createTask(t, { title: `Result delegated: ${r.testGroup}`, patientId: r.patientId, link: { kind: 'result', id: r.id }, ownerId: opts.delegateTo, priority: r.abnormal ? 'high' : 'normal', detail: opts.note, due: addDays(t.now, 2) }, true);
  }
  if (['phone_patient', 'letter_patient', 'sms_patient'].includes(action)) {
    if (!opts.patientMessage) throw new ValidationError('Select communication outcome: normal / needs repeat / needs review appointment');
    const method = action.replace('_patient', '');
    if (action === 'sms_patient') enqueue(t, { partner: 'SMS', messageType: 'RESULT_NOTICE', idempotencyKey: `SMS-${r.id}-${t.now}`, payload: fictionalEnvelope('SMS', 'FICTIONAL', `  <Text>Your recent test: ${opts.patientMessage.replace(/_/g, ' ')}. Synthetic demo.</Text>`, `SMS-${r.id}`), patientId: r.patientId, relatedEntity: { kind: 'result_comm', id: r.id } });
    if (action === 'letter_patient') createDocument(t, { patientId: r.patientId, kind: 'letter', title: 'Result letter', body: `Your ${r.testGroup} result: ${opts.patientMessage.replace(/_/g, ' ')}.`, linkedTo: { kind: 'result', id: r.id } });
    t.update('results', resultId, { patientCommunication: { method, message: opts.patientMessage, at: t.now, by: t.ctx.userId } });
  }
  if (action === 'repeat_test' || action === 'book_appointment' || action === 'visit_patient') createTask(t, { title: `${action.replace(/_/g, ' ')} — ${r.testGroup}`, patientId: r.patientId, link: { kind: 'result', id: r.id }, ownerRole: 'receptionist', priority: 'normal' }, true);
  t.update('results', resultId, (x: DiagnosticResult) => {
    x.reviews.push({ at: t.now, by: t.ctx.userId, action, note: opts.note, delegateTo: opts.delegateTo });
    if (action === 'seen' && x.reviewStatus === 'unreviewed') x.reviewStatus = 'seen';
    if (action === 'signed_off') x.reviewStatus = 'signed_off';
  });
  if (action === 'signed_off' && r.orderId) t.update('orders', r.orderId, { status: 'completed' });
  else if (r.orderId && t.db.orders[r.orderId].status === 'received') t.update('orders', r.orderId, { status: 'reviewed' });
  t.audit(`result_${action}`, 'result', resultId, { patientId: r.patientId, reason: opts.note });
}

/** Annotation is separate from the original; attributed to a defined user. */
export function annotateResult(t: Tx, resultId: string, text: string) {
  t.require('result.review', 'result');
  if (!text.trim()) throw new ValidationError('Note text required');
  const r = t.get('results', resultId);
  t.update('results', resultId, (x: DiagnosticResult) => { x.annotations.push({ at: t.now, by: t.ctx.userId, text }); });
  t.audit('annotate', 'result', resultId, { patientId: r.patientId });
}

export function escalateOverdueResults(t: Tx): number {
  const cutoff = addDays(t.now, -t.tenant.config.resultOverdueDays);
  let n = 0;
  t.list('results', (r) => r.reviewStatus !== 'signed_off' && r.receivedAt < cutoff && !r.escalated && r.matchStatus !== 'quarantined').forEach((r) => {
    t.update('results', r.id, { escalated: true });
    createTask(t, { title: `OVERDUE result review: ${r.testGroup}`, patientId: r.patientId, link: { kind: 'result', id: r.id }, ownerRole: 'clinical_lead', priority: 'urgent' }, true);
    t.insert('alerts', { id: t.id('ALT'), kind: 'result_overdue', targetStaffIds: r.responsibleGpId ? [r.responsibleGpId] : [], targetRole: 'clinical_lead', patientId: r.patientId, message: `Result ${r.id} awaiting sign-off > ${t.tenant.config.resultOverdueDays} days`, resolved: false });
    n++;
  });
  return n;
}

export function resultsInbox(t: Tx, f: { patientId?: string; abnormalOnly?: boolean; status?: DiagnosticResult['reviewStatus'] | 'all'; group?: string; from?: string; to?: string; quarantined?: boolean } = {}) {
  t.require('result.review', 'result');
  return t.list('results', (r) => (f.quarantined ? r.matchStatus === 'quarantined' : r.matchStatus !== 'quarantined') && (!f.patientId || r.patientId === f.patientId) && (!f.abnormalOnly || r.abnormal)
    && (!f.status || f.status === 'all' || r.reviewStatus === f.status) && (!f.group || r.testGroup.toLowerCase().includes(f.group.toLowerCase()))
    && (!f.from || r.collectedAt >= f.from) && (!f.to || r.collectedAt <= f.to)).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt));
}

// ---------- Referrals (PMS-T08) ----------
export interface ReferralInput { patientId: string; encounterId?: string; pathway: Referral['pathway']; recipient: string; urgency: Referral['urgency']; reason: string; diagnosis?: string; history?: string; insurance?: string; attachments?: string[]; includeResults?: string[] }

export function draftReferral(t: Tx, i: ReferralInput): Referral {
  t.require('referral.create', 'referral');
  const p = t.get('patients', i.patientId);
  const meds = t.list('medications', (m) => m.patientId === p.id && m.status === 'current').map((m) => `${m.name} ${m.dose} ${m.frequency}`).join('; ');
  const id = t.id('REF');
  const rec = t.insert('referrals', { id, ...i, template: i.pathway.startsWith('cancer') ? 'Cancer referral (fictional form — current Healthlink spec required)' : i.pathway.startsWith('specialist') ? 'Specialist integrated-browser referral (simulated)' : 'General referral (HIQA/ICGP-style)', medicationSummary: meds, attachments: i.attachments ?? [], includeResults: i.includeResults ?? [], status: 'draft', messageIds: [] });
  t.audit('create', 'referral', id, { patientId: p.id });
  return rec;
}

export function submitReferral(t: Tx, referralId: string): Referral {
  t.require('referral.submit', 'referral');
  const r = t.get('referrals', referralId);
  if (r.status !== 'draft') throw new TransitionError('Only draft referrals can be submitted');
  const missing = (['reason', 'recipient', 'urgency'] as const).filter((k) => !r[k]);
  if (missing.length) throw new ValidationError(`Missing ${missing.join(', ')}`);
  const p = t.get('patients', r.patientId);
  const ihi = p.identifiers.find((i) => i.type === 'IHI')?.value;
  const results = r.includeResults.map((id) => t.db.results[id]).filter(Boolean).map((x) => `<Result group="${xmlEscape(x.testGroup)}">${x.analytes.map((a) => `${a.name} ${a.value}${a.unit ?? ''}`).join('; ')}</Result>`).join('');
  const msg = enqueue(t, { partner: 'Healthlink', messageType: r.pathway.startsWith('cancer') ? 'REF_CANCER' : 'REF_I12', idempotencyKey: `REF-${r.id}`, patientId: p.id, relatedEntity: { kind: 'referral', id: r.id },
    payload: fictionalEnvelope('REF_I12', '2.4-FICTIONAL', `  <PID><Name>${xmlEscape(p.given + ' ' + p.family)}</Name><DOB>${p.dob}</DOB>${ihi ? `<IHI full="${ihi}">${displayIhi(ihi)}</IHI>` : ''}</PID>\n  <Referral pathway="${r.pathway}" urgency="${r.urgency}" to="${xmlEscape(r.recipient)}"><Reason>${xmlEscape(r.reason)}</Reason><Insurance>${xmlEscape(r.insurance ?? '')}</Insurance>${results}</Referral>`, r.id) });
  t.update('referrals', referralId, (x: Referral) => { x.status = 'submitted'; x.submittedAt = t.now; x.messageIds.push(msg.id); });
  t.audit('submit', 'referral', referralId, { patientId: p.id });
  return t.get('referrals', referralId);
}

registerOutcomeHandler('referral', (t, msg, outcome) => {
  const r = msg.relatedEntity && t.db.referrals[msg.relatedEntity.id];
  if (!r) return;
  if (outcome === 'acked') { r.status = 'acknowledged'; r.ackAt = t.now; }
  else if (outcome === 'rejected') { r.status = 'rejected'; r.rejectionReason = msg.error; createTask(t, { title: `Referral rejected — correct and resubmit`, patientId: r.patientId, link: { kind: 'referral', id: r.id }, ownerId: r.createdBy, priority: 'high' }, true); }
});

/** Alerts for referrals with no ACK past threshold (AW-10-08). */
export function chaseUnacknowledged(t: Tx): Referral[] {
  const cutoff = addMinutes(t.now, -t.tenant.config.referralAckHours * 60);
  const out: Referral[] = [];
  t.list('referrals', (r) => r.status === 'submitted' && !!r.submittedAt && r.submittedAt < cutoff && !r.chasedAt).forEach((r) => {
    t.update('referrals', r.id, { chasedAt: t.now });
    t.insert('alerts', { id: t.id('ALT'), kind: 'referral_no_ack', targetStaffIds: [r.createdBy], patientId: r.patientId, message: `Referral ${r.id} to ${r.recipient} not acknowledged after ${t.tenant.config.referralAckHours}h — chase`, resolved: false });
    createTask(t, { title: `Chase unacknowledged referral ${r.id}`, patientId: r.patientId, link: { kind: 'referral', id: r.id }, ownerId: r.createdBy, priority: 'high' }, true);
    out.push(r);
  });
  return out;
}

export function correctAndResubmit(t: Tx, referralId: string, changes: Partial<ReferralInput>): Referral {
  t.require('referral.submit', 'referral');
  const old = t.get('referrals', referralId);
  if (old.status !== 'rejected') throw new TransitionError('Only rejected referrals can be corrected');
  const { id, status, messageIds, submittedAt, ackAt, rejectionReason, version, createdAt, createdBy, tenantId, ...rest } = old as any;
  const n = draftReferral(t, { ...rest, ...changes });
  t.update('referrals', n.id, { correctsReferralId: old.id });
  t.update('referrals', old.id, { status: 'superseded' });
  return submitReferral(t, n.id);
}

/** Hospital response received → integrate into record, send ACK back (AW-10-10). */
export function receiveReferralResponse(t: Tx, referralId: string, responseText: string) {
  const r = t.get('referrals', referralId);
  if (!['acknowledged', 'submitted'].includes(r.status)) throw new TransitionError('Referral not awaiting response');
  const ack = enqueue(t, { partner: 'Healthlink', messageType: 'ACK', idempotencyKey: `REFRESP-ACK-${r.id}`, patientId: r.patientId, payload: fictionalEnvelope('ACK', '2.4-FICTIONAL', `  <MSA code="AA" ref="RESP-${r.id}"/>`, `RACK-${r.id}`) });
  createDocument(t, { patientId: r.patientId, kind: 'letter', title: `Referral response: ${r.recipient}`, body: responseText, linkedTo: { kind: 'referral', id: r.id } });
  t.update('referrals', referralId, { status: 'response_received', responseText, responseAckMessageId: ack.id });
  t.audit('referral_response', 'referral', referralId, { patientId: r.patientId });
}

// ---------- MN-CMS discharge summary (AW-32-02…06) ----------
export function buildMncmsPayload(opts: { controlId: string; family: string; given: string; dob: string; mrn: string; ihi?: string; freeText: string; deliveryDate: string }) {
  return fictionalEnvelope('MNCMS_DISCHARGE', '2.4-FICTIONAL', `  <PID><Family>${xmlEscape(opts.family)}</Family><Given>${xmlEscape(opts.given)}</Given><DOB>${opts.dob}</DOB><MRN>${opts.mrn}</MRN>${opts.ihi ? `<IHI>${opts.ihi}</IHI>` : ''}</PID>\n  <Delivery date="${opts.deliveryDate}"/>\n  <FreeText>${xmlEscape(opts.freeText)}</FreeText>`, opts.controlId);
}

export function ingestMncms(t: Tx, payload: string) {
  const controlId = attr(payload, 'MNCMS_DISCHARGE', 'controlId') ?? demoHash(payload);
  const { msg, duplicate } = recordInbound(t, 'MN-CMS', 'MNCMS_DISCHARGE', payload, controlId);
  if (duplicate) return { duplicate: true as const };
  const m = matchResult(t, payload);
  const ids = { MRN: tag(payload, 'MRN'), IHI: tag(payload, 'IHI') };
  const rendered = `MN-CMS DISCHARGE SUMMARY (rendered with demo stylesheet — current Healthlink stylesheet required)\nPatient identifiers in message: MRN ${ids.MRN ?? '—'}; IHI ${ids.IHI ? displayIhi(ids.IHI) : '—'}; Name ${tag(payload, 'Given')} ${tag(payload, 'Family')}; DOB ${tag(payload, 'DOB')}\nDelivery date: ${attr(payload, 'Delivery', 'date')}\nFree text: ${tag(payload, 'FreeText')}`;
  if (m.confidence < 0.8 || !m.patientId) {
    t.update('messages', msg.id, { status: 'quarantined' });
    return { duplicate: false as const, quarantined: true, messageId: msg.id };
  }
  const doc = createDocument(t, { patientId: m.patientId, kind: 'mncms', title: 'MN-CMS discharge summary', body: rendered, linkedTo: { kind: 'message', id: msg.id } });
  t.update('messages', msg.id, { status: 'matched', patientId: m.patientId });
  const ep = t.list('pregnancies', (p) => p.patientId === m.patientId && p.status !== 'closed')[0];
  if (ep) t.update('pregnancies', ep.id, { dischargeResultMessageId: msg.id, status: 'postnatal' });
  createTask(t, { title: 'Review MN-CMS discharge summary', patientId: m.patientId, link: { kind: 'document', id: doc.id }, ownerRole: 'gp', priority: 'normal' }, true);
  return { duplicate: false as const, quarantined: false, documentId: doc.id, patientId: m.patientId };
}

export function manualMatchMessage(t: Tx, messageId: string, patientId: string, reason: string) {
  t.require('result.match', 'message');
  const msg = t.get('messages', messageId);
  if (msg.status !== 'quarantined') throw new TransitionError('Message not quarantined');
  if (!reason) throw new ValidationError('Reason required');
  if (msg.messageType === 'MNCMS_DISCHARGE') {
    createDocument(t, { patientId, kind: 'mncms', title: 'MN-CMS discharge summary (manually matched)', body: msg.payload, linkedTo: { kind: 'message', id: msg.id } });
  }
  t.update('messages', messageId, { status: 'matched', patientId });
  t.audit('manual_match', 'message', messageId, { patientId, reason });
}

export function patientOf(t: Tx, id?: string): Patient | undefined { return id ? t.db.patients[id] : undefined; }
