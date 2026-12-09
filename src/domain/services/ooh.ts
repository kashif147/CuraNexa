/*
 * GP Out of Hours case lifecycle — Annex A FR-01…FR-07 (Spectrum CallTaker/Nurse/Despatcher/GP/Receptionist sheets).
 * Case state, intake priority, clinical priority, case type, appointment status, lock and billing are separate fields.
 * Direct transmission (CallTaker row 138) is an alternative primary pathway — never a triage outcome:
 *  - only where the provider flag is enabled (ShannonDoc/SouthDoc baseline, not WestDoc) AND tenant config allows;
 *  - emergency guard: Emergency intake priority can never be directly transmitted;
 *  - clinical eligibility clarification: requires a configured "Direct Call" priority subcategory that is not
 *    flagged "Can Forward to Nurse Triage" + explicit call-taker confirmation (rules PENDING clinical approval);
 *  - no triage assessment is created or marked complete; without-appointment never fabricates a booking.
 */
import type { Alert, CaseEvent, CaseRoute, CaseState, Encounter, NoteVersion, NurseState, OOHCase, Priority, TriageAssessment } from '../types';
import { demoHash, stableStringify, type Tx } from '../platform';
import { AccessDenied, ConflictError, TransitionError, ValidationError, featureEnabled } from '../policy';
import { book } from './diary';
import { enqueue, fictionalEnvelope, xmlEscape } from './integration';
import { registerPatient, type RegisterInput } from './patients';

export const CASE_TRANSITIONS: Record<CaseState, CaseState[]> = {
  draft: ['waiting_triage', 'transmitted_to_centre', 'cancelled'],
  waiting_triage: ['in_triage', 'transmitted_to_centre', 'cancelled'],
  in_triage: ['waiting_triage', 'closed', 'waiting_despatch', 'transmitted_to_centre'],
  waiting_despatch: ['waiting_triage', 'transmitted_to_centre', 'gp_advice', 'home_visit', 'passed', 'cancelled'],
  transmitted_to_centre: ['arrived', 'waiting_despatch', 'closed', 'cancelled'],
  gp_advice: ['in_consultation'],
  home_visit: ['in_consultation'],
  passed: ['closed'],
  arrived: ['in_consultation'],
  in_consultation: ['closed'],
  closed: [],
  cancelled: [],
};

export const PRIORITY_RANK: Record<Priority, number> = { Emergency: 0, 'Priority Review': 1, Urgent: 2, Routine: 3, 'Non-Triage': 4 };

function event(t: Tx, c: OOHCase, kind: string, detail: Record<string, unknown> = {}, from?: CaseState, to?: CaseState) {
  const ev: CaseEvent = t.insert('caseEvents', { id: t.id('EVT'), caseId: c.id, at: t.now, actorId: t.ctx.userId, kind, fromState: from, toState: to, detail });
  return ev;
}

function transition(t: Tx, caseId: string, to: CaseState, kind: string, detail: Record<string, unknown> = {}, patch: Partial<OOHCase> = {}) {
  const c = t.get('cases', caseId);
  if (!CASE_TRANSITIONS[c.state].includes(to)) throw new TransitionError(`Case ${c.caseNumber}: transition ${c.state} → ${to} not allowed`);
  const from = c.state;
  t.update('cases', caseId, { ...patch, state: to, queueEnteredAt: t.now });
  event(t, c, kind, detail, from, to);
  t.audit(kind, 'case', caseId, { patientId: c.patientId, before: from, after: to });
  return t.get('cases', caseId);
}

function assertLockOk(t: Tx, c: OOHCase) {
  if (c.lockedBy && c.lockedBy !== t.ctx.userId) {
    const who = t.db.staff[c.lockedBy]?.name ?? c.lockedBy;
    throw new ConflictError(`Case ${c.caseNumber} is locked by ${who}`, ['lock']);
  }
}

function requireOoh(t: Tx) { if (!t.tenant.modes.includes('ooh')) throw new AccessDenied('OOH workspace not enabled for this tenant'); }

// ---------- FR-01 Call capture ----------
export interface CallInput {
  patientId?: string;
  newPatient?: RegisterInput;
  unknownCall?: boolean;
  callerName: string;
  callerRelationship: OOHCase['callerRelationship'];
  callbackNumber: string;
  presentingComplaint: string;
  otherSymptoms?: string;
  comments?: string;
  intakePriority: Priority;
  priorityComment?: string;
  prioritySubcategoryId?: string;
  currentLocation?: string;
  isTest?: boolean;
  outcomeToOwnGp?: boolean;
  multiGroupId?: string;
}

export function validateCall(input: CallInput): string[] {
  const e: string[] = [];
  if (!input.presentingComplaint?.trim()) e.push('presentingComplaint');
  if (!input.callbackNumber?.trim()) e.push('callbackNumber');
  if (!input.intakePriority) e.push('intakePriority');
  if (input.callerRelationship !== 'self' && !input.callerName?.trim()) e.push('callerName (third-party caller)');
  if (!input.patientId && !input.newPatient && !input.unknownCall) e.push('patient');
  return e;
}

