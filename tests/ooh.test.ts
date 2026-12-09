import { makePlatform, ctx, centres, T, U } from './helpers';
import { captureCall, directTransmit, gpBoard, startConsultation, type CallInput } from '../src/domain/services/ooh';
import { slotsFor } from '../src/domain/services/diary';
import type { Platform } from '../src/domain/platform';

const call = (p: Platform, tenantId: string, over: Partial<CallInput> = {}): CallInput => ({
  patientId: Object.values(p.db.patients).find((x) => x.tenantId === tenantId && x.status === 'active')!.id,
  callerName: 'Self', callerRelationship: 'self', callbackNumber: '099 555 0101', presentingComplaint: 'Laceration to hand', intakePriority: 'Routine', ...over,
});

describe('OOH direct transmit and mobile GPs (req 04, 06, 17)', () => {
  test('[OOH-AT21][04-AT-01] ShannonDoc direct transmit WITH appointment books a centre slot and bypasses triage', () => {
    const { p } = makePlatform();
    const ct = ctx(U.mwCall, T.shannondoc, 'call_taker');
    const c = p.tx(ct, (t) => captureCall(t, call(p, T.shannondoc)));
    const centre = centres(p, T.shannondoc).find((s) => s.diaryMode === 'single')!;
    const slot = p.read(ct, (t) => slotsFor(t, centre.id, '2026-12-09')).find((s) => s.status === 'free' && s.start > '2026-12-09T20:30')!;
    const out = p.tx(ct, (t) => directTransmit(t, c.id, { centreId: centre.id, withAppointment: true, slotStart: slot.start, prioritySubcategoryId: `${T.shannondoc}-psc-minor`, confirmNoRedFlags: true }));
    expect(out).toMatchObject({ state: 'transmitted_to_centre', route: 'direct_with_appointment', appointmentStatus: 'booked', triageStatus: 'bypassed' });
    expect(p.db.appointments[out.appointmentId!].caseId).toBe(c.id);
  });

  test('[OOH-AT22][04-AT-01] direct transmit WITHOUT appointment creates no phantom slot', () => {
    const { p } = makePlatform();
    const ct = ctx(U.mwCall, T.shannondoc, 'call_taker');
    const before = Object.keys(p.db.appointments).length;
    const c = p.tx(ct, (t) => captureCall(t, call(p, T.shannondoc)));
    const out = p.tx(ct, (t) => directTransmit(t, c.id, { centreId: centres(p, T.shannondoc)[0].id, withAppointment: false, prioritySubcategoryId: `${T.shannondoc}-psc-minor`, confirmNoRedFlags: true }));
    expect(out).toMatchObject({ route: 'direct_without_appointment', appointmentStatus: 'unbooked', appointmentId: undefined });
    expect(Object.keys(p.db.appointments).length).toBe(before);
  });

  test('[OOH-AT23] WestDoc profile cannot directly transmit (provider flag off), and the attempt is audited', () => {
    const { p } = makePlatform();
    const ct = ctx(U.wCall, T.westdoc, 'call_taker');
    const c = p.tx(ct, (t) => captureCall(t, call(p, T.westdoc)));
    expect(() => p.tx(ct, (t) => directTransmit(t, c.id, { centreId: centres(p, T.westdoc)[0].id, withAppointment: false, prioritySubcategoryId: `${T.westdoc}-psc-minor`, confirmNoRedFlags: true }))).toThrow(/not enabled/);
    expect(p.db.audit.some((a) => a.outcome === 'denied' && a.tenantId === T.westdoc)).toBe(true);
  });

  test('[06] emergency calls can never be directly transmitted', () => {
    const { p } = makePlatform();
    const ct = ctx(U.mwCall, T.shannondoc, 'call_taker');
    const c = p.tx(ct, (t) => captureCall(t, call(p, T.shannondoc, { intakePriority: 'Emergency' })));
    expect(() => p.tx(ct, (t) => directTransmit(t, c.id, { centreId: centres(p, T.shannondoc)[0].id, withAppointment: false, prioritySubcategoryId: `${T.shannondoc}-psc-minor`, confirmNoRedFlags: true }))).toThrow(/Emergency guard/);
  });

  test('[17][04-FR-05] mobile GP board shows the current centre and the next one; a GP cannot be in two consultations at once', () => {
    const { p } = makePlatform();
    const desp = ctx(U.mwDesp, T.shannondoc, 'despatcher');
    const row = p.read(desp, (t) => gpBoard(t)).find((r) => r.gpId === U.mwGp1)!;
    const [tc1, tc2] = centres(p, T.shannondoc);
    expect(row.currentShift?.siteId).toBe(tc1.id);
    expect(row.nextShift?.siteId).toBe(tc2.id);
    expect(row.status).toBe('available');

    const ct = ctx(U.mwCall, T.shannondoc, 'call_taker');
    const mk = () => p.tx(ct, (t) => directTransmit(t, captureCall(t, call(p, T.shannondoc)).id, { centreId: tc1.id, withAppointment: false, prioritySubcategoryId: `${T.shannondoc}-psc-minor`, confirmNoRedFlags: true }));
    const [a, b] = [mk(), mk()];
    const recep = ctx(U.mwRecep, T.shannondoc, 'ooh_receptionist');
    p.tx(recep, (t) => { t.update('cases', a.id, { state: 'arrived' }); t.update('cases', b.id, { state: 'arrived' }); });
    const gp = ctx(U.mwGp1, T.shannondoc, 'ooh_gp');
    p.tx(gp, (t) => startConsultation(t, a.id));
    expect(p.read(desp, (t) => gpBoard(t)).find((r) => r.gpId === U.mwGp1)!.status).toBe('busy');
    expect(() => p.tx(gp, (t) => startConsultation(t, b.id))).toThrow(/already in consultation/);
  });
});
