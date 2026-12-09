import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { useApp } from '../app';
import { Banner, Chip, Confirm, Denied, DocView, Empty, Field, IdentityBanner, Panel, PatientLink, StaffName, Table, Tabs, When, patientName, priorityKind, useQ } from '../components';
import { addAllergy, addExternalMedication, addIdentifier, addProblem, discontinueMedication, inactivateAllergy, makeFictionalIhi, mergePatients, readChart, recordConsent, recordSmoking, registerPatient, searchPatients, setAllergyStatus, setPatientStatus, setProblemStatus, updateDemographics } from '../../domain/services/patients';
import { acceptAiDraftIntoNote, AI_LABEL, amendNote, approvePrescription, createEncounter, createRepeatSeries, currentDraft, draftPrescription, generateAiDraft, issuePrescription, markEncounterEnteredInError, markPrescriptionError, recordInstructions, recordObservations, reorderFromMedication, renderPrescription, saveNote, searchCatalogue, signNote, toImperial, updateEncounter, verifyNoteIntegrity } from '../../domain/services/clinical';
import { createDocument, createTask, issueSickCert, markDocumentError, printDocument, readDocument, renderTemplate, scanDocument, TEMPLATES, verifyDocument } from '../../domain/services/documents';
import { createOrder, draftReferral, submitReferral, verifyResultOriginal } from '../../domain/services/results';
import { checkEligibility, latestEligibility, recordBillingDecision } from '../../domain/services/finance';
import { auditQuery, exportPatient, setRestrictedSections } from '../../domain/services/governance';
import { calculatorInputs, createCarePlan, CARE_PLAN_TEMPLATES, enrol, preventivePrompts, printCarePlan, screeningAction, startPregnancy, addAntenatalVisit, maternityClaim } from '../../domain/services/programmes';
import { CATALOGUE, lookupCode } from '../../data/catalogue';
import { eur } from '../../domain/platform';
import type { Allergy, CodedConcept, Observation, Patient, PrescriptionItem, ReferralPathway } from '../../domain/types';

// ---------------- Search ----------------
export function PatientSearch() {
  const [sp, setSp] = useSearchParams();
  const [text, setText] = useState(sp.get('q') ?? '');
  const [dob, setDob] = useState('');
  const [status, setStatus] = useState<'active' | 'any'>('active');
  const { can, q, p } = useApp();
  const submitted = sp.get('q') ?? '';
  const res = useQ((t) => submitted || dob ? searchPatients(t, { text: submitted, dob: dob || undefined, status }) : [], [submitted, dob, status]);
  const cases = useQ((t) => submitted && /\d/.test(submitted) ? t.list('cases', (c) => c.caseNumber.toLowerCase().includes(submitted.toLowerCase())) : [], [submitted]);
  void q;
  return (
    <>
      <h1>Patient search</h1>
      <form className="row" onSubmit={(e) => { e.preventDefault(); setSp(text ? { q: text } : {}); }}>
        <Field label="Name, address, phone, DOB, IHI, PPSN, GMS or case number"><input value={text} onChange={(e) => setText(e.target.value)} /></Field>
        <Field label="Date of birth"><input type="date" value={dob} onChange={(e) => setDob(e.target.value)} /></Field>
        <Field label="Status"><select value={status} onChange={(e) => setStatus(e.target.value as 'active' | 'any')}><option value="active">Active only</option><option value="any">Include inactive / deceased</option></select></Field>
        <button type="submit">Search</button>
        {can('patient.register') && <Link className="button secondary" to="/patients/new">Register patient</Link>}
      </form>
      <Denied error={res.error} />
      {!submitted && !dob ? <Empty>Enter a search term. Every search is recorded in the audit trail.</Empty> : (
        <Table rowKey={(r) => r.id} rows={res.data ?? []} empty="No matching patients in this organisation." cols={[
          { key: 'n', label: 'Name', render: (r) => <PatientLink p={r} /> },
          { key: 'd', label: 'DOB', render: (r) => r.dob ?? 'unknown' },
          { key: 'a', label: 'Address', render: (r) => r.addressLines.join(', ') },
          { key: 'i', label: 'Identifiers', render: (r) => r.identifiers.map((i) => `${i.type} ${i.value}`).join(' · ') },
          { key: 's', label: 'Status', render: (r) => <Chip kind={r.status === 'active' ? 'ok' : 'warn'}>{r.status}</Chip> },
          { key: 'g', label: 'Registered GP', render: (r) => <StaffName id={r.registeredGpId} /> },
        ]} />
      )}
      {(cases.data?.length ?? 0) > 0 && <Panel title="Matching OOH cases"><ul>{cases.data!.map((c) => <li key={c.id}><Link to={`/ooh/case/${c.id}`}>{c.caseNumber}</Link> — {patientName(p.db.patients[c.patientId])}</li>)}</ul></Panel>}
    </>
  );
}

