/*
 * Diary-based scheduling (req 04 Appointments, waiting lists and queues; req 05 bloods).
 *
 * Diary kinds: named clinician, shared practice (pooled staff), resource clinic, bloods clinic, treatment centre.
 * Rules implemented here come from req 04-FR-05 and the "Scheduling domain" section:
 *  - a diary owns availability, not clinical ownership;
 *  - a pooled slot becomes assigned to a person only by explicit allocation;
 *  - a clinician can cover several sites but can never be in two bookings at once (checked across ALL sites);
 *  - reservation is atomic (each call runs in one platform transaction);
 *  - a bloods appointment is not a laboratory order; booking before the order exists is allowed and flagged.
 * Capacity numbers are configurable demo values, not national standards.
 */
import type { Appointment, Diary, DiaryKind, WaitlistEntry } from '../types';
import { addMinutes, overlaps, type Tx } from '../platform';
import { ConflictError, TransitionError, ValidationError } from '../policy';
import { book as bookCentre } from './diary';

export const ACTIVE_APPT: Appointment['status'][] = ['booked', 'arrived', 'waiting', 'in_consultation'];

export const DIARY_KIND_LABEL: Record<DiaryKind, string> = {
  named_clinician: 'Named clinician',
  shared_practice: 'Shared practice pool',
  resource_clinic: 'Resource clinic',
  bloods: 'Bloods clinic',
  treatment_centre: 'Treatment centre',
};

export function listDiaries(t: Tx, filter: { siteId?: string; kind?: DiaryKind } = {}): Diary[] {
  t.require('diary.view', 'diary');
  return t.list('diaries', (d) => d.active && (!filter.siteId || d.siteId === filter.siteId) && (!filter.kind || d.kind === filter.kind))
    .sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
}

/** Everything that stops a clinician taking a booking at this time, across every site in the tenant. */
export function clinicianConflicts(t: Tx, staffId: string, start: string, end: string, ignoreApptId?: string): string[] {
  const out: string[] = [];
  const appts = t.list('appointments', (a) => a.id !== ignoreApptId && a.practitionerId === staffId && ACTIVE_APPT.includes(a.status) && overlaps(a.start, a.end, start, end));
  for (const a of appts) out.push(`${t.db.staff[staffId]?.name ?? staffId} is already booked at ${t.db.sites[a.siteId]?.name ?? a.siteId} (${a.id})`);
  const blocks = t.list('blocks', (b) => b.active && b.practitionerId === staffId && overlaps(b.start, b.end, start, end));
  for (const b of blocks) out.push(`${t.db.staff[staffId]?.name ?? staffId} is blocked: ${b.reason}`);
  return out;
}

export interface DiarySlot {
  start: string; end: string; sessionId: string;
  capacity: number; used: number;
  status: 'free' | 'full' | 'blocked';
  appointmentIds: string[];
  /** shared_practice only: pool members free at this time */
  freeStaffIds?: string[];
}

function capacityAt(t: Tx, d: Diary, start: string, end: string, ignoreApptId?: string): { capacity: number; used: number; appts: Appointment[]; freeStaffIds?: string[]; blocked: boolean } {
  const appts = t.list('appointments', (a) => a.id !== ignoreApptId && a.diaryId === d.id && ACTIVE_APPT.includes(a.status) && overlaps(a.start, a.end, start, end));
  const siteBlocked = t.list('blocks', (b) => b.active && b.siteId === d.siteId && !b.practitionerId && overlaps(b.start, b.end, start, end)).length > 0;
  switch (d.kind) {
    case 'named_clinician': {
      const busy = clinicianConflicts(t, d.practitionerId!, start, end, ignoreApptId);
      const blocked = siteBlocked || t.list('blocks', (b) => b.active && b.practitionerId === d.practitionerId && overlaps(b.start, b.end, start, end)).length > 0;
      // A booking elsewhere (another site or diary) also uses this clinician's time.
      return { capacity: 1, used: busy.length ? 1 : 0, appts, blocked };
    }
    case 'shared_practice': {
      const pool = d.poolStaffIds ?? [];
      const free = pool.filter((s) => clinicianConflicts(t, s, start, end, ignoreApptId).length === 0);
      const unassigned = appts.filter((a) => !a.practitionerId).length;
      return { capacity: pool.length, used: pool.length - Math.max(0, free.length - unassigned), appts, freeStaffIds: free, blocked: siteBlocked };
    }
    default:
      return { capacity: d.capacityPerSlot ?? 1, used: appts.length, appts, blocked: siteBlocked };
  }
}

