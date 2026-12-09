/*
 * Deterministic synthetic seed: 6 tenants (2 practices, 3 OOH profiles, 1 hybrid), staff, 200+ fictional patients,
 * complex scenarios. ALL identifiers are fictional (IHI 999-prefix, PPSN 99-prefix, GMS 9-prefix, Eircode Z99,
 * phone 099 555, email .invalid). No real people, addresses or clinical advice.
 */
import type { Db, Patient, Role, Site, Staff, Tenant, TenantConfig, ProviderProfile, Priority, OOHCase } from '../domain/types';
import { addDays, addMinutes, appendAudit, demoHash, emptyDb, rng, stableStringify } from '../domain/platform';
import { makeFictionalIhi } from '../domain/services/patients';
import { buildResultPayload } from '../domain/services/results';
import { fictionalEnvelope } from '../domain/services/integration';
import { CATALOGUE, ICPC2 } from './catalogue';

const GIVEN_F = ['Aoife', 'Saoirse', 'Ciara', 'Niamh', 'Róisín', 'Orla', 'Sinéad', 'Clodagh', 'Éabha', 'Gráinne', 'Maeve', 'Síofra', 'Ailbhe', 'Deirdre', 'Fiadh', 'Caoimhe', 'Muireann', 'Nuala'];
const GIVEN_M = ['Cian', 'Oisín', 'Darragh', 'Seán', 'Pádraig', 'Ruairí', 'Eoin', 'Colm', 'Tadhg', 'Fionn', 'Cathal', 'Diarmuid', 'Liam', 'Conor', 'Senan', 'Donncha', 'Fergal', 'Odhrán'];
const FAMILY = ['Samplewell', 'Testerly', 'Mockford', 'Demoney', 'Fictan', 'Placeholder', 'Synthwick', 'Examplar', 'Dummett', 'Prototyne', 'Seedley', 'Fixturan', 'Stubbington', 'Trialson', 'Notreal', 'Imagin', 'Pretendon', 'Modelly'];
const TOWNS = ['Ballydemo', 'Kilsample', 'Carrigtest', 'Dunmock', 'Rathfiction', 'Lisnaproto', 'Clonseed', 'Ardfixture'];
const COUNTIES = ['Co. Demoshire', 'Co. Testford', 'Co. Sampleton'];
const COMPLAINTS = ['Fever and cough since this morning', 'Earache child age 4', 'Abdominal pain and vomiting', 'Laceration to hand', 'Urinary symptoms', 'Rash spreading', 'Back pain after lifting', 'Sore throat and fever', 'Medication query — ran out of inhaler', 'Shortness of breath', 'Headache for two days', 'Chest pain'];

/** Local Europe/Dublin wall time → UTC ISO (DST aware). */
export function dublin(dateIso: string, hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  const guess = new Date(`${dateIso}T${hhmm}:00Z`);
  const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Dublin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(guess);
  const lh = Number(parts.find((p) => p.type === 'hour')!.value); const lm = Number(parts.find((p) => p.type === 'minute')!.value);
  let diff = (lh * 60 + lm) - (h * 60 + m);
  if (diff > 720) diff -= 1440; if (diff < -720) diff += 1440;
  return new Date(guess.getTime() - diff * 60000).toISOString();
}

const baseConfig = (over: Partial<TenantConfig> = {}): TenantConfig => ({
  directTransferToTc: true, emergencyTieBreak: 'longest', emergencyAckEscalationMinutes: 3, communicationRetryLimit: 3, communicationRetryDelayMinutes: 5,
  resultOverdueDays: 3, referralAckHours: 48, allowDiaryOverride: true, aiDraftsEnabled: false, heightWeightUnits: 'SI', antimicrobialCentres: [],
  nurseAppointmentBooking: false, preferredCentreRequired: false, smallCohortThreshold: 5, ...over,
});

export const DEMO_TENANTS = {
  riverside: 't-riverside', harbour: 't-harbour', shannondoc: 't-shannondoc', southdoc: 't-southdoc', westdoc: 't-westdoc', lakeside: 't-lakeside',
} as const;