// ---------------- Registration ----------------
export function RegisterPatient() {
  const { run, p, ctx } = useApp();
  const nav = useNavigate();
  const tenant = p.db.tenants[ctx.tenantId];
  const gps = Object.values(p.db.staff).filter((s) => s.assignments.some((a) => a.tenantId === ctx.tenantId && ['gp', 'ooh_gp'].includes(a.role)));
  const [f, setF] = useState({ given: '', family: '', dob: '', gender: 'female' as Patient['gender'], a1: '', a2: '', eircode: '', mobile: '', gp: gps[0]?.id ?? '', ihi: '', gms: '', status: 'registered' as Patient['registrationStatus'] });
  const [dupWarn, setDupWarn] = useState('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = (confirmNotDuplicate = false) => {
    const identifiers = [
      ...(f.ihi ? [{ type: 'IHI' as const, value: f.ihi.replace(/\s/g, ''), issuer: 'IHI (simulated)', verified: false, provenance: 'manual entry' }] : []),
      ...(f.gms ? [{ type: 'GMS' as const, value: f.gms, issuer: 'PCRS (simulated)', verified: false, provenance: 'manual entry' }] : []),
    ];
    let msg = '';
    const r = run((t) => {
      try {
        return registerPatient(t, { given: f.given, family: f.family, dob: f.dob || undefined, gender: f.gender, addressLines: [f.a1, f.a2].filter(Boolean), eircode: f.eircode || undefined, phones: { mobile: f.mobile || undefined }, registeredGpId: f.gp || undefined, identifiers, registrationStatus: f.status, confirmNotDuplicate, context: tenant.modes.includes('practice') ? 'practice' : 'ooh' });
      } catch (e) { if ((e as Error).message.startsWith('Possible duplicate')) msg = (e as Error).message; throw e; }
    }, 'Patient registered');
    setDupWarn(msg);
    if (r) nav(`/patients/${r.id}`);
  };
  return (
    <>
      <h1>Register patient</h1>
      <Banner>Use fictional details only. Minimum data for practice registration: names, DOB, gender, two address lines and registered GP. Identifiers are validated (demo check digits) and checked for duplicates.</Banner>
      <form className="panel grid2" onSubmit={(e) => { e.preventDefault(); submit(false); }}>
        <Field label="Given name *"><input required value={f.given} onChange={set('given')} /></Field>
        <Field label="Family name *"><input required value={f.family} onChange={set('family')} /></Field>
        <Field label="Date of birth *"><input type="date" value={f.dob} onChange={set('dob')} /></Field>
        <Field label="Gender *"><select value={f.gender} onChange={set('gender')}><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="unknown">Unknown</option></select></Field>
        <Field label="Address line 1 *"><input value={f.a1} onChange={set('a1')} /></Field>
        <Field label="Address line 2 *"><input value={f.a2} onChange={set('a2')} /></Field>
        <Field label="Eircode (fictional Z99…)"><input value={f.eircode} onChange={set('eircode')} /></Field>
        <Field label="Mobile (fictional 099 555…)"><input value={f.mobile} onChange={set('mobile')} /></Field>
        <Field label="Registration"><select value={f.status} onChange={set('status')}><option value="registered">Registered</option><option value="temporary">Temporary</option><option value="not_registered">Not registered</option></select></Field>
        <Field label="Registered GP"><select value={f.gp} onChange={set('gp')}><option value="">—</option>{gps.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</select></Field>
        <Field label="IHI (optional, fictional)" hint={`Example valid fictional IHI: ${makeFictionalIhi(4242)}`}><input value={f.ihi} onChange={set('ihi')} /></Field>
        <Field label="GMS number (optional, fictional 9…)"><input value={f.gms} onChange={set('gms')} /></Field>
        <div className="row"><button type="submit">Register</button></div>
      </form>
      {dupWarn && <Banner kind="warn">{dupWarn} <button onClick={() => submit(true)}>I have reviewed — not a duplicate, register anyway</button></Banner>}
    </>
  );
}

// ---------------- Chart ----------------
export function PatientChart() {
  const { id = '' } = useParams();
  const { p, ctx, setCtx, can } = useApp();
  const chart = useQ((t) => readChart(t, id), [id]);
  const tenant = p.db.tenants[ctx.tenantId];
  if (chart.error) {
    return <><h1>Patient record</h1><Denied error={chart.error} />
      {chart.error.includes('NotFound') && <p>The record does not exist in this organisation. Records held by other organisations are not visible here.</p>}</>;
  }
  const c = chart.data!;
  const pt = c.patient;
  return (
    <>
      <IdentityBanner p={pt} extra={pt.mergedInto ? <Link to={`/patients/${pt.mergedInto}`}>Go to surviving record</Link> : undefined} />
      {c.masked.length > 0 && (
        <Banner kind="warn">Restricted sections hidden: {c.masked.join(', ')}.{' '}
          {can('clinical.read') && <Confirm label="Break glass" prompt="Clinical reason for access (audited)" className="danger" onConfirm={(reason) => setCtx({ ...ctx, breakGlass: { reason, at: p.nowIso() } })} />}
        </Banner>
      )}
      {ctx.breakGlass && <Banner kind="error">Break-glass active: “{ctx.breakGlass.reason}”. Access is audited. <button className="secondary" onClick={() => setCtx({ ...ctx, breakGlass: undefined })}>End break-glass</button></Banner>}
      <Tabs tabs={[
        { id: 'summary', label: 'Summary', content: () => <Summary patientId={id} /> },
        { id: 'enc', label: 'Consultations', content: () => <Encounters patientId={id} /> },
        { id: 'rx', label: 'Prescriptions', content: () => <Prescriptions patientId={id} />, hidden: !can('rx.prepare') && !can('clinical.read') },
        { id: 'obs', label: 'Observations', content: () => <Observations patientId={id} /> },
        { id: 'res', label: 'Results & referrals', content: () => <ResultsTab patientId={id} />, hidden: !tenant.modes.includes('practice') },
        { id: 'docs', label: 'Documents', content: () => <Documents patientId={id} /> },
        { id: 'prog', label: 'Programmes & care', content: () => <ProgrammesTab patientId={id} />, hidden: !tenant.modes.includes('practice') },
        { id: 'ooh', label: 'OOH cases', content: () => <CasesTab patientId={id} />, hidden: !tenant.modes.includes('ooh') },
        { id: 'fin', label: 'Eligibility & billing', content: () => <BillingTab patientId={id} /> },
        { id: 'demo', label: 'Demographics & admin', content: () => <Demographics patient={pt} /> },
        { id: 'audit', label: 'Access log', content: () => <PatientAudit patientId={id} />, hidden: !can('audit.view') },
      ]} />
    </>
  );
}

function Summary({ patientId }: { patientId: string }) {
  const { run, can } = useApp();
  const chart = useQ((t) => readChart(t, patientId), [patientId]);
  const prompts = useQ((t) => t.tenant.modes.includes('practice') ? preventivePrompts(t, patientId) : [], [patientId]);
  const [probQ, setProbQ] = useState('');
  const [probKind, setProbKind] = useState<'medical' | 'surgical' | 'family' | 'social'>('medical');
  const [al, setAl] = useState({ substance: '', substanceClass: '', reaction: '', type: 'allergy' as Allergy['type'], category: 'drug' as Allergy['category'] });
  const [med, setMed] = useState({ name: '', dose: '', route: 'oral', frequency: '', quantity: '', origin: 'external' as 'external' | 'handwritten', prescriberName: '' });
  const codes = useMemo(() => probQ.length > 1 ? lookupCode(probQ).slice(0, 6) : [], [probQ]);
  if (!chart.data) return <Denied error={chart.error} />;
  const { patient, problems, allergies, medications } = chart.data;
  const write = can('clinical.write');
  return (
    <div className="grid2">
      <Panel title="Problems">
        <Table rowKey={(x) => x.id} rows={problems.sort((a, b) => a.status.localeCompare(b.status))} empty="No problems recorded." cols={[
          { key: 'c', label: 'Problem', render: (x) => <>{x.code.display} <small className="muted">{x.code.system} {x.code.code}</small></> },
          { key: 'k', label: 'Kind', render: (x) => x.kind },
          { key: 's', label: 'Status', render: (x) => <Chip kind={x.status === 'active' ? 'warn' : 'muted'}>{x.status}</Chip> },
          { key: 'o', label: 'Onset', render: (x) => x.onset ?? '—' },
          { key: 'a', label: '', render: (x) => write && x.status === 'active' ? <button className="link" onClick={() => run((t) => setProblemStatus(t, x.id, 'resolved', 'Resolved at review'), 'Problem resolved')}>Resolve</button> : null },
        ]} />
        {write && (
          <div className="row">
            <Field label="Add coded problem (ICPC-2 / ICD-10 demo subset)"><input value={probQ} onChange={(e) => setProbQ(e.target.value)} placeholder="e.g. diabetes, T90" /></Field>
            <Field label="Kind"><select value={probKind} onChange={(e) => setProbKind(e.target.value as typeof probKind)}><option>medical</option><option>surgical</option><option>family</option><option>social</option></select></Field>
            {codes.map((c) => <button key={c.system + c.code} className="secondary" onClick={() => { run((t) => addProblem(t, patientId, { code: c, status: 'active', kind: probKind }), 'Problem added'); setProbQ(''); }}>{c.code} {c.display}</button>)}
          </div>
        )}
      </Panel>
      <Panel title="Allergies & adverse reactions">
        <p>Status: <Chip kind={patient.allergyStatus === 'has_allergies' ? 'err' : patient.allergyStatus === 'nkda' ? 'ok' : 'warn'}>{patient.allergyStatus}</Chip>
          {write && patient.allergyStatus !== 'nkda' && <button className="link" onClick={() => run((t) => setAllergyStatus(t, patientId, 'nkda'), 'Recorded NKDA')}>Record NKDA</button>}</p>
        <Table rowKey={(x) => x.id} rows={allergies} empty="No allergies recorded." cols={[
          { key: 's', label: 'Substance', render: (x) => <>{x.substance} {x.substanceClass && <small className="muted">({x.substanceClass})</small>}</> },
          { key: 't', label: 'Type', render: (x) => `${x.category} ${x.type}` },
          { key: 'r', label: 'Reaction', render: (x) => x.reaction },
          { key: 'a', label: 'Status', render: (x) => x.active ? <Chip kind="err">active</Chip> : <Chip kind="muted">inactive: {x.inactiveReason}</Chip> },
          { key: 'b', label: '', render: (x) => write && x.active ? <Confirm label="Inactivate" prompt="Reason" onConfirm={(r) => run((t) => inactivateAllergy(t, x.id, r), 'Allergy inactivated')} /> : null },
        ]} />
        {write && (
          <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => addAllergy(t, patientId, { substance: al.substance, substanceClass: al.substanceClass || undefined, reaction: al.reaction, type: al.type, category: al.category, recordedDate: t.now.slice(0, 10), active: true } as any), 'Allergy recorded'); setAl({ ...al, substance: '', reaction: '' }); }}>
            <Field label="Substance"><input required value={al.substance} onChange={(e) => setAl({ ...al, substance: e.target.value })} /></Field>
            <Field label="Class (demo)"><select value={al.substanceClass} onChange={(e) => setAl({ ...al, substanceClass: e.target.value })}><option value="">—</option>{[...new Set(CATALOGUE.map((c) => c.drugClass))].map((c) => <option key={c}>{c}</option>)}</select></Field>
            <Field label="Reaction"><input required value={al.reaction} onChange={(e) => setAl({ ...al, reaction: e.target.value })} /></Field>
            <Field label="Type"><select value={al.type} onChange={(e) => setAl({ ...al, type: e.target.value as Allergy['type'] })}><option value="allergy">Allergy</option><option value="intolerance">Intolerance</option><option value="adverse_reaction">Adverse reaction</option></select></Field>
            <button type="submit">Add</button>
          </form>
        )}
      </Panel>
      <Panel title="Medication">
        <Table rowKey={(x) => x.id} rows={medications.sort((a, b) => a.status.localeCompare(b.status))} empty="No medication recorded." cols={[
          { key: 'n', label: 'Medicine (fictional)', render: (x) => x.name },
          { key: 'd', label: 'Dose', render: (x) => `${x.dose} ${x.route} ${x.frequency}` },
          { key: 'o', label: 'Origin', render: (x) => x.origin.replace('_', ' ') + (x.prescriberName ? ` (${x.prescriberName})` : '') },
          { key: 's', label: 'Status', render: (x) => <Chip kind={x.status === 'current' ? 'ok' : 'muted'}>{x.status}</Chip> },
          { key: 'a', label: '', render: (x) => x.status === 'current' && <span className="row">
            {can('rx.prepare') && x.catalogueId && <button className="link" onClick={() => run((t) => reorderFromMedication(t, x.id, 'GMS'), 'Draft re-order created — see Prescriptions tab')}>Re-order</button>}
            {write && <Confirm label="Stop" prompt="Reason for discontinuing" onConfirm={(r) => run((t) => discontinueMedication(t, x.id, r), 'Medication stopped')} />}
          </span> },
        ]} />
        {write && (
          <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => addExternalMedication(t, patientId, { ...med, startDate: t.now.slice(0, 10) }), 'External medication recorded'); }}>
            <Field label="External / handwritten medicine"><input required value={med.name} onChange={(e) => setMed({ ...med, name: e.target.value })} /></Field>
            <Field label="Dose"><input required value={med.dose} onChange={(e) => setMed({ ...med, dose: e.target.value })} /></Field>
            <Field label="Frequency"><input required value={med.frequency} onChange={(e) => setMed({ ...med, frequency: e.target.value })} /></Field>
            <Field label="Quantity"><input required value={med.quantity} onChange={(e) => setMed({ ...med, quantity: e.target.value })} /></Field>
            <Field label="Origin"><select value={med.origin} onChange={(e) => setMed({ ...med, origin: e.target.value as 'external' })}><option value="external">External prescriber</option><option value="handwritten">Handwritten here</option></select></Field>
            <Field label="Prescriber"><input value={med.prescriberName} onChange={(e) => setMed({ ...med, prescriberName: e.target.value })} /></Field>
            <button type="submit">Add</button>
          </form>
        )}
      </Panel>
      <Panel title="Social & prompts">
        <p>Smoking: {patient.smoking ? `${patient.smoking.status} (${patient.smoking.recordedAt.slice(0, 10)})` : 'not recorded'}{' '}
          {write && ['never', 'ex-smoker', 'current smoker'].map((s) => <button key={s} className="link" onClick={() => run((t) => recordSmoking(t, patientId, s), 'Smoking status recorded')}>{s}</button>)}</p>
        {patient.specialNotes.length > 0 && <><h3>Special notes</h3><ul>{patient.specialNotes.map((n, i) => <li key={i}><strong>{n.title}</strong> ({n.type}): {n.text}</li>)}</ul></>}
        <h3>Preventive prompts</h3>
        {(prompts.data ?? []).length ? <ul>{prompts.data!.map((x) => <li key={x}>{x}</li>)}</ul> : <Empty>No prompts.</Empty>}
        <small className="muted">Prompts are administrative reminders from configured placeholder rules, not clinical advice.</small>
      </Panel>
    </div>
  );
}