export function diarySlots(t: Tx, diaryId: string, date: string): DiarySlot[] {
  t.require('diary.view', 'diary');
  const d = t.get('diaries', diaryId);
  const sessions = t.list('sessions', (s) => s.diaryId === diaryId && s.date === date && !s.cancelled);
  const out: DiarySlot[] = [];
  for (const s of sessions) {
    for (let st = s.start; st < s.end; st = addMinutes(st, s.slotMinutes)) {
      const en = addMinutes(st, s.slotMinutes);
      const c = capacityAt(t, d, st, en);
      out.push({ start: st, end: en, sessionId: s.id, capacity: c.capacity, used: c.used, appointmentIds: c.appts.map((a) => a.id), freeStaffIds: c.freeStaffIds,
        status: c.blocked ? 'blocked' : c.used >= c.capacity ? 'full' : 'free' });
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start));
}

/** Search free slots across diaries (SCH-04). */
export function findFreeSlots(t: Tx, q: { siteId?: string; kind?: DiaryKind; appointmentType?: string; practitionerId?: string; from: string; days?: number; limit?: number }) {
  const diaries = listDiaries(t, { siteId: q.siteId, kind: q.kind }).filter((d) => d.kind !== 'treatment_centre' &&
    (!q.appointmentType || d.appointmentTypes.includes(q.appointmentType)) &&
    (!q.practitionerId || d.practitionerId === q.practitionerId || d.poolStaffIds?.includes(q.practitionerId)));
  const res: { diary: Diary; slot: DiarySlot }[] = [];
  for (let i = 0; i < (q.days ?? 14) && res.length < (q.limit ?? 20); i++) {
    const date = addMinutes(q.from, i * 1440).slice(0, 10);
    for (const d of diaries) for (const s of diarySlots(t, d.id, date)) {
      if (s.status === 'free' && s.start >= q.from && (!q.practitionerId || d.kind !== 'shared_practice' || s.freeStaffIds?.includes(q.practitionerId))) res.push({ diary: d, slot: s });
    }
  }
  return res.sort((a, b) => a.slot.start.localeCompare(b.slot.start)).slice(0, q.limit ?? 20);
}

export interface DiaryBookInput {
  diaryId: string; start: string; durationMinutes?: number; patientId: string; appointmentType: string;
  practitionerId?: string; clinicianPreference?: string; reason?: string; orderIds?: string[];
  bookingSource?: Appointment['bookingSource']; mode?: Appointment['mode'];
}

export function diaryConflicts(t: Tx, input: DiaryBookInput, ignoreApptId?: string): string[] {
  const d = t.get('diaries', input.diaryId);
  const site = t.get('sites', d.siteId);
  const c: string[] = [];
  const session = t.list('sessions', (s) => s.diaryId === d.id && !s.cancelled && s.start <= input.start);
  const slotLen = session[0]?.slotMinutes ?? 10;
  const end = addMinutes(input.start, input.durationMinutes ?? slotLen);
  if (!d.active) c.push('Diary is not active');
  if (input.start < t.now) c.push('This time has already passed');
  if (site.status === 'out') c.push(`${site.name} is closed`);
  if (!d.appointmentTypes.includes(input.appointmentType)) c.push(`${d.name} does not offer "${input.appointmentType}"`);
  if (!session.some((s) => s.end >= end)) c.push('No open session covers this time in this diary');
  const cap = capacityAt(t, d, input.start, end, ignoreApptId);
  if (cap.blocked) c.push('This time is blocked');
  if (d.kind === 'named_clinician') {
    c.push(...clinicianConflicts(t, d.practitionerId!, input.start, end, ignoreApptId));
  } else if (d.kind === 'shared_practice') {
    if (input.practitionerId) {
      if (!d.poolStaffIds?.includes(input.practitionerId)) c.push('Chosen clinician is not in this pool');
      else c.push(...clinicianConflicts(t, input.practitionerId, input.start, end, ignoreApptId));
    } else if (cap.used >= cap.capacity) c.push('No pool clinician is free at this time');
  } else if (cap.used >= cap.capacity) {
    c.push(`Clinic capacity (${cap.capacity} per slot) is full`);
  }
  const pc = t.list('appointments', (a) => a.id !== ignoreApptId && a.patientId === input.patientId && ACTIVE_APPT.includes(a.status) && overlaps(a.start, a.end, input.start, end));
  if (pc.length) c.push(`Patient already has an overlapping appointment (${pc.map((a) => a.id).join(', ')})`);
  return [...new Set(c)];
}