export function captureCall(t: Tx, input: CallInput): OOHCase {
  t.require('case.intake', 'case');
  requireOoh(t);
  const errs = validateCall(input);
  if (errs.length) throw new ValidationError(`Required: ${errs.join(', ')}`, errs);
  let patientId = input.patientId;
  if (!patientId) {
    const reg: RegisterInput = input.unknownCall
      ? { given: 'Unknown', family: 'Unknown', gender: 'unknown', unknownIdentity: true, context: 'ooh', currentLocation: input.currentLocation }
      : { ...input.newPatient!, context: 'ooh' };
    patientId = registerPatient(t, reg).id;
  } else {
    const p = t.get('patients', patientId);
    if (p.status === 'merged') throw new ValidationError('Selected patient record was merged; select the surviving record');
    if (input.currentLocation !== undefined) t.update('patients', patientId, { currentLocation: input.currentLocation });
  }
  const n = t.list('cases').length + 1;
  const id = t.id('CASE');
  const c: OOHCase = t.insert('cases', {
    id, caseNumber: `C${String(100000 + n)}`, patientId, callerName: input.callerName || 'Patient', callerRelationship: input.callerRelationship,
    callbackNumber: input.callbackNumber, callReceivedAt: t.now, presentingComplaint: input.presentingComplaint, otherSymptoms: input.otherSymptoms,
    comments: input.comments, intakePriority: input.intakePriority, priorityComment: input.priorityComment, prioritySubcategoryId: input.prioritySubcategoryId,
    originalPriority: input.intakePriority, caseType: input.isTest ? 'Test' : 'Treatment Centre', state: 'draft', route: 'nurse_triage',
    triageBypassed: false, triageStatus: 'not_started', appointmentStatus: 'none', isTest: !!input.isTest, outcomeToOwnGp: input.outcomeToOwnGp ?? true,
    callAttempts: [], queueEnteredAt: t.now, multiGroupId: input.multiGroupId,
  });
  event(t, c, 'call_captured', { priority: input.intakePriority, caller: input.callerRelationship, unknown: !!input.unknownCall });
  t.audit('create', 'case', id, { patientId, after: { caseNumber: c.caseNumber, priority: c.intakePriority } });
  return c;
}

/** Multi-patient call: creates separate linked cases sharing a group id (never overwrites identity). */
export function addLinkedCase(t: Tx, sourceCaseId: string, input: CallInput): OOHCase {
  const src = t.get('cases', sourceCaseId);
  const group = src.multiGroupId ?? `GRP-${src.caseNumber}`;
  if (!src.multiGroupId) t.update('cases', sourceCaseId, { multiGroupId: group });
  return captureCall(t, { ...input, multiGroupId: group });
}

export function sendToNurse(t: Tx, caseId: string): OOHCase {
  t.require('case.intake', 'case');
  const c = t.get('cases', caseId);
  const sub = c.prioritySubcategoryId ? t.db.lookups[c.prioritySubcategoryId] : undefined;
  if (c.intakePriority === 'Non-Triage' && sub && sub.meta?.canForwardToNurseTriage === false) {
    throw new ValidationError('Non-Triage Direct Call subcategory is not configured to forward to nurse triage');
  }
  const out = transition(t, caseId, 'waiting_triage', 'sent_to_nurse_queue', {}, { route: 'nurse_triage' });
  if (c.intakePriority === 'Emergency') routeEmergency(t, caseId);
  return out;
}

/** Discard an unsaved draft — requires confirmation; recorded, never silently lost. */
export function discardDraft(t: Tx, caseId: string, confirm: boolean) {
  t.require('case.intake', 'case');
  if (!confirm) throw new ValidationError('Confirm discard of draft case');
  const c = t.get('cases', caseId);
  if (c.state !== 'draft') throw new TransitionError('Only a draft can be discarded; use cancel with reason');
  transition(t, caseId, 'cancelled', 'draft_discarded', { confirmed: true });
}

export function cancelCase(t: Tx, caseId: string, reason: string) {
  t.require('case.cancel', 'case');
  if (!reason?.trim()) throw new ValidationError('Cancellation reason required');
  transition(t, caseId, 'cancelled', 'cancelled', { reason });
}

// ---------- Direct transmission (CallTaker row 138; AT21–AT23) ----------
export interface DirectEligibility { prioritySubcategoryId: string; confirmNoRedFlags: boolean }

export function directTransmitAvailable(t: Tx): boolean {
  return t.tenant.modes.includes('ooh') && featureEnabled(t.tenant, 'callTakerDirectTransmit') && t.has('case.direct_transmit');
}

export function checkDirectEligibility(t: Tx, c: OOHCase, el: DirectEligibility): string[] {
  const e: string[] = [];
  if (c.intakePriority === 'Emergency') e.push('Emergency guard: emergency calls cannot be directly transmitted; route to nurse (emergency flow)');
  const sub = el.prioritySubcategoryId ? t.db.lookups[el.prioritySubcategoryId] : undefined;
  if (!sub || sub.tenantId !== t.ctx.tenantId || sub.category !== 'priority_subcategory' || sub.meta?.group !== 'Direct Call' || !sub.active)
    e.push('Select an active "Direct Call" priority subcategory');
  else if (sub.meta?.canForwardToNurseTriage) e.push(`Subcategory "${sub.value}" is configured "Can Forward to Nurse Triage" — direct transmission not eligible`);
  if (!el.confirmNoRedFlags) e.push('Call taker must confirm the local direct-transmission eligibility checklist (clinical rules pending approval)');
  if (c.triageStatus !== 'not_started') e.push('Triage already started — direct transmission is only an intake pathway');
  if (!['draft', 'waiting_triage'].includes(c.state)) e.push(`Case state ${c.state} not eligible`);
  return e;
}

export interface DirectInput extends DirectEligibility { centreId: string; withAppointment: boolean; slotStart?: string; practitionerId?: string }