function Encounters({ patientId }: { patientId: string }) {
  const { run, can, p } = useApp();
  const nav = useNavigate();
  const list = useQ((t) => t.list('encounters', (e) => e.patientId === patientId).sort((a, b) => b.serviceDate.localeCompare(a.serviceDate)), [patientId]);
  const [type, setType] = useState<'face_to_face' | 'telephone' | 'video' | 'home' | 'admin' | 'walk_in'>('face_to_face');
  const [back, setBack] = useState({ date: '', reason: '' });
  const tenant = p.db.tenants[useApp().ctx.tenantId];
  return (
    <Panel title="Consultations">
      {can('encounter.create') && tenant.modes.includes('practice') && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); const enc = run((t) => createEncounter(t, { patientId, type, serviceDate: back.date ? new Date(back.date).toISOString() : undefined, backEntryReason: back.reason || undefined }), 'Consultation opened'); if (enc) nav(`/patients/${patientId}/encounter/${enc.id}`); }}>
          <Field label="Type"><select value={type} onChange={(e) => setType(e.target.value as typeof type)}><option value="face_to_face">Face to face</option><option value="walk_in">Walk-in</option><option value="telephone">Telephone</option><option value="video">Video</option><option value="home">Home visit</option><option value="admin">Administrative</option></select></Field>
          <Field label="Back-entry service date/time (downtime)"><input type="datetime-local" value={back.date} onChange={(e) => setBack({ ...back, date: e.target.value })} /></Field>
          <Field label="Back-entry reason"><input value={back.reason} onChange={(e) => setBack({ ...back, reason: e.target.value })} /></Field>
          <button type="submit">Start consultation</button>
        </form>
      )}
      <Denied error={list.error} />
      <Table rowKey={(e) => e.id} rows={list.data ?? []} empty="No consultations." cols={[
        { key: 'd', label: 'Service date', render: (e) => <><When iso={e.serviceDate} />{e.backEntry && <Chip kind="warn" title={e.backEntryReason}>back-entry</Chip>}</> },
        { key: 't', label: 'Type', render: (e) => `${e.mode} · ${e.type.replace(/_/g, ' ')}` },
        { key: 'c', label: 'Clinician', render: (e) => <StaffName id={e.clinicianId} /> },
        { key: 'dx', label: 'Diagnosis', render: (e) => e.diagnosis?.display ?? '—' },
        { key: 's', label: 'Status', render: (e) => <Chip kind={e.status === 'signed' ? 'ok' : e.status === 'open' ? 'info' : 'err'}>{e.status}</Chip> },
        { key: 'o', label: '', render: (e) => <Link to={`/patients/${patientId}/encounter/${e.id}`}>Open</Link> },
      ]} />
    </Panel>
  );
}

function Observations({ patientId }: { patientId: string }) {
  const { run, can, p, ctx } = useApp();
  const obs = useQ((t) => t.list('observations', (o) => o.patientId === patientId && !o.enteredInError).sort((a, b) => b.takenAt.localeCompare(a.takenAt)), [patientId]);
  const [v, setV] = useState<Record<string, string>>({});
  const imperial = p.db.tenants[ctx.tenantId].config.heightWeightUnits === 'imperial';
  const codes: Observation['code'][] = ['BP_SYS', 'BP_DIA', 'PULSE', 'TEMP', 'RR', 'SPO2', 'PAIN', 'HEIGHT', 'WEIGHT', 'PEFR'];
  return (
    <Panel title="Observations">
      {can('clinical.write') && (
        <form className="row" onSubmit={(e) => { e.preventDefault(); const vals = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== '').map(([k, x]) => [k, Number(x)])); run((t) => recordObservations(t, patientId, vals), 'Observations recorded'); setV({}); }}>
          {codes.map((c) => <Field key={c} label={c}><input inputMode="decimal" size={5} value={v[c] ?? ''} onChange={(e) => setV({ ...v, [c]: e.target.value })} /></Field>)}
          <button type="submit">Record</button>
        </form>
      )}
      <small className="muted">Height/weight entered in SI units; BMI is derived. Range checks reject implausible values.</small>
      <Table rowKey={(o) => o.id} rows={obs.data ?? []} cols={[
        { key: 't', label: 'Taken', render: (o) => <When iso={o.takenAt} /> },
        { key: 'c', label: 'Code', render: (o) => o.code },
        { key: 'v', label: 'Value', render: (o) => <>{String(o.value)} {o.unit}{imperial && typeof o.value === 'number' && toImperial(o.code, o.value) ? ` (${toImperial(o.code, o.value)})` : ''}</> },
        { key: 's', label: 'Source', render: (o) => o.source },
      ]} />
    </Panel>
  );
}

