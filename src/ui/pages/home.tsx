import { Link } from 'react-router-dom';
import { useApp } from '../app';
import { Banner, Chip, Denied, Panel, StaffName, Table, When, patientName, priorityKind, useQ } from '../components';
import { acknowledgeAlert, queue, waitMinutes } from '../../domain/services/ooh';
import { myTasks } from '../../domain/services/documents';
import { practiceDashboard } from '../../domain/services/governance';
import { featureEnabled, OOH_FEATURES, PROFILE_LABEL, ROLE_LABEL } from '../../domain/policy';
import { dateOnly } from '../../domain/platform';

export function HomePage() {
  const { ctx, p, run, can } = useApp();
  const tenant = p.db.tenants[ctx.tenantId];
  const me = p.db.staff[ctx.userId];
  const alerts = useQ((t) => t.list('alerts', (a) => !a.resolved && (a.targetStaffIds.includes(ctx.userId) || (!a.targetStaffIds.length && a.targetRole === ctx.role))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
  const tasks = useQ((t) => can('task.manage') ? myTasks(t) : []);
  const isOoh = tenant.modes.includes('ooh');
  const isPractice = tenant.modes.includes('practice');
  const counts = useQ((t) => isOoh && can('case.view') ? { nurse: queue(t, 'nurse').length, despatch: queue(t, 'despatch').length, centre: queue(t, 'centre').length, gp: queue(t, 'gp').length, emergencies: queue(t, 'all_active').filter((c) => (c.clinicalPriority ?? c.intakePriority) === 'Emergency').length } : undefined);
  const dash = useQ((t) => isPractice && can('report.view') ? practiceDashboard(t) : undefined);
  const today = dateOnly(p.nowIso());
  const appts = useQ((t) => can('diary.view') ? t.list('appointments', (a) => a.start.slice(0, 10) === today && (a.practitionerId === ctx.userId || ['receptionist', 'ooh_receptionist', 'practice_manager'].includes(ctx.role)) && a.status !== 'cancelled').sort((a, b) => a.start.localeCompare(b.start)) : []);
  const now = p.nowIso();

  return (
    <>
      <h1>My work</h1>
      <p>{me?.name} · {ROLE_LABEL[ctx.role]} · {tenant.name} <Chip>{PROFILE_LABEL[tenant.profile]}</Chip></p>
      {ctx.authSource !== 'projectshell' && <Banner kind="warn">Demo identity selected with the switcher. This is a simulation of who is signed in, not authentication. Use ProjectShell sign-in for a real login.</Banner>}
      <Denied error={alerts.error} />
      <Panel title={`Alerts (${alerts.data?.length ?? 0})`}>
        <Table rowKey={(a) => a.id} rows={alerts.data ?? []} empty="No unacknowledged alerts." cols={[
          { key: 'k', label: 'Type', render: (a) => <Chip kind={a.kind.startsWith('emergency') ? 'err' : 'warn'}>{a.kind.replace(/_/g, ' ')}</Chip> },
          { key: 'm', label: 'Message', render: (a) => <>{a.message} {a.caseId && <Link to={`/ooh/case/${a.caseId}`}>Open case</Link>}{a.patientId && !a.caseId && <Link to={`/patients/${a.patientId}`}> Open patient</Link>}</> },
          { key: 'w', label: 'Raised', render: (a) => <When iso={a.createdAt} /> },
          { key: 'a', label: 'Action', render: (a) => a.acknowledgedAt ? <span>Acknowledged by <StaffName id={a.acknowledgedBy} /></span> : <button onClick={() => run((t) => acknowledgeAlert(t, a.id), 'Alert acknowledged')}>Acknowledge</button> },
        ]} />
      </Panel>
      {counts.data && (
        <Panel title="OOH queues now">
          <div className="kpis">
            <Link className="kpi" to="/ooh/queues"><b>{counts.data.nurse}</b>Nurse triage</Link>
            <Link className="kpi" to="/ooh/queues"><b>{counts.data.despatch}</b>Despatch</Link>
            <Link className="kpi" to="/ooh/queues"><b>{counts.data.centre}</b>Treatment centre</Link>
            <Link className="kpi" to="/ooh/queues"><b>{counts.data.gp}</b>GP</Link>
            <Link className="kpi" to="/ooh/queues"><b>{counts.data.emergencies}</b>Active emergencies</Link>
          </div>
        </Panel>
      )}
      {dash.data && (
        <Panel title="Practice dashboard">
          <div className="kpis">
            <div className="kpi"><b>{dash.data.panelCount}</b>Active patients</div>
            <div className="kpi"><b>{dash.data.gmsCount}</b>GMS patients</div>
            <Link className="kpi" to="/results"><b>{dash.data.resultsAwaitingSignOff}</b>Results awaiting sign-off</Link>
            <Link className="kpi" to="/results"><b>{dash.data.quarantined}</b>Unmatched results</Link>
            <Link className="kpi" to="/referrals"><b>{dash.data.referralsAwaitingAck}</b>Referrals awaiting ACK</Link>
            <Link className="kpi" to="/repeats"><b>{dash.data.repeatRequestsOpen}</b>Repeat requests</Link>
            <Link className="kpi" to="/programmes"><b>{dash.data.recallsOverdue}</b>Overdue recalls</Link>
          </div>
        </Panel>
      )}
      {(appts.data?.length ?? 0) > 0 && (
        <Panel title="Today's appointments">
          <Table rowKey={(a) => a.id} rows={appts.data ?? []} cols={[
            { key: 't', label: 'Time', render: (a) => <When iso={a.start} /> },
            { key: 'p', label: 'Patient', render: (a) => a.patientId ? <Link to={`/patients/${a.patientId}`}>{patientName(p.db.patients[a.patientId])}</Link> : a.caseId ? <Link to={`/ooh/case/${a.caseId}`}>Case</Link> : '—' },
            { key: 'c', label: 'Clinician', render: (a) => <StaffName id={a.practitionerId} /> },
            { key: 's', label: 'Status', render: (a) => <Chip>{a.status}</Chip> },
            { key: 'r', label: 'Reason', render: (a) => a.reason ?? '' },
          ]} />
        </Panel>
      )}
      <Panel title={`My tasks (${tasks.data?.length ?? 0})`} actions={<Link to="/tasks">Open tasks</Link>}>
        <Table rowKey={(k) => k.id} rows={(tasks.data ?? []).slice(0, 8)} empty="No open tasks assigned to you or your role." cols={[
          { key: 't', label: 'Task', render: (k) => k.title },
          { key: 'p', label: 'Priority', render: (k) => <Chip kind={k.priority === 'urgent' || k.priority === 'high' ? 'warn' : 'info'}>{k.priority}</Chip> },
          { key: 'd', label: 'Due', render: (k) => <When iso={k.due} /> },
          { key: 's', label: 'Status', render: (k) => k.status },
        ]} />
      </Panel>
      {isOoh && counts.data && (
        <Panel title="Longest waiting (all active)">
          <WaitList now={now} />
        </Panel>
      )}
    </>
  );
}

function WaitList({ now }: { now: string }) {
  const { p } = useApp();
  const rows = useQ((t) => queue(t, 'all_active').slice(0, 6));
  return <Table rowKey={(c) => c.id} rows={rows.data ?? []} cols={[
    { key: 'n', label: 'Case', render: (c) => <Link to={`/ooh/case/${c.id}`}>{c.caseNumber}</Link> },
    { key: 'p', label: 'Patient', render: (c) => patientName(p.db.patients[c.patientId]) },
    { key: 'pr', label: 'Priority', render: (c) => <Chip kind={priorityKind(c.clinicalPriority ?? c.intakePriority)}>{c.clinicalPriority ?? c.intakePriority}</Chip> },
    { key: 's', label: 'State', render: (c) => c.state.replace(/_/g, ' ') },
    { key: 'w', label: 'Waiting', render: (c) => `${waitMinutes(now, c)} min` },
  ]} />;
}

export function AboutPage() {
  const { p, ctx } = useApp();
  const tenant = p.db.tenants[ctx.tenantId];
  return (
    <>
      <h1>Prototype status</h1>
      <Banner kind="warn">This is a demonstration prototype. It holds only synthetic, fictional data. Integrations with Healthlink, Healthmail, PCRS, IHI, MN-CMS, DSP and HSE are simulated with fictional payloads that do not follow any official specification. It is not accredited under the GPIT scheme and makes no claim of conformance.</Banner>
      <Panel title="How to read status labels">
        <dl>
          <dt>Proposed</dt><dd>Designed and mapped to a source requirement, not built.</dd>
          <dt>Implemented</dt><dd>Working behaviour in this prototype with automated tests.</dd>
          <dt>Demo verified</dt><dd>Walked through end to end in the demo script with the recorded test evidence.</dd>
          <dt>Formally accredited</dt><dd>Never claimed. Only the HSE/GPIT accreditation process can grant this.</dd>
        </dl>
      </Panel>
      <Panel title="Security model">
        <p>When ProjectShell is configured (VITE_PS_* variables), sign-in uses Microsoft Entra ID through the ProjectShell user-service, and the effective permissions are the intersection of the primary-care role table and the permissions in the user-service JWT. Data and tenant checks still run in the browser in this prototype, so they are <strong>mock policy enforcement</strong> and must move to a server before any real use.</p>
      </Panel>
      <Panel title={`Provider feature flags for ${tenant.name}`}>
        <Table rowKey={(f) => f.key} rows={OOH_FEATURES} cols={[
          { key: 'k', label: 'Feature', render: (f) => f.label },
          { key: 's', label: 'ShannonDoc / SouthDoc / WestDoc', render: (f) => `${f.values.shannondoc ? 'Y' : 'N'} / ${f.values.southdoc ? 'Y' : 'N'} / ${f.values.westdoc ? 'Y' : 'N'}` },
          { key: 'e', label: 'Enabled here', render: (f) => tenant.modes.includes('ooh') ? (featureEnabled(tenant, f.key) ? <Chip kind="ok">Yes</Chip> : <Chip kind="muted">No</Chip>) : <Chip kind="muted">n/a</Chip> },
          { key: 'src', label: 'Source', render: (f) => f.source },
        ]} />
      </Panel>
    </>
  );
}