export function seed(nowDate: Date, seedNo = 20261209): Db {
  const R = rng(seedNo);
  const pick = <T,>(a: T[]) => a[Math.floor(R() * a.length)];
  const now = nowDate.toISOString();
  const today = now.slice(0, 10);
  const db = emptyDb(now);
  let seq = 1;
  const id = (p: string) => `${p}-${String(seq++).padStart(5, '0')}`;
  const base = (tenantId: string, extra: Record<string, unknown> = {}) => ({ tenantId, version: 1, createdAt: now, createdBy: 'system-seed', ...extra });

  // ---------- tenants ----------
  const T = (tid: string, name: string, modes: Tenant['modes'], profile: ProviderProfile, oohProfile?: Tenant['oohProfile'], cfg: Partial<TenantConfig> = {}) => {
    db.tenants[tid] = { id: tid, name, legalController: `${name} (demo controller — validate actual arrangements)`, modes, profile, oohProfile, config: baseConfig(cfg) };
  };
  T(DEMO_TENANTS.riverside, 'Riverside Medical Practice (fictional)', ['practice'], 'gp_practice', undefined, { aiDraftsEnabled: true });
  T(DEMO_TENANTS.harbour, 'Harbour Family Practice (fictional)', ['practice'], 'gp_practice');
  T(DEMO_TENANTS.shannondoc, 'Mid-West OOH demo tenant — ShannonDoc profile', ['ooh'], 'shannondoc', 'shannondoc', { preferredCentreRequired: true });
  T(DEMO_TENANTS.southdoc, 'South OOH demo tenant — SouthDoc profile', ['ooh'], 'southdoc', 'southdoc');
  T(DEMO_TENANTS.westdoc, 'West OOH demo tenant — WestDoc profile', ['ooh'], 'westdoc', 'westdoc');
  T(DEMO_TENANTS.lakeside, 'Lakeside Primary Care Co-op (fictional hybrid)', ['practice', 'ooh'], 'hybrid', 'southdoc');

  // ---------- sites ----------
  const S = (tenantId: string, name: string, kind: Site['kind'], extra: Partial<Site> = {}) => {
    const sid = id('SITE');
    db.sites[sid] = { id: sid, tenantId, name, kind, status: 'in', address: `${pick(TOWNS)}, ${pick(COUNTIES)}`, directions: 'Fictional directions: second left after the demo roundabout.', ...extra };
    return sid;
  };
  const sites: Record<string, string[]> = {};
  sites[DEMO_TENANTS.riverside] = [S(DEMO_TENANTS.riverside, 'Riverside Surgery', 'practice')];
  sites[DEMO_TENANTS.harbour] = [S(DEMO_TENANTS.harbour, 'Harbour Surgery', 'practice')];
  for (const [tid, short] of [[DEMO_TENANTS.shannondoc, 'MW'], [DEMO_TENANTS.southdoc, 'S'], [DEMO_TENANTS.westdoc, 'W']] as const) {
    sites[tid] = [S(tid, `${short} Call Centre`, 'call_centre'), S(tid, `${short} Treatment Centre North (single diary)`, 'treatment_centre', { diaryMode: 'single', capacity: 2 }), S(tid, `${short} Treatment Centre South (multiple diary)`, 'treatment_centre', { diaryMode: 'multiple' })];
  }
  sites[DEMO_TENANTS.lakeside] = [S(DEMO_TENANTS.lakeside, 'Lakeside Surgery', 'practice'), S(DEMO_TENANTS.lakeside, 'Lakeside OOH Centre (multiple diary)', 'treatment_centre', { diaryMode: 'multiple' }), S(DEMO_TENANTS.lakeside, 'Lakeside Call Desk', 'call_centre')];
  db.tenants[DEMO_TENANTS.southdoc].config.antimicrobialCentres = [sites[DEMO_TENANTS.southdoc][1]];
  db.tenants[DEMO_TENANTS.lakeside].config.antimicrobialCentres = [sites[DEMO_TENANTS.lakeside][1]];
  db.sites[sites[DEMO_TENANTS.westdoc][2]].status = 'restricted';

  // ---------- staff ----------
  let imc = 900001; let nmbi = 990001;
  const staffRef: Record<string, string> = {};
  const ST = (key: string, name: string, profession: Staff['profession'], assignments: { tenantId: string; role: Role; siteIds?: string[]; coverType?: 'principal' | 'locum' | 'associate' }[], extra: Partial<Staff> = {}) => {
    const sid = `U-${key}`;
    db.staff[sid] = { id: sid, name, profession, active: true, email: `${key}@demo.invalid`, imcNumber: profession === 'gp' ? `FICT-${imc++}` : undefined, nmbiNumber: profession === 'nurse' ? `FICT-N${nmbi++}` : undefined, assignments: assignments.map((a) => ({ siteIds: [], ...a })), ...extra };
    (db.staff[sid] as any).ref = `DR${String(Object.keys(db.staff).length).padStart(3, '0')}`;
    staffRef[key] = sid;
    return sid;
  };
  const rv = DEMO_TENANTS.riverside, hb = DEMO_TENANTS.harbour, sh = DEMO_TENANTS.shannondoc, so = DEMO_TENANTS.southdoc, wd = DEMO_TENANTS.westdoc, lk = DEMO_TENANTS.lakeside;
  const gpA = ST('dr-aoife', 'Dr Aoife Demo-Byrne', 'gp', [{ tenantId: rv, role: 'gp' }]);
  const gpB = ST('dr-ciaran', 'Dr Ciarán Testmore', 'gp', [{ tenantId: rv, role: 'gp' }, { tenantId: sh, role: 'ooh_gp', coverType: 'locum' }]);
  const nurseR = ST('nurse-niamh', 'Nurse Niamh Sample (RANP prescriber)', 'nurse', [{ tenantId: rv, role: 'practice_nurse' }], { nursePrescriber: true });
  const nurseR2 = ST('nurse-peadar', 'Nurse Peadar Placeholder', 'nurse', [{ tenantId: rv, role: 'practice_nurse' }]);
  ST('reception-roisin', 'Róisín Reception', 'admin', [{ tenantId: rv, role: 'receptionist' }]);
  const pmR = ST('manager-padraig', 'Pádraig Manager', 'manager', [{ tenantId: rv, role: 'practice_manager' }]);
  ST('claims-clara', 'Clara Claims', 'admin', [{ tenantId: rv, role: 'claims_officer' }]);
  ST('lead-ellis', 'Dr Ellis Lead', 'gp', [{ tenantId: rv, role: 'clinical_lead' }, { tenantId: rv, role: 'gp' }]);
  ST('sysadmin-sam', 'Sam Sysadmin', 'it', [{ tenantId: rv, role: 'sysadmin' }, { tenantId: lk, role: 'sysadmin' }]);
  const gpH = ST('dr-harbour', 'Dr Hugh Harbourton', 'gp', [{ tenantId: hb, role: 'gp' }]);
  ST('reception-harbour', 'Hannah Harbour Reception', 'admin', [{ tenantId: hb, role: 'receptionist' }, { tenantId: hb, role: 'practice_manager' }]);

  const oohStaff: Record<string, Record<string, string>> = {};
  for (const [tid, k] of [[sh, 'mw'], [so, 's'], [wd, 'w']] as const) {
    const [cc, tc1, tc2] = sites[tid];
    oohStaff[tid] = {
      callTaker: ST(`${k}-calltaker`, `Cathal Calltaker (${k.toUpperCase()})`, 'admin', [{ tenantId: tid, role: 'call_taker', siteIds: [cc] }]),
      n1: ST(`${k}-nurse1`, `Nurse Tríona Triage (${k.toUpperCase()})`, 'nurse', [{ tenantId: tid, role: 'triage_nurse', siteIds: [cc] }]),
      n2: ST(`${k}-nurse2`, `Nurse Tomás Triage (${k.toUpperCase()})`, 'nurse', [{ tenantId: tid, role: 'triage_nurse', siteIds: [cc] }]),
      n3: ST(`${k}-nurse3`, `Nurse Tess Triage (${k.toUpperCase()})`, 'nurse', [{ tenantId: tid, role: 'triage_nurse', siteIds: [cc] }]),
      tcNurse: ST(`${k}-tcnurse`, `Nurse Tara Centre (${k.toUpperCase()})`, 'nurse', [{ tenantId: tid, role: 'tc_nurse', siteIds: [tc1, tc2] }]),
      desp: ST(`${k}-despatcher`, `Des Despatcher (${k.toUpperCase()})`, 'admin', [{ tenantId: tid, role: 'despatcher', siteIds: [] }]),
      recep: ST(`${k}-reception`, `Rena Reception/Driver (${k.toUpperCase()})`, 'admin', [{ tenantId: tid, role: 'ooh_receptionist', siteIds: [tc1, tc2] }]),
      gp1: ST(`${k}-gp1`, `Dr Orla Overnight (${k.toUpperCase()})`, 'gp', [{ tenantId: tid, role: 'ooh_gp', siteIds: [tc1, tc2], coverType: 'principal' }]),
      gp2: ST(`${k}-gp2`, `Dr Lorcan Locum (${k.toUpperCase()})`, 'gp', [{ tenantId: tid, role: 'ooh_gp', siteIds: [tc1, tc2], coverType: 'locum' }]),
      admin: ST(`${k}-admin`, `Adam OOH Admin (${k.toUpperCase()})`, 'it', [{ tenantId: tid, role: 'ooh_admin' }]),
    };
  }
  const [lkSurg, lkTc, lkCc] = sites[lk];
  const gpL = ST('lk-gp', 'Dr Lucía Lakeside', 'gp', [{ tenantId: lk, role: 'gp' }, { tenantId: lk, role: 'ooh_gp', siteIds: [lkTc], coverType: 'associate' }]);
  ST('lk-reception', 'Liam Lakeside Reception', 'admin', [{ tenantId: lk, role: 'receptionist' }, { tenantId: lk, role: 'ooh_receptionist', siteIds: [lkTc] }]);
  const lkCt = ST('lk-calltaker', 'Lorna Lakeside Call Taker', 'admin', [{ tenantId: lk, role: 'call_taker', siteIds: [lkCc] }]);
  const lkN = ST('lk-nurse', 'Nurse Laoise Lakeside', 'nurse', [{ tenantId: lk, role: 'triage_nurse', siteIds: [lkCc] }, { tenantId: lk, role: 'practice_nurse' }]);
  ST('lk-despatcher', 'Declan Lakeside Despatcher', 'admin', [{ tenantId: lk, role: 'despatcher' }]);
  ST('lk-manager', 'Lena Lakeside Manager', 'manager', [{ tenantId: lk, role: 'practice_manager' }, { tenantId: lk, role: 'ooh_admin' }]);
  oohStaff[lk] = { callTaker: lkCt, n1: lkN, gp1: gpL, desp: 'U-lk-despatcher', recep: 'U-lk-reception', admin: 'U-lk-manager' };

  // nurse states
  for (const tid of [sh, so, wd]) {
    const s = oohStaff[tid];
    db.nurseStates[s.n1] = { id: s.n1, tenantId: tid, onShift: true, temporarilyUnavailable: false };
    db.nurseStates[s.n2] = { id: s.n2, tenantId: tid, onShift: true, temporarilyUnavailable: false };
    db.nurseStates[s.n3] = { id: s.n3, tenantId: tid, onShift: true, temporarilyUnavailable: true };
  }
  db.nurseStates[lkN] = { id: lkN, tenantId: lk, onShift: true, temporarilyUnavailable: false };

  // ---------- directory ----------
  const D = (tenantId: string, kind: any, name: string, extra: any = {}) => { const did = id('DIR'); db.directory[did] = { id: did, tenantId, kind, name, address: `${pick(TOWNS)}, ${pick(COUNTIES)}`, active: true, ...extra }; return did; };
  const surg: Record<string, Record<string, string>> = {};
  for (const tid of [sh, so, wd, lk]) {
    surg[tid] = {
      riverside: D(tid, 'surgery', 'Riverside Medical Practice (fictional)', { communication: 'HL7', ocsCode: 'FICT-OCS-RIV', linkedTenantId: rv }),
      fax: D(tid, 'surgery', 'Glen Fax-Only Surgery (fictional)', { communication: 'Fax', fax: '099 555 0100' }),
      none: D(tid, 'surgery', 'No-comms Surgery (fictional)', { communication: 'None' }),
    };
    D(tid, 'pharmacy', 'Demo Pharmacy Main St (fictional)', { communication: 'Healthmail', healthmail: 'demo.pharmacy@healthmail.invalid' });
    D(tid, 'hospital', 'Regional Demo Hospital (fictional)', {});
  }
  for (const tid of [rv, hb, lk]) {
    D(tid, 'pharmacy', 'Riverbank Pharmacy (fictional)', { communication: 'Healthmail', healthmail: 'riverbank@healthmail.invalid' });
    D(tid, 'pharmacy', 'Paper-only Pharmacy (fictional)', {});
    D(tid, 'hospital', 'Regional Demo Hospital (fictional)', {});
    D(tid, 'lab', 'Fictional Regional Lab', {});
  }

  // ---------- lookups ----------
  for (const tid of [sh, so, wd, lk]) {
    const L = (lid: string, category: string, value: string, meta?: any) => { db.lookups[`${tid}-${lid}`] = { id: `${tid}-${lid}`, tenantId: tid, category, value, active: true, meta }; };
    L('psc-minor', 'priority_subcategory', 'Minor injury — direct to centre', { group: 'Direct Call', canForwardToNurseTriage: false });
    L('psc-rxquery', 'priority_subcategory', 'Prescription query', { group: 'Direct Call', canForwardToNurseTriage: true });
    L('psc-returned', 'priority_subcategory', 'Returned by despatch', { group: 'Priority Review' });
    L('outcome-advice', 'outcome', 'Advice given');
    L('outcome-ae', 'outcome', 'Referred to ED');
    L('outcome-own', 'outcome', 'Follow up with own GP');
    L('symptom-fever', 'symptom', 'Fever');
    L('triage-note-std', 'triage_note', 'Standard safety-net advice (placeholder text)');
  }

  // ---------- patients ----------
  const patients: Record<string, string[]> = {};
  let ihiN = 1; let gmsN = 1000; let ppsN = 1000;
  const mkPatient = (tenantId: string, opts: Partial<Patient> & { forceGms?: boolean } = {}) => {
    const female = R() < 0.52;
    const pid = id('PAT');
    const age = opts.dob ? undefined : Math.floor(R() * 88) + 1;
    const dob = opts.dob ?? `${nowDate.getUTCFullYear() - age!}-${String(1 + Math.floor(R() * 12)).padStart(2, '0')}-${String(1 + Math.floor(R() * 28)).padStart(2, '0')}`;
    const gms = opts.forceGms || R() < 0.45;
    const gmsNo = `9${String(gmsN++).padStart(6, '0')}${String.fromCharCode(65 + Math.floor(R() * 20))}`;
    const p: Patient = {
      id: pid, ...base(tenantId), given: female ? pick(GIVEN_F) : pick(GIVEN_M), family: pick(FAMILY), dob, gender: female ? 'female' : 'male',
      addressLines: [`${1 + Math.floor(R() * 120)} Demo Road`, pick(TOWNS)], eircode: `Z99 ${String.fromCharCode(65 + Math.floor(R() * 26))}${Math.floor(R() * 9)}${String.fromCharCode(65 + Math.floor(R() * 26))}${Math.floor(R() * 9)}`, county: pick(COUNTIES),
      phones: { mobile: `099 555 ${String(1000 + Math.floor(R() * 8999))}` }, email: `patient${seq}@example.invalid`,
      identifiers: [{ type: 'LOCAL', value: pid, issuer: db.tenants[tenantId].name, verified: true, provenance: 'seed' },
        { type: 'IHI', value: makeFictionalIhi(ihiN++), issuer: 'HSE IHI (FICTIONAL)', verified: true, provenance: 'seeded panel (fictional)' },
        ...(R() < 0.8 ? [{ type: 'PPSN' as const, value: `99${String(ppsN++).padStart(5, '0')}T`, issuer: 'DSP (fictional)', verified: false, provenance: 'patient-reported' }] : []),
        ...(gms ? [{ type: 'GMS' as const, value: gmsNo, issuer: 'PCRS (fictional)', verified: true, validTo: '2027-12-31', provenance: 'seed' }] : [])],
      registrationStatus: db.tenants[tenantId].modes.includes('practice') ? 'registered' : 'ooh_only', status: 'active', consents: [],
      allergyStatus: (['unknown', 'nkda', 'nkda', 'unknown'] as const)[Math.floor(R() * 4)], flags: [], specialNotes: [], linkedRecordIds: [], restrictedSections: [],
      language: R() < 0.1 ? 'Irish' : R() < 0.1 ? 'Polish' : 'English', contactPreference: 'sms', synthetic: true, ...opts,
    } as Patient;
    db.patients[pid] = p;
    (patients[tenantId] ??= []).push(pid);
    return p;
  };
  const counts: [string, number][] = [[rv, 92], [hb, 20], [lk, 50], [sh, 20], [so, 15], [wd, 15]];
  for (const [tid, n] of counts) for (let i = 0; i < n; i++) {
    const p = mkPatient(tid);
    if (tid === rv) p.registeredGpId = pick([gpA, gpB]);
    if (tid === hb) p.registeredGpId = gpH;
    if (tid === lk) p.registeredGpId = gpL;
    if (([sh, so, wd, lk] as string[]).includes(tid)) p.ownGpSurgeryId = pick([surg[tid].riverside, surg[tid].fax, surg[tid].none, surg[tid].riverside]);
  }
  // Named scenario patients
  const rvP = patients[rv];
  const named = (pid: string, given: string, family: string, extra: Partial<Patient> = {}) => Object.assign(db.patients[pid], { given, family, ...extra });
  const mary = named(rvP[0], 'Máire', 'Samplewell', { dob: '1952-03-14', gender: 'female', allergyStatus: 'has_allergies', smoking: { status: 'Ex-smoker', recordedAt: addDays(now, -100) } });
  const sean = named(rvP[1], 'Seán', 'Testerly', { dob: '1968-11-02', gender: 'male', allergyStatus: 'nkda' });
  const child = named(rvP[2], 'Fiadh', 'Mockford', { dob: `${nowDate.getUTCFullYear() - 3}-05-20`, gender: 'female', allergyStatus: 'unknown', nok: { name: 'Gráinne Mockford', relationship: 'mother', phone: '099 555 2001' } });
  const preg = named(rvP[3], 'Caoimhe', 'Demoney', { dob: '1994-07-09', gender: 'female', allergyStatus: 'nkda' });
  const dupA = named(rvP[4], 'Odhrán', 'Fictan', { dob: '1980-01-15', gender: 'male' });
  const dupB = named(rvP[5], 'Odhran', 'Fictan', { dob: '1980-01-15', gender: 'male', identifiers: db.patients[rvP[5]].identifiers.filter((i) => i.type !== 'IHI') });
  const restricted = named(rvP[6], 'Nuala', 'Placeholder', { restrictedSections: ['mental_health'], gender: 'female' });
  const cdmIncomplete = named(rvP[7], 'Colm', 'Synthwick', { dob: '1959-04-21', gender: 'male' });
  named(rvP[8], 'Eoin', 'Examplar', { dob: '1975-09-30', gender: 'male' });
  const shared = named(rvP[9], 'Ailbhe', 'Prototyne', { dob: '1988-02-11', gender: 'female', allergyStatus: 'nkda' });
  db.patients[rvP[10]].identifiers.find((i) => i.type === 'GMS') || db.patients[rvP[10]].identifiers.push({ type: 'GMS', value: '9555557X', issuer: 'PCRS (fictional)', verified: true, provenance: 'seed' });
  db.patients[rvP[10]].identifiers.find((i) => i.type === 'GMS')!.value = '9555557X'; // ends 7 → expired (mock), letter suffix handled
  // eligibility mock looks at last digit: make explicit scenario identifiers
  const setGms = (pid: string, v: string) => { const p = db.patients[pid]; const g = p.identifiers.find((i) => i.type === 'GMS'); if (g) g.value = v; else p.identifiers.push({ type: 'GMS', value: v, issuer: 'PCRS (fictional)', verified: true, provenance: 'seed' }); };
  setGms(mary.id, '9100001'); setGms(sean.id, '9100002'); setGms(rvP[10], '9100007'); setGms(rvP[11], '9100008'); setGms(cdmIncomplete.id, '9100003'); setGms(shared.id, '9100004');
  named(rvP[10], 'Senan', 'Seedley', { dob: '1971-06-06' }); named(rvP[11], 'Muireann', 'Fixturan', { dob: '1983-12-12', gender: 'female' });
  // Same fictional person in OOH tenant (separate controller record; same IHI) for PMS-T21 handover
  const shP = patients[sh];
  const sharedOoh = named(shP[0], 'Ailbhe', 'Prototyne', { dob: '1988-02-11', gender: 'female', ownGpSurgeryId: surg[sh].riverside, identifiers: [{ type: 'LOCAL', value: shP[0], issuer: db.tenants[sh].name, verified: true, provenance: 'seed' }, { ...shared.identifiers.find((i) => i.type === 'IHI')!, provenance: 'patient-provided (fictional)' }] });
  const lkShared = named(patients[lk][0], 'Ailbhe', 'Prototyne', { dob: '1988-02-11', gender: 'female' });
  void lkShared; void sharedOoh;

  // ---------- clinical history ----------
  const ins = (col: keyof Db, rec: any) => { (db[col] as any)[rec.id] = rec; return rec; };
  const prob = (pid: string, code: string, onset: string, status: 'active' | 'resolved' = 'active', kind: any = 'medical') => {
    const c = ICPC2.find((x) => x.code === code)!;
    ins('problems', { id: id('PRB'), ...base(db.patients[pid].tenantId), patientId: pid, code: c, status, onset, source: 'seed (synthetic history)', kind, history: [{ at: now, by: 'system-seed', change: 'seeded' }] });
  };
  const obs = (pid: string, code: string, value: number | string, unit: string, daysAgo: number, source = 'clinician entry (seed)') => ins('observations', { id: id('OBS'), ...base(db.patients[pid].tenantId), patientId: pid, code, value, unit, takenAt: addDays(now, -daysAgo), source });
  const med = (pid: string, cat: string, dose: string, freq: string, extra: any = {}) => { const c = CATALOGUE.find((x) => x.id === cat)!; return ins('medications', { id: id('MED'), ...base(db.patients[pid].tenantId), patientId: pid, catalogueId: cat, name: c.generic, dose, route: c.defaultRoute, frequency: freq, quantity: '28', startDate: addDays(now, -200).slice(0, 10), status: 'current', origin: 'prescribed_here', prescriberId: gpA, ...extra }); };

  prob(mary.id, 'T90', '2015-04-01'); prob(mary.id, 'K78', '2019-08-12'); prob(mary.id, 'K86', '2012-01-10'); prob(mary.id, 'K74', '2001-01-01', 'resolved'); prob(mary.id, 'K90', '1990-01-01', 'active', 'family');
  ins('allergies', { id: id('ALG'), ...base(rv), patientId: mary.id, substance: 'Samplacillin-class (fictional)', substanceClass: 'fict-penicillin', category: 'drug', type: 'allergy', reaction: 'Urticarial rash', recordedDate: '2010-05-05', active: true });
  ins('allergies', { id: id('ALG'), ...base(rv), patientId: mary.id, substance: 'Latex (fictional record)', category: 'non_drug', type: 'intolerance', reaction: 'Contact dermatitis', recordedDate: '2014-02-02', active: true });
  med(mary.id, 'MED-SMF', '500 mg', 'twice daily'); med(mary.id, 'MED-MCK', '5 mg', 'once daily'); med(mary.id, 'MED-PLS', '20 mg', 'at night');
  ins('medications', { id: id('MED'), ...base(rv), patientId: mary.id, name: 'Hospital-started eye drops (external, fictional)', dose: '1 drop', route: 'topical (eye)', frequency: 'twice daily', quantity: '1', startDate: addDays(now, -60).slice(0, 10), status: 'current', origin: 'external', prescriberName: 'Regional Demo Hospital' });
  [['BP_SYS', 138, 'mmHg', 40], ['BP_DIA', 82, 'mmHg', 40], ['WEIGHT', 78, 'kg', 40], ['HEIGHT', 162, 'cm', 40], ['BMI', 29.7, 'kg/m²', 40], ['HBA1C', 58, 'mmol/mol', 60, 'Healthlink result (seed)'], ['CHOL', 4.6, 'mmol/L', 60, 'Healthlink result (seed)'], ['EGFR', 71, 'mL/min/1.73m²', 60, 'Healthlink result (seed)'], ['HBA1C', 62, 'mmol/mol', 240, 'Healthlink result (seed)']]
    .forEach(([c, v, u, d, s]) => obs(mary.id, c as string, v as number, u as string, d as number, s as string | undefined));
  prob(sean.id, 'R96', '2005-03-03'); med(sean.id, 'MED-AIR', '2 puffs', 'when required'); med(sean.id, 'MED-SRD', '1 puff', 'twice daily');
  obs(sean.id, 'PEFR', 480, 'L/min', 30); obs(sean.id, 'BP_SYS', 124, 'mmHg', 30); obs(sean.id, 'BP_DIA', 78, 'mmHg', 30);
  prob(cdmIncomplete.id, 'K77', '2021-02-02'); obs(cdmIncomplete.id, 'BP_SYS', 150, 'mmHg', 300);
  prob(restricted.id, 'P76', '2022-06-01'); prob(restricted.id, 'L03', '2024-01-01');
  prob(preg.id, 'W78', addDays(now, -150).slice(0, 10));
  // random problems for others
  rvP.slice(12).forEach((pid, i) => { if (i % 4 === 0) prob(pid, pick(['T90', 'R96', 'K86', 'R95', 'K78', 'K77']), `20${10 + (i % 14)}-01-01`); if (i % 6 === 0) prob(pid, pick(['R74', 'L03', 'D73']), addDays(now, -400).slice(0, 10), 'resolved'); if (i % 4 === 0) obs(pid, 'BP_SYS', 120 + (i % 30), 'mmHg', 20 + i); });

  // enrolments
  const enr = (pid: string, conds: string[], lastReviewDaysAgo?: number) => ins('enrolments', { id: id('ENR'), ...base(rv), patientId: pid, programme: 'CDM', definitionVersion: 'CDM-DEMO-2026.1', conditions: conds, status: 'enrolled', pcrsRegistrationChecked: { at: addDays(now, -10), status: 'registered' }, lastReviewAt: lastReviewDaysAgo ? addDays(now, -lastReviewDaysAgo) : undefined, nextReviewDue: lastReviewDaysAgo ? addDays(now, -lastReviewDaysAgo + 182).slice(0, 10) : today });
  enr(mary.id, ['T90', 'K78'], 190); enr(sean.id, ['R96'], 60); enr(cdmIncomplete.id, ['K77'], 200);
  ins('recalls', { id: id('RCL'), ...base(rv), patientId: mary.id, programme: 'CDM', reason: 'CDM periodic review', dueDate: addDays(now, -8).slice(0, 10), status: 'due', attempts: [] });
  ins('recalls', { id: id('RCL'), ...base(rv), patientId: cdmIncomplete.id, programme: 'CDM', reason: 'CDM periodic review', dueDate: addDays(now, 5).slice(0, 10), status: 'invited', attempts: [{ at: addDays(now, -2), method: 'sms', by: nurseR }] });
  ins('carePlans', { id: id('CPL'), ...base(rv), patientId: mary.id, title: 'Diabetes & AF care plan', versions: [{ seq: 1, at: addDays(now, -190), by: gpA, goals: ['Agree personal targets', 'Attend reviews'], selfManagement: 'Placeholder education.', followUp: '6-monthly' }] });

  // repeats
  const rps = (pid: string, cat: string, max: number, issued: number, reviewDaysFromNow: number) => { const c = CATALOGUE.find((x) => x.id === cat)!; return ins('repeatSeries', { id: id('RPS'), ...base(rv), patientId: pid, item: { catalogueId: cat, name: c.generic, strength: c.strength, form: c.form, dose: '1 tablet', route: c.defaultRoute, frequency: 'once daily', durationDays: 28, quantity: '28', warnings: [] }, scheme: 'GMS', maxIssues: max, issuesCount: issued, reviewDate: addDays(now, reviewDaysFromNow).slice(0, 10), active: true }); };
  const rpOk = rps(mary.id, 'MED-PLS', 6, 2, 120); const rpMax = rps(mary.id, 'MED-SMF', 6, 6, 90); const rpRev = rps(sean.id, 'MED-SRD', 12, 3, -5);
  ins('repeatRequests', { id: id('RPR'), ...base(rv), patientId: mary.id, seriesId: rpMax.id, source: 'pharmacy', status: 'requested', requestedBy: 'U-reception-roisin', flags: ['Maximum repeat issues reached (6/6)'] });
  void rpOk; void rpRev;

  // orders and results
  const ord = ins('orders', { id: id('ORD'), ...base(rv), patientId: mary.id, placerOrderNumber: 'PON-RIV-SEED1', category: 'lab', tests: ['HbA1c', 'Lipids', 'Renal profile'], clinicalContext: 'CDM review bloods', status: 'sent', requesterId: gpA });
  const addResult = (o: { pid?: string; orderId?: string; daysAgo: number; group: string; analytes: any[]; quarantine?: boolean; family?: string; given?: string; dob?: string; reviewStatus?: any }) => {
    const p = o.pid ? db.patients[o.pid] : undefined;
    const ctl = `SEED-${seq}`;
    const payload = buildResultPayload({ controlId: ctl, placer: o.orderId ? db.orders[o.orderId].placerOrderNumber : '', family: o.family ?? p!.family, given: o.given ?? p!.given, dob: o.dob ?? p!.dob!, group: o.group, analytes: o.analytes, collectedAt: addDays(now, -o.daysAgo - 1) });
    const mid = id('MSG');
    const tenantId = p?.tenantId ?? rv;
    ins('messages', { id: mid, ...base(tenantId, { createdAt: addDays(now, -o.daysAgo) }), direction: 'inbound', partner: 'Healthlink', messageType: 'ORU_R01', messageVersion: '2.4-FICTIONAL', correlationId: ctl, idempotencyKey: `IN-Healthlink-${ctl}`, payload, payloadHash: demoHash(payload), status: o.quarantine ? 'quarantined' : 'matched', retryCount: 0, maxRetries: 0, attempts: [{ at: addDays(now, -o.daysAgo), outcome: 'received' }], patientId: o.pid, fictional: true });
    return ins('results', { id: id('RES'), ...base(tenantId, { createdAt: addDays(now, -o.daysAgo) }), patientId: o.quarantine ? undefined : o.pid, orderId: o.orderId, messageId: mid, messageControlId: ctl, sender: 'Fictional Regional Lab', collectedAt: addDays(now, -o.daysAgo - 1), receivedAt: addDays(now, -o.daysAgo), testGroup: o.group, analytes: o.analytes, original: payload, originalHash: demoHash(payload), abnormal: o.analytes.some((a) => a.abnormalFlag && a.abnormalFlag !== 'N'), matchStatus: o.quarantine ? 'quarantined' : o.orderId ? 'auto_matched' : 'auto_matched', matchConfidence: o.quarantine ? 0 : 1, responsibleGpId: p?.registeredGpId ?? gpA, reviewStatus: o.reviewStatus ?? 'unreviewed', reviews: [], annotations: [] });
  };
  addResult({ pid: mary.id, orderId: ord.id, daysAgo: 1, group: 'HbA1c / Lipids / Renal', analytes: [{ code: 'HBA1C', name: 'HbA1c', value: '64', numeric: 64, unit: 'mmol/mol', range: '20-42', abnormalFlag: 'H' }, { code: 'CHOL', name: 'Total cholesterol', value: '4.4', numeric: 4.4, unit: 'mmol/L', range: '<5.0', abnormalFlag: 'N' }, { code: 'EGFR', name: 'eGFR', value: '68', numeric: 68, unit: 'mL/min/1.73m²', range: '>60', abnormalFlag: 'N' }] });
  addResult({ pid: sean.id, daysAgo: 6, group: 'Full blood count', analytes: [{ code: 'HB', name: 'Haemoglobin', value: '11.2', numeric: 11.2, unit: 'g/dL', range: '13-17', abnormalFlag: 'L' }, { code: 'WCC', name: 'White cell count', value: '7.1', numeric: 7.1, unit: 'x10^9/L', range: '4-11', abnormalFlag: 'N' }] });
  addResult({ pid: rvP[13], daysAgo: 2, group: 'Urine culture', analytes: [{ code: 'URC', name: 'Culture', value: 'No significant growth', unit: '', range: '', abnormalFlag: 'N' }] });
  addResult({ pid: rvP[14], daysAgo: 20, group: 'Thyroid function', analytes: [{ code: 'TSH', name: 'TSH', value: '2.1', numeric: 2.1, unit: 'mU/L', range: '0.3-4.2', abnormalFlag: 'N' }], reviewStatus: 'signed_off' });
  addResult({ daysAgo: 0, group: 'Lipid profile', family: 'Unknownperson', given: 'Nomatch', dob: '1966-06-06', analytes: [{ code: 'CHOL', name: 'Total cholesterol', value: '6.9', numeric: 6.9, unit: 'mmol/L', range: '<5.0', abnormalFlag: 'H' }], quarantine: true });

  // referrals
  ins('referrals', { id: id('REF'), ...base(rv, { createdBy: gpA }), patientId: sean.id, pathway: 'general', template: 'General referral (HIQA/ICGP-style)', recipient: 'Respiratory OPD, Regional Demo Hospital', urgency: 'routine', reason: 'Asthma review (synthetic)', attachments: [], includeResults: [], status: 'submitted', submittedAt: addDays(now, -4), messageIds: [] });
  ins('referrals', { id: id('REF'), ...base(rv, { createdBy: gpA }), patientId: mary.id, pathway: 'specialist_ophthalmology', template: 'Specialist integrated-browser referral (simulated)', recipient: 'Ophthalmology, Regional Demo Hospital', urgency: 'soon', reason: 'Diabetic eye review (synthetic)', attachments: [], includeResults: [], status: 'acknowledged', submittedAt: addDays(now, -10), ackAt: addDays(now, -9), messageIds: [] });

  // immunisation stock & history
  const vb = (product: string, type: string, batch: string, expiryDays: number, qty: number) => ins('vaccineBatches', { id: id('VB'), ...base(rv), product, vaccineType: type, manufacturer: 'Fictional Biologics Ltd', batch, expiry: addDays(now, expiryDays).slice(0, 10), quantity: qty, active: expiryDays > 0 });
  vb('Influenza vaccine 2026/27 (FICTIONAL)', 'Influenza', 'FLU-26-A1', 120, 40); vb('Influenza vaccine 2025/26 (FICTIONAL)', 'Influenza', 'FLU-25-OLD', -20, 3); vb('Childhood 6-in-1 (FICTIONAL)', 'Childhood primary', 'CH6-11', 200, 12); vb('Pneumococcal (FICTIONAL)', 'Pneumococcal', 'PNC-07', 300, 8);
  ins('immunisations', { id: id('IMM'), ...base(rv), patientId: child.id, product: 'Childhood 6-in-1 (FICTIONAL)', manufacturer: 'Fictional Biologics Ltd', batch: 'CH6-09', expiry: '2027-01-01', site: 'Left thigh', route: 'IM', dose: '0.5 mL', doseSequence: 1, primaryOrBooster: 'primary', givenAt: addDays(now, -900), administeredBy: nurseR, status: 'historical', consent: 'given' });
  ins('immunisations', { id: id('IMM'), ...base(rv), patientId: mary.id, product: 'Influenza vaccine 2025/26 (FICTIONAL)', manufacturer: 'Fictional Biologics Ltd', batch: 'FLU-25-07', expiry: '2026-04-01', site: 'Left deltoid', route: 'IM', dose: '0.5 mL', doseSequence: 1, primaryOrBooster: 'booster', givenAt: addDays(now, -400), administeredBy: nurseR, status: 'given', consent: 'given' });

  // maternity, screening
  ins('pregnancies', { id: id('PRG'), ...base(rv), patientId: preg.id, edd: addDays(now, 120).slice(0, 10), gravida: 2, parity: 1, obstetricHistory: 'One previous uncomplicated delivery (synthetic)', status: 'antenatal', visits: [{ at: addDays(now, -30), by: gpA, gestationWeeks: 18, bp: '112/70', urine: 'NAD', notes: 'Synthetic visit' }] });
  ins('screenings', { id: id('SCR'), ...base(rv), patientId: preg.id, programme: 'cervical', status: 'due', history: [{ at: addDays(now, -5), by: 'system-seed', status: 'due' }] });
  ins('screenings', { id: id('SCR'), ...base(rv), patientId: rvP[15], programme: 'cervical', status: 'invited', history: [{ at: addDays(now, -20), by: 'system-seed', status: 'invited' }] });
  db.patients[rvP[15]].gender = 'female';

  // tasks
  ins('tasks', { id: id('TSK'), ...base(rv), title: 'Call patient re: FBC result', patientId: sean.id, priority: 'high', ownerId: gpA, due: addDays(now, -1), status: 'created', automated: false, history: [{ at: addDays(now, -3), by: gpA, status: 'created' }] });
  ins('tasks', { id: id('TSK'), ...base(rv), title: 'Update NOK details', patientId: child.id, priority: 'low', ownerRole: 'receptionist', status: 'created', automated: false, history: [{ at: now, by: gpA, status: 'created' }] });

  // ---------- diaries (req 04): named clinician, shared practice pool, resource clinic, bloods ----------
  const phleb = ST('phleb-philly', 'Philly Phlebotomist', 'nurse', [{ tenantId: rv, role: 'phlebotomist' }]);
  const GP_TYPES = ['GP consultation', 'GP double appointment', 'Telephone consultation', 'Medication review'];
  const NURSE_TYPES = ['Nurse assessment', 'BP check', 'Dressing', 'Injection', 'Chronic disease review'];
  const DY = (tid: string, siteId: string, kind: import('../domain/types').DiaryKind, name: string, extra: Record<string, unknown>) => {
    const did = id('DRY');
    db.diaries[did] = { id: did, ...base(tid), siteId, kind, name, active: true, appointmentTypes: [], ...extra } as any;
    return did;
  };
  const namedDiary: Record<string, string> = {};
  for (const [tid, siteId, people] of [[rv, sites[rv][0], [gpA, gpB, nurseR]], [hb, sites[hb][0], [gpH]], [lk, lkSurg, [gpL]]] as const) {
    for (const pr of people) namedDiary[pr] = DY(tid, siteId, 'named_clinician', `${db.staff[pr].name}`, { practitionerId: pr, appointmentTypes: pr === nurseR ? NURSE_TYPES : GP_TYPES });
  }
  const rvPool = DY(rv, sites[rv][0], 'shared_practice', 'Riverside nurse pool (any nurse)', { poolStaffIds: [nurseR, nurseR2], appointmentTypes: NURSE_TYPES });
  const rvBloods = DY(rv, sites[rv][0], 'bloods', 'Riverside bloods clinic', { capacityPerSlot: 3, appointmentTypes: ['Bloods'] });
  const rvRoom = DY(rv, sites[rv][0], 'resource_clinic', 'Riverside procedure room (ECG / spirometry)', { capacityPerSlot: 1, appointmentTypes: ['ECG', 'Spirometry'] });
  const lkBloods = DY(lk, lkSurg, 'bloods', 'Lakeside bloods clinic', { capacityPerSlot: 2, appointmentTypes: ['Bloods'] });
  for (const tid of [sh, so, wd, lk]) for (const c of sites[tid].filter((sid) => db.sites[sid].kind === 'treatment_centre')) {
    DY(tid, c, 'treatment_centre', `${db.sites[c].name}`, { appointmentTypes: ['OOH centre appointment'] });
  }
  const diaryOfSite = (siteId: string) => Object.values(db.diaries).find((d) => d.siteId === siteId && d.kind === 'treatment_centre')?.id;

  // diary sessions practice (weekdays, 7 days back to 14 ahead)
  for (let d = -7; d < 14; d++) {
    const date = addDays(now, d).slice(0, 10);
    const dow = new Date(date + 'T12:00:00Z').getUTCDay();
    if (dow === 0 || dow === 6) continue;
    for (const [tid, siteId, people] of [[rv, sites[rv][0], [gpA, gpB, nurseR]], [hb, sites[hb][0], [gpH]], [lk, lkSurg, [gpL]]] as const) {
      for (const pr of people) for (const [s, e] of [['09:00', '13:00'], ['14:00', '17:30']]) {
        ins('sessions', { id: id('SES'), ...base(tid), diaryId: namedDiary[pr], siteId, practitionerId: pr, date, start: dublin(date, s), end: dublin(date, e), slotMinutes: pr === nurseR ? 15 : 10, sessionType: pr === nurseR ? 'Nurse clinic' : 'GP routine', cancelled: false, location: db.sites[siteId].name });
      }
    }
    const S2 = (tid: string, diaryId: string, siteId: string, s: string, e: string, slot: number, type: string) => ins('sessions', { id: id('SES'), ...base(tid), diaryId, siteId, date, start: dublin(date, s), end: dublin(date, e), slotMinutes: slot, sessionType: type, cancelled: false, location: db.sites[siteId].name });
    S2(rv, rvPool, sites[rv][0], '09:00', '12:30', 15, 'Nurse pool clinic');
    S2(rv, rvBloods, sites[rv][0], '08:30', '11:00', 10, 'Bloods clinic');
    S2(rv, rvRoom, sites[rv][0], '14:00', '16:00', 20, 'Procedure room');
    if (dow === 2 || dow === 4) S2(lk, lkBloods, lkSurg, '08:30', '10:30', 10, 'Bloods clinic');
  }
  void phleb;
  // practice appointments (past with DNA history, today/future)
  const rvSess = Object.values(db.sessions).filter((s) => s.tenantId === rv && !!s.practitionerId && s.practitionerId !== nurseR);
  let k = 0;
  for (const s of rvSess) {
    for (let st = s.start, j = 0; st < s.end && j < 8; st = addMinutes(st, s.slotMinutes), j++) {
      if (R() < 0.45) continue;
      const pid = rvP[20 + (k++ % 60)];
      const past = st < now;
      const status = past ? (R() < 0.12 ? 'dna' : 'completed') : 'booked';
      ins('appointments', { id: id('APT'), ...base(rv), siteId: s.siteId, diaryId: s.diaryId, appointmentType: 'GP consultation', bookingSource: 'seed', practitionerId: s.practitionerId, patientId: pid, sessionId: s.id, start: st, end: addMinutes(st, s.slotMinutes), status, reason: pick(['Review', 'Cough', 'BP check', 'Medication review', 'Skin lesion']), mode: R() < 0.2 ? 'telephone' : 'face_to_face', statusHistory: [{ status, at: st, by: 'system-seed' }] });
    }
  }
  const frequentDna = rvP[20];
  for (let i = 1; i <= 3; i++) ins('appointments', { id: id('APT'), ...base(rv), siteId: sites[rv][0], practitionerId: gpB, patientId: frequentDna, start: addDays(now, -20 * i), end: addMinutes(addDays(now, -20 * i), 10), status: 'dna', mode: 'face_to_face', statusHistory: [{ status: 'dna', at: addDays(now, -20 * i), by: 'system-seed' }] });

  // OOH: centre sessions (today & tomorrow all day for demo usability), shifts, cases
  const roundNow = new Date(Math.ceil(nowDate.getTime() / 600000) * 600000).toISOString();
  for (const tid of [sh, so, wd, lk]) {
    const centres = sites[tid].filter((sid) => db.sites[sid].kind === 'treatment_centre');
    const gps = [oohStaff[tid].gp1, oohStaff[tid].gp2].filter(Boolean);
    if (tid === sh) gps.push(gpB);
    for (const c of centres) {
      for (let d = -1; d <= 1; d++) {
        const date = addDays(now, d).slice(0, 10);
        const start = `${date}T00:00:00.000Z`; const end = `${date}T23:50:00.000Z`;
        if (db.sites[c].diaryMode === 'single') ins('sessions', { id: id('SES'), ...base(tid), diaryId: diaryOfSite(c), siteId: c, date, start, end, slotMinutes: 10, sessionType: 'OOH centre (whole centre, single mode)', cancelled: false, location: db.sites[c].name });
        else gps.forEach((g) => ins('sessions', { id: id('SES'), ...base(tid), diaryId: diaryOfSite(c), siteId: c, practitionerId: g, date, start, end, slotMinutes: 10, sessionType: 'OOH GP segment (multiple mode)', cancelled: false, location: db.sites[c].name }));
      }
    }
    // overnight shifts: 18:00 today → 08:00 tomorrow
    gps.forEach((g, i) => {
      if (i === 0 && centres.length > 1) {
        // Mobile GP covering two centres in one night (req 04 / 17): coverage roster across sites, one place at a time.
        ins('shifts', { id: id('SHF'), ...base(tid), staffId: g, siteId: centres[0], start: dublin(today, '18:00'), end: dublin(today, '23:00'), shiftType: 'Evening (mobile, part 1)', source: 'manual' });
        ins('shifts', { id: id('SHF'), ...base(tid), staffId: g, siteId: centres[1], start: dublin(today, '23:00'), end: dublin(addDays(now, 1).slice(0, 10), '08:00'), shiftType: 'Overnight (mobile, part 2)', source: 'manual' });
      } else ins('shifts', { id: id('SHF'), ...base(tid), staffId: g, siteId: centres[i % centres.length], start: dublin(today, '18:00'), end: dublin(addDays(now, 1).slice(0, 10), '08:00'), shiftType: 'Overnight', source: 'manual' });
    });
    // blocks
    ins('blocks', { id: id('BLK'), ...base(tid), siteId: centres[0], practitionerId: db.sites[centres[0]].diaryMode === 'multiple' ? gps[0] : undefined, start: addMinutes(roundNow, 60), end: addMinutes(roundNow, 90), reason: 'Staff break (seed)', active: true });
  }
  db.shifts && Object.values(db.shifts).forEach(() => undefined);

  // OOH cases
  const caseStates: { state: OOHCase['state']; pr: Priority; minsAgo: number; route?: OOHCase['route']; type?: OOHCase['caseType'] }[] = [
    { state: 'waiting_triage', pr: 'Urgent', minsAgo: 25 }, { state: 'waiting_triage', pr: 'Routine', minsAgo: 50 }, { state: 'waiting_triage', pr: 'Routine', minsAgo: 12 },
    { state: 'waiting_despatch', pr: 'Urgent', minsAgo: 70, type: 'Home Visit' }, { state: 'waiting_despatch', pr: 'Routine', minsAgo: 40, type: 'Doctor Advice' },
    { state: 'transmitted_to_centre', pr: 'Routine', minsAgo: 35 }, { state: 'arrived', pr: 'Routine', minsAgo: 90 },
    { state: 'closed', pr: 'Routine', minsAgo: 300 }, { state: 'closed', pr: 'Urgent', minsAgo: 400 }, { state: 'closed', pr: 'Routine', minsAgo: 1500, type: 'Nurse Advice' },
    { state: 'closed', pr: 'Emergency', minsAgo: 2000 }, { state: 'closed', pr: 'Routine', minsAgo: 2900, route: 'direct_without_appointment' }, { state: 'draft', pr: 'Routine', minsAgo: 3 },
  ];
  let caseNo = 1;
  for (const tid of [sh, so, wd, lk]) {
    const pids = patients[tid];
    const st = oohStaff[tid];
    const centre = sites[tid].find((s) => db.sites[s].kind === 'treatment_centre')!;
    caseStates.forEach((cs, i) => {
      const cid = id('CASE');
      const at = addMinutes(now, -cs.minsAgo);
      const pid = pids[(i + 1) % pids.length];
      const closed = cs.state === 'closed';
      const triaged = !['waiting_triage', 'draft'].includes(cs.state) && cs.route !== 'direct_without_appointment';
      const c: OOHCase = {
        id: cid, ...base(tid, { createdAt: at, createdBy: st.callTaker }), caseNumber: `C${String(100000 + caseNo++)}`, patientId: pid, callerName: i % 3 === 0 ? 'Parent (fictional)' : 'Patient', callerRelationship: i % 3 === 0 ? 'parent' : 'self',
        callbackNumber: db.patients[pid].phones.mobile ?? '099 555 0000', callReceivedAt: at, presentingComplaint: COMPLAINTS[i % COMPLAINTS.length], intakePriority: cs.pr, originalPriority: cs.pr,
        clinicalPriority: triaged ? cs.pr : undefined, caseType: cs.type ?? 'Treatment Centre', state: cs.state, route: cs.route ?? 'nurse_triage', triageBypassed: cs.route === 'direct_without_appointment',
        triageStatus: cs.route === 'direct_without_appointment' ? 'bypassed' : triaged ? 'completed' : 'not_started', centreId: ['transmitted_to_centre', 'arrived', 'closed'].includes(cs.state) && cs.type !== 'Nurse Advice' ? centre : undefined,
        appointmentStatus: ['transmitted_to_centre', 'arrived'].includes(cs.state) ? 'unbooked' : 'none', isTest: false, outcomeToOwnGp: true, callAttempts: i === 1 ? [{ at: addMinutes(at, 10), by: st.n1, result: 'no_answer', reason: 'No answer (seed)' }] : [],
        queueEnteredAt: addMinutes(at, triaged ? 15 : 0), outcome: closed ? (cs.type === 'Nurse Advice' ? 'Advice given' : 'Follow up with own GP') : undefined, closedAt: closed ? addMinutes(at, 120) : undefined,
        assignedGpId: closed ? st.gp1 : undefined, billing: closed ? { status: 'not_required' } : undefined,
      };
      db.cases[cid] = c;
      const E = (kind: string, m: number, actor: string, detail: any = {}, toState?: string) => ins('caseEvents', { id: id('EVT'), ...base(tid), caseId: cid, at: addMinutes(at, m), actorId: actor, kind, toState, detail });
      E('call_captured', 0, st.callTaker, { priority: cs.pr });
      if (cs.state !== 'draft') E(cs.route === 'direct_without_appointment' ? 'direct_transmission' : 'sent_to_nurse_queue', 1, st.callTaker, cs.route === 'direct_without_appointment' ? { route: cs.route, triageBypassed: true } : {}, cs.route === 'direct_without_appointment' ? 'transmitted_to_centre' : 'waiting_triage');
      if (triaged) {
        const nurse = i % 2 ? st.n1 : (st.n2 ?? st.n1);
        E('triage_started', 6 + (i % 5), nurse, { mode: i % 4 === 0 ? 'rapid' : 'full' }, 'in_triage');
        ins('triage', { id: id('TRI'), ...base(tid), caseId: cid, mode: i % 4 === 0 ? 'rapid' : 'full', nurseId: nurse, startedAt: addMinutes(at, 6 + (i % 5)), endedAt: addMinutes(at, 14 + (i % 7)), symptoms: c.presentingComplaint, onset: 'Today', pastHistory: 'Nil relevant (synthetic)', allergyStatus: 'unknown', priorityConfirmed: cs.pr, disposition: cs.type === 'Nurse Advice' ? 'nurse_advice' : cs.state === 'waiting_despatch' ? 'despatch' : 'treatment_centre', status: 'completed' });
        E(cs.type === 'Nurse Advice' ? 'closed_nurse_advice' : cs.state === 'waiting_despatch' ? 'triage_to_despatch' : 'triage_transmit', 15, nurse, {}, cs.type === 'Nurse Advice' ? 'closed' : cs.state === 'waiting_despatch' ? 'waiting_despatch' : 'transmitted_to_centre');
      }
      if (['arrived', 'closed'].includes(cs.state) && cs.type !== 'Nurse Advice') E('arrived', 40, st.recep, {}, 'arrived');
      if (closed && cs.type !== 'Nurse Advice') { E('consultation_started', 55, st.gp1, {}, 'in_consultation'); E('case_closed', 55 + 8 + (i % 9), st.gp1, { outcome: c.outcome }, 'closed'); }
    });
    // in-progress nurse call for emergency routing scenario
    if (tid === sh) {
      const busy = Object.values(db.cases).find((c) => c.tenantId === sh && c.state === 'waiting_triage' && c.intakePriority === 'Routine')!;
      busy.state = 'in_triage'; busy.triageStatus = 'in_progress'; busy.lockedBy = st.n2; busy.assignedNurseId = st.n2;
      Object.assign(db.nurseStates[st.n2], { currentCaseId: busy.id, currentCasePriority: 'Routine', currentCallStartedAt: addMinutes(now, -8) });
      ins('triage', { id: id('TRI'), ...base(tid), caseId: busy.id, mode: 'full', nurseId: st.n2, startedAt: addMinutes(now, -8), status: 'draft', symptoms: busy.presentingComplaint });
    }
  }
  // failed outbound message for retry demo (ShannonDoc)
  const failedCase = Object.values(db.cases).find((c) => c.tenantId === sh && c.state === 'closed')!;
  const fp = fictionalEnvelope('OOH_OUTCOME', '2.4-FICTIONAL', `  <Case number="${failedCase.caseNumber}"/>`, failedCase.caseNumber);
  ins('messages', { id: id('MSG'), ...base(sh), direction: 'outbound', partner: 'Healthlink', messageType: 'OOH_OUTCOME', messageVersion: '2.4-FICTIONAL', correlationId: `COR-${failedCase.id}`, idempotencyKey: `OOH-OUTCOME-${failedCase.id}`, payload: fp, payloadHash: demoHash(fp), status: 'failed', retryCount: 4, maxRetries: 3, attempts: [1, 2, 3, 4].map((n) => ({ at: addMinutes(now, -300 + n * 5), outcome: 'timeout' })), error: 'No acknowledgement — retry limit reached', relatedEntity: { kind: 'case_outcome', id: failedCase.id }, fictional: true });

  // finance: claims & invoices (Riverside)
  ins('claims', { id: id('CLM'), ...base(rv), patientId: sean.id, scheme: 'GMS_STC', itemCode: 'STC-DEMO-A', serviceDate: addDays(now, -12).slice(0, 10), amount: 2500, status: 'rejected', idempotencyKey: `CLAIM-GMS_STC-${sean.id}-${addDays(now, -12).slice(0, 10)}-STC-DEMO-A`, errors: ['AE: Fictional validation error (service date outside window)'], messageIds: [], history: [{ at: addDays(now, -12), by: 'U-claims-clara', status: 'submitted' }, { at: addDays(now, -11), by: 'system', status: 'rejected' }] });
  ins('claims', { id: id('CLM'), ...base(rv), patientId: mary.id, scheme: 'GMS_STC', itemCode: 'STC-DEMO-B', serviceDate: addDays(now, -20).slice(0, 10), amount: 5000, status: 'accepted', idempotencyKey: `CLAIM-GMS_STC-${mary.id}-${addDays(now, -20).slice(0, 10)}-STC-DEMO-B`, errors: [], messageIds: [], history: [{ at: addDays(now, -20), by: 'U-claims-clara', status: 'submitted' }, { at: addDays(now, -19), by: 'system', status: 'accepted' }] });
  ins('invoices', { id: id('INV'), ...base(rv), patientId: dupA.id, number: 'INV-SEED1', items: [{ description: 'Private consultation (demo fee)', amount: 6000 }], total: 6000, balance: 6000, status: 'open' });

  // eligibility history
  ins('eligibility', { id: id('ELG'), ...base(rv), patientId: mary.id, identifier: '9100001', scheme: 'GMS', result: 'eligible', validTo: '2027-12-31', assignedGp: db.staff[gpA].name, checkedAt: addDays(now, -10), source: 'pcrs_mock', stale: false });

  void pmR; void nurseR2; void dupB; void staffRef;
  db.meta.seq = seq + 10;
  // seed audit marker
  appendAudit(db, now, { userId: 'system-seed', tenantId: rv, role: 'sysadmin' }, { action: 'seed', entity: 'system', outcome: 'success', reason: `Synthetic seed ${seedNo}; ${Object.keys(db.patients).length} patients; hash ${demoHash(stableStringify(Object.keys(db.patients)))}` });
  // bloods: one appointment with an authorised order, one booked before the order exists (BLD-01 "order missing")
  {
    const nextWeekday = (() => { for (let d = 1; d < 7; d++) { const date = addDays(now, d).slice(0, 10); const w = new Date(date + 'T12:00:00Z').getUTCDay(); if (w !== 0 && w !== 6) return date; } return today; })();
    const bloodsDiary = Object.values(db.diaries).find((d) => d.tenantId === rv && d.kind === 'bloods')!;
    const sess = Object.values(db.sessions).find((x) => x.diaryId === bloodsDiary.id && x.date === nextWeekday)!;
    const o2 = ins('orders', { id: id('ORD'), ...base(rv), patientId: rvP[30], placerOrderNumber: 'PON-RIV-SEED2', category: 'lab', tests: ['FBC', 'Renal profile'], clinicalContext: 'Fictional review bloods', status: 'ordered', requesterId: gpA });
    for (const [k2, pid, orders] of [[0, rvP[30], [o2.id]], [1, rvP[31], []]] as const) {
      const st = addMinutes(sess.start, k2 * 10);
      ins('appointments', { id: id('APT'), ...base(rv), siteId: bloodsDiary.siteId, diaryId: bloodsDiary.id, sessionId: sess.id, appointmentType: 'Bloods', bookingSource: 'seed', patientId: pid, start: st, end: addMinutes(st, 10), status: 'booked', reason: 'Bloods', mode: 'face_to_face', orderIds: [...orders], statusHistory: [{ status: 'booked', at: now, by: 'system-seed' }] });
    }
  }
  return db;
}

export const DEMO_USERS: { id: string; label: string }[] = [];