function Prescriptions({ patientId }: { patientId: string }) {
  const { run, can, q } = useApp();
  const rx = useQ((t) => t.list('prescriptions', (r) => r.patientId === patientId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [patientId]);
  const series = useQ((t) => t.list('repeatSeries', (s) => s.patientId === patientId), [patientId]);
  const [view, setView] = useState<string>();
  return (
    <>
      {can('rx.prepare') && <RxComposer patientId={patientId} />}
      <Panel title="Prescriptions">
        <Table rowKey={(r) => r.id} rows={rx.data ?? []} empty="No prescriptions." cols={[
          { key: 'd', label: 'Created', render: (r) => <When iso={r.createdAt} /> },
          { key: 'i', label: 'Items', render: (r) => r.items.map((i) => `${i.name} ${i.strength} — ${i.dose} ${i.frequency} × ${i.durationDays}d`).join('; ') },
          { key: 'w', label: 'Warnings (fictional)', render: (r) => r.items.flatMap((i) => i.warnings).map((w) => <Chip key={w} kind="warn">{w}</Chip>) },
          { key: 's', label: 'Status', render: (r) => <Chip kind={r.status === 'issued' || r.status === 'transmitted' ? 'ok' : r.status === 'draft' ? 'info' : 'muted'}>{r.scheme} {r.kind} · {r.status}</Chip> },
          { key: 'a', label: 'Actions', render: (r) => <RxActions id={r.id} status={r.status} onView={() => setView(r.id)} /> },
        ]} />
        {view && (() => { const r = q((t) => t.db.prescriptions[view]); return r ? <DocView title={`Prescription ${r.id} (preview)`} content={q((t) => renderPrescription(t, r))} /> : null; })()}
      </Panel>
      <Panel title="Repeat series">
        <Table rowKey={(s) => s.id} rows={series.data ?? []} empty="No repeat series." cols={[
          { key: 'n', label: 'Item', render: (s) => `${s.item.name} ${s.item.dose} ${s.item.frequency}` },
          { key: 'c', label: 'Issues', render: (s) => `${s.issuesCount} / ${s.maxIssues}` },
          { key: 'r', label: 'Review date', render: (s) => s.reviewDate },
          { key: 'a', label: 'Active', render: (s) => s.active ? 'yes' : 'no' },
        ]} />
        {can('rx.approve') && <RepeatSeriesForm patientId={patientId} />}
      </Panel>
      <small className="muted">All medicines are fictional catalogue entries. Warnings are FICTIONAL demonstration flags, not drug advice. Printed prescriptions carry a watermark and are not valid prescriptions.</small>
      {void run}
    </>
  );
}

function RxActions({ id, status, onView }: { id: string; status: string; onView: () => void }) {
  const { run, can, q } = useApp();
  const [ph, setPh] = useState('');
  const [over, setOver] = useState('');
  const pharmacies = q((t) => t.list('directory', (d) => d.kind === 'pharmacy' && !!d.healthmail));
  const rx = q((t) => t.db.prescriptions[id]);
  const needsOverride = rx.items.some((i) => i.warnings.length);
  return (
    <div className="row">
      <button className="link" onClick={onView}>Preview</button>
      {status === 'draft' && can('rx.approve') && (<>
        {needsOverride && <input aria-label="Override rationale for fictional warnings" placeholder="Override rationale" value={over} onChange={(e) => setOver(e.target.value)} />}
        <button onClick={() => run((t) => approvePrescription(t, id, needsOverride ? Object.fromEntries(rx.items.map((_, i) => [i, over])) : {}), 'Prescription approved')}>Approve</button>
      </>)}
      {status === 'draft' && !can('rx.approve') && <Chip kind="muted">Awaiting prescriber approval</Chip>}
      {status === 'approved' && <>
        <button onClick={() => run((t) => issuePrescription(t, id, 'print'), 'Printed (watermarked)')}>Print</button>
        {can('rx.transmit') && <><select aria-label="Pharmacy" value={ph} onChange={(e) => setPh(e.target.value)}><option value="">Pharmacy…</option>{pharmacies.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select>
          <button onClick={() => run((t) => issuePrescription(t, id, 'healthmail', ph), 'Queued to simulated Healthmail')}>Send (simulated Healthmail)</button></>}
      </>}
      {['approved', 'issued', 'transmitted'].includes(status) && can('rx.approve') && <Confirm label="Entered in error" prompt="Reason" onConfirm={(r) => run((t) => markPrescriptionError(t, id, r), 'Marked entered in error')} />}
    </div>
  );
}

function RxComposer({ patientId, encounterId, caseId }: { patientId: string; encounterId?: string; caseId?: string }) {
  const { run } = useApp();
  const [qtext, setQ] = useState('');
  const [scheme, setScheme] = useState<'GMS' | 'private'>('GMS');
  const [items, setItems] = useState<Omit<PrescriptionItem, 'warnings' | 'name' | 'strength' | 'form'>[]>([]);
  const hits = useMemo(() => qtext.length > 1 ? searchCatalogue(qtext).slice(0, 6) : [], [qtext]);
  return (
    <Panel title="New prescription (fictional catalogue)">
      <div className="row">
        <Field label="Search medicine (generic or brand)"><input value={qtext} onChange={(e) => setQ(e.target.value)} placeholder="e.g. Demoprofen" /></Field>
        <Field label="Scheme"><select value={scheme} onChange={(e) => setScheme(e.target.value as 'GMS')}><option>GMS</option><option value="private">Private</option></select></Field>
        {hits.map((c) => <button key={c.id} className="secondary" onClick={() => { setItems([...items, { catalogueId: c.id, dose: '', route: c.defaultRoute, frequency: '', durationDays: 5, quantity: '' }]); setQ(''); }}>{c.generic}{c.brand ? ` (${c.brand})` : ''} {c.strength} {c.form}{c.ost ? ' · OST' : ''}</button>)}
      </div>
      {items.map((it, i) => {
        const c = CATALOGUE.find((x) => x.id === it.catalogueId)!;
        const upd = (k: string, v: string | number) => setItems(items.map((x, j) => j === i ? { ...x, [k]: v } : x));
        return (
          <div key={i} className="row">
            <strong>{c.generic} {c.strength}</strong>
            <Field label="Dose"><input value={it.dose} onChange={(e) => upd('dose', e.target.value)} size={8} /></Field>
            <Field label="Route"><input value={it.route} onChange={(e) => upd('route', e.target.value)} size={6} /></Field>
            <Field label="Frequency"><input value={it.frequency} onChange={(e) => upd('frequency', e.target.value)} size={10} /></Field>
            <Field label="Days"><input type="number" value={it.durationDays} onChange={(e) => upd('durationDays', Number(e.target.value))} style={{ width: 70 }} /></Field>
            <Field label="Quantity"><input value={it.quantity} onChange={(e) => upd('quantity', e.target.value)} size={6} /></Field>
            <button className="link" onClick={() => setItems(items.filter((_, j) => j !== i))}>Remove</button>
          </div>
        );
      })}
      {items.length > 0 && <button onClick={() => { if (run((t) => draftPrescription(t, { patientId, encounterId, caseId, scheme, kind: 'acute', items }), 'Draft prescription created')) setItems([]); }}>Create draft</button>}
    </Panel>
  );
}

function RepeatSeriesForm({ patientId }: { patientId: string }) {
  const { run } = useApp();
  const [cat, setCat] = useState(CATALOGUE.find((c) => !c.ost)!.id);
  const [f, setF] = useState({ dose: '1 tablet', frequency: 'once daily', quantity: '28', max: 6, review: '' });
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => createRepeatSeries(t, patientId, { catalogueId: cat, dose: f.dose, route: 'oral', frequency: f.frequency, durationDays: 28, quantity: f.quantity }, 'GMS', f.max, f.review), 'Repeat series created'); }}>
      <Field label="Medicine"><select value={cat} onChange={(e) => setCat(e.target.value)}>{CATALOGUE.filter((c) => !c.ost).map((c) => <option key={c.id} value={c.id}>{c.generic} {c.strength}</option>)}</select></Field>
      <Field label="Dose"><input value={f.dose} onChange={(e) => setF({ ...f, dose: e.target.value })} /></Field>
      <Field label="Frequency"><input value={f.frequency} onChange={(e) => setF({ ...f, frequency: e.target.value })} /></Field>
      <Field label="Max issues"><input type="number" value={f.max} onChange={(e) => setF({ ...f, max: Number(e.target.value) })} style={{ width: 70 }} /></Field>
      <Field label="Review date"><input type="date" required value={f.review} onChange={(e) => setF({ ...f, review: e.target.value })} /></Field>
      <button type="submit">Create repeat series</button>
    </form>
  );
}

