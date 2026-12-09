/*
 * Multi-column day diary (req 04-FR-01 "Multi-column diary; booking drawer").
 * Columns are diaries of different kinds side by side: named clinicians, shared practice pool, resource clinic,
 * bloods clinic and OOH treatment centres. Each column keeps its own capacity rules (see domain/services/scheduling.ts).
 */
import { useMemo, useState } from 'react';
import { Alert, Button, DatePicker, Descriptions, Drawer, Empty, Flex, Form, Input, InputNumber, Segmented, Select, Space, Tag, Tooltip, Typography } from 'antd';
import { LeftOutlined, PlusOutlined, RightOutlined } from '@ant-design/icons';
import dayjs from 'dayjs';
import { Link } from 'react-router-dom';
import { useApp } from '../../app';
import { Denied, useQ } from '../../components';
import type { Appointment, Diary, DiaryKind } from '../../../domain/types';
import {
  allocateClinician, bookInDiary, DIARY_KIND_LABEL, diarySlots, linkOrder, listDiaries, markArrived, offerSlot, openLabOrders, orderMissing, waitlistCandidates, type DiarySlot,
} from '../../../domain/services/scheduling';
import { book as bookCentre, setAppointmentStatus, slotsFor } from '../../../domain/services/diary';
import { addMinutes } from '../../../domain/platform';
import { dublinDate, hhmm, PatientSelect, StatusTag, usePatientName, useStaffName } from './common';

const KIND_ORDER: DiaryKind[] = ['named_clinician', 'shared_practice', 'resource_clinic', 'bloods', 'treatment_centre'];
const KIND_COLOUR: Record<DiaryKind, string> = { named_clinician: 'blue', shared_practice: 'purple', resource_clinic: 'cyan', bloods: 'magenta', treatment_centre: 'geekblue' };

interface Column { diary: Diary; slots: DiarySlot[] }

/** Treatment-centre capacity comes from the site's single/multiple diary mode (OOH FR-04). */
function centreSlots(t: Parameters<typeof slotsFor>[0], d: Diary, date: string): DiarySlot[] {
  const raw = slotsFor(t, d.siteId, date);
  const byStart = new Map<string, DiarySlot>();
  const single = t.db.sites[d.siteId]?.diaryMode === 'single';
  for (const s of raw) {
    const cur = byStart.get(s.start) ?? { start: s.start, end: s.end, sessionId: s.sessionId, capacity: 0, used: 0, status: 'free' as const, appointmentIds: [], freeStaffIds: [] };
    if (single) { cur.capacity = t.db.sites[d.siteId].capacity ?? 1; cur.used = s.appointmentIds.length; cur.appointmentIds = s.appointmentIds; }
    else { cur.capacity += 1; if (s.status !== 'free') cur.used += 1; cur.appointmentIds = [...new Set([...cur.appointmentIds, ...s.appointmentIds])]; if (s.status === 'free' && s.practitionerId) cur.freeStaffIds!.push(s.practitionerId); }
    if (s.status === 'blocked') cur.status = 'blocked';
    byStart.set(s.start, cur);
  }
  return [...byStart.values()].map((s) => ({ ...s, status: s.status === 'blocked' ? 'blocked' : s.used >= s.capacity ? 'full' : 'free' }));
}

