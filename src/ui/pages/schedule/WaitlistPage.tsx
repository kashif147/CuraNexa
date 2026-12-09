/* Waiting list (req 04-FR-02/04, Waitlist screen): request → priority → offer → accept/decline/expire → book. */
import { useMemo, useState } from 'react';
import { Button, DatePicker, Drawer, Form, Input, Select, Space, Table, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { useApp } from '../../app';
import { Denied, useQ } from '../../components';
import { addToWaitlist, findFreeSlots, offerSlot, removeFromWaitlist, respondToOffer, setWaitlistPriority } from '../../../domain/services/scheduling';
import type { WaitlistEntry } from '../../../domain/types';
import { STATUS_COLOUR } from '../../design/theme';
import { dublinDate, hhmm, PatientSelect, ReasonButton, usePatientName, useStaffName } from './common';

export function WaitlistPage() {
  const { p, run, can } = useApp();
  const [adding, setAdding] = useState(false);
  const [status, setStatus] = useState<'open' | 'all'>('open');
  const rows = useQ((t) => { t.require('waitlist.manage', 'waitlist'); return t.list('waitlist').sort((a, b) => a.createdAt.localeCompare(b.createdAt)); });
  const patientName = usePatientName();
  const staffName = useStaffName();
  const now = p.nowIso();
  const data = (rows.data ?? []).filter((e) => status === 'all' || ['waiting', 'offered'].includes(e.status));
  return (
    <>
      <Space style={{ width: '100%', justifyContent: 'space-between', marginBottom: 12 }} wrap>
        <Typography.Title level={3} style={{ margin: 0 }}>Waiting list</Typography.Title>
        <Space>
          <Select aria-label="Show" value={status} onChange={setStatus} options={[{ value: 'open', label: 'Waiting or offered' }, { value: 'all', label: 'All entries' }]} />
          <Button type="primary" onClick={() => setAdding(true)}>Add to waiting list</Button>
        </Space>
      </Space>
      <Denied error={rows.error} />
      <Table<WaitlistEntry> size="small" rowKey="id" dataSource={data} pagination={false} columns={[
        { title: 'Requested', render: (_, e) => dublinDate(e.createdAt) },
        { title: 'Patient', render: (_, e) => patientName(e.patientId) },
        { title: 'Type', dataIndex: 'appointmentType' },
        { title: 'Preferred', render: (_, e) => staffName(e.preferredClinicianId) ?? 'Any' },
        { title: 'Window', render: (_, e) => `${e.earliest} → ${e.latest ?? 'open'}` },
        { title: 'Priority', render: (_, e) => can('waitlist.prioritise') && ['waiting', 'offered'].includes(e.status)
          ? <Space size={4}><Tag color={STATUS_COLOUR[e.priority]}>{e.priority}</Tag>{(['routine', 'soon', 'urgent'] as const).filter((x) => x !== e.priority).map((x) => <ReasonButton key={x} prompt={`Reason for changing priority to ${x} (audited)`} onConfirm={(r) => run((t) => setWaitlistPriority(t, e.id, x, r), 'Priority changed')}><Button size="small" type="link">{x}</Button></ReasonButton>)}</Space>
          : <Tag color={STATUS_COLOUR[e.priority]}>{e.priority}</Tag> },
        { title: 'Status', render: (_, e) => <><Tag color={STATUS_COLOUR[e.status]}>{e.status}</Tag>{e.offer && <div><small>{p.db.diaries[e.offer.diaryId]?.name} {dublinDate(e.offer.start)} {hhmm(e.offer.start)}{e.offer.expiresAt < now ? ' (expired)' : ''}</small></div>}</> },
        { title: 'Actions', render: (_, e) => <WaitlistActions e={e} /> },
      ]} />
      {adding && <AddDrawer onClose={() => setAdding(false)} />}
    </>
  );
}

function WaitlistActions({ e }: { e: WaitlistEntry }) {
  const { run, q } = useApp();
  const [pick, setPick] = useState<string>();
  const slots = useMemo(() => e.status === 'waiting'
    ? q((t) => findFreeSlots(t, { siteId: e.siteId, appointmentType: e.appointmentType, practitionerId: e.preferredClinicianId, from: e.earliest > t.now.slice(0, 10) ? `${e.earliest}T00:00:00.000Z` : t.now, days: 14, limit: 8 }))
      .filter((x) => !e.latest || x.slot.start.slice(0, 10) <= e.latest) : [], [e, q]);
  if (e.status === 'offered') return (
    <Space wrap>
      <Button size="small" type="primary" onClick={() => run((t) => respondToOffer(t, e.id, true), 'Offer accepted and appointment booked')}>Accepted</Button>
      <Button size="small" onClick={() => run((t) => respondToOffer(t, e.id, false, 'Patient declined'), 'Offer declined; back on the list')}>Declined</Button>
    </Space>
  );
  if (e.status !== 'waiting') return null;
  return (
    <Space wrap>
      <Select size="small" placeholder={slots.length ? 'Choose a free slot' : 'No free slot in window'} style={{ width: 260 }} value={pick} onChange={setPick} disabled={!slots.length}
        options={slots.map((x) => ({ value: `${x.diary.id}|${x.slot.start}`, label: `${dublinDate(x.slot.start)} ${hhmm(x.slot.start)} · ${x.diary.name}` }))} />
      <Button size="small" disabled={!pick} onClick={() => { const [d, s] = pick!.split('|'); run((t) => offerSlot(t, e.id, d, s), 'Slot offered'); setPick(undefined); }}>Offer</Button>
      <ReasonButton danger label="Remove" prompt="Reason for removal" onConfirm={(r) => run((t) => removeFromWaitlist(t, e.id, r), 'Removed from the waiting list')} />
    </Space>
  );
}

function AddDrawer({ onClose }: { onClose: () => void }) {
  const { p, ctx, run, can } = useApp();
  const sites = Object.values(p.db.sites).filter((s) => s.tenantId === ctx.tenantId && s.kind === 'practice');
  const [patientId, setPatientId] = useState<string>();
  const [siteId, setSiteId] = useState(sites[0]?.id);
  const types = [...new Set(Object.values(p.db.diaries).filter((d) => d.siteId === siteId && d.kind !== 'treatment_centre').flatMap((d) => d.appointmentTypes))];
  const [type, setType] = useState<string>();
  const clinicians = [...new Set(Object.values(p.db.diaries).filter((d) => d.siteId === siteId).flatMap((d) => [d.practitionerId, ...(d.poolStaffIds ?? [])]).filter(Boolean) as string[])];
  const [pref, setPref] = useState<string>();
  const [priority, setPriority] = useState<WaitlistEntry['priority']>('routine');
  const [range, setRange] = useState<[string, string | undefined]>([dublinDate(p.nowIso()), undefined]);
  const [notes, setNotes] = useState('');
  const submit = () => { if (patientId && type && siteId && run((t) => addToWaitlist(t, { patientId, siteId, appointmentType: type, preferredClinicianId: pref, priority, earliest: range[0], latest: range[1], notes }), 'Added to the waiting list')) onClose(); };
  return (
    <Drawer open title="Add to waiting list" width={440} onClose={onClose} extra={<Button type="primary" disabled={!patientId || !type} onClick={submit}>Add</Button>}>
      <Form layout="vertical">
        <Form.Item label="Patient" required><PatientSelect value={patientId} onChange={setPatientId} /></Form.Item>
        <Form.Item label="Site" required><Select value={siteId} onChange={setSiteId} options={sites.map((s) => ({ value: s.id, label: s.name }))} /></Form.Item>
        <Form.Item label="Appointment type" required><Select value={type} onChange={setType} options={types.map((x) => ({ value: x, label: x }))} /></Form.Item>
        <Form.Item label="Preferred clinician"><Select allowClear placeholder="Any" value={pref} onChange={setPref} options={clinicians.map((s) => ({ value: s, label: p.db.staff[s]?.name }))} /></Form.Item>
        <Form.Item label="Priority" extra={can('waitlist.prioritise') ? 'Your role can set priority. Changes are audited.' : 'Only a GP or practice manager can set a priority above routine.'}>
          <Select value={priority} onChange={setPriority} options={['routine', 'soon', 'urgent'].map((x) => ({ value: x, label: x, disabled: x !== 'routine' && !can('waitlist.prioritise') }))} />
        </Form.Item>
        <Form.Item label="Acceptable dates"><DatePicker.RangePicker allowEmpty={[false, true]} value={[dayjs(range[0]), range[1] ? dayjs(range[1]) : null]} onChange={(v) => v?.[0] && setRange([v[0].format('YYYY-MM-DD'), v[1]?.format('YYYY-MM-DD')])} /></Form.Item>
        <Form.Item label="Notes"><Input.TextArea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Form.Item>
      </Form>
    </Drawer>
  );
}
