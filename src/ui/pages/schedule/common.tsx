import { useMemo, useState } from 'react';
import { Button, Input, Popover, Select, Space, Tag } from 'antd';
import { useApp } from '../../app';
import type { Appointment } from '../../../domain/types';
import { searchPatients } from '../../../domain/services/patients';
import { STATUS_COLOUR } from '../../design/theme';

/** Wall-clock time in Europe/Dublin (all stored times are UTC). */
export const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-IE', { timeZone: 'Europe/Dublin', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
/** Calendar date in Europe/Dublin for an instant. */
export const dublinDate = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Dublin' }).format(new Date(iso));

export const STATUS_LABEL: Record<Appointment['status'], string> = {
  booked: 'Booked', arrived: 'Arrived', waiting: 'Waiting', in_consultation: 'Being seen', completed: 'Completed', dna: 'Did not attend', cancelled: 'Cancelled',
};
export function StatusTag({ status }: { status: string }) {
  return <Tag color={STATUS_COLOUR[status] ?? 'default'}>{(STATUS_LABEL as Record<string, string>)[status] ?? status.replace(/_/g, ' ')}</Tag>;
}

/** Patient search-as-you-type (within the active organisation only). */
export function PatientSelect({ value, onChange, placeholder = 'Search name, DOB or identifier' }: { value?: string; onChange: (id?: string) => void; placeholder?: string }) {
  const { q } = useApp();
  const [text, setText] = useState('');
  const options = useMemo(() => {
    const rows = text.trim().length >= 2 ? q((t) => searchPatients(t, { text })).slice(0, 15) : [];
    const sel = value ? q((t) => t.db.patients[value]) : undefined;
    const all = sel && !rows.some((r) => r.id === sel.id) ? [sel, ...rows] : rows;
    return all.map((p) => ({ value: p.id, label: `${p.family.toUpperCase()}, ${p.given} · ${p.dob ?? 'DOB unknown'}` }));
  }, [text, value, q]);
  return <Select aria-label="Patient" showSearch allowClear filterOption={false} value={value} placeholder={placeholder} onSearch={setText} onChange={onChange} options={options}
    notFoundContent={text.length < 2 ? 'Type 2 or more characters' : 'No matching patient'} style={{ width: '100%' }} />;
}

export function useStaffName() {
  const { p } = useApp();
  return (id?: string) => (id ? p.db.staff[id]?.name ?? id : undefined);
}

export function usePatientName() {
  const { p } = useApp();
  return (id?: string) => {
    const x = id ? p.db.patients[id] : undefined;
    return x ? `${x.family.toUpperCase()}, ${x.given}` : '—';
  };
}

/** Button that asks for a reason in a popover before acting (no browser dialogs). */
export function ReasonButton({ label, prompt, onConfirm, danger, size = 'small', children }: { label?: string; prompt: string; onConfirm: (reason: string) => void; danger?: boolean; size?: 'small' | 'middle'; children?: React.ReactNode }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  return (
    <Popover open={open} onOpenChange={setOpen} trigger="click" title={prompt} content={
      <Space.Compact>
        <Input autoFocus aria-label={prompt} value={reason} onChange={(e) => setReason(e.target.value)} onPressEnter={() => { if (reason.trim()) { onConfirm(reason); setOpen(false); setReason(''); } }} />
        <Button type="primary" danger={danger} disabled={!reason.trim()} onClick={() => { onConfirm(reason); setOpen(false); setReason(''); }}>Confirm</Button>
      </Space.Compact>
    }>
      {children ?? <Button size={size} danger={danger}>{label}</Button>}
    </Popover>
  );
}