function ResultsTab({ patientId }: { patientId: string }) {
  const { run, can, p } = useApp();
  const results = useQ((t) => t.list('results', (r) => r.patientId === patientId).sort((a, b) => b.receivedAt.localeCompare(a.receivedAt)), [patientId]);
  const orders = useQ((t) => t.list('orders', (o) => o.patientId === patientId), [patientId]);
  const refs = useQ((t) => t.list('referrals', (r) => r.patientId === patientId), [patientId]);
  const [tests, setTests] = useState('FBC, U&E');
  const [ref, setRef] = useState({ pathway: 'general' as ReferralPathway, recipient: 'Fictional General Hospital — Medicine', urgency: 'routine' as 'routine', reason: '' });
  return (
    <>
      <Panel title="Results">
        <Table rowKey={(r) => r.id} rows={results.data ?? []} empty="No results." cols={[
          { key: 'd', label: 'Received', render: (r) => <When iso={r.receivedAt} /> },
          { key: 'g', label: 'Test', render: (r) => r.testGroup },
          { key: 'v', label: 'Values', render: (r) => r.analytes.map((a) => `${a.name} ${a.value}${a.unit ? ' ' + a.unit : ''}${a.abnormalFlag && a.abnormalFlag !== 'N' ? ` [${a.abnormalFlag}]` : ''}`).join('; ') },
          { key: 's', label: 'Review', render: (r) => <><Chip kind={r.reviewStatus === 'signed_off' ? 'ok' : 'warn'}>{r.reviewStatus}</Chip>{r.abnormal && <Chip kind="err">abnormal</Chip>}</> },
          { key: 'i', label: 'Original', render: (r) => verifyResultOriginal(r) ? <Chip kind="ok">intact</Chip> : <Chip kind="err">altered</Chip> },
        ]} />
        <Link to="/results">Open results inbox</Link>
      </Panel>
      <Panel title="Orders">
        {can('order.create') && <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => createOrder(t, { patientId, category: 'lab', tests: tests.split(',').map((x) => x.trim()).filter(Boolean), clinicalContext: 'Routine review (synthetic)' }), 'Order created; label printed; simulated order message queued'); }}>
          <Field label="Tests (comma separated)"><input value={tests} onChange={(e) => setTests(e.target.value)} /></Field><button type="submit">Order</button></form>}
        <Table rowKey={(o) => o.id} rows={orders.data ?? []} cols={[
          { key: 'n', label: 'Placer no.', render: (o) => o.placerOrderNumber },
          { key: 't', label: 'Tests', render: (o) => o.tests.join(', ') },
          { key: 's', label: 'Status', render: (o) => o.status },
          { key: 'd', label: 'Ordered', render: (o) => <When iso={o.createdAt} /> },
        ]} />
      </Panel>
      <Panel title="Referrals">
        {can('referral.create') && <form className="row" onSubmit={(e) => { e.preventDefault(); const r = run((t) => draftReferral(t, { patientId, ...ref }), 'Referral drafted'); if (r && can('referral.submit')) run((t) => submitReferral(t, r.id), 'Referral submitted to simulated Healthlink'); }}>
          <Field label="Pathway"><select value={ref.pathway} onChange={(e) => setRef({ ...ref, pathway: e.target.value as ReferralPathway })}>{['general', 'cancer_breast', 'cancer_lung', 'cancer_prostate', 'specialist_skin', 'specialist_endoscopy', 'internal'].map((x) => <option key={x}>{x}</option>)}</select></Field>
          <Field label="Recipient (fictional)"><input value={ref.recipient} onChange={(e) => setRef({ ...ref, recipient: e.target.value })} /></Field>
          <Field label="Urgency"><select value={ref.urgency} onChange={(e) => setRef({ ...ref, urgency: e.target.value as 'routine' })}><option>routine</option><option>soon</option><option>urgent</option></select></Field>
          <Field label="Reason"><input required value={ref.reason} onChange={(e) => setRef({ ...ref, reason: e.target.value })} /></Field>
          <button type="submit">Draft and submit</button></form>}
        <Table rowKey={(r) => r.id} rows={refs.data ?? []} cols={[
          { key: 'p', label: 'Pathway', render: (r) => r.pathway },
          { key: 'r', label: 'Recipient', render: (r) => r.recipient },
          { key: 's', label: 'Status', render: (r) => <Chip kind={r.status === 'rejected' ? 'err' : r.status === 'acknowledged' ? 'ok' : 'info'}>{r.status}</Chip> },
          { key: 'd', label: 'Submitted', render: (r) => <When iso={r.submittedAt} /> },
        ]} />
        <Link to="/referrals">Open referrals</Link>
      </Panel>
      {void p}
    </>
  );
}

function Documents({ patientId }: { patientId: string }) {
  const { run, can, q } = useApp();
  const docs = useQ((t) => t.list('documents', (d) => d.patientId === patientId).sort((a, b) => b.createdAt.localeCompare(a.createdAt)), [patientId]);
  const [open, setOpen] = useState<string>();
  const [tpl, setTpl] = useState<keyof typeof TEMPLATES>(Object.keys(TEMPLATES)[0] as keyof typeof TEMPLATES);
  const [scan, setScan] = useState({ fileName: 'letter-scan.pdf', letterType: 'Consultant letter', consultant: 'Dr Fictional Consultant', description: '' });
  const viewing = open ? q((t) => t.db.documents[open]) : undefined;
  return (
    <Panel title="Documents">
      <div className="row">
        {can('document.upload') && <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => scanDocument(t, patientId, { ...scan, format: 'PDF', institution: 'Fictional University Hospital' }), 'Scanned document filed'); }}>
          <Field label="Scan/attach (simulated) — file name"><input value={scan.fileName} onChange={(e) => setScan({ ...scan, fileName: e.target.value })} /></Field>
          <Field label="Letter type"><input value={scan.letterType} onChange={(e) => setScan({ ...scan, letterType: e.target.value })} /></Field>
          <Field label="Description"><input required value={scan.description} onChange={(e) => setScan({ ...scan, description: e.target.value })} /></Field>
          <button type="submit">File</button></form>}
        {can('clinical.write') && <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => { const body = renderTemplate(t, tpl, patientId); return createDocument(t, { patientId, kind: 'letter', title: String(tpl), body }); }, 'Letter created from template'); }}>
          <Field label="Template"><select value={String(tpl)} onChange={(e) => setTpl(e.target.value as keyof typeof TEMPLATES)}>{Object.keys(TEMPLATES).map((k) => <option key={k}>{k}</option>)}</select></Field>
          <button type="submit">Generate letter</button></form>}
      </div>
      <Table rowKey={(d) => d.id} rows={docs.data ?? []} empty="No documents." cols={[
        { key: 'd', label: 'Date', render: (d) => <When iso={d.createdAt} /> },
        { key: 'k', label: 'Kind', render: (d) => d.kind.replace(/_/g, ' ') },
        { key: 't', label: 'Title', render: (d) => d.title },
        { key: 's', label: 'Status', render: (d) => <>{d.status === 'current' ? <Chip kind="ok">current</Chip> : <Chip kind="err">entered in error</Chip>}{!verifyDocument(d) && <Chip kind="err">hash mismatch</Chip>}</> },
        { key: 'a', label: '', render: (d) => <span className="row">
          <button className="link" onClick={() => { run((t) => readDocument(t, d.id)); setOpen(d.id); }}>View</button>
          <button className="link" onClick={() => run((t) => printDocument(t, d.id), 'Print recorded (watermarked)')}>Print</button>
          {can('clinical.write') && d.status === 'current' && <Confirm label="Error" prompt="Reason" onConfirm={(r) => run((t) => markDocumentError(t, d.id, r), 'Marked entered in error')} />}
        </span> },
      ]} />
      {viewing && <DocView title={viewing.title} content={viewing.content} />}
    </Panel>
  );
}

