import { useMemo, useState, type ReactNode } from 'react';
import { Alert, Button, Card, Empty as AntEmpty, Input, Space, Table as AntTable, Tabs as AntTabs, Tag } from 'antd';
import { Link } from 'react-router-dom';
import { useApp } from '../app';
import type { Tx } from '../../domain/platform';
import { ageOn, fmtDublin, WATERMARK } from '../../domain/platform';
import type { Patient } from '../../domain/types';
import { displayIhi } from '../../domain/services/patients';

export function Banner({ kind = 'info', children }: { kind?: 'info' | 'ok' | 'warn' | 'error'; children: ReactNode }) {
  const type = kind === 'ok' ? 'success' : kind === 'warn' ? 'warning' : kind;
  return <Alert type={type} showIcon message={children} style={{ marginBottom: 10 }} role={kind === 'error' ? 'alert' : undefined} />;
}

const CHIP_COLOUR = { info: 'blue', ok: 'green', warn: 'gold', err: 'red', muted: 'default' } as const;
export function Chip({ kind = 'info', children, title }: { kind?: 'info' | 'ok' | 'warn' | 'err' | 'muted'; children: ReactNode; title?: string }) {
  return <Tag color={CHIP_COLOUR[kind]} title={title} style={{ marginInlineEnd: 4 }}>{children}</Tag>;
}

export function Panel({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <Card size="small" title={title} extra={actions ? <Space wrap>{actions}</Space> : undefined} style={{ marginBottom: 12 }}
      aria-label={typeof title === 'string' ? title : undefined}>
      {children}
    </Card>
  );
}

export function Field({ label, children, hint, error }: { label: string; children: ReactNode; hint?: string; error?: string }) {
  return (
    <label className={`field${error ? ' invalid' : ''}`}>
      <span>{label}</span>
      {children}
      {hint && <small className="muted">{hint}</small>}
      {error && <small className="err">{error}</small>}
    </label>
  );
}

export function Empty({ children = 'Nothing to show.' }: { children?: ReactNode }) {
  return <AntEmpty image={AntEmpty.PRESENTED_IMAGE_SIMPLE} description={children} />;
}

export interface Col<T> { key: string; label: string; render: (r: T) => ReactNode }
export function Table<T>({ rows, cols, empty, caption, rowKey }: { rows: T[]; cols: Col<T>[]; empty?: ReactNode; caption?: string; rowKey: (r: T) => string }) {
  return (
    <AntTable<T> size="small" rowKey={rowKey} dataSource={rows} pagination={rows.length > 25 ? { pageSize: 25, size: 'small' } : false}
      title={caption ? () => <strong>{caption}</strong> : undefined} scroll={{ x: true }}
      locale={{ emptyText: <Empty>{empty ?? 'No records.'}</Empty> }}
      columns={cols.map((c) => ({ key: c.key, title: c.label, render: (_: unknown, r: T) => c.render(r) }))} />
  );
}

export function Tabs({ tabs, initial }: { tabs: { id: string; label: string; content: () => ReactNode; hidden?: boolean }[]; initial?: string }) {
  const visible = tabs.filter((t) => !t.hidden);
  return <AntTabs defaultActiveKey={initial && visible.some((t) => t.id === initial) ? initial : visible[0]?.id} destroyOnHidden
    items={visible.map((t) => ({ key: t.id, label: t.label, children: t.content() }))} />;
}