export function bookInDiary(t: Tx, input: DiaryBookInput): Appointment {
  t.require('diary.book', 'appointment');
  const d = t.get('diaries', input.diaryId);
  if (d.kind === 'treatment_centre') {
    return bookCentre(t, { siteId: d.siteId, practitionerId: input.practitionerId, patientId: input.patientId, start: input.start, durationMinutes: input.durationMinutes, reason: input.reason });
  }
  const p = t.get('patients', input.patientId);
  if (p.status === 'merged') throw new ValidationError('Patient record was merged; book against the surviving record');
  if (!input.appointmentType) throw new ValidationError('Appointment type is required', ['appointmentType']);
  const conflicts = diaryConflicts(t, input);
  if (conflicts.length) throw new ConflictError(conflicts.join(' | '), conflicts);
  for (const o of input.orderIds ?? []) checkOrderLink(t, input.patientId, o);
  const session = t.list('sessions', (s) => s.diaryId === d.id && !s.cancelled && s.start <= input.start && s.end > input.start)[0];
  const id = t.id('APT');
  const practitionerId = d.kind === 'named_clinician' ? d.practitionerId : d.kind === 'shared_practice' ? input.practitionerId : undefined;
  const appt: Appointment = t.insert('appointments', {
    id, siteId: d.siteId, diaryId: d.id, sessionId: session?.id, appointmentType: input.appointmentType, practitionerId,
    clinicianPreference: input.clinicianPreference, patientId: input.patientId, start: input.start,
    end: addMinutes(input.start, input.durationMinutes ?? session?.slotMinutes ?? 10), status: 'booked', reason: input.reason,
    mode: input.mode ?? 'face_to_face', bookingSource: input.bookingSource ?? 'reception', orderIds: input.orderIds ?? [],
    statusHistory: [{ status: 'booked', at: t.now, by: t.ctx.userId }],
  });
  t.audit('book', 'appointment', id, { patientId: input.patientId, after: { diaryId: d.id, start: appt.start, practitionerId, appointmentType: input.appointmentType } });
  return appt;
}

/** Pooled booking → named clinician (req 04: "A pooled slot becomes assigned only by approved allocation"). */
export function allocateClinician(t: Tx, apptId: string, staffId: string): Appointment {
  t.require('diary.book', 'appointment');
  const a = t.get('appointments', apptId);
  if (!ACTIVE_APPT.includes(a.status)) throw new TransitionError(`Cannot allocate a ${a.status} appointment`);
  const d = a.diaryId ? t.get('diaries', a.diaryId) : undefined;
  if (!d || d.kind !== 'shared_practice') throw new ValidationError('Only pooled bookings are allocated; named diaries already have a clinician');
  if (!d.poolStaffIds?.includes(staffId)) throw new ValidationError('Clinician is not in this pool');
  const c = clinicianConflicts(t, staffId, a.start, a.end, apptId);
  if (c.length) throw new ConflictError(c.join(' | '), c);
  t.update('appointments', apptId, { practitionerId: staffId });
  t.audit('allocate', 'appointment', apptId, { patientId: a.patientId, before: a.practitionerId ?? null, after: staffId });
  return t.get('appointments', apptId);
}

function checkOrderLink(t: Tx, patientId: string, orderId: string) {
  const o = t.get('orders', orderId);
  if (o.patientId !== patientId) throw new ValidationError('Order belongs to a different patient');
  if (o.category !== 'lab') throw new ValidationError('Only laboratory orders can be linked to a bloods appointment');
  if (o.status === 'cancelled') throw new ValidationError('Order is cancelled');
}

