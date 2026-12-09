/*
 * Shared OOH queues (req 04-FR-05, req 06; OOH FR-02/05/06). Queues can be filtered across centres; waiting time
 * counts from actual queue entry. Clinical priority is never changed by dispatch or allocation.
 */
import { useMemo, useState } from 'react';
import { Badge, Button, Descriptions, Drawer, Flex, Input, Select, Space, Table, Tabs, Tag, Timeline, Typography } from 'antd';
import { LockOutlined } from '@ant-design/icons';
import { useApp } from '../../app';
import { Denied, useQ } from '../../components';
import { caseTimeline, claimCase, despatch, gpBoard, markArrived, markNonAttender, queue, releaseCase, startConsultation, type QueueName } from '../../../domain/services/ooh';
import { slotsFor } from '../../../domain/services/diary';
import type { OOHCase } from '../../../domain/types';
import { dublinDate, hhmm, usePatientName, useStaffName } from '../schedule/common';
import { PriorityTag, RouteTag, StateTag, waitMins } from './common';

const QUEUES: { key: QueueName; label: string }[] = [
  { key: 'nurse', label: 'Nurse triage' }, { key: 'despatch', label: 'Despatch' }, { key: 'centre', label: 'Treatment centres' },
  { key: 'gp', label: 'GP' }, { key: 'tracking', label: 'Home visits & advice' }, { key: 'all_active', label: 'All active' }, { key: 'closed', label: 'Closed' },
];

