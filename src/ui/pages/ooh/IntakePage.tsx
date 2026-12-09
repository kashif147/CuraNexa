/*
 * Call intake (req 06; OOH FR-01..04). After capture the call taker either sends the case to nurse triage or, where the
 * provider profile allows it, transmits it directly to a treatment centre with or without an appointment.
 */
import { useState } from 'react';
import { Alert, Button, Card, Checkbox, Col, Form, Input, Radio, Row, Select, Space, Typography } from 'antd';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../../app';
import { captureCall, directTransmitAvailable, directTransmit, sendToNurse, checkDirectEligibility } from '../../../domain/services/ooh';
import { slotsFor } from '../../../domain/services/diary';
import { featureEnabled } from '../../../domain/policy';
import type { OOHCase, Priority } from '../../../domain/types';
import { PatientSelect, hhmm, dublinDate, useStaffName } from '../schedule/common';
import { PriorityTag } from './common';

const PRIORITIES: Priority[] = ['Emergency', 'Urgent', 'Routine', 'Non-Triage'];

export function IntakePage() {
  const { p, ctx, run, q } = useApp();
  const nav = useNavigate();
  const tenant = p.db.tenants[ctx.tenantId];
  const [patientId, setPatientId] = useState<string>();
  const [unknown, setUnknown] = useState(false);
  const [form, setForm] = useState({ callerRelationship: 'self' as OOHCase['callerRelationship'], callerName: '', callbackNumber: '', presentingComplaint: '', intakePriority: 'Routine' as Priority, currentLocation: '' });
  const [caseId, setCaseId] = useState<string>();
  const set = (k: keyof typeof form) => (v: string) => setForm({ ...form, [k]: v });

  const capture = () => {
    const c = run((t) => captureCall(t, { ...form, patientId: unknown ? undefined : patientId, unknownCall: unknown }), 'Call captured');
    if (c) setCaseId(c.id);
  };
  const c = caseId ? q((t) => t.get('cases', caseId)) : undefined;
  const flagOn = featureEnabled(tenant, 'callTakerDirectTransmit');
  const canDirect = q((t) => directTransmitAvailable(t));

  return (
    <>
      <Typography.Title level={3}>Call intake</Typography.Title>
      {!c ? (
        <Card size="small" title="New call">
          <Form layout="vertical" onFinish={capture}>
            <Row gutter={16}>
              <Col xs={24} md={12}>
                <Form.Item label="Patient" required extra={<Checkbox checked={unknown} onChange={(e) => setUnknown(e.target.checked)}>Caller cannot identify the patient (creates an unverified record)</Checkbox>}>
                  <PatientSelect value={patientId} onChange={setPatientId} />
                </Form.Item>
                <Form.Item label="Caller is"><Radio.Group value={form.callerRelationship} onChange={(e) => set('callerRelationship')(e.target.value)} options={['self', 'parent', 'carer', 'relative', 'professional', 'other'].map((x) => ({ value: x, label: x }))} /></Form.Item>
                {form.callerRelationship !== 'self' && <Form.Item label="Caller name" required><Input value={form.callerName} onChange={(e) => set('callerName')(e.target.value)} /></Form.Item>}
                <Form.Item label="Callback number" required><Input value={form.callbackNumber} onChange={(e) => set('callbackNumber')(e.target.value)} placeholder="Fictional numbers only, e.g. 099 555 0101" /></Form.Item>
              </Col>
              <Col xs={24} md={12}>
                <Form.Item label="Presenting complaint" required><Input.TextArea rows={3} value={form.presentingComplaint} onChange={(e) => set('presentingComplaint')(e.target.value)} /></Form.Item>
                <Form.Item label="Intake priority" required extra="Set by the call taker from the provider's own protocol. CuraNexa does not suggest priorities.">
                  <Radio.Group value={form.intakePriority} onChange={(e) => set('intakePriority')(e.target.value)} optionType="button" options={PRIORITIES.map((x) => ({ value: x, label: x }))} />
                </Form.Item>
                <Form.Item label="Current location (if not home)"><Input value={form.currentLocation} onChange={(e) => set('currentLocation')(e.target.value)} /></Form.Item>
              </Col>
            </Row>
            <Button type="primary" htmlType="submit">Capture call</Button>
          </Form>
        </Card>
      ) : (
        <>
          <Alert type="success" showIcon style={{ marginBottom: 12 }} message={<>Case <b>{c.caseNumber}</b> captured for {p.db.patients[c.patientId]?.given} {p.db.patients[c.patientId]?.family} · <PriorityTag p={c.intakePriority} /></>} />
          {c.state === 'draft' || c.state === 'waiting_triage' ? (
            <Row gutter={16}>
              <Col xs={24} lg={8}>
                <Card size="small" title="Send to nurse triage">
                  <Typography.Paragraph>The case joins the shared nurse queue. Emergency cases are routed to an available nurse.</Typography.Paragraph>
                  <Button type="primary" disabled={c.state !== 'draft'} onClick={() => run((t) => sendToNurse(t, c.id), 'Sent to the nurse queue') && nav('/ooh/queues')}>Send to nurse queue</Button>
                </Card>
              </Col>
              <Col xs={24} lg={16}>
                {flagOn && canDirect ? <DirectPanel c={c} onDone={() => nav('/ooh/queues')} /> : (
                  <Card size="small" title="Direct transmit to a treatment centre">
                    <Alert type="info" showIcon message={flagOn ? 'Your role cannot transmit directly.' : `Direct transmission is switched off for ${tenant.name} (${tenant.oohProfile ?? 'no OOH'} profile). Calls go through nurse triage.`} />
                  </Card>
                )}
              </Col>
            </Row>
          ) : <Alert type="info" message={`Case is now ${c.state.replace(/_/g, ' ')}.`} />}
          <Button style={{ marginTop: 12 }} onClick={() => { setCaseId(undefined); setPatientId(undefined); setForm({ ...form, presentingComplaint: '', callbackNumber: '', callerName: '' }); }}>New call</Button>
        </>
      )}
    </>
  );
}

