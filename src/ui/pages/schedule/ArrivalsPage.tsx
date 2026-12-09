/* Arrival board (req 04 "Arrival board"; SCH-07): booked + walk-ins, overdue, waiting since actual arrival, allocation. */
import { useMemo, useState } from 'react';
import { Button, DatePicker, Select, Space, Table, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { Link } from 'react-router-dom';
import { useApp } from '../../app';
import { Denied, useQ } from '../../components';
import { allocateClinician, arrivalBoard, DIARY_KIND_LABEL, markArrived, orderMissing } from '../../../domain/services/scheduling';
import { setAppointmentStatus } from '../../../domain/services/diary';
import type { Appointment } from '../../../domain/types';
import { dublinDate, hhmm, StatusTag, usePatientName, useStaffName } from './common';
import { AppointmentDrawer } from './SchedulePage';

export function ArrivalsPage() {
  const { p, ctx, run, can } = useApp();
  const sites = useMemo(() => Object.values(p.db.sites).filter((s) => s.tenantId === ctx.tenantId && s.kind === 'practice'), [p.db.sites, ctx.tenantId]);
  const [siteId, setSiteId] = useState(sites[0]?.id);
  const [show, setShow] = useState<'active' | 'all'>('active');
  const [open, setOpen] = useState<string | null>(null);
  const [today, setDay] = useState(dublinDate(p.nowIso()));
  const now = p.nowIso();
  const rows = useQ((t) => siteId ? arrivalBoard(t, siteId, today) : [], [siteId, today]);
  const patientName = usePatientName();
  const staffName = useStaffName();
  if (!sites.length) return <Typography.Paragraph>This organisation has no practice sites.</Typography.Paragraph>;
  const data = (rows.data ?? []).filter((a) => show === 'all' || ['booked', 'arrived', 'waiting', 'in_consultation'].includes(a.status));
  const mins = (from?: string) => from ? Math.max(0, Math.round((Date.parse(now) - Date.parse(from)) / 60000)) : undefined;

  return (
    <>
      <Typography.Title level={3}>Arrival board</Typography.Title>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select aria-label="Site" value={siteId} onChange={setSiteId} options={sites.map((s) => ({ value: s.id, label: s.name }))} style={{ minWidth: 220 }} />
        <DatePicker aria-label="Date" allowClear={false} value={dayjs(today)} format="ddd D MMM YYYY" onChange={(d) => d && setDay(d.format('YYYY-MM-DD'))} />
        <Select aria-label="Show" value={show} onChange={setShow} options={[{ value: 'active', label: 'Not finished' }, { value: 'all', label: 'All today' }]} />
        <Typography.Text type="secondary">Waiting time starts at actual arrival, not at the booked time.</Typography.Text>
      </Space>
      <Denied error={rows.error} />
      <Table<Appointment> size="small" rowKey="id" dataSource={data} pagination={false} onRow={(a) => ({ onDoubleClick: () => setOpen(a.id) })}
        columns={[
          { title: 'Time', render: (_, a) => hhmm(a.start), width: 70 },
          { title: 'Patient', render: (_, a) => <Link to={`/patients/${a.patientId}`}>{patientName(a.patientId)}</Link> },
          { title: 'Diary', render: (_, a) => { const d = a.diaryId ? p.db.diaries[a.diaryId] : undefined; return d ? <>{d.name} <Tag>{DIARY_KIND_LABEL[d.kind]}</Tag></> : '—'; } },
          { title: 'Type', render: (_, a) => <>{a.appointmentType ?? a.reason}{p.read(ctx, (t) => orderMissing(t, a)) && <Tag color="red" style={{ marginInlineStart: 6 }}>Order missing</Tag>}</> },
          { title: 'Clinician', render: (_, a) => a.practitionerId ? staffName(a.practitionerId) : <Tag color="purple">Unallocated</Tag> },
          { title: 'Status', render: (_, a) => <>{<StatusTag status={a.status} />}{a.status === 'booked' && a.start < now && <Tag color="orange">Overdue</Tag>}</> },
          { title: 'Waiting', render: (_, a) => ['arrived', 'waiting'].includes(a.status) ? `${mins(a.arrivedAt ?? a.statusHistory.find((h) => h.status === 'arrived')?.at)} min` : '' },
          { title: 'Actions', render: (_, a) => (
            <Space wrap>
              {a.status === 'booked' && can('diary.book') && <Button size="small" onClick={() => run((t) => markArrived(t, a.id), 'Marked arrived')}>Arrived</Button>}
              {a.status === 'booked' && can('diary.book') && <Button size="small" onClick={() => run((t) => setAppointmentStatus(t, a.id, 'dna'), 'Did not attend recorded')}>DNA</Button>}
              {!a.practitionerId && a.diaryId && p.db.diaries[a.diaryId]?.kind === 'shared_practice' && can('diary.book') && (
                <Select size="small" placeholder="Allocate" style={{ width: 170 }} onChange={(s: string) => run((t) => allocateClinician(t, a.id, s), `Allocated to ${staffName(s)}`)}
                  options={(p.db.diaries[a.diaryId].poolStaffIds ?? []).map((s) => ({ value: s, label: staffName(s) }))} />
              )}
              {['arrived', 'waiting'].includes(a.status) && a.practitionerId === ctx.userId && <Button size="small" type="primary" onClick={() => run((t) => setAppointmentStatus(t, a.id, 'in_consultation'), 'Patient called in')}>Call in</Button>}
              {a.status === 'in_consultation' && a.practitionerId === ctx.userId && <Button size="small" onClick={() => run((t) => setAppointmentStatus(t, a.id, 'completed'), 'Completed')}>Complete</Button>}
              <Button size="small" type="link" onClick={() => setOpen(a.id)}>Details</Button>
            </Space>
          ) },
        ]} />
      {open && <AppointmentDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