export function QueuesPage() {
  const { p, ctx, can } = useApp();
  const centres = useMemo(() => Object.values(p.db.sites).filter((s) => s.tenantId === ctx.tenantId && s.kind === 'treatment_centre'), [p.db.sites, ctx.tenantId]);
  const defaultQueue: QueueName = ctx.role === 'despatcher' ? 'despatch' : ctx.role === 'ooh_receptionist' || ctx.role === 'tc_nurse' ? 'centre' : ctx.role === 'ooh_gp' ? 'gp' : 'nurse';
  const [name, setName] = useState<QueueName>(defaultQueue);
  const [siteIds, setSiteIds] = useState<string[]>([]);
  const [open, setOpen] = useState<string | null>(null);
  const counts = useQ((t) => Object.fromEntries(QUEUES.map((x) => [x.key, queue(t, x.key).length])) as Record<QueueName, number>);
  const rows = useQ((t) => queue(t, name).filter((c) => !siteIds.length || !c.centreId || siteIds.includes(c.centreId)), [name, siteIds.join()]);
  const patientName = usePatientName();
  const staffName = useStaffName();
  const now = p.nowIso();
  if (!can('case.view')) return <Denied error="AccessDenied: case.view" />;
  return (
    <>
      <Flex justify="space-between" align="center" wrap style={{ marginBottom: 8 }}>
        <Typography.Title level={3} style={{ margin: 0 }}>Shared queues</Typography.Title>
        <Select mode="multiple" allowClear placeholder="All centres" aria-label="Filter by centre" style={{ minWidth: 320 }} value={siteIds} onChange={setSiteIds} options={centres.map((s) => ({ value: s.id, label: s.name }))} />
      </Flex>
      <Tabs activeKey={name} onChange={(k) => setName(k as QueueName)} items={QUEUES.map((x) => ({ key: x.key, label: <span>{x.label} <Badge count={counts.data?.[x.key] ?? 0} showZero color={x.key === 'closed' ? '#999' : '#0b5cad'} /></span> }))} />
      <Denied error={rows.error} />
      <Table<OOHCase> size="small" rowKey="id" dataSource={rows.data ?? []} pagination={{ pageSize: 25, size: 'small', hideOnSinglePage: true }} onRow={(c) => ({ onClick: () => setOpen(c.id), style: { cursor: 'pointer' } })}
        columns={[
          { title: 'Case', render: (_, c) => <>{c.caseNumber}{c.lockedBy && <LockOutlined title={`Locked by ${staffName(c.lockedBy)}`} style={{ marginInlineStart: 6 }} />}</> },
          { title: 'Priority', render: (_, c) => <><PriorityTag p={c.clinicalPriority ?? c.intakePriority} />{c.clinicalPriority && c.clinicalPriority !== c.intakePriority && <Typography.Text type="secondary"> (intake {c.intakePriority})</Typography.Text>}</> },
          { title: 'Patient', render: (_, c) => patientName(c.patientId) },
          { title: 'Complaint', dataIndex: 'presentingComplaint', ellipsis: true },
          { title: 'State', render: (_, c) => <><StateTag s={c.state} /><RouteTag c={c} /></> },
          { title: 'Centre', render: (_, c) => c.centreId ? p.db.sites[c.centreId]?.name : '—' },
          { title: 'GP', render: (_, c) => staffName(c.assignedGpId) ?? '—' },
          { title: 'Waiting', render: (_, c) => name === 'closed' ? '' : `${waitMins(now, c)} min`, sorter: (a, b) => a.queueEnteredAt.localeCompare(b.queueEnteredAt) },
        ]} />
      {open && <CaseDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function CaseDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { p, ctx, run, q, can } = useApp();
  const c = useQ((t) => t.get('cases', id), [id]);
  const timeline = useQ((t) => caseTimeline(t, id), [id]);
  const patientName = usePatientName();
  const staffName = useStaffName();
  if (!c.data) return <Drawer open onClose={onClose} title="Case"><Denied error={c.error} /></Drawer>;
  const x = c.data;
  const mine = x.lockedBy === ctx.userId;
  return (
    <Drawer open width={560} onClose={onClose} title={<>Case {x.caseNumber} · {patientName(x.patientId)}</>} destroyOnHidden>
      <Descriptions size="small" bordered column={1} items={[
        { key: 'p', label: 'Priority', children: <><PriorityTag p={x.clinicalPriority ?? x.intakePriority} /> {x.clinicalPriority ? 'clinical' : 'intake'}</> },
        { key: 's', label: 'State', children: <><StateTag s={x.state} /><RouteTag c={x} /></> },
        { key: 'c', label: 'Complaint', children: x.presentingComplaint },
        { key: 'cb', label: 'Caller', children: `${x.callerName} (${x.callerRelationship}) · ${x.callbackNumber}` },
        { key: 'ce', label: 'Centre', children: x.centreId ? `${p.db.sites[x.centreId]?.name}${x.appointmentId ? ` · ${hhmm(p.db.appointments[x.appointmentId]?.start ?? '')}` : x.appointmentStatus === 'unbooked' ? ' · no appointment' : ''}` : '—' },
        { key: 'g', label: 'GP', children: staffName(x.assignedGpId) ?? '—' },
        { key: 'l', label: 'Lock', children: x.lockedBy ? `Locked by ${staffName(x.lockedBy)}` : 'Not locked' },
      ]} />
      <Space wrap style={{ marginTop: 12 }}>
        {!x.lockedBy && !['closed', 'cancelled'].includes(x.state) && <Button onClick={() => run((t) => claimCase(t, x.id), 'Case locked to you')}>Lock to me</Button>}
        {mine && <Button onClick={() => run((t) => releaseCase(t, x.id), 'Lock released')}>Release lock</Button>}
        {x.state === 'transmitted_to_centre' && can('case.arrive') && <Button type="primary" onClick={() => run((t) => markArrived(t, x.id), 'Marked arrived')}>Arrived</Button>}
        {x.state === 'transmitted_to_centre' && can('case.arrive') && <Button onClick={() => run((t) => markNonAttender(t, x.id), 'Recorded as non-attender')}>Did not attend</Button>}
        {['arrived', 'home_visit', 'gp_advice'].includes(x.state) && ctx.role === 'ooh_gp' && <Button type="primary" onClick={() => run((t) => startConsultation(t, x.id), 'Consultation started')}>Start consultation</Button>}
      </Space>
      {x.state === 'waiting_despatch' && can('case.despatch') && <DespatchPanel c={x} />}
      {x.state === 'in_consultation' && <Typography.Paragraph type="secondary" style={{ marginTop: 12 }}>Consultation notes and case closure (billing and provider-specific closure questions) are the next increment.</Typography.Paragraph>}
      <Typography.Title level={5} style={{ marginTop: 16 }}>Timeline</Typography.Title>
      <Timeline items={(timeline.data ?? []).map((e) => ({ children: <><b>{e.kind.replace(/_/g, ' ')}</b> · {dublinDate(e.at)} {hhmm(e.at)} · {staffName(e.actorId)}</> }))} />
    </Drawer>
  );
}

function DespatchPanel({ c }: { c: OOHCase }) {
  const { p, ctx, run, q } = useApp();
  const staffName = useStaffName();
  const [action, setAction] = useState<'transmit' | 'home_visit' | 'gp_advice'>('transmit');
  const centres = Object.values(p.db.sites).filter((s) => s.tenantId === ctx.tenantId && s.kind === 'treatment_centre');
  const [centreId, setCentreId] = useState(c.preferredCentreId ?? centres.find((s) => s.status !== 'out')?.id);
  const [slot, setSlot] = useState<string>();
  const [gpId, setGpId] = useState<string>();
  const [note, setNote] = useState('');
  const board = q((t) => gpBoard(t));
  const now = p.nowIso();
  const slots = action === 'transmit' && centreId ? q((t) => slotsFor(t, centreId, dublinDate(now))).filter((s) => s.status === 'free' && s.start > now).slice(0, 30) : [];
  return (
    <div style={{ marginTop: 16, padding: 12, border: '1px solid #e5e8ec', borderRadius: 6 }}>
      <Typography.Title level={5} style={{ marginTop: 0 }}>Despatch</Typography.Title>
      <Select value={action} onChange={setAction} style={{ width: '100%', marginBottom: 8 }} options={[{ value: 'transmit', label: 'Send to a treatment centre' }, { value: 'home_visit', label: 'Home visit (mobile GP)' }, { value: 'gp_advice', label: 'GP advice call' }]} />
      {action === 'transmit' ? (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Select value={centreId} onChange={(v) => { setCentreId(v); setSlot(undefined); }} options={centres.map((s) => ({ value: s.id, label: `${s.name}${s.status === 'out' ? ' (OUT)' : ''}`, disabled: s.status === 'out' }))} />
          <Select allowClear placeholder="Optional: book a slot now (leave empty for unbooked)" value={slot} onChange={setSlot} options={slots.map((s) => ({ value: `${s.start}|${s.practitionerId ?? ''}`, label: `${hhmm(s.start)}${s.practitionerId ? ' · ' + staffName(s.practitionerId) : ''}` }))} />
          <Button type="primary" onClick={() => { const [st, pr] = (slot ?? '|').split('|'); run((t) => despatch(t, c.id, { action: 'transmit', centreId, slotStart: st || undefined, practitionerId: pr || undefined }), 'Sent to centre'); }}>Send</Button>
        </Space>
      ) : (
        <Space direction="vertical" style={{ width: '100%' }}>
          <Select placeholder="Choose GP" value={gpId} onChange={setGpId} options={board.map((g) => ({
            value: g.gpId, disabled: g.status === 'off_duty',
            label: `${g.name} · ${g.status === 'off_duty' ? 'off duty' : g.status === 'busy' ? `in consultation (${g.inConsultation})` : 'available'}${g.currentShift ? ` · at ${p.db.sites[g.currentShift.siteId]?.name}` : ''}${g.assigned.length ? ` · ${g.assigned.length} assigned` : ''}`,
          }))} />
          <Input.TextArea rows={2} placeholder="Handover note" value={note} onChange={(e) => setNote(e.target.value)} />
          <Button type="primary" disabled={!gpId} onClick={() => run((t) => despatch(t, c.id, { action, gpId, handoverNote: note }), action === 'home_visit' ? 'Home visit assigned' : 'Advice call assigned')}>Assign</Button>
          <Tag>Dispatch does not change clinical priority</Tag>
        </Space>
      )}
    </div>
  );
}