function DirectPanel({ c, onDone }: { c: OOHCase; onDone: () => void }) {
  const { p, ctx, run, q } = useApp();
  const staffName = useStaffName();
  const centres = Object.values(p.db.sites).filter((s) => s.tenantId === ctx.tenantId && s.kind === 'treatment_centre');
  const subcats = Object.values(p.db.lookups).filter((l) => l.tenantId === ctx.tenantId && l.category === 'priority_subcategory' && l.meta?.group === 'Direct Call' && l.active);
  const [centreId, setCentreId] = useState(centres.find((s) => s.status !== 'out')?.id);
  const [withAppt, setWithAppt] = useState(true);
  const [sub, setSub] = useState<string>();
  const [confirm, setConfirm] = useState(false);
  const [slot, setSlot] = useState<string>();
  const centre = centreId ? p.db.sites[centreId] : undefined;
  const now = p.nowIso();
  const slots = centreId && withAppt ? q((t) => [dublinDate(now), dublinDate(new Date(Date.parse(now) + 864e5).toISOString())].flatMap((d) => slotsFor(t, centreId, d))).filter((s) => s.status === 'free' && s.start > now).slice(0, 40) : [];
  const problems = q((t) => checkDirectEligibility(t, c, { prioritySubcategoryId: sub ?? '', confirmNoRedFlags: confirm }));
  return (
    <Card size="small" title="Direct transmit to a treatment centre">
      <Form layout="vertical">
        <Form.Item label="Direct Call subcategory" required extra="Configured by the provider. Subcategories marked 'can forward to nurse triage' are not eligible.">
          <Select value={sub} onChange={setSub} placeholder="Choose" options={subcats.map((l) => ({ value: l.id, label: `${l.value}${l.meta?.canForwardToNurseTriage ? ' (forwards to nurse; not eligible)' : ''}` }))} />
        </Form.Item>
        <Space wrap align="start">
          <Form.Item label="Centre" required><Select style={{ minWidth: 300 }} value={centreId} onChange={(v) => { setCentreId(v); setSlot(undefined); }} options={centres.map((s) => ({ value: s.id, label: `${s.name}${s.status === 'out' ? ' (OUT)' : ''}`, disabled: s.status === 'out' }))} /></Form.Item>
          <Form.Item label="Appointment"><Radio.Group value={withAppt} onChange={(e) => setWithAppt(e.target.value)} options={[{ value: true, label: 'Book a slot' }, { value: false, label: 'No appointment (unbooked)' }]} /></Form.Item>
        </Space>
        {withAppt && (
          <Form.Item label={`Slot${centre?.diaryMode === 'multiple' ? ' and GP' : ''}`} required>
            <Select value={slot} onChange={setSlot} placeholder={slots.length ? 'Choose a free slot' : 'No free slot in the next day'}
              options={slots.map((s) => ({ value: `${s.start}|${s.practitionerId ?? ''}`, label: `${dublinDate(s.start)} ${hhmm(s.start)}${s.practitionerId ? ' · ' + staffName(s.practitionerId) : ''}` }))} />
          </Form.Item>
        )}
        <Form.Item><Checkbox checked={confirm} onChange={(e) => setConfirm(e.target.checked)}>I have completed the provider's direct-transmission checklist for this call (clinical rules are set locally and still pending approval)</Checkbox></Form.Item>
        {problems.length > 0 && <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="Not yet eligible" description={<ul style={{ margin: 0, paddingLeft: 18 }}>{problems.map((x) => <li key={x}>{x}</li>)}</ul>} />}
        <Button type="primary" disabled={problems.length > 0 || !centreId || (withAppt && !slot)} onClick={() => {
          const [slotStart, pr] = (slot ?? '|').split('|');
          if (run((t) => directTransmit(t, c.id, { centreId: centreId!, withAppointment: withAppt, slotStart: withAppt ? slotStart : undefined, practitionerId: pr || undefined, prioritySubcategoryId: sub!, confirmNoRedFlags: confirm }), 'Case transmitted to the centre')) onDone();
        }}>Transmit to centre</Button>
      </Form>
    </Card>
  );
}