function ProgrammesTab({ patientId }: { patientId: string }) {
  const { run, can } = useApp();
  const enr = useQ((t) => t.list('enrolments', (e) => e.patientId === patientId), [patientId]);
  const plans = useQ((t) => t.list('carePlans', (c) => c.patientId === patientId), [patientId]);
  const imms = useQ((t) => t.list('immunisations', (i) => i.patientId === patientId), [patientId]);
  const preg = useQ((t) => t.list('pregnancies', (x) => x.patientId === patientId), [patientId]);
  const scr = useQ((t) => t.list('screenings', (x) => x.patientId === patientId), [patientId]);
  const calc = useQ((t) => calculatorInputs(t, patientId, 'QRISK'), [patientId]);
  const [edd, setEdd] = useState('');
  return (
    <div className="grid2">
      <Panel title="Chronic disease programme">
        <Table rowKey={(e) => e.id} rows={enr.data ?? []} empty="Not enrolled." cols={[
          { key: 'p', label: 'Programme', render: (e) => `${e.programme} (${e.definitionVersion})` },
          { key: 'c', label: 'Conditions', render: (e) => e.conditions.join(', ') },
          { key: 's', label: 'Status', render: (e) => e.status },
          { key: 'n', label: 'Next review', render: (e) => e.nextReviewDue ?? '—' },
        ]} />
        {can('programme.review') && !(enr.data ?? []).length && <button onClick={() => run((t) => enrol(t, patientId, 'CDM', ['T2DM']), 'Enrolled (programme rules pending official specification)')}>Enrol in CDM (T2DM)</button>}
        <Link to="/programmes">Open CDM & recalls</Link>
        <h3>Risk calculator inputs (no score calculated)</h3>
        {calc.data ? <pre>{JSON.stringify(calc.data, null, 1)}</pre> : <Denied error={calc.error} />}
      </Panel>
      <Panel title="Care plans">
        {(plans.data ?? []).map((c) => { const v = c.versions[c.versions.length - 1]; return <div key={c.id}><strong>{c.title}</strong> v{v.seq} — goals: {v.goals.join('; ')} <button className="link" onClick={() => run((t) => printCarePlan(t, c.id), 'Care plan printed (watermarked)')}>Print</button></div>; })}
        {can('programme.review') && Object.keys(CARE_PLAN_TEMPLATES).map((k) => <button key={k} className="secondary" onClick={() => run((t) => createCarePlan(t, patientId, k, k), 'Care plan created')}>New from template: {k}</button>)}
      </Panel>
      <Panel title="Immunisations">
        <Table rowKey={(i) => i.id} rows={imms.data ?? []} empty="None recorded." cols={[
          { key: 'd', label: 'Date', render: (i) => <When iso={i.givenAt} dateOnly /> },
          { key: 'p', label: 'Product (fictional)', render: (i) => `${i.product} · batch ${i.batch}` },
          { key: 's', label: 'Status', render: (i) => <>{i.status}{i.expiredAtAdministration && <Chip kind="err">expired batch</Chip>}</> },
        ]} />
        <Link to="/vaccines">Administer vaccine</Link>
      </Panel>
      <Panel title="Maternity & screening">
        {(preg.data ?? []).map((x) => <div key={x.id}>Pregnancy EDD {x.edd} · G{x.gravida}P{x.parity} · {x.status} · {x.visits.length} visits
          {can('maternity.manage') && <> <button className="link" onClick={() => run((t) => addAntenatalVisit(t, x.id, { gestationWeeks: 20 + x.visits.length * 4, bp: '118/72', urine: 'NAD' }), 'Antenatal visit recorded')}>Add visit</button>
          <button className="link" onClick={() => run((t) => maternityClaim(t, x.id), 'Maternity claim form generated (fictional)')}>Claim form</button></>}</div>)}
        {can('maternity.manage') && !(preg.data ?? []).some((x) => x.status === 'antenatal') && <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => startPregnancy(t, patientId, edd, 1, 0, 'Nil of note (synthetic)'), 'Pregnancy episode started'); }}><Field label="EDD"><input type="date" required value={edd} onChange={(e) => setEdd(e.target.value)} /></Field><button type="submit">Start pregnancy episode</button></form>}
        <h3>Cervical screening</h3>
        {(scr.data ?? []).map((s) => <div key={s.id}>Status: <Chip>{s.status.replace(/_/g, ' ')}</Chip>
          {can('screening.manage') && (['invite', 'consent', 'sample', 'complete'] as const).map((a) => <button key={a} className="link" onClick={() => run((t) => screeningAction(t, { patientId, episodeId: s.id, action: a }), `Screening: ${a}`)}>{a}</button>)}</div>)}
        {!(scr.data ?? []).length && <Empty>No screening episode.</Empty>}
      </Panel>
    </div>
  );
}

function CasesTab({ patientId }: { patientId: string }) {
  const cases = useQ((t) => t.list('cases', (c) => c.patientId === patientId).sort((a, b) => b.callReceivedAt.localeCompare(a.callReceivedAt)), [patientId]);
  return <Panel title="OOH cases"><Table rowKey={(c) => c.id} rows={cases.data ?? []} empty="No OOH cases." cols={[
    { key: 'n', label: 'Case', render: (c) => <Link to={`/ooh/case/${c.id}`}>{c.caseNumber}</Link> },
    { key: 'd', label: 'Received', render: (c) => <When iso={c.callReceivedAt} /> },
    { key: 'c', label: 'Complaint', render: (c) => c.presentingComplaint },
    { key: 'p', label: 'Priority', render: (c) => <Chip kind={priorityKind(c.clinicalPriority ?? c.intakePriority)}>{c.clinicalPriority ?? c.intakePriority}</Chip> },
    { key: 's', label: 'State', render: (c) => c.state.replace(/_/g, ' ') },
  ]} /></Panel>;
}