export function SchedulePage() {
  const { p, ctx, can } = useApp();
  const [date, setDate] = useState(() => dublinDate(p.nowIso()));
  const [kind, setKind] = useState<'all' | DiaryKind>('all');
  const [siteId, setSiteId] = useState<string | undefined>(undefined);
  const [hidden, setHidden] = useState<string[]>([]);
  const [booking, setBooking] = useState<{ diary: Diary; slot: DiarySlot } | null>(null);
  const [openAppt, setOpenAppt] = useState<string | null>(null);
  const patientName = usePatientName();
  const staffName = useStaffName();

  const diaries = useQ((t) => listDiaries(t), [ctx.tenantId]);
  const sites = useMemo(() => Object.values(p.db.sites).filter((s) => s.tenantId === ctx.tenantId && (diaries.data ?? []).some((d) => d.siteId === s.id)), [p.db.sites, ctx.tenantId, diaries.data]);
  const activeSite = siteId && sites.some((s) => s.id === siteId) ? siteId : sites[0]?.id;
  const visible = (diaries.data ?? []).filter((d) => d.siteId === activeSite && (kind === 'all' || d.kind === kind) && !hidden.includes(d.id))
    .sort((a, b) => KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind) || a.name.localeCompare(b.name));
  const cols = useQ((t) => visible.map<Column>((d) => ({ diary: d, slots: d.kind === 'treatment_centre' ? centreSlots(t, d, date) : diarySlots(t, d.id, date) })), [date, visible.map((d) => d.id).join()]);
  const appts = useQ((t) => t.list('appointments', (a) => dublinDate(a.start) === date && a.status !== 'cancelled'), [date]);
  const now = p.nowIso();
  const rows = useMemo(() => [...new Set((cols.data ?? []).flatMap((c) => c.slots.map((s) => s.start)))].sort(), [cols.data]);
  const siteDiaries = (diaries.data ?? []).filter((d) => d.siteId === activeSite);
  const kindsHere = KIND_ORDER.filter((k) => siteDiaries.some((d) => d.kind === k));

  if (diaries.error) return <Denied error={diaries.error} />;
  return (
    <>
      <Flex justify="space-between" align="center" wrap gap={8} style={{ marginBottom: 12 }}>
        <Typography.Title level={3} style={{ margin: 0 }}>Diaries</Typography.Title>
        <Space wrap>
          <Link to="/schedule/arrivals">Arrival board</Link>
          {can('waitlist.manage') && <Link to="/schedule/waitlist">Waiting list</Link>}
        </Space>
      </Flex>
      <Space wrap style={{ marginBottom: 12 }}>
        <Select aria-label="Site" style={{ minWidth: 280 }} value={activeSite} onChange={(v) => { setSiteId(v); setHidden([]); setKind('all'); }} options={sites.map((s) => ({ value: s.id, label: s.name }))} />
        <Button aria-label="Previous day" icon={<LeftOutlined />} onClick={() => setDate(dayjs(date).subtract(1, 'day').format('YYYY-MM-DD'))} />
        <DatePicker aria-label="Date" allowClear={false} value={dayjs(date)} format="ddd D MMM YYYY" onChange={(d) => d && setDate(d.format('YYYY-MM-DD'))} />
        <Button aria-label="Next day" icon={<RightOutlined />} onClick={() => setDate(dayjs(date).add(1, 'day').format('YYYY-MM-DD'))} />
        <Button onClick={() => setDate(dublinDate(p.nowIso()))}>Today</Button>
        <Segmented value={kind} onChange={(v) => setKind(v as typeof kind)} options={[{ value: 'all', label: 'All diaries' }, ...kindsHere.map((k) => ({ value: k, label: DIARY_KIND_LABEL[k] }))]} />
        <Select mode="multiple" aria-label="Hide diaries" placeholder="Hide diaries" style={{ minWidth: 200 }} value={hidden} onChange={setHidden} options={siteDiaries.map((d) => ({ value: d.id, label: d.name }))} maxTagCount={1} />
      </Space>
      <Space wrap style={{ marginBottom: 8 }}>
        {KIND_ORDER.map((k) => <Tag key={k} color={KIND_COLOUR[k]}>{DIARY_KIND_LABEL[k]}</Tag>)}
        <Typography.Text type="secondary">Times are Europe/Dublin. A clinician booked in any diary or site is shown busy everywhere.</Typography.Text>
      </Space>
      <Denied error={cols.error} />
      {!visible.length ? <Empty description="No diaries for this site and filter." /> : !rows.length ? <Empty description="No sessions on this day. Pick another date." /> : (
        <div className="diary-grid" role="region" aria-label="Day diary" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col" className="time">Time</th>
                {(cols.data ?? []).map((c) => (
                  <th scope="col" key={c.diary.id}>
                    <div>{c.diary.name}</div>
                    <Tag color={KIND_COLOUR[c.diary.kind]} style={{ marginTop: 4 }}>{DIARY_KIND_LABEL[c.diary.kind]}{c.diary.capacityPerSlot ? ` · ${c.diary.capacityPerSlot} per slot` : ''}{c.diary.kind === 'shared_practice' ? ` · ${c.diary.poolStaffIds?.length} staff` : ''}</Tag>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((start) => (
                <tr key={start}>
                  <th scope="row" className="time">{hhmm(start)}</th>
                  {(cols.data ?? []).map((c) => {
                    const s = c.slots.find((x) => x.start === start);
                    if (!s) return <td key={c.diary.id} className="noslot" aria-label="No session" />;
                    const list = (appts.data ?? []).filter((a) => (c.diary.kind === 'treatment_centre' ? a.siteId === c.diary.siteId : a.diaryId === c.diary.id) && a.start >= s.start && a.start < s.end);
                    const past = s.end <= now;
                    const free = Math.max(0, s.capacity - s.used);
                    return (
                      <td key={c.diary.id} className={`dslot ${s.status}`}>
                        {list.map((a) => (
                          <button key={a.id} type="button" className="appt" onClick={() => setOpenAppt(a.id)}>
                            <strong>{patientName(a.patientId)}</strong>
                            <span>{a.appointmentType ?? a.reason ?? 'Appointment'}{a.diaryId !== c.diary.id ? ' (other diary)' : ''}</span>
                            <span>
                              <StatusTag status={a.status} />
                              {c.diary.kind === 'shared_practice' && !a.practitionerId && <Tag color="purple">Unallocated</Tag>}
                              {c.diary.kind === 'shared_practice' && a.practitionerId && <Tag>{staffName(a.practitionerId)?.replace(/^Nurse /, '')}</Tag>}
                              {p.read(ctx, (t) => orderMissing(t, a)) && <Tag color="red">Order missing</Tag>}
                            </span>
                          </button>
                        ))}
                        {s.status === 'blocked' ? <Tag color="red">Blocked</Tag> : past ? null : free > 0 && can('diary.book') ? (
                          <Button size="small" type="dashed" icon={<PlusOutlined />} onClick={() => setBooking({ diary: c.diary, slot: s })} aria-label={`Book ${c.diary.name} at ${hhmm(start)}`}>
                            {s.capacity > 1 ? `${free} of ${s.capacity} free` : 'Free'}
                          </Button>
                        ) : free > 0 ? <Typography.Text type="secondary">Free</Typography.Text> : list.length === 0 && s.used > 0 ? <Tooltip title="This clinician is booked in another diary or site at this time"><Tag>Busy elsewhere</Tag></Tooltip> : null}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {booking && <BookingDrawer diary={booking.diary} slot={booking.slot} onClose={() => setBooking(null)} />}
      {openAppt && <AppointmentDrawer id={openAppt} onClose={() => setOpenAppt(null)} />}
    </>
  );
}

function BookingDrawer({ diary, slot, onClose }: { diary: Diary; slot: DiarySlot; onClose: () => void }) {
  const { run, q, p } = useApp();
  const staffName = useStaffName();
  const [patientId, setPatientId] = useState<string>();
  const [type, setType] = useState(diary.appointmentTypes[0]);
  const [practitionerId, setPractitionerId] = useState<string>();
  const [slots, setSlots] = useState(1);
  const [reason, setReason] = useState('');
  const [orderIds, setOrderIds] = useState<string[]>([]);
  const [error, setError] = useState<string>();
  const len = (new Date(slot.end).getTime() - new Date(slot.start).getTime()) / 60000;
  const orders = patientId && diary.kind === 'bloods' ? q((t) => openLabOrders(t, patientId)) : [];
  const site = p.db.sites[diary.siteId];
  const needsGp = diary.kind === 'treatment_centre' && site.diaryMode === 'multiple';

  const submit = () => {
    setError(undefined);
    if (!patientId) { setError('Choose a patient.'); return; }
    if (needsGp && !practitionerId) { setError('This centre uses a diary per GP. Choose the GP.'); return; }
    const ok = run((t) => diary.kind === 'treatment_centre'
      ? bookCentre(t, { siteId: diary.siteId, practitionerId, patientId, start: slot.start, durationMinutes: len * slots, reason: reason || type })
      : bookInDiary(t, { diaryId: diary.id, start: slot.start, durationMinutes: len * slots, patientId, appointmentType: type, practitionerId, reason, orderIds }), 'Appointment booked');
    if (ok) onClose();
  };

  return (
    <Drawer open title={`Book · ${diary.name}`} width={460} onClose={onClose} extra={<Button type="primary" onClick={submit}>Book</Button>} destroyOnHidden>
      <Descriptions size="small" column={1} style={{ marginBottom: 12 }} items={[
        { key: 'k', label: 'Diary type', children: DIARY_KIND_LABEL[diary.kind] },
        { key: 't', label: 'Time', children: `${dublinDate(slot.start)} ${hhmm(slot.start)}–${hhmm(addMinutes(slot.start, len * slots))}` },
        { key: 'c', label: 'Capacity', children: `${slot.capacity - slot.used} of ${slot.capacity} free` },
        ...(diary.kind === 'named_clinician' ? [{ key: 'g', label: 'Clinician', children: staffName(diary.practitionerId) }] : []),
      ]} />
      {error && <Alert type="error" showIcon message={error} style={{ marginBottom: 12 }} />}
      <Form layout="vertical" onFinish={submit}>
        <Form.Item label="Patient" required><PatientSelect value={patientId} onChange={(v) => { setPatientId(v); setOrderIds([]); }} /></Form.Item>
        {diary.kind !== 'treatment_centre' && <Form.Item label="Appointment type" required><Select value={type} onChange={setType} options={diary.appointmentTypes.map((x) => ({ value: x, label: x }))} /></Form.Item>}
        {diary.kind === 'shared_practice' && (
          <Form.Item label="Clinician" extra="Leave as 'Any' to book pooled capacity. A named clinician is assigned later on the arrival board.">
            <Select allowClear placeholder="Any clinician in the pool" value={practitionerId} onChange={setPractitionerId}
              options={(diary.poolStaffIds ?? []).map((s) => ({ value: s, label: `${staffName(s)}${slot.freeStaffIds?.includes(s) ? '' : ' (busy)'}`, disabled: !slot.freeStaffIds?.includes(s) }))} />
          </Form.Item>
        )}
        {needsGp && (
          <Form.Item label="GP" required>
            <Select value={practitionerId} onChange={setPractitionerId} options={(slot.freeStaffIds ?? []).map((s) => ({ value: s, label: staffName(s) }))} />
          </Form.Item>
        )}
        <Form.Item label="Length (slots)"><InputNumber min={1} max={4} value={slots} onChange={(v) => setSlots(v ?? 1)} /></Form.Item>
        {diary.kind === 'bloods' && (
          <Form.Item label="Laboratory orders" extra="A bloods appointment is not an order. You can book now and link the order later; it shows 'Order missing' until then.">
            <Select mode="multiple" value={orderIds} onChange={setOrderIds} placeholder={patientId ? (orders.length ? 'Link open orders' : 'No open lab orders for this patient') : 'Choose a patient first'}
              options={orders.map((o) => ({ value: o.id, label: `${o.placerOrderNumber}: ${o.tests.join(', ')}` }))} />
          </Form.Item>
        )}
        <Form.Item label="Reason (optional)"><Input.TextArea rows={2} value={reason} onChange={(e) => setReason(e.target.value)} /></Form.Item>
      </Form>
    </Drawer>
  );
}

export function AppointmentDrawer({ id, onClose }: { id: string; onClose: () => void }) {
  const { q, run, p, ctx, can } = useApp();
  const patientName = usePatientName();
  const staffName = useStaffName();
  const a = useQ((t) => t.get('appointments', id), [id]);
  const [cancelReason, setCancelReason] = useState('');
  const [freed, setFreed] = useState<{ diaryId: string; start: string } | null>(null);
  if (a.error || !a.data) return <Drawer open onClose={onClose} title="Appointment"><Denied error={a.error} /></Drawer>;
  const appt = a.data;
  const diary = appt.diaryId ? p.db.diaries[appt.diaryId] : undefined;
  const missing = q((t) => orderMissing(t, appt));
  const orders = appt.patientId && diary?.kind === 'bloods' ? q((t) => openLabOrders(t, appt.patientId!)).filter((o) => !appt.orderIds?.includes(o.id)) : [];
  const candidates = freed && can('waitlist.manage') ? q((t) => waitlistCandidates(t, freed.diaryId, freed.start)) : [];

  return (
    <Drawer open title={`${patientName(appt.patientId)} · ${hhmm(appt.start)}`} width={480} onClose={onClose} destroyOnHidden>
      <Descriptions size="small" column={1} bordered items={[
        { key: 's', label: 'Status', children: <StatusTag status={appt.status} /> },
        { key: 'd', label: 'Diary', children: diary ? `${diary.name} (${DIARY_KIND_LABEL[diary.kind]})` : p.db.sites[appt.siteId]?.name },
        { key: 'ty', label: 'Type', children: appt.appointmentType ?? '—' },
        { key: 'c', label: 'Clinician', children: appt.practitionerId ? staffName(appt.practitionerId) : <Tag color="purple">Unallocated (pool)</Tag> },
        { key: 'w', label: 'When', children: `${dublinDate(appt.start)} ${hhmm(appt.start)}–${hhmm(appt.end)}` },
        { key: 'src', label: 'Booked via', children: appt.bookingSource ?? '—' },
        ...(diary?.kind === 'bloods' ? [{ key: 'o', label: 'Lab orders', children: missing ? <Tag color="red">Order missing</Tag> : (appt.orderIds ?? []).map((o) => <Tag key={o}>{p.db.orders[o]?.placerOrderNumber ?? o}</Tag>) }] : []),
      ]} />
      <Space wrap style={{ marginTop: 12 }}>
        {appt.patientId && <Link to={`/patients/${appt.patientId}`}>Open chart</Link>}
        {appt.status === 'booked' && can('diary.book') && <Button onClick={() => run((t) => markArrived(t, appt.id), 'Marked arrived')}>Arrived</Button>}
        {appt.status === 'booked' && can('diary.book') && <Button onClick={() => run((t) => setAppointmentStatus(t, appt.id, 'dna'), 'Recorded as did not attend')}>Did not attend</Button>}
      </Space>
      {diary?.kind === 'shared_practice' && !appt.practitionerId && can('diary.book') && (
        <div style={{ marginTop: 16 }}>
          <Typography.Text strong>Allocate a clinician from the pool</Typography.Text>
          <Space wrap style={{ display: 'flex', marginTop: 6 }}>
            {(diary.poolStaffIds ?? []).map((s) => <Button key={s} onClick={() => run((t) => allocateClinician(t, appt.id, s), `Allocated to ${staffName(s)}`)}>{staffName(s)}</Button>)}
          </Space>
        </div>
      )}
      {orders.length > 0 && can('diary.book') && (
        <div style={{ marginTop: 16 }}>
          <Typography.Text strong>Link an open lab order</Typography.Text>
          <Space wrap style={{ display: 'flex', marginTop: 6 }}>
            {orders.map((o) => <Button key={o.id} onClick={() => run((t) => linkOrder(t, appt.id, o.id), 'Order linked')}>{o.placerOrderNumber}: {o.tests.join(', ')}</Button>)}
          </Space>
        </div>
      )}
      {appt.status === 'booked' && can('diary.book') && (
        <div style={{ marginTop: 16 }}>
          <Typography.Text strong>Cancel appointment</Typography.Text>
          <Space.Compact style={{ display: 'flex', marginTop: 6 }}>
            <Input placeholder="Reason (required)" value={cancelReason} onChange={(e) => setCancelReason(e.target.value)} aria-label="Cancellation reason" />
            <Button danger disabled={!cancelReason.trim()} onClick={() => { if (run((t) => { setAppointmentStatus(t, appt.id, 'cancelled', cancelReason); return true; }, 'Appointment cancelled') && appt.diaryId) setFreed({ diaryId: appt.diaryId, start: appt.start }); }}>Cancel</Button>
          </Space.Compact>
        </div>
      )}
      {freed && (
        <div style={{ marginTop: 16 }}>
          <Typography.Text strong>Offer the freed slot from the waiting list</Typography.Text>
          {!candidates.length ? <Typography.Paragraph type="secondary">No one on the waiting list matches this slot.</Typography.Paragraph> : candidates.slice(0, 5).map((e) => (
            <Flex key={e.id} justify="space-between" align="center" style={{ marginTop: 6 }}>
              <span>{patientName(e.patientId)} · {e.appointmentType} <Tag>{e.priority}</Tag></span>
              <Button size="small" onClick={() => run((t) => offerSlot(t, e.id, freed.diaryId, freed.start), 'Slot offered. Record the answer on the waiting list.')}>Offer</Button>
            </Flex>
          ))}
        </div>
      )}
      <Typography.Paragraph type="secondary" style={{ marginTop: 16 }}>History: {appt.statusHistory.map((h) => `${h.status} ${hhmm(h.at)}`).join(' → ')}</Typography.Paragraph>
    </Drawer>
  );
}