/** Safe query: returns data or the denial/error message (rendered as a labelled state, never a crash). */
export function useQ<T>(fn: (t: Tx) => T, deps: unknown[] = []): { data?: T; error?: string } {
  const { q, version, ctx } = useApp();
  return useMemo(() => {
    try { return { data: q(fn) }; } catch (e) { return { error: `${(e as Error).name}: ${(e as Error).message}` }; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version, ctx, ...deps]);
}

export function Denied({ error }: { error?: string }) {
  if (!error) return null;
  return <Banner kind="error">{error.startsWith('AccessDenied') ? `Access denied (recorded in audit). ${error.replace(/^AccessDenied: /, '')}` : error}</Banner>;
}

export function patientName(p?: Pick<Patient, 'given' | 'family'>) { return p ? `${p.given} ${p.family}` : '—'; }
export function ident(p: Patient, type: string) { return p.identifiers.find((i) => i.type === type)?.value; }

export function PatientLink({ p }: { p?: Patient }) {
  if (!p) return <span className="muted">Unmatched</span>;
  return <Link to={`/patients/${p.id}`}>{patientName(p)}</Link>;
}

/** Identity banner shown on every patient context (name, DOB/age, key identifiers, allergy status, flags). */
export function IdentityBanner({ p, extra }: { p: Patient; extra?: ReactNode }) {
  const age = ageOn(p.dob, new Date());
  const ihi = ident(p, 'IHI');
  return (
    <div className="identity" role="region" aria-label="Patient identity">
      <strong style={{ fontSize: '1.15em' }}>{p.family.toUpperCase()}, {p.given}</strong>
      <span>DOB {p.dob ? fmtDublin(p.dob + 'T12:00:00Z', false) : 'unknown'}{p.dobApproximate ? ' (approx.)' : ''}{age ? ` · ${age.years < 2 ? `${age.years}y ${age.months}m` : `${age.years}y`}` : p.ageYears != null ? ` · ~${p.ageYears}y` : ''}</span>
      <span>{p.gender}</span>
      {ihi && <span title="Fictional IHI (demo check digits)">IHI {displayIhi(ihi)}</span>}
      {ident(p, 'GMS') && <span>GMS {ident(p, 'GMS')}</span>}
      <Chip kind={p.allergyStatus === 'has_allergies' ? 'err' : p.allergyStatus === 'nkda' ? 'ok' : 'warn'}>{p.allergyStatus === 'has_allergies' ? 'ALLERGIES' : p.allergyStatus === 'nkda' ? 'NKDA' : 'Allergy status unknown'}</Chip>
      {p.status !== 'active' && <Chip kind="warn">{p.status}</Chip>}
      {p.unknownIdentity && <Chip kind="warn">Identity unverified</Chip>}
      {p.flags.map((f) => <Chip key={f} kind="warn">{f}</Chip>)}
      {p.restrictedSections.length > 0 && <Chip kind="muted" title="Some sections are restricted">Restricted: {p.restrictedSections.join(', ')}</Chip>}
      <Chip kind="muted">Synthetic</Chip>
      {extra}
    </div>
  );
}

export function DocView({ title, content }: { title: string; content: string }) {
  return (
    <figure className="panel">
      <figcaption><strong>{title}</strong></figcaption>
      <div className="watermark" aria-label="Watermark">{WATERMARK}</div>
      <pre style={{ whiteSpace: 'pre-wrap' }}>{content}</pre>
    </figure>
  );
}

/** Patient picker (search within the active tenant). */
export function PatientPicker({ value, onChange, label = 'Patient' }: { value?: string; onChange: (id: string) => void; label?: string }) {
  const { q } = useApp();
  const [text, setText] = useState('');
  const rows = useMemo(() => {
    if (text.trim().length < 2) return [];
    try { return q((t) => t.list('patients', (p) => p.status !== 'merged' && `${p.given} ${p.family} ${p.dob ?? ''} ${p.identifiers.map((i) => i.value).join(' ')}`.toLowerCase().includes(text.toLowerCase()))).slice(0, 8); } catch { return []; }
  }, [text, q]);
  const sel = value ? q((t) => t.db.patients[value]) : undefined;
  return (
    <div className="field">
      <label>{label}<input value={text} onChange={(e) => setText(e.target.value)} placeholder="Type 2+ letters of name, DOB or identifier" /></label>
      {sel && <small>Selected: <strong>{patientName(sel)}</strong> {sel.dob}</small>}
      {rows.length > 0 && (
        <ul className="picker" role="listbox" aria-label={`${label} matches`}>
          {rows.map((p) => <li key={p.id}><button type="button" className="link" onClick={() => { onChange(p.id); setText(''); }}>{patientName(p)} · {p.dob ?? 'DOB unknown'} · {p.addressLines[0] ?? ''}</button></li>)}
        </ul>
      )}
    </div>
  );
}

export function When({ iso, dateOnly }: { iso?: string; dateOnly?: boolean }) {
  if (!iso) return <span className="muted">—</span>;
  return <time dateTime={iso}>{fmtDublin(iso.length === 10 ? iso + 'T12:00:00Z' : iso, !dateOnly)}</time>;
}

export function StaffName({ id }: { id?: string }) {
  const { p } = useApp();
  if (!id) return <span className="muted">—</span>;
  return <>{p.db.staff[id]?.name ?? id}</>;
}

export function priorityKind(pr?: string): 'err' | 'warn' | 'info' | 'muted' | 'ok' {
  return pr === 'Emergency' ? 'err' : pr === 'Urgent' || pr === 'Priority Review' ? 'warn' : pr === 'Routine' ? 'info' : 'muted';
}

export function Confirm({ label, onConfirm, prompt, className, disabled }: { label: string; prompt: string; onConfirm: (reason: string) => void; className?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  if (!open) return <Button danger={className === 'danger'} type={className === 'secondary' || !className ? 'default' : 'primary'} disabled={disabled} onClick={() => setOpen(true)}>{label}</Button>;
  return (
    <form className="row" onSubmit={(e) => { e.preventDefault(); if (!reason.trim()) return; onConfirm(reason); setOpen(false); setReason(''); }}>
      <label className="field"><span>{prompt}</span><Input autoFocus required value={reason} onChange={(e) => setReason(e.target.value)} /></label>
      <Button htmlType="submit" type="primary" danger={className === 'danger'}>Confirm {label.toLowerCase()}</Button>
      <Button onClick={() => setOpen(false)}>Cancel</Button>
    </form>
  );
}