function BillingTab({ patientId }: { patientId: string }) {
  const { run, can } = useApp();
  const el = useQ((t) => latestEligibility(t, patientId), [patientId]);
  const inv = useQ((t) => t.list('invoices', (i) => i.patientId === patientId), [patientId]);
  const claims = useQ((t) => t.list('claims', (c) => c.patientId === patientId), [patientId]);
  const e = el.data;
  return (
    <div className="grid2">
      <Panel title="Eligibility (simulated PCRS)">
        {can('eligibility.check') && <button onClick={() => run((t) => checkEligibility(t, patientId), 'Eligibility checked (simulated)')}>Check GMS eligibility</button>}
        {e ? <p>Result: <Chip kind={e.result === 'eligible' ? 'ok' : 'warn'}>{e.result}</Chip> {e.stale && <Chip kind="warn">cached — service offline</Chip>} valid to {e.validTo ?? '—'} · checked <When iso={e.checkedAt} /> · decision: {e.billingDecision ?? 'none'}
          {can('finance.payment') && !e.billingDecision && ['Bill as GMS', 'Bill privately', 'Defer billing'].map((d) => <button key={d} className="link" onClick={() => run((t) => recordBillingDecision(t, e.id, d), 'Billing decision recorded')}>{d}</button>)}</p> : <Empty>No eligibility check recorded.</Empty>}
      </Panel>
      <Panel title="Invoices & claims">
        <Table rowKey={(i) => i.id} rows={inv.data ?? []} empty="No invoices." cols={[
          { key: 'n', label: 'Invoice', render: (i) => i.number }, { key: 't', label: 'Total', render: (i) => eur(i.total) }, { key: 'b', label: 'Balance', render: (i) => eur(i.balance) }, { key: 's', label: 'Status', render: (i) => i.status },
        ]} />
        <Table rowKey={(c) => c.id} rows={claims.data ?? []} empty="No claims." cols={[
          { key: 'i', label: 'Claim', render: (c) => `${c.scheme} ${c.itemCode}` }, { key: 'd', label: 'Service date', render: (c) => c.serviceDate }, { key: 's', label: 'Status', render: (c) => c.status },
        ]} />
        <Link to="/finance">Open billing</Link>
      </Panel>
    </div>
  );
}

function Demographics({ patient }: { patient: Patient }) {
  const { run, can, p, ctx } = useApp();
  const [f, setF] = useState({ mobile: patient.phones.mobile ?? '', a1: patient.addressLines[0] ?? '', a2: patient.addressLines[1] ?? '', contactPreference: patient.contactPreference ?? 'sms' });
  const [mergeId, setMergeId] = useState('');
  const [exp, setExp] = useState<{ text: string; csv: string; manifest: unknown }>();
  const [ihi, setIhi] = useState('');
  const others = useQ((t) => t.list('patients', (x) => x.id !== patient.id && x.status !== 'merged' && (x.family === patient.family || x.dob === patient.dob)), [patient.id]);
  return (
    <div className="grid2">
      <Panel title="Contact details">
        <form className="grid2" onSubmit={(e) => { e.preventDefault(); run((t) => updateDemographics(t, patient.id, { phones: { ...patient.phones, mobile: f.mobile }, addressLines: [f.a1, f.a2], contactPreference: f.contactPreference as Patient['contactPreference'] }, patient.version), 'Demographics updated'); }}>
          <Field label="Mobile"><input value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} /></Field>
          <Field label="Contact preference"><select value={f.contactPreference} onChange={(e) => setF({ ...f, contactPreference: e.target.value as 'sms' })}><option>sms</option><option>phone</option><option>letter</option><option>email</option></select></Field>
          <Field label="Address 1"><input value={f.a1} onChange={(e) => setF({ ...f, a1: e.target.value })} /></Field>
          <Field label="Address 2"><input value={f.a2} onChange={(e) => setF({ ...f, a2: e.target.value })} /></Field>
          {can('patient.update') && <button type="submit">Save (version {patient.version})</button>}
        </form>
        <h3>Identifiers</h3>
        <ul>{patient.identifiers.map((i) => <li key={i.type + i.value}>{i.type} {i.value} · {i.issuer} · {i.verified ? 'verified' : 'unverified'} · {i.provenance}</li>)}</ul>
        {can('patient.update') && <form className="row" onSubmit={(e) => { e.preventDefault(); run((t) => addIdentifier(t, patient.id, { type: 'IHI', value: ihi.replace(/\s/g, ''), issuer: 'IHI (simulated)', verified: false, provenance: 'manual entry' }), 'IHI added'); }}><Field label="Add IHI (fictional)"><input value={ihi} onChange={(e) => setIhi(e.target.value)} /></Field><button type="submit">Add</button></form>}
        <h3>Consents</h3>
        <ul>{patient.consents.map((c) => <li key={c.id}>{c.kind}: {c.status} (<When iso={c.recordedAt} dateOnly />)</li>)}</ul>
        {can('patient.update') && <button className="secondary" onClick={() => run((t) => recordConsent(t, patient.id, { kind: 'data sharing with OOH service', status: 'given' }), 'Consent recorded')}>Record data-sharing consent</button>}
      </Panel>
      <Panel title="Record administration">
        {can('patient.inactivate') && <div className="row">{(['inactive', 'deceased', 'transferred', 'active'] as const).filter((s) => s !== patient.status).map((s) => <Confirm key={s} label={`Set ${s}`} prompt="Reason" onConfirm={(r) => run((t) => setPatientStatus(t, patient.id, s, r), `Status set to ${s}`)} />)}</div>}
        {can('patient.merge') && <>
          <h3>Merge duplicate into this record</h3>
          <select aria-label="Duplicate record" value={mergeId} onChange={(e) => setMergeId(e.target.value)}><option value="">Candidate duplicates…</option>{(others.data ?? []).map((o) => <option key={o.id} value={o.id}>{patientName(o)} {o.dob} ({o.id})</option>)}</select>
          {mergeId && <Confirm label="Merge" prompt="Merge reason (audited, reversible only by support)" className="danger" onConfirm={(r) => run((t) => mergePatients(t, patient.id, mergeId, r), 'Records merged')} />}
        </>}
        {can('admin.access') && <><h3>Restricted sections</h3>
          <button className="secondary" onClick={() => run((t) => setRestrictedSections(t, patient.id, patient.restrictedSections.includes('mental_health') ? [] : ['mental_health']), 'Restricted sections updated')}>{patient.restrictedSections.includes('mental_health') ? 'Remove mental-health restriction' : 'Restrict mental-health section'}</button></>}
        {can('patient.export') && <><h3>Export record</h3><button className="secondary" onClick={() => setExp(run((t) => exportPatient(t, patient.id), 'Export created (audited)'))}>Export (text + CSV + manifest)</button>
          {exp && <DocView title="Export preview (first 1,500 characters)" content={exp.text.slice(0, 1500)} />}</>}
        <p className="muted">Registered GP: {p.db.staff[patient.registeredGpId ?? '']?.name ?? '—'} · Tenant: {p.db.tenants[ctx.tenantId].name}</p>
      </Panel>
    </div>
  );
}

function PatientAudit({ patientId }: { patientId: string }) {
  const a = useQ((t) => auditQuery(t, { patientId, limit: 100 }), [patientId]);
  return <Panel title="Access and change log for this patient"><Denied error={a.error} /><Table rowKey={(e) => e.id} rows={a.data ?? []} cols={[
    { key: 'd', label: 'When', render: (e) => <When iso={e.at} /> },
    { key: 'u', label: 'Who', render: (e) => <><StaffName id={e.actorId} /> ({e.role})</> },
    { key: 'a', label: 'Action', render: (e) => `${e.action} ${e.entity}` },
    { key: 'o', label: 'Outcome', render: (e) => <Chip kind={e.outcome === 'success' ? 'ok' : 'err'}>{e.outcome}</Chip> },
    { key: 'r', label: 'Reason', render: (e) => e.reason ?? '' },
  ]} /></Panel>;
}