export function directTransmit(t: Tx, caseId: string, input: DirectInput): OOHCase {
  requireOoh(t);
  if (!featureEnabled(t.tenant, 'callTakerDirectTransmit')) {
    t.audit('direct_transmit_rejected', 'case', caseId, { reason: 'feature disabled for provider profile' });
    throw new AccessDenied(`Direct transmission is not enabled for ${t.tenant.name} (${t.tenant.oohProfile})`, 'case.direct_transmit');
  }
  t.require('case.direct_transmit', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  const errs = checkDirectEligibility(t, c, input);
  if (errs.length) throw new ValidationError(errs.join(' | '), errs);
  const centre = t.get('sites', input.centreId);
  if (centre.kind !== 'treatment_centre') throw new ValidationError('Destination must be a treatment centre');
  let appointmentId: string | undefined;
  if (input.withAppointment) {
    if (!input.slotStart) throw new ValidationError('Select a valid appointment slot');
    appointmentId = book(t, { siteId: input.centreId, practitionerId: input.practitionerId, caseId, patientId: c.patientId, start: input.slotStart, reason: c.presentingComplaint }).id;
  } else if (centre.status === 'out') throw new ValidationError('Centre is OUT; select another centre');
  const route: CaseRoute = input.withAppointment ? 'direct_with_appointment' : 'direct_without_appointment';
  const out = transition(t, caseId, 'transmitted_to_centre', 'direct_transmission', {
    route, destination: input.centreId, appointmentId: appointmentId ?? null, appointmentStatus: input.withAppointment ? 'booked' : 'unbooked',
    triageBypassed: true, prioritySubcategoryId: input.prioritySubcategoryId, eligibilityConfirmed: true,
  }, {
    route, centreId: input.centreId, appointmentId, appointmentStatus: input.withAppointment ? 'booked' : 'unbooked', triageBypassed: true,
    triageStatus: 'bypassed', prioritySubcategoryId: input.prioritySubcategoryId, lockedBy: undefined, lockedAt: undefined,
  });
  t.insert('alerts', { id: t.id('ALT'), kind: 'transmitted_case', targetStaffIds: [], targetRole: 'ooh_receptionist', caseId, patientId: c.patientId, message: `Case ${c.caseNumber} transmitted directly to ${centre.name} (${input.withAppointment ? 'booked' : 'no appointment'})`, resolved: false });
  return out;
}

// ---------- Locks (FR-02, AT09) ----------
export function claimCase(t: Tx, caseId: string): OOHCase {
  t.require('case.view', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  t.update('cases', caseId, { lockedBy: t.ctx.userId, lockedAt: t.now });
  event(t, c, 'locked', { by: t.ctx.userId });
  return t.get('cases', caseId);
}
export function releaseCase(t: Tx, caseId: string) {
  const c = t.get('cases', caseId);
  if (c.lockedBy !== t.ctx.userId) throw new ConflictError('You do not hold this lock');
  t.update('cases', caseId, { lockedBy: undefined, lockedAt: undefined });
  event(t, c, 'unlocked', {});
}
export function forceUnlock(t: Tx, caseId: string, reason: string) {
  t.require('case.unlock', 'case');
  if (!reason) throw new ValidationError('Reason required for privileged unlock');
  const c = t.get('cases', caseId);
  t.update('cases', caseId, { lockedBy: undefined, lockedAt: undefined });
  event(t, c, 'force_unlocked', { previousOwner: c.lockedBy, reason });
  t.audit('force_unlock', 'case', caseId, { patientId: c.patientId, before: c.lockedBy, reason });
}

// ---------- Emergency routing (CallTaker row 141; AT03) ----------
export interface EmergencyRouteResult { outcome: 'assigned_idle' | 'assigned_lowest_priority' | 'broadcast' | 'unassigned'; nurseId?: string; candidates: string[] }

export function routeEmergency(t: Tx, caseId: string): EmergencyRouteResult {
  const c = t.get('cases', caseId);
  const nurses = t.list('nurseStates', (n) => n.onShift && !n.temporarilyUnavailable);
  let res: EmergencyRouteResult;
  if (!nurses.length) {
    res = { outcome: 'unassigned', candidates: [] };
    t.insert('alerts', { id: t.id('ALT'), kind: 'emergency_unassigned', targetStaffIds: [], targetRole: 'triage_nurse', caseId, patientId: c.patientId, message: `UNRESOLVED: emergency case ${c.caseNumber} — no eligible nurse available`, resolved: false });
  } else {
    const idle = nurses.filter((n) => !n.currentCaseId);
    if (idle.length) {
      const pick = idle[Math.floor(t.p.random() * idle.length)];
      res = { outcome: 'assigned_idle', nurseId: pick.id, candidates: idle.map((n) => n.id) };
    } else {
      const nonEmergency = nurses.filter((n) => n.currentCasePriority !== 'Emergency');
      if (!nonEmergency.length) {
        res = { outcome: 'broadcast', candidates: nurses.map((n) => n.id) };
        t.insert('alerts', { id: t.id('ALT'), kind: 'emergency_broadcast', targetStaffIds: nurses.map((n) => n.id), caseId, patientId: c.patientId, message: `BROADCAST: further emergency case ${c.caseNumber} — all nurses handling emergencies; address as soon as able`, resolved: false });
      } else {
        const worst = Math.max(...nonEmergency.map((n) => PRIORITY_RANK[n.currentCasePriority ?? 'Routine']));
        const tied = nonEmergency.filter((n) => PRIORITY_RANK[n.currentCasePriority ?? 'Routine'] === worst);
        const tie = t.tenant.config.emergencyTieBreak;
        tied.sort((a, b) => (a.currentCallStartedAt ?? '').localeCompare(b.currentCallStartedAt ?? ''));
        const pick = tie === 'longest' ? tied[0] : tied[tied.length - 1];
        res = { outcome: 'assigned_lowest_priority', nurseId: pick.id, candidates: tied.map((n) => n.id) };
      }
    }
    if (res.nurseId) {
      t.update('cases', caseId, { assignedNurseId: res.nurseId });
      t.insert('alerts', { id: t.id('ALT'), kind: 'emergency', targetStaffIds: [res.nurseId], caseId, patientId: c.patientId, message: `EMERGENCY case ${c.caseNumber} assigned to you (${res.outcome.replace(/_/g, ' ')}). Current case is NOT interrupted or closed automatically.`, resolved: false });
    }
  }
  event(t, c, 'emergency_routed', { ...res });
  t.audit('emergency_route', 'case', caseId, { patientId: c.patientId, after: res });
  return res;
}

export function acknowledgeAlert(t: Tx, alertId: string) {
  t.require('alerts.ack', 'alert');
  const a = t.get('alerts', alertId);
  if (a.targetStaffIds.length && !a.targetStaffIds.includes(t.ctx.userId) && a.targetRole !== t.ctx.role) throw new AccessDenied('Alert is not addressed to you');
  t.update('alerts', alertId, { acknowledgedBy: t.ctx.userId, acknowledgedAt: t.now, resolved: a.kind.startsWith('emergency') ? a.resolved : true });
  t.audit('acknowledge', 'alert', alertId);
}

export function escalateUnacknowledged(t: Tx): Alert[] {
  const threshold = t.tenant.config.emergencyAckEscalationMinutes * 60000;
  const out: Alert[] = [];
  t.list('alerts', (a) => a.kind.startsWith('emergency') && !a.acknowledgedAt && !a.escalated && !a.resolved && (Date.parse(t.now) - Date.parse(a.createdAt)) >= threshold)
    .forEach((a) => {
      t.update('alerts', a.id, { escalated: true });
      out.push(t.insert('alerts', { id: t.id('ALT'), kind: 'threshold', targetStaffIds: [], targetRole: 'ooh_admin', caseId: a.caseId, message: `ESCALATION: emergency alert ${a.id} unacknowledged for ≥${t.tenant.config.emergencyAckEscalationMinutes} min`, resolved: false }));
    });
  return out;
}

export function setNurseAvailability(t: Tx, unavailable: boolean) {
  t.require('case.triage', 'nurse');
  const ns = t.db.nurseStates[t.ctx.userId];
  if (!ns || ns.tenantId !== t.ctx.tenantId) throw new ValidationError('Not on the nurse roster for this tenant');
  ns.temporarilyUnavailable = unavailable;
  t.audit('availability', 'nurse', t.ctx.userId, { after: unavailable ? 'unavailable' : 'available' });
}

// ---------- FR-03 Triage ----------
export function startTriage(t: Tx, caseId: string, mode: 'full' | 'rapid'): TriageAssessment {
  t.require('case.triage', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  transition(t, caseId, 'in_triage', 'triage_started', { mode }, { lockedBy: t.ctx.userId, lockedAt: t.now, triageStatus: 'in_progress', assignedNurseId: t.ctx.userId });
  const ns: NurseState | undefined = t.db.nurseStates[t.ctx.userId];
  if (ns) Object.assign(ns, { currentCaseId: caseId, currentCasePriority: c.intakePriority, currentCallStartedAt: t.now });
  const id = t.id('TRI');
  return t.insert('triage', { id, caseId, mode, nurseId: t.ctx.userId, startedAt: t.now, status: 'draft' });
}

export function saveTriage(t: Tx, triageId: string, fields: Partial<TriageAssessment>) {
  t.require('case.triage', 'triage');
  const tr = t.get('triage', triageId);
  if (tr.status === 'completed') throw new TransitionError('Completed assessment is read-only');
  const { status, id, caseId, nurseId, ...safe } = fields as any;
  t.update('triage', triageId, safe);
  t.audit('save_draft', 'triage', triageId);
}

export function logCallAttempt(t: Tx, caseId: string, result: 'answered' | 'no_answer' | 'busy' | 'wrong_number', reason?: string) {
  t.requireAny(['case.triage', 'case.despatch', 'case.intake'], 'case');
  const c = t.get('cases', caseId);
  if (result !== 'answered' && !reason) throw new ValidationError('Reason required for unsuccessful contact');
  t.update('cases', caseId, (x: OOHCase) => { x.callAttempts.push({ at: t.now, by: t.ctx.userId, result, reason }); });
  event(t, c, 'call_attempt', { result, reason, count: c.callAttempts.length + 1 });
}

export interface CompleteTriageInput {
  priorityConfirmed: Priority;
  allergyStatus: 'nkda' | 'allergy' | 'unknown';
  allergyDetails?: string;
  disposition: NonNullable<TriageAssessment['disposition']>;
  outcome?: string;
  centreId?: string;
  slotStart?: string;
  practitionerId?: string;
  preferredCentreId?: string;
}

export function completeTriage(t: Tx, triageId: string, input: CompleteTriageInput): OOHCase {
  t.require('case.triage', 'triage');
  const tr = t.get('triage', triageId);
  const c = t.get('cases', tr.caseId);
  assertLockOk(t, c);
  const errs: string[] = [];
  if (!tr.symptoms?.trim()) errs.push('symptoms');
  if (tr.mode === 'full') { if (!tr.onset?.trim()) errs.push('onset'); if (!tr.pastHistory?.trim()) errs.push('pastHistory'); }
  if (!input.priorityConfirmed) errs.push('priority (explicit confirmation required)');
  if (input.priorityConfirmed === 'Non-Triage') errs.push('Non-Triage is not a clinical priority');
  if (!input.allergyStatus) errs.push('allergy status (explicit)');
  if (input.allergyStatus === 'allergy' && !input.allergyDetails?.trim()) errs.push('allergy details');
  if (input.disposition === 'nurse_advice' && !input.outcome?.trim()) errs.push('outcome');
  if (featureEnabled(t.tenant, 'nursePreferredCentre') && t.tenant.config.preferredCentreRequired && input.disposition === 'treatment_centre' && !input.preferredCentreId) errs.push('preferred centre');
  if (errs.length) throw new ValidationError(`Triage incomplete: ${errs.join(', ')}`, errs);
  t.update('triage', triageId, { status: 'completed', endedAt: t.now, priorityConfirmed: input.priorityConfirmed, allergyStatus: input.allergyStatus, allergyDetails: input.allergyDetails, disposition: input.disposition, outcome: input.outcome });
  if (input.allergyStatus !== 'unknown') {
    const p = t.get('patients', c.patientId);
    if (p.allergyStatus === 'unknown') t.update('patients', c.patientId, { allergyStatus: input.allergyStatus === 'nkda' ? 'nkda' : 'has_allergies' });
  }
  const ns = t.db.nurseStates[t.ctx.userId];
  if (ns) Object.assign(ns, { currentCaseId: undefined, currentCasePriority: undefined, currentCallStartedAt: undefined });
  const base = { clinicalPriority: input.priorityConfirmed, triageStatus: 'completed' as const, lockedBy: undefined, lockedAt: undefined, preferredCentreId: input.preferredCentreId };
  switch (input.disposition) {
    case 'nurse_advice': {
      const out = transition(t, c.id, 'closed', 'closed_nurse_advice', { outcome: input.outcome }, { ...base, caseType: 'Nurse Advice', outcome: input.outcome, closedAt: t.now });
      queueOutcome(t, out.id);
      return out;
    }
    case 'treatment_centre': {
      if (!input.centreId) throw new ValidationError('Select treatment centre');
      let appointmentId: string | undefined;
      if (input.slotStart) appointmentId = book(t, { siteId: input.centreId, practitionerId: input.practitionerId, caseId: c.id, patientId: c.patientId, start: input.slotStart, reason: c.presentingComplaint }).id;
      else if (t.tenant.config.nurseAppointmentBooking) throw new ValidationError('Tenant requires nurse to book an appointment (Administration row 24)');
      return transition(t, c.id, 'transmitted_to_centre', 'triage_transmit', { centreId: input.centreId, appointmentId }, { ...base, caseType: 'Treatment Centre', centreId: input.centreId, appointmentId, appointmentStatus: appointmentId ? 'booked' : 'unbooked' });
    }
    case 'doctor_advice':
      return transition(t, c.id, 'waiting_despatch', 'triage_to_despatch', { reason: 'doctor advice' }, { ...base, caseType: 'Doctor Advice' });
    case 'home_visit':
      return transition(t, c.id, 'waiting_despatch', 'triage_to_despatch', { reason: 'home visit' }, { ...base, caseType: 'Home Visit' });
    default:
      return transition(t, c.id, 'waiting_despatch', 'triage_to_despatch', {}, base);
  }
}

// ---------- FR-05 Despatch ----------
export interface DespatchInput {
  action: 'transmit' | 'home_visit' | 'gp_advice' | 'second_on_call' | 'pass';
  centreId?: string; slotStart?: string; practitionerId?: string; gpId?: string; handoverNote?: string;
}

export function despatch(t: Tx, caseId: string, d: DespatchInput): OOHCase {
  t.require('case.despatch', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  if (c.state !== 'waiting_despatch') throw new TransitionError('Case is not waiting for despatch');
  const base = { lockedBy: undefined, lockedAt: undefined };
  switch (d.action) {
    case 'transmit': {
      if (!d.centreId) throw new ValidationError('Destination centre required');
      const centre = t.get('sites', d.centreId);
      if (centre.status === 'out') throw new ValidationError(`${centre.name} is OUT`);
      let appointmentId: string | undefined;
      if (d.slotStart) appointmentId = book(t, { siteId: d.centreId, practitionerId: d.practitionerId, caseId, patientId: c.patientId, start: d.slotStart, reason: c.presentingComplaint }).id;
      return transition(t, caseId, 'transmitted_to_centre', 'despatch_transmit', { centreId: d.centreId, appointmentId }, { ...base, centreId: d.centreId, appointmentId, appointmentStatus: appointmentId ? 'booked' : 'unbooked' });
    }
    case 'home_visit':
    case 'second_on_call':
    case 'gp_advice': {
      if (!d.gpId) throw new ValidationError('Assign a GP');
      const out = transition(t, caseId, d.action === 'gp_advice' ? 'gp_advice' : 'home_visit', `despatch_${d.action}`, { gpId: d.gpId, handover: d.handoverNote }, { ...base, assignedGpId: d.gpId, caseType: d.action === 'gp_advice' ? 'Doctor Advice' : 'Home Visit' });
      t.insert('alerts', { id: t.id('ALT'), kind: 'home_visit', targetStaffIds: [d.gpId], caseId, message: `${d.action.replace(/_/g, ' ')} assigned: case ${c.caseNumber}`, resolved: false });
      return out;
    }
    case 'pass':
      if (!d.handoverNote?.trim()) throw new ValidationError('Verbal handover note required for Pass');
      return transition(t, caseId, 'passed', 'despatch_pass', { gpId: d.gpId, handover: d.handoverNote }, { ...base, assignedGpId: d.gpId });
  }
}

export function retriage(t: Tx, caseId: string, reason: string, confirm: boolean): OOHCase {
  t.require('case.retriage', 'case');
  if (!reason?.trim()) throw new ValidationError('Re-triage reason required');
  if (!confirm) throw new ValidationError('Confirm re-triage');
  const c = t.get('cases', caseId);
  return transition(t, caseId, 'waiting_triage', 're_triage', { reason, previousPriority: c.intakePriority }, {
    intakePriority: 'Priority Review', retriageReason: reason, triageStatus: 'not_started', lockedBy: undefined, lockedAt: undefined,
  });
}

// ---------- FR-06 Reception ----------
export function markArrived(t: Tx, caseId: string): OOHCase {
  t.require('case.arrive', 'case');
  const c = t.get('cases', caseId);
  if (c.appointmentId) {
    const a = t.get('appointments', c.appointmentId);
    if (a.status === 'booked') t.update('appointments', a.id, (x: any) => { x.status = 'arrived'; x.statusHistory.push({ status: 'arrived', at: t.now, by: t.ctx.userId }); });
  }
  t.list('alerts', (a) => a.caseId === caseId && a.kind === 'transmitted_case' && !a.resolved).forEach((a) => t.update('alerts', a.id, { resolved: true, acknowledgedBy: t.ctx.userId, acknowledgedAt: t.now }));
  return transition(t, caseId, 'arrived', 'arrived', { at: t.now });
}

export function markNonAttender(t: Tx, caseId: string) {
  t.require('case.arrive', 'case');
  const c = t.get('cases', caseId);
  if (c.appointmentId) t.update('appointments', c.appointmentId, (x: any) => { x.status = 'dna'; x.statusHistory.push({ status: 'dna', at: t.now, by: t.ctx.userId }); });
  return transition(t, caseId, 'closed', 'non_attender', {}, { caseType: 'Non-attender', outcome: 'Did not attend', closedAt: t.now });
}

// ---------- FR-07 GP consultation ----------
export function startConsultation(t: Tx, caseId: string, opts: { responsibleGpId?: string } = {}): Encounter {
  t.require('case.consult', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  const me = t.me;
  const isGp = ['ooh_gp', 'gp'].includes(t.ctx.role);
  const responsible = isGp ? t.ctx.userId : opts.responsibleGpId;
  if (!responsible) throw new ValidationError('Delegated consultation entry requires the responsible GP');
  if (!isGp && !['ooh_receptionist', 'despatcher'].includes(t.ctx.role)) throw new AccessDenied('Not permitted');
  // Req 04 scheduling domain: a GP can cover several centres but cannot be in two consultations at once.
  const busy = t.list('cases', (x) => x.id !== caseId && x.state === 'in_consultation' && x.assignedGpId === responsible);
  if (busy.length) throw new ConflictError(`${t.db.staff[responsible]?.name ?? responsible} is already in consultation on case ${busy.map((b) => b.caseNumber).join(', ')}`, ['gp_busy']);
  const encId = t.id('ENC');
  const enc: Encounter = t.insert('encounters', {
    id: encId, patientId: c.patientId, mode: 'ooh', type: c.caseType === 'Home Visit' ? 'ooh_home_visit' : c.caseType === 'Doctor Advice' ? 'ooh_advice' : 'ooh_centre',
    caseId, appointmentId: c.appointmentId, clinicianId: me.id, responsibleClinicianId: responsible, status: 'open', serviceDate: t.now, entryDate: t.now, backEntry: false,
    presentingComplaint: c.presentingComplaint,
  });
  t.insert('notes', { id: t.id('NOTE'), encounterId: encId, patientId: c.patientId, seq: 1, kind: 'original', content: {}, status: 'draft', authorId: me.id, contributors: [me.id] } as Partial<NoteVersion>);
  if (c.appointmentId) { const a = t.get('appointments', c.appointmentId); if (['arrived', 'waiting'].includes(a.status)) t.update('appointments', a.id, (x: any) => { x.status = 'in_consultation'; x.statusHistory.push({ status: 'in_consultation', at: t.now, by: t.ctx.userId }); }); }
  transition(t, caseId, 'in_consultation', 'consultation_started', { encounterId: encId, delegated: !isGp, responsibleGpId: responsible }, { encounterId: encId, assignedGpId: responsible, lockedBy: t.ctx.userId, lockedAt: t.now });
  return enc;
}

export interface CloseCaseInput {
  clinicalPriority: Priority;
  outcome: string;
  allergyStatusConfirmed: 'nkda' | 'has_allergies' | 'unknown';
  diagnosis?: Encounter['diagnosis'];
  antimicrobial?: OOHCase['antimicrobial'];
  billing?: { method: 'cash' | 'card' | 'cheque' | 'invoice' | 'gms_claim' | 'stripe_mock' | 'sumup_mock' | 'sagepay_mock'; amount: number; items?: { description: string; amount: number }[] };
}

export function closureRequirements(t: Tx, caseId: string): { billing: boolean; antimicrobial: boolean } {
  const c = t.get('cases', caseId);
  const gp = c.assignedGpId ? t.db.staff[c.assignedGpId] : undefined;
  const cover = gp?.assignments.find((a) => a.tenantId === t.ctx.tenantId)?.coverType;
  const billing = featureEnabled(t.tenant, 'billingPopupOnClosure') && (cover === 'locum' || cover === 'associate') && c.caseType !== 'Non-attender';
  const antimicrobial = featureEnabled(t.tenant, 'antimicrobial') && !!c.centreId && t.tenant.config.antimicrobialCentres.includes(c.centreId);
  return { billing, antimicrobial };
}

export function closeCase(t: Tx, caseId: string, input: CloseCaseInput): OOHCase {
  t.require('case.close', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  if (c.state !== 'in_consultation') throw new TransitionError('Case must be in consultation to close');
  const errs: string[] = [];
  if (!input.clinicalPriority) errs.push('clinical priority');
  if (input.clinicalPriority === 'Non-Triage') errs.push('Non-Triage priority prevents closing — choose an allowed clinical priority');
  if (!input.outcome?.trim()) errs.push('outcome');
  if (!input.allergyStatusConfirmed) errs.push('allergy status confirmation');
  const req = closureRequirements(t, caseId);
  if (req.antimicrobial && !input.antimicrobial) errs.push('ANTIMICROBIAL: antibiotic prescription question (centre enabled)');
  if (req.billing && !input.billing) errs.push('BILLING: locum/associate closure requires billing');
  if (errs.length) throw new ValidationError(errs.join(' | '), errs);
  if (c.encounterId) {
    const enc = t.get('encounters', c.encounterId);
    const draft = t.list('notes', (n) => n.encounterId === enc.id && n.status === 'draft');
    if (enc.responsibleClinicianId !== t.ctx.userId && !['ooh_gp', 'gp'].includes(t.ctx.role)) throw new AccessDenied('Only the responsible GP may close');
    draft.forEach((n) => {
      t.update('notes', n.id, { status: 'signed', signedBy: t.ctx.userId, signedAt: t.now, contentHash: demoHash(stableStringify(n.content)) });
    });
    t.update('encounters', enc.id, { status: 'signed', diagnosis: input.diagnosis });
    if (enc.appointmentId) { const a = t.db.appointments[enc.appointmentId]; if (a && a.status === 'in_consultation') t.update('appointments', a.id, (x: any) => { x.status = 'completed'; x.statusHistory.push({ status: 'completed', at: t.now, by: t.ctx.userId }); }); }
  }
  if (input.allergyStatusConfirmed !== 'unknown') t.update('patients', c.patientId, { allergyStatus: input.allergyStatusConfirmed });
  let billing: OOHCase['billing'] = { status: 'not_required' };
  if (input.billing) {
    const items = input.billing.items ?? [{ description: 'OOH consultation (demo fee)', amount: input.billing.amount }];
    const total = items.reduce((s, i) => s + i.amount, 0);
    const invId = t.id('INV');
    t.insert('invoices', { id: invId, patientId: c.patientId, number: `OOH-${invId}`, items, total, balance: input.billing.method === 'invoice' || input.billing.method === 'gms_claim' ? total : 0, status: input.billing.method === 'invoice' || input.billing.method === 'gms_claim' ? 'open' : 'paid', caseId, siteId: c.centreId, gpId: t.ctx.userId });
    if (!['invoice', 'gms_claim'].includes(input.billing.method)) {
      t.insert('payments', { id: t.id('PAY'), invoiceId: invId, amount: total, method: input.billing.method as any, status: 'succeeded', receiptNumber: `RCPT-${invId}`, siteId: c.centreId });
    }
    billing = { status: input.billing.method === 'gms_claim' ? 'gms_claim' : input.billing.method === 'invoice' ? 'invoiced' : 'paid', invoiceId: invId };
  }
  const out = transition(t, caseId, 'closed', 'case_closed', { outcome: input.outcome, clinicalPriority: input.clinicalPriority, antimicrobial: input.antimicrobial, billing }, {
    clinicalPriority: input.clinicalPriority, outcome: input.outcome, antimicrobial: input.antimicrobial, billing, closedAt: t.now, lockedBy: undefined, lockedAt: undefined,
  });
  queueOutcome(t, caseId);
  return out;
}

/** Save consultation without closing (AT10). */
export function saveConsultation(t: Tx, caseId: string, content: NoteVersion['content'], extra: { diagnosis?: Encounter['diagnosis']; safetyNet?: string; followUp?: string } = {}) {
  t.require('case.consult', 'case');
  const c = t.get('cases', caseId);
  assertLockOk(t, c);
  if (!c.encounterId) throw new TransitionError('Consultation not started');
  const draft = t.list('notes', (n) => n.encounterId === c.encounterId && n.status === 'draft')[0];
  if (!draft) throw new TransitionError('No draft note');
  t.update('notes', draft.id, (n: NoteVersion) => { n.content = { ...n.content, ...content }; if (!n.contributors.includes(t.ctx.userId)) n.contributors.push(t.ctx.userId); });
  t.update('encounters', c.encounterId, extra);
  event(t, c, 'consultation_saved', {});
}

/** Passed case: authorised staff document the GP consultation returned verbally, preserving provenance. */
export function documentReturnedConsultation(t: Tx, caseId: string, input: { gpId: string; summary: string; outcome: string }) {
  t.require('case.consult', 'case');
  const c = t.get('cases', caseId);
  if (c.state !== 'passed') throw new TransitionError('Only passed cases');
  if (!input.summary || !input.outcome) throw new ValidationError('Summary and outcome required');
  const encId = t.id('ENC');
  t.insert('encounters', { id: encId, patientId: c.patientId, mode: 'ooh', type: 'ooh_advice', caseId, clinicianId: t.ctx.userId, responsibleClinicianId: input.gpId, status: 'signed', serviceDate: t.now, entryDate: t.now, backEntry: false });
  t.insert('notes', { id: t.id('NOTE'), encounterId: encId, patientId: c.patientId, seq: 1, kind: 'original', content: { freeText: `[Documented by ${t.me.name} on behalf of GP ${t.db.staff[input.gpId]?.name}] ${input.summary}` }, status: 'signed', authorId: t.ctx.userId, contributors: [t.ctx.userId], signedBy: t.ctx.userId, signedAt: t.now, contentHash: demoHash(input.summary) });
  const out = transition(t, caseId, 'closed', 'returned_consultation_documented', { gpId: input.gpId, documentedBy: t.ctx.userId }, { outcome: input.outcome, encounterId: encId, closedAt: t.now });
  queueOutcome(t, caseId);
  return out;
}

// ---------- FR-11 Outcome communication ----------
export function queueOutcome(t: Tx, caseId: string) {
  const c = t.get('cases', caseId);
  if (!c.outcomeToOwnGp || c.isTest) { event(t, c, 'outcome_not_sent', { reason: c.isTest ? 'test case' : 'outcome to own GP not selected' }); return; }
  const p = t.get('patients', c.patientId);
  const surgery = p.ownGpSurgeryId ? t.db.directory[p.ownGpSurgeryId] : undefined;
  if (!surgery || surgery.communication === 'None') { event(t, c, 'outcome_not_sent', { reason: 'no surgery or communication type None' }); return; }
  const body = `  <Patient fictional="true"><Name>${xmlEscape(p.given + ' ' + p.family)}</Name><DOB>${p.dob ?? ''}</DOB></Patient>\n  <Case number="${c.caseNumber}"><Complaint>${xmlEscape(c.presentingComplaint)}</Complaint><Outcome>${xmlEscape(c.outcome ?? '')}</Outcome></Case>\n  <Recipient>${xmlEscape(surgery.name)}</Recipient>`;
  const msg = enqueue(t, {
    partner: surgery.communication === 'HL7' ? 'Healthlink' : 'Fax', messageType: 'OOH_OUTCOME', idempotencyKey: `OOH-OUTCOME-${c.id}`,
    payload: fictionalEnvelope('OOH_OUTCOME', '2.4-FICTIONAL', body, c.caseNumber), patientId: p.id, relatedEntity: { kind: 'case_outcome', id: c.id },
  });
  event(t, c, 'outcome_queued', { messageId: msg.id, route: surgery.communication });
  if (surgery.linkedTenantId) {
    // Own-GP handover to a practice on this platform: minimum necessary summary with provenance.
    const summary = `OOH ${c.caseNumber} (${c.caseType}) on ${c.closedAt ?? t.now}: complaint "${c.presentingComplaint}"; outcome "${c.outcome}". Synthetic demo.`;
    const id = t.id('TRF');
    (t.db.transfers as any)[id] = {
      id, tenantId: surgery.linkedTenantId, version: 1, createdAt: t.now, createdBy: t.ctx.userId, fromTenantId: t.ctx.tenantId, toTenantId: surgery.linkedTenantId,
      sourcePatientId: p.id, sourceCaseId: c.id, legalBasis: 'Continuity of care — own GP notification (legal basis to be validated)', summary,
      patientHint: { given: p.given, family: p.family, dob: p.dob, ihi: p.identifiers.find((i) => i.type === 'IHI')?.value },
      status: 'sent', provenance: { sourceSystem: t.tenant.name, author: t.ctx.userId, at: t.now, hash: demoHash(summary) },
    };
    t.audit('disclose', 'transfer', id, { patientId: p.id, after: { to: surgery.linkedTenantId }, reason: 'own-GP handover' });
    event(t, c, 'handover_sent', { transferId: id, toTenant: surgery.linkedTenantId });
  }
}

// ---------- Queues (FR-02) ----------
export type QueueName = 'intake_drafts' | 'nurse' | 'despatch' | 'centre' | 'gp' | 'tracking' | 'all_active' | 'closed';
export function queue(t: Tx, name: QueueName, siteId?: string): OOHCase[] {
  t.require('case.view', 'case');
  const states: Record<QueueName, CaseState[]> = {
    intake_drafts: ['draft'], nurse: ['waiting_triage', 'in_triage'], despatch: ['waiting_despatch'], centre: ['transmitted_to_centre', 'arrived'],
    gp: ['arrived', 'in_consultation', 'gp_advice', 'home_visit'], tracking: ['passed', 'gp_advice', 'home_visit'],
    all_active: ['draft', 'waiting_triage', 'in_triage', 'waiting_despatch', 'transmitted_to_centre', 'gp_advice', 'home_visit', 'passed', 'arrived', 'in_consultation'],
    closed: ['closed', 'cancelled'],
  };
  return t.list('cases', (c) => states[name].includes(c.state) && (!siteId || !c.centreId || c.centreId === siteId || !['centre', 'gp'].includes(name)))
    .sort((a, b) => PRIORITY_RANK[a.clinicalPriority ?? a.intakePriority] - PRIORITY_RANK[b.clinicalPriority ?? b.intakePriority] || a.queueEnteredAt.localeCompare(b.queueEnteredAt));
}

export function caseTimeline(t: Tx, caseId: string): CaseEvent[] {
  t.require('case.view', 'case');
  t.get('cases', caseId);
  return t.list('caseEvents', (e) => e.caseId === caseId).sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

export function addSpecialNote(t: Tx, patientId: string, note: { title: string; text: string; type: string }) {
  t.require('case.flag', 'patient');
  t.update('patients', patientId, (p: any) => { p.specialNotes.push(note); });
  t.audit('special_note', 'patient', patientId, { patientId, after: note });
}

export function waitMinutes(nowIso: string, c: OOHCase) { return Math.max(0, Math.round((Date.parse(nowIso) - Date.parse(c.queueEnteredAt)) / 60000)); }

// ---------- Mobile GP board (req 04 "Centre board", req 17 multi-centre shifts) ----------
export interface GpBoardRow {
  gpId: string; name: string; coverType?: string;
  currentShift?: { siteId: string; start: string; end: string; shiftType: string };
  nextShift?: { siteId: string; start: string; end: string; shiftType: string };
  coverageSiteIds: string[];
  inConsultation?: string; // case number
  assigned: OOHCase[]; // home visits / advice calls assigned and not yet closed
  status: 'off_duty' | 'available' | 'busy';
}

export function gpBoard(t: Tx): GpBoardRow[] {
  t.require('case.view', 'case');
  const now = t.now;
  const gps = Object.values(t.db.staff).filter((s) => s.active && s.assignments.some((a) => a.tenantId === t.ctx.tenantId && a.role === 'ooh_gp'));
  return gps.map((g): GpBoardRow => {
    const shifts = t.list('shifts', (s) => s.staffId === g.id).sort((a, b) => a.start.localeCompare(b.start));
    const current = shifts.find((s) => s.start <= now && s.end > now);
    const next = shifts.find((s) => s.start > now);
    const assignment = g.assignments.find((a) => a.tenantId === t.ctx.tenantId && a.role === 'ooh_gp');
    const active = t.list('cases', (c) => c.assignedGpId === g.id && ['gp_advice', 'home_visit', 'in_consultation', 'passed'].includes(c.state));
    const consult = active.find((c) => c.state === 'in_consultation');
    return {
      gpId: g.id, name: g.name, coverType: assignment?.coverType,
      currentShift: current && { siteId: current.siteId, start: current.start, end: current.end, shiftType: current.shiftType },
      nextShift: next && { siteId: next.siteId, start: next.start, end: next.end, shiftType: next.shiftType },
      coverageSiteIds: [...new Set([...(assignment?.siteIds ?? []), ...shifts.map((s) => s.siteId)])],
      inConsultation: consult?.caseNumber,
      assigned: active.filter((c) => c.state !== 'in_consultation'),
      status: !current ? 'off_duty' : consult ? 'busy' : 'available',
    };
  }).sort((a, b) => (a.status === 'off_duty' ? 1 : 0) - (b.status === 'off_duty' ? 1 : 0) || a.name.localeCompare(b.name));
}
