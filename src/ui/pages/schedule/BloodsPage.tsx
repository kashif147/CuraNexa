/* Bloods clinic list (req 05 BLD-01): appointments per bloods diary with order status. Collection (BLD-02..05) follows. */
import { useMemo, useState } from 'react';
import { Alert, Button, DatePicker, Select, Space, Table, Tag, Typography } from 'antd';
import dayjs from 'dayjs';
import { useApp } from '../../app';
import { Denied, useQ } from '../../components';
import { linkOrder, openLabOrders, orderMissing } from '../../../domain/services/scheduling';
import type { Appointment } from '../../../domain/types';
import { dublinDate, hhmm, StatusTag, usePatientName } from './common';
import { AppointmentDrawer } from './SchedulePage';

export function BloodsPage() {
  const { p, ctx, run, q, can } = useApp();
  const clinics = useMemo(() => Object.values(p.db.diaries).filter((d) => d.tenantId === ctx.tenantId && d.kind === 'bloods'), [p.db.diaries, ctx.tenantId]);
  const [diaryId, setDiaryId] = useState(clinics[0]?.id);
  const [date, setDate] = useState(dublinDate(p.nowIso()));
  const [open, setOpen] = useState<string | null>(null);
  const rows = useQ((t) => { t.require('diary.view', 'appointment'); return t.list('appointments', (a) => a.diaryId === diaryId && dublinDate(a.start) === date && a.status !== 'cancelled').sort((a, b) => a.start.localeCompare(b.start)); }, [diaryId, date]);
  const patientName = usePatientName();
  if (!clinics.length) return <Typography.Paragraph>This organisation has no bloods clinic diary.</Typography.Paragraph>;
  const missingCount = (rows.data ?? []).filter((a) => q((t) => orderMissing(t, a))).length;
  return (
    <>
      <Typography.Title level={3}>Bloods clinic</Typography.Title>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select aria-label="Bloods clinic" value={diaryId} onChange={setDiaryId} options={clinics.map((d) => ({ value: d.id, label: d.name }))} style={{ minWidth: 240 }} />
        <DatePicker aria-label="Date" allowClear={false} value={dayjs(date)} onChange={(d) => d && setDate(d.format('YYYY-MM-DD'))} format="ddd D MMM YYYY" />
      </Space>
      <Alert type="info" showIcon style={{ marginBottom: 12 }} message="A bloods appointment is not a laboratory order. Patients can be booked first; collection will require an authorised order. The specimen collection list (identity check, labels, dispatch) is the next increment." />
      {missingCount > 0 && <Alert type="warning" showIcon style={{ marginBottom: 12 }} message={`${missingCount} appointment(s) on this day have no authorised order yet.`} />}
      <Denied error={rows.error} />
      <Table<Appointment> size="small" rowKey="id" dataSource={rows.data ?? []} pagination={false} columns={[
        { title: 'Time', render: (_, a) => hhmm(a.start), width: 70 },
        { title: 'Patient', render: (_, a) => patientName(a.patientId) },
        { title: 'Status', render: (_, a) => <StatusTag status={a.status} /> },
        { title: 'Orders', render: (_, a) => q((t) => orderMissing(t, a)) ? <Tag color="red">Order missing</Tag> : (a.orderIds ?? []).map((o) => <Tag key={o}>{p.db.orders[o]?.placerOrderNumber}: {p.db.orders[o]?.tests.join(', ')}</Tag>) },
        { title: 'Link order', render: (_, a) => {
          const open = a.patientId ? q((t) => openLabOrders(t, a.patientId!)).filter((o) => !a.orderIds?.includes(o.id)) : [];
          return open.length && can('diary.book') ? <Select size="small" placeholder="Link open order" style={{ width: 220 }} onChange={(o: string) => run((t) => linkOrder(t, a.id, o), 'Order linked')} options={open.map((o) => ({ value: o.id, label: `${o.placerOrderNumber}: ${o.tests.join(', ')}` }))} /> : <Typography.Text type="secondary">—</Typography.Text>;
        } },
        { title: '', render: (_, a) => <Button size="small" type="link" onClick={() => setOpen(a.id)}>Details</Button> },
      ]} />
      {open && <AppointmentDrawer id={open} onClose={() => setOpen(null)} />}
    </>
  );
}