// ---------------- Encounter ----------------
export function EncounterPage() {
  const { id = '', encId = '' } = useParams();
  const { run, can, q, p, ctx } = useApp();
  const enc = useQ((t) => t.get('encounters', encId), [encId]);
  const pat = useQ((t) => readChart(t, id).patient, [id]);
  const notes = useQ((t) => t.list('notes', (n) => n.encounterId === encId).sort((a, b) => a.seq - b.seq), [encId]);
  const draft = useQ((t) => currentDraft(t, encId), [encId]);
  const [content, setContent] = useState<Record<string, string>>({});
  const [amend, setAmend] = useState({ text: '', reason: '' });
  const [dxq, setDxq] = useState('');
  const [cert, setCert] = useState({ weeks: 1, start: p.nowIso().slice(0, 10) });
  const [instr, setInstr] = useState('');
  const ai = useQ((t) => t.list('aiDrafts', (d) => d.encounterId === encId && d.status === 'draft'), [encId]);
  const [aiText, setAiText] = useState('');
  const dxCodes = useMemo(() => dxq.length > 1 ? lookupCode(dxq).slice(0, 6) : [], [dxq]);
  if (enc.error || pat.error) return <Denied error={enc.error ?? pat.error} />;
  const e = enc.data!;
  const d = draft.data;
  const val = (k: string) => content[k] ?? (d?.content as Record<string, string> | undefined)?.[k] ?? '';
  const signed = (notes.data ?? []).filter((n) => n.status === 'signed');
  const aiEnabled = p.db.tenants[ctx.tenantId].config.aiDraftsEnabled;
  return (
    <>
      <IdentityBanner p={pat.data!} />
      <h1>Consultation <small className="muted">{e.type.replace(/_/g, ' ')} · <When iso={e.serviceDate} /> · <Chip kind={e.status === 'signed' ? 'ok' : 'info'}>{e.status}</Chip></small></h1>
      {e.backEntry && <Banner kind="warn">Back-entered record. Service date <When iso={e.serviceDate} />, entered <When iso={e.entryDate} />. Reason: {e.backEntryReason}</Banner>}
      <Link to={`/patients/${id}`}>← Back to chart</Link>
      <div className="grid2">
        <Panel title="Clinical note">
          {e.status === 'open' && can('note.write') ? (
            <form onSubmit={(ev) => { ev.preventDefault(); run((t) => saveNote(t, encId, { history: val('history'), examination: val('examination'), assessment: val('assessment'), plan: val('plan') }, d?.version), 'Draft saved'); setContent({}); }}>
              {['history', 'examination', 'assessment', 'plan'].map((k) => <Field key={k} label={k[0].toUpperCase() + k.slice(1)}><textarea rows={3} value={val(k)} onChange={(x) => setContent({ ...content, [k]: x.target.value })} /></Field>)}
              <Field label="Diagnosis (coded)"><input value={dxq} onChange={(x) => setDxq(x.target.value)} placeholder={e.diagnosis?.display ?? 'Search ICPC-2 / ICD-10'} /></Field>
              <div className="row">{dxCodes.map((c: CodedConcept) => <button type="button" key={c.code} className="secondary" onClick={() => { run((t) => updateEncounter(t, encId, { diagnosis: c }), 'Diagnosis set'); setDxq(''); }}>{c.code} {c.display}</button>)}</div>
              <div className="row">
                <button type="submit">Save draft</button>
                {can('note.sign') && <button type="button" onClick={() => { if (Object.keys(content).length) run((t) => saveNote(t, encId, { history: val('history'), examination: val('examination'), assessment: val('assessment'), plan: val('plan') }, d?.version)); run((t) => signNote(t, encId), 'Note signed — now read-only'); setContent({}); }}>Sign note</button>}
                {can('clinical.write') && <Confirm label="Entered in error" prompt="Reason" onConfirm={(r) => run((t) => markEncounterEnteredInError(t, encId, r), 'Marked entered in error')} />}
              </div>
            </form>
          ) : <p className="muted">{e.status === 'signed' ? 'Signed notes are read-only. Use amendment or addendum.' : 'Read-only.'}</p>}
          {signed.map((n) => (
            <article key={n.id} className="panel">
              <strong>{n.kind} v{n.seq}</strong> signed by <StaffName id={n.signedBy} /> <When iso={n.signedAt} /> {verifyNoteIntegrity(n) ? <Chip kind="ok">integrity verified</Chip> : <Chip kind="err">integrity FAILED</Chip>}
              {n.amendReason && <p><em>Reason: {n.amendReason}</em></p>}
              <pre style={{ whiteSpace: 'pre-wrap' }}>{Object.entries(n.content).filter(([, v]) => v).map(([k, v]) => `${k.toUpperCase()}: ${v}`).join('\n')}</pre>
            </article>
          ))}
          {e.status === 'signed' && can('note.amend') && (
            <form onSubmit={(ev) => { ev.preventDefault(); run((t) => amendNote(t, encId, { freeText: amend.text }, amend.reason, 'addendum'), 'Addendum signed; original retained'); setAmend({ text: '', reason: '' }); }}>
              <Field label="Addendum"><textarea value={amend.text} onChange={(x) => setAmend({ ...amend, text: x.target.value })} /></Field>
              <Field label="Reason"><input required value={amend.reason} onChange={(x) => setAmend({ ...amend, reason: x.target.value })} /></Field>
              <button type="submit">Add signed addendum</button>
            </form>
          )}
        </Panel>
        <div>
          {can('ai.draft') && e.status === 'open' && (
            <Panel title="Optional AI draft (synthetic, editable)">
              {!aiEnabled ? <Empty>AI drafting is disabled for this organisation (default). An administrator can enable it for synthetic demos.</Empty> : <>
                <Banner kind="warn">{AI_LABEL}</Banner>
                <button className="secondary" onClick={() => { const dr = run((t) => generateAiDraft(t, id, 'note', encId), 'Synthetic draft generated locally'); if (dr) setAiText(dr.text); }}>Generate note draft</button>
                {(ai.data ?? []).map((dr) => <div key={dr.id}><Field label="Edit before accepting (you remain the author)"><textarea rows={6} value={aiText || dr.text} onChange={(x) => setAiText(x.target.value)} /></Field>
                  <button onClick={() => { run((t) => acceptAiDraftIntoNote(t, dr.id, aiText || dr.text), 'Draft text placed in note for your review'); setAiText(''); }}>Insert into note draft</button></div>)}
              </>}
            </Panel>
          )}
          {can('rx.prepare') && e.status !== 'entered_in_error' && <RxComposer patientId={id} encounterId={encId} />}
          {can('sickcert.issue') && (
            <Panel title="Certificate of incapacity (simulated DSP)">
              <form className="row" onSubmit={(ev) => { ev.preventDefault(); if (!e.diagnosis) { run(() => { throw new Error('Set a coded diagnosis first'); }); return; } const icd = e.diagnosis.system === 'ICD-10' ? e.diagnosis : lookupCode(e.diagnosis.code, ['ICD-10'])[0] ?? e.diagnosis; run((t) => issueSickCert(t, { patientId: id, weeks: cert.weeks, startDate: cert.start, diagnosis: icd }), 'Certificate issued; employer copy omits diagnosis'); }}>
                <Field label="Weeks"><input type="number" min={1} value={cert.weeks} onChange={(x) => setCert({ ...cert, weeks: Number(x.target.value) })} style={{ width: 70 }} /></Field>
                <Field label="Start"><input type="date" value={cert.start} onChange={(x) => setCert({ ...cert, start: x.target.value })} /></Field>
                <button type="submit">Issue certificate</button>
              </form>
            </Panel>
          )}
          {can('clinical.write') && (
            <Panel title="Instructions given to patient">
              {e.instructionsGiven ? <p>{e.instructionsGiven.text}</p> : <form className="row" onSubmit={(ev) => { ev.preventDefault(); run((t) => recordInstructions(t, encId, instr), 'Instructions recorded and printed'); }}><Field label="Instructions"><input required value={instr} onChange={(x) => setInstr(x.target.value)} /></Field><button type="submit">Record & print</button></form>}
            </Panel>
          )}
          {can('task.manage') && <Panel title="Follow-up"><button className="secondary" onClick={() => run((t) => createTask(t, { title: `Follow up ${patientName(q((tt) => tt.db.patients[id]))}`, patientId: id, link: { kind: 'encounter', id: encId }, priority: 'normal' }), 'Task created')}>Create follow-up task</button></Panel>}
        </div>
      </div>
    </>
  );
}
