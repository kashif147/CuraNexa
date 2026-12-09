/*
 * Shared diary for practice and OOH centres. PMS-03 (RFC S.1.9, AW-21-07…AW-22-09), FR-04, FR-06.
 * Conflict rules (proposed safeguards): no practitioner overlap, no patient overlap, no booking into
 * blocked/closed/cancelled time, single vs multiple centre diary mode, audited override where policy permits.
 */
import type { Appointment, AppointmentStatus, DiaryBlock, DiarySession } from '../types';
import { addMinutes, overlaps, type Tx } from '../platform';
import { ConflictError, TransitionError, ValidationError } from '../policy';

const ACTIVE: AppointmentStatus[] = ['booked', 'arrived', 'waiting', 'in_consultation'];

export interface Slot { start: string; end: string; sessionId: string; practitionerId?: string; status: 'free' | 'booked' | 'blocked' | 'full'; appointmentIds: string[] }

export function slotsFor(t: Tx, siteId: string, date: string, practitionerId?: string): Slot[] {
  t.require('diary.view', 'diary');
  const site = t.get('sites', siteId);
  const sessions = t.list('sessions', (s) => s.siteId === siteId && s.date === date && !s.cancelled && (!practitionerId || !s.practitionerId || s.practitionerId === practitionerId));
  const out: Slot[] = [];
  for (const s of sessions) {
    for (let st = s.start; st < s.end; st = addMinutes(st, s.slotMinutes)) {
      const en = addMinutes(st, s.slotMinutes);
      const pid = s.practitionerId ?? practitionerId;
      const appts = t.list('appointments', (a) => a.siteId === siteId && ACTIVE.includes(a.status) && overlaps(a.start, a.end, st, en) && (site.diaryMode === 'single' || !pid || a.practitionerId === pid));
      const blocked = t.list('blocks', (b) => b.active && b.siteId === siteId && overlaps(b.start, b.end, st, en) && (!b.practitionerId || b.practitionerId === pid));
      const cap = site.diaryMode === 'single' ? (site.capacity ?? 1) : 1;
      out.push({ start: st, end: en, sessionId: s.id, practitionerId: pid, appointmentIds: appts.map((a) => a.id), status: blocked.length ? 'blocked' : appts.length >= cap ? (cap > 1 ? 'full' : 'booked') : 'free' });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

export function nextAvailable(t: Tx, siteId: string, practitionerId: string | undefined, fromIso: string, days = 14): Slot | undefined {
  for (let d = 0; d < days; d++) {
    const date = addMinutes(fromIso, d * 1440).slice(0, 10);
    const s = slotsFor(t, siteId, date, practitionerId).find((x) => x.status === 'free' && x.start >= fromIso);
    if (s) return s;
  }
  return undefined;
}

export interface BookInput {
  siteId: string; practitionerId?: string; patientId?: string; caseId?: string; start: string; durationMinutes?: number;
  reason?: string; privateComment?: string; mode?: Appointment['mode']; overrideReason?: string; walkIn?: boolean; allowOutsideSession?: boolean;
}

export function checkConflicts(t: Tx, input: BookInput, ignoreId?: string): string[] {
  const site = t.get('sites', input.siteId);
  const end = addMinutes(input.start, input.durationMinutes ?? 10);
  const c: string[] = [];
  if (site.status === 'out') c.push(`Centre/site ${site.name} is OUT — booking not permitted (refer to despatch)`);
  if (site.kind === 'treatment_centre' && site.diaryMode === 'multiple' && !input.practitionerId) c.push('Multiple diary mode requires an individual GP');
  const session = t.list('sessions', (s) => s.siteId === input.siteId && s.start <= input.start && s.end >= end && (!s.practitionerId || s.practitionerId === input.practitionerId));
  const cancelledSession = t.list('sessions', (s) => s.cancelled && s.siteId === input.siteId && s.start <= input.start && s.end >= end && (!s.practitionerId || s.practitionerId === input.practitionerId));
  if (cancelledSession.length && !session.some((s) => !s.cancelled)) c.push('Appointment list has been cancelled — booking not allowed');
  else if (!input.walkIn && !input.allowOutsideSession && !session.some((s) => !s.cancelled)) c.push('No open session/rota covers this time');
  const blocks = t.list('blocks', (b) => b.active && b.siteId === input.siteId && overlaps(b.start, b.end, input.start, end) && (!b.practitionerId || b.practitionerId === input.practitionerId));
  if (blocks.length) c.push(`Time is blocked (${blocks.map((b) => b.reason).join('; ')})`);
  const active = t.list('appointments', (a) => a.id !== ignoreId && ACTIVE.includes(a.status) && overlaps(a.start, a.end, input.start, end));
  if (input.practitionerId && site.diaryMode !== 'single') {
    const clash = active.filter((a) => a.practitionerId === input.practitionerId);
    if (clash.length) c.push(`Practitioner already booked ${clash.map((a) => a.id).join(', ')}`);
  }
  if (site.diaryMode === 'single') {
    const atSite = active.filter((a) => a.siteId === input.siteId);
    if (atSite.length >= (site.capacity ?? 1)) c.push(`Centre capacity (${site.capacity}) reached for this slot`);
  }
  if (input.patientId) {
    const pc = active.filter((a) => a.patientId === input.patientId);
    if (pc.length) c.push(`Patient already has an overlapping appointment ${pc.map((a) => a.id).join(', ')}`);
  }
  return c;
}

export function book(t: Tx, input: BookInput): Appointment {
  t.require('diary.book', 'appointment');
  if (!input.patientId && !input.caseId) throw new ValidationError('Patient or case required');
  if (input.patientId) { const p = t.get('patients', input.patientId); if (p.status === 'merged') throw new ValidationError('Patient record was merged; book against survivor'); }
  const conflicts = checkConflicts(t, input);
  if (conflicts.length) {
    const overridable = conflicts.every((c) => c.startsWith('Practitioner already booked') || c.startsWith('Patient already has') || c.startsWith('No open session'));
    if (!input.overrideReason || !overridable) throw new ConflictError(conflicts.join(' | '), conflicts);
    if (!t.tenant.config.allowDiaryOverride) throw new ConflictError('Diary override not permitted by tenant policy: ' + conflicts.join(' | '), conflicts);
    t.require('diary.override', 'appointment');
  }
  const id = t.id('APT');
  const appt: Appointment = t.insert('appointments', {
    id, siteId: input.siteId, practitionerId: input.practitionerId, patientId: input.patientId, caseId: input.caseId,
    start: input.start, end: addMinutes(input.start, input.durationMinutes ?? 10), status: input.walkIn ? 'arrived' : 'booked',
    reason: input.reason, privateComment: input.privateComment, mode: input.mode ?? 'face_to_face', walkIn: input.walkIn,
    overrideReason: conflicts.length ? input.overrideReason : undefined,
    statusHistory: [{ status: input.walkIn ? 'arrived' : 'booked', at: t.now, by: t.ctx.userId }],
  });
  t.audit(conflicts.length ? 'book_override' : 'book', 'appointment', id, { patientId: input.patientId, reason: conflicts.length ? `${input.overrideReason} [${conflicts.join('; ')}]` : undefined, after: { start: appt.start, siteId: appt.siteId, practitionerId: appt.practitionerId } });
  return appt;
}

const APPT_TRANSITIONS: Record<AppointmentStatus, AppointmentStatus[]> = {
  booked: ['arrived', 'dna', 'cancelled'],
  arrived: ['waiting', 'in_consultation', 'cancelled'],
  waiting: ['in_consultation', 'cancelled'],
  in_consultation: ['completed'],
  completed: [],
  dna: ['booked'],
  cancelled: [],
};

export function setAppointmentStatus(t: Tx, apptId: string, status: AppointmentStatus, reason?: string) {
  const a = t.get('appointments', apptId);
  if (status === 'cancelled' || status === 'dna' || status === 'arrived' || status === 'waiting') {
    t.requireAny(['diary.book', 'case.arrive'], 'appointment');
  } else t.requireAny(['encounter.create', 'case.consult'], 'appointment');
  if (!APPT_TRANSITIONS[a.status].includes(status)) throw new TransitionError(`Appointment cannot move ${a.status} → ${status}`);
  if (status === 'cancelled' && !reason) throw new ValidationError('Cancellation reason required');
  t.update('appointments', apptId, (x: Appointment) => { x.status = status; x.statusHistory.push({ status, at: t.now, by: t.ctx.userId }); });
  t.audit('status', 'appointment', apptId, { patientId: a.patientId, before: a.status, after: status, reason });
}

export function reschedule(t: Tx, apptId: string, newStart: string, practitionerId?: string, overrideReason?: string): Appointment {
  t.require('diary.book', 'appointment');
  const a = t.get('appointments', apptId);
  if (!['booked'].includes(a.status)) throw new TransitionError('Only booked appointments can be rescheduled');
  const dur = (new Date(a.end).getTime() - new Date(a.start).getTime()) / 60000;
  const conflicts = checkConflicts(t, { siteId: a.siteId, practitionerId: practitionerId ?? a.practitionerId, patientId: a.patientId, start: newStart, durationMinutes: dur }, apptId);
  if (conflicts.length && !overrideReason) throw new ConflictError(conflicts.join(' | '), conflicts);
  setAppointmentStatus(t, apptId, 'cancelled', `Rescheduled to ${newStart}`);
  const n = book(t, { siteId: a.siteId, practitionerId: practitionerId ?? a.practitionerId, patientId: a.patientId, caseId: a.caseId, start: newStart, durationMinutes: dur, reason: a.reason, mode: a.mode, overrideReason });
  t.update('appointments', n.id, { rescheduledFrom: apptId });
  if (a.caseId) t.update('cases', a.caseId, { appointmentId: n.id });
  return t.get('appointments', n.id);
}

export function walkIn(t: Tx, siteId: string, patientId: string, practitionerId: string | undefined, reason: string) {
  return book(t, { siteId, patientId, practitionerId, start: t.now, durationMinutes: 10, reason, walkIn: true, overrideReason: 'walk-in' });
}

export function createSession(t: Tx, s: Omit<DiarySession, keyof import('../types').Base | 'cancelled'>) {
  t.require('diary.edit_sessions', 'session');
  if (s.end <= s.start) throw new ValidationError('Session end must be after start');
  const id = t.id('SES');
  const rec = t.insert('sessions', { id, ...s, cancelled: false });
  t.audit('create', 'session', id, { after: s });
  return rec as DiarySession;
}

export function cancelSession(t: Tx, sessionId: string, reason: string) {
  t.require('diary.edit_sessions', 'session');
  t.update('sessions', sessionId, { cancelled: true });
  t.audit('cancel', 'session', sessionId, { reason });
}

// ---------- Blocks (FR-04: receptionist requests, despatcher approves; default 10 min) ----------
export interface BlockInput { siteId: string; practitionerId?: string; start: string; end?: string; reason: string; comments?: string; wholeCentre?: boolean }

function validateBlock(t: Tx, b: BlockInput) {
  if (!b.reason?.trim()) throw new ValidationError('Block reason required');
  const end = b.end ?? addMinutes(b.start, 10);
  if (end <= b.start) throw new ValidationError('Block end must be after start');
  const site = t.get('sites', b.siteId);
  if (!b.wholeCentre && !b.practitionerId && site.kind === 'treatment_centre') throw new ValidationError('Individual GP required for a partial block');
  return end;
}

export function requestBlock(t: Tx, b: BlockInput) {
  t.require('diary.block_request', 'block_request');
  const end = validateBlock(t, b);
  const id = t.id('BRQ');
  const r = t.insert('blockRequests', { id, siteId: b.siteId, practitionerId: b.practitionerId, start: b.start, end, reason: b.reason, status: 'requested' });
  t.insert('alerts', { id: t.id('ALT'), kind: 'block_request', targetStaffIds: [], targetRole: 'despatcher', message: `Block request ${id}: ${b.reason}`, resolved: false });
  t.audit('create', 'block_request', id, { after: b });
  return r;
}

export function decideBlock(t: Tx, requestId: string, approve: boolean, reason?: string) {
  t.require('diary.block_approve', 'block_request');
  const r = t.get('blockRequests', requestId);
  if (r.status !== 'requested') throw new TransitionError('Request already decided');
  let blockId: string | undefined;
  if (approve) blockId = createBlockInternal(t, { siteId: r.siteId, practitionerId: r.practitionerId, start: r.start, end: r.end, reason: r.reason, wholeCentre: !r.practitionerId }).id;
  else if (!reason) throw new ValidationError('Rejection reason required');
  t.update('blockRequests', requestId, { status: approve ? 'approved' : 'rejected', decidedBy: t.ctx.userId, decisionReason: reason, blockId });
  t.list('alerts', (a) => a.kind === 'block_request' && a.message.includes(requestId)).forEach((a) => t.update('alerts', a.id, { resolved: true }));
  t.audit(approve ? 'approve' : 'reject', 'block_request', requestId, { reason });
}

function createBlockInternal(t: Tx, b: BlockInput): DiaryBlock {
  const end = validateBlock(t, b);
  const id = t.id('BLK');
  const rec = t.insert('blocks', { id, siteId: b.siteId, practitionerId: b.practitionerId, start: b.start, end, reason: b.reason, comments: b.comments, active: true });
  t.audit('create', 'block', id, { after: b });
  return rec;
}

export function createBlock(t: Tx, b: BlockInput) {
  t.require('diary.block_approve', 'block');
  return createBlockInternal(t, b);
}

export function unblock(t: Tx, blockId: string, reason: string) {
  t.require('diary.block_approve', 'block');
  t.update('blocks', blockId, { active: false });
  t.audit('unblock', 'block', blockId, { reason });
}

// ---------- Reports ----------
export function dnaReport(t: Tx, from: string, to: string, minCount: number) {
  t.require('report.view', 'appointment');
  const counts: Record<string, number> = {};
  t.list('appointments', (a) => a.status === 'dna' && a.start >= from && a.start <= to && !!a.patientId).forEach((a) => { counts[a.patientId!] = (counts[a.patientId!] ?? 0) + 1; });
  return Object.entries(counts).filter(([, n]) => n >= minCount).map(([patientId, n]) => ({ patientId, count: n }));
}

export function appointmentList(t: Tx, practitionerIds: string[], from: string, to: string) {
  t.require('diary.view', 'appointment');
  return t.list('appointments', (a) => (!practitionerIds.length || practitionerIds.includes(a.practitionerId ?? '')) && a.start >= from && a.start <= to)
    .sort((a, b) => a.start.localeCompare(b.start));
}
