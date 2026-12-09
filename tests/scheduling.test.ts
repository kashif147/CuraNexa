import { makePlatform, ctx, T, U } from './helpers';
import {
  addToWaitlist, allocateClinician, bookInDiary, diarySlots, linkOrder, listDiaries, offerSlot, orderMissing, respondToOffer, waitlistCandidates,
} from '../src/domain/services/scheduling';
import type { Platform } from '../src/domain/platform';

const DAY = '2026-12-10'; // Thursday
const recep = ctx(U.recep, T.riverside, 'receptionist');

function diary(p: Platform, pred: (d: any) => boolean) { return Object.values(p.db.diaries).find(pred)!; }
function freePatients(p: Platform, n: number) {
  const busy = new Set(Object.values(p.db.appointments).filter((a) => a.start.startsWith(DAY)).map((a) => a.patientId));
  return Object.values(p.db.patients).filter((x) => x.tenantId === T.riverside && x.status === 'active' && !busy.has(x.id)).slice(0, n).map((x) => x.id);
}

describe('Diaries (req 04, 05)', () => {
  test('[04-FR-01] every diary kind exists for Riverside and OOH centres', () => {
    const { p } = makePlatform();
    const kinds = new Set(p.read(recep, (t) => listDiaries(t)).map((d) => d.kind));
    expect([...kinds].sort()).toEqual(['bloods', 'named_clinician', 'resource_clinic', 'shared_practice']);
    expect(Object.values(p.db.diaries).some((d) => d.tenantId === T.shannondoc && d.kind === 'treatment_centre')).toBe(true);
  });

  test('[04-AT-01][SCH-04] named GP and any-nurse pool booked at the same time; second booking for the same GP rejected', () => {
    const { p } = makePlatform();
    const gpDiary = diary(p, (d) => d.practitionerId === U.gpA);
    const pool = diary(p, (d) => d.kind === 'shared_practice' && d.tenantId === T.riverside);
    const slot = p.read(recep, (t) => diarySlots(t, gpDiary.id, DAY)).find((s) => s.status === 'free' && s.start >= `${DAY}T09:00` && s.start < `${DAY}T12:00`)!;
    const [a, b, c] = freePatients(p, 3);
    p.tx(recep, (t) => bookInDiary(t, { diaryId: gpDiary.id, start: slot.start, patientId: a, appointmentType: 'GP consultation' }));
    const nurseSlot = p.read(recep, (t) => diarySlots(t, pool.id, DAY)).find((s) => s.start <= slot.start && s.end > slot.start)!;
    const pooled = p.tx(recep, (t) => bookInDiary(t, { diaryId: pool.id, start: nurseSlot.start, patientId: b, appointmentType: 'BP check' }));
    expect(pooled.practitionerId).toBeUndefined();
    expect(() => p.tx(recep, (t) => bookInDiary(t, { diaryId: gpDiary.id, start: slot.start, patientId: c, appointmentType: 'GP consultation' }))).toThrow(/already booked/);
  });

  test('[04-FR-05] a clinician is never in two bookings at once, across named and pooled diaries', () => {
    const { p } = makePlatform();
    const named = diary(p, (d) => d.practitionerId === U.nurseR);
    const pool = diary(p, (d) => d.kind === 'shared_practice' && d.tenantId === T.riverside);
    const poolSlot = p.read(recep, (t) => diarySlots(t, pool.id, DAY)).find((s) => s.status === 'free' && s.capacity === 2 && s.used === 0)!;
    const [a, b, c, d] = freePatients(p, 4);
    p.tx(recep, (t) => bookInDiary(t, { diaryId: named.id, start: poolSlot.start, patientId: a, appointmentType: 'BP check' }));
    // Nurse Niamh is now busy, so she cannot be chosen in the pool at that time...
    expect(() => p.tx(recep, (t) => bookInDiary(t, { diaryId: pool.id, start: poolSlot.start, patientId: b, appointmentType: 'BP check', practitionerId: U.nurseR }))).toThrow(/already booked/);
    // ...but the pool still has Nurse Peadar, and only him.
    const pooled = p.tx(recep, (t) => bookInDiary(t, { diaryId: pool.id, start: poolSlot.start, patientId: c, appointmentType: 'BP check' }));
    expect(() => p.tx(recep, (t) => bookInDiary(t, { diaryId: pool.id, start: poolSlot.start, patientId: d, appointmentType: 'BP check' }))).toThrow(/No pool clinician is free/);
    expect(() => p.tx(recep, (t) => allocateClinician(t, pooled.id, U.nurseR))).toThrow(/already booked/);
    const allocated = p.tx(recep, (t) => allocateClinician(t, pooled.id, U.nurseR2));
    expect(allocated.practitionerId).toBe(U.nurseR2);
  });

  test('[BLD-01][05-FR-05] bloods booked before the order is flagged order missing; linking an order clears it; capacity enforced', () => {
    const { p } = makePlatform();
    const bloods = diary(p, (d) => d.kind === 'bloods' && d.tenantId === T.riverside);
    const slot = p.read(recep, (t) => diarySlots(t, bloods.id, DAY)).find((s) => s.used === 0)!;
    expect(slot.capacity).toBe(3);
    const pts = freePatients(p, 4);
    const appts = pts.slice(0, 3).map((pid) => p.tx(recep, (t) => bookInDiary(t, { diaryId: bloods.id, start: slot.start, patientId: pid, appointmentType: 'Bloods' })));
    expect(() => p.tx(recep, (t) => bookInDiary(t, { diaryId: bloods.id, start: slot.start, patientId: pts[3], appointmentType: 'Bloods' }))).toThrow(/capacity/);
    expect(p.read(recep, (t) => orderMissing(t, t.get('appointments', appts[0].id)))).toBe(true);
    const order = Object.values(p.db.orders).find((o) => o.tenantId === T.riverside && o.status === 'ordered')!;
    expect(() => p.tx(recep, (t) => linkOrder(t, appts[0].id, order.id))).toThrow(/different patient/);
    const gp = ctx(U.gpA, T.riverside, 'gp');
    const own = p.tx(gp, (t) => { const id = t.id('ORD'); t.insert('orders', { id, patientId: pts[0], placerOrderNumber: 'PON-T', category: 'lab', tests: ['FBC'], clinicalContext: 'test', status: 'ordered', requesterId: U.gpA }); return id; });
    p.tx(recep, (t) => linkOrder(t, appts[0].id, own));
    expect(p.read(recep, (t) => orderMissing(t, t.get('appointments', appts[0].id)))).toBe(false);
  });

  test('[04-AT-01] offering a freed slot expires the competing offer atomically; accepting books it', () => {
    const { p } = makePlatform();
    const pool = diary(p, (d) => d.kind === 'shared_practice' && d.tenantId === T.riverside);
    const slot = p.read(recep, (t) => diarySlots(t, pool.id, DAY)).find((s) => s.status === 'free')!;
    const [a, b] = freePatients(p, 2);
    const ea = p.tx(recep, (t) => addToWaitlist(t, { patientId: a, siteId: pool.siteId, appointmentType: 'Dressing', earliest: '2026-12-09' }));
    const eb = p.tx(recep, (t) => addToWaitlist(t, { patientId: b, siteId: pool.siteId, appointmentType: 'Dressing', earliest: '2026-12-09' }));
    expect(p.read(recep, (t) => waitlistCandidates(t, pool.id, slot.start)).map((e) => e.id)).toEqual([ea.id, eb.id]);
    p.tx(recep, (t) => offerSlot(t, ea.id, pool.id, slot.start));
    p.tx(recep, (t) => offerSlot(t, eb.id, pool.id, slot.start));
    expect(p.db.waitlist[ea.id].status).toBe('waiting');
    expect(p.db.waitlist[ea.id].history.some((h) => h.status === 'expired')).toBe(true);
    const appt = p.tx(recep, (t) => respondToOffer(t, eb.id, true))!;
    expect(p.db.waitlist[eb.id]).toMatchObject({ status: 'booked', appointmentId: appt.id });
    expect(appt.bookingSource).toBe('waitlist');
  });

  test('[04-FR-05] only an authorised role can set a non-routine waitlist priority (denial audited)', () => {
    const { p } = makePlatform();
    const [a] = freePatients(p, 1);
    const before = p.db.audit.length;
    expect(() => p.tx(recep, (t) => addToWaitlist(t, { patientId: a, siteId: 'x', appointmentType: 'Dressing', earliest: DAY, priority: 'urgent' }))).toThrow(/waitlist.prioritise/);
    expect(p.db.audit.slice(before).some((e) => e.outcome === 'denied')).toBe(true);
  });

  test('[V3-AT-034] another practice cannot read Riverside diaries', () => {
    const { p } = makePlatform();
    const gpDiary = diary(p, (d) => d.practitionerId === U.gpA);
    const harbour = ctx(U.recepH, T.harbour, 'receptionist');
    expect(() => p.read(harbour, (t) => diarySlots(t, gpDiary.id, DAY))).toThrow(/Cross-tenant/);
  });

  test('[17-FR] mobile OOH GP covers two centres in one night without overlapping shifts', () => {
    const { p } = makePlatform();
    const shifts = Object.values(p.db.shifts).filter((s) => s.staffId === U.mwGp1).sort((a, b) => a.start.localeCompare(b.start));
    expect(new Set(shifts.map((s) => s.siteId)).size).toBe(2);
    expect(shifts[0].end <= shifts[1].start).toBe(true);
  });
});