export function linkOrder(t: Tx, apptId: string, orderId: string) {
  t.require('diary.book', 'appointment');
  const a = t.get('appointments', apptId);
  if (!a.patientId) throw new ValidationError('Appointment has no patient');
  checkOrderLink(t, a.patientId, orderId);
  if (a.orderIds?.includes(orderId)) return a;
  t.update('appointments', apptId, (x: Appointment) => { x.orderIds = [...(x.orderIds ?? []), orderId]; });
  t.audit('link_order', 'appointment', apptId, { patientId: a.patientId, after: orderId });
  return t.get('appointments', apptId);
}

/** BLD-01: bloods appointment booked before an authorised order exists shows "order missing". */
export function orderMissing(t: Tx, a: Appointment): boolean {
  if (!a.diaryId || t.db.diaries[a.diaryId]?.kind !== 'bloods') return false;
  return !(a.orderIds ?? []).some((o) => t.db.orders[o] && t.db.orders[o].status !== 'cancelled');
}

export function openLabOrders(t: Tx, patientId: string) {
  return t.list('orders', (o) => o.patientId === patientId && o.category === 'lab' && ['ordered'].includes(o.status));
}

/** Arrival board for a site and day: booked + walk-ins, with waiting time from actual arrival (req 04-FR-05). */
export function arrivalBoard(t: Tx, siteId: string, date: string) {
  t.require('diary.view', 'appointment');
  return t.list('appointments', (a) => a.siteId === siteId && a.start.slice(0, 10) === date && a.status !== 'cancelled')
    .sort((a, b) => a.start.localeCompare(b.start));
}

export function markArrived(t: Tx, apptId: string) {
  t.requireAny(['diary.book', 'case.arrive'], 'appointment');
  const a = t.get('appointments', apptId);
  if (a.status !== 'booked') throw new TransitionError(`Cannot mark ${a.status} appointment as arrived`);
  t.update('appointments', apptId, (x: Appointment) => { x.status = 'arrived'; x.arrivedAt = t.now; x.statusHistory.push({ status: 'arrived', at: t.now, by: t.ctx.userId }); });
  t.audit('status', 'appointment', apptId, { patientId: a.patientId, before: a.status, after: 'arrived' });
}

// ---------- Waiting list (req 04-FR-02 / FR-04) ----------
export interface WaitlistInput { patientId: string; siteId: string; appointmentType: string; diaryId?: string; preferredClinicianId?: string; priority?: WaitlistEntry['priority']; earliest: string; latest?: string; notes?: string }

export function addToWaitlist(t: Tx, i: WaitlistInput): WaitlistEntry {
  t.require('waitlist.manage', 'waitlist');
  if (i.priority && i.priority !== 'routine') t.require('waitlist.prioritise', 'waitlist');
  if (i.latest && i.latest < i.earliest) throw new ValidationError('Latest acceptable date is before the earliest date');
  t.get('patients', i.patientId);
  const id = t.id('WL');
  const e = t.insert('waitlist', { id, ...i, priority: i.priority ?? 'routine', status: 'waiting', history: [{ status: 'waiting', at: t.now, by: t.ctx.userId }] });
  t.audit('create', 'waitlist', id, { patientId: i.patientId, after: { appointmentType: i.appointmentType, priority: e.priority } });
  return e;
}

export function setWaitlistPriority(t: Tx, entryId: string, priority: WaitlistEntry['priority'], reason: string) {
  t.require('waitlist.prioritise', 'waitlist');
  if (!reason?.trim()) throw new ValidationError('A reason is required to change priority');
  const e = t.get('waitlist', entryId);
  t.update('waitlist', entryId, { priority });
  t.audit('priority', 'waitlist', entryId, { patientId: e.patientId, before: e.priority, after: priority, reason });
}

const PRIORITY_ORDER = { urgent: 0, soon: 1, routine: 2 } as const;

/** Candidates for a freed slot: matching type/site, date window, ordered by priority then request date. */
export function waitlistCandidates(t: Tx, diaryId: string, start: string) {
  t.require('waitlist.manage', 'waitlist');
  const d = t.get('diaries', diaryId);
  const day = start.slice(0, 10);
  return t.list('waitlist', (e) => e.status === 'waiting' && e.siteId === d.siteId && d.appointmentTypes.includes(e.appointmentType) &&
    (!e.diaryId || e.diaryId === diaryId) && e.earliest <= day && (!e.latest || e.latest >= day))
    .sort((a, b) => PRIORITY_ORDER[a.priority] - PRIORITY_ORDER[b.priority] || a.createdAt.localeCompare(b.createdAt));
}

/** Offer a slot. Any other live offer for the same diary slot is expired atomically (req 04 acceptance). */
export function offerSlot(t: Tx, entryId: string, diaryId: string, start: string, expiresInHours = 24) {
  t.require('waitlist.manage', 'waitlist');
  const e = t.get('waitlist', entryId);
  if (e.status !== 'waiting') throw new TransitionError(`Entry is ${e.status}, not waiting`);
  for (const other of t.list('waitlist', (x) => x.status === 'offered' && x.offer?.diaryId === diaryId && x.offer.start === start)) {
    t.update('waitlist', other.id, (x: WaitlistEntry) => { x.status = 'waiting'; x.offer = undefined; x.history.push({ status: 'expired', at: t.now, by: t.ctx.userId, reason: `Slot offered to ${entryId}` }, { status: 'waiting', at: t.now, by: t.ctx.userId }); });
    t.audit('offer_withdrawn', 'waitlist', other.id, { patientId: other.patientId, reason: `Slot offered to ${entryId}` });
  }
  t.update('waitlist', entryId, (x: WaitlistEntry) => { x.status = 'offered'; x.offer = { start, diaryId, expiresAt: addMinutes(t.now, expiresInHours * 60) }; x.history.push({ status: 'offered', at: t.now, by: t.ctx.userId }); });
  t.audit('offer', 'waitlist', entryId, { patientId: e.patientId, after: { diaryId, start } });
  return t.get('waitlist', entryId);
}

export function respondToOffer(t: Tx, entryId: string, accept: boolean, reason?: string) {
  t.require('waitlist.manage', 'waitlist');
  const e = t.get('waitlist', entryId);
  if (e.status !== 'offered' || !e.offer) throw new TransitionError('No live offer on this entry');
  if (e.offer.expiresAt < t.now) throw new TransitionError('Offer has expired');
  if (!accept) {
    t.update('waitlist', entryId, (x: WaitlistEntry) => { x.status = 'waiting'; x.offer = undefined; x.history.push({ status: 'waiting', at: t.now, by: t.ctx.userId, reason: reason ?? 'Offer declined' }); });
    t.audit('offer_declined', 'waitlist', entryId, { patientId: e.patientId, reason });
    return undefined;
  }
  const appt = bookInDiary(t, { diaryId: e.offer.diaryId, start: e.offer.start, patientId: e.patientId, appointmentType: e.appointmentType, practitionerId: e.preferredClinicianId && t.db.diaries[e.offer.diaryId]?.poolStaffIds?.includes(e.preferredClinicianId) ? e.preferredClinicianId : undefined, bookingSource: 'waitlist', reason: e.notes });
  t.update('waitlist', entryId, (x: WaitlistEntry) => { x.status = 'booked'; x.appointmentId = appt.id; x.history.push({ status: 'booked', at: t.now, by: t.ctx.userId }); });
  t.audit('offer_accepted', 'waitlist', entryId, { patientId: e.patientId, after: appt.id });
  return appt;
}

export function removeFromWaitlist(t: Tx, entryId: string, reason: string) {
  t.require('waitlist.manage', 'waitlist');
  if (!reason?.trim()) throw new ValidationError('Removal reason required');
  const e = t.get('waitlist', entryId);
  if (e.status === 'booked' || e.status === 'removed') throw new TransitionError(`Entry is already ${e.status}`);
  t.update('waitlist', entryId, (x: WaitlistEntry) => { x.status = 'removed'; x.offer = undefined; x.history.push({ status: 'removed', at: t.now, by: t.ctx.userId, reason }); });
  t.audit('remove', 'waitlist', entryId, { patientId: e.patientId, reason });
}

/** Expire offers past their expiry (run on read in the demo; a scheduler in production). */
export function expireOffers(t: Tx) {
  for (const e of t.list('waitlist', (x) => x.status === 'offered' && !!x.offer && x.offer.expiresAt < t.now)) {
    t.update('waitlist', e.id, (x: WaitlistEntry) => { x.status = 'waiting'; x.offer = undefined; x.history.push({ status: 'expired', at: t.now, by: 'system' }, { status: 'waiting', at: t.now, by: 'system' }); });
  }
}
