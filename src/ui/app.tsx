import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { BrowserRouter, NavLink, Navigate, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { App as AntdApp } from 'antd';
import { LocalStorageAdapter, Platform, systemClock, type Tx } from '../domain/platform';
import { seed } from '../data/seed';
import type { Ctx, Role } from '../domain/types';
import { can, PROFILE_LABEL, ROLE_LABEL, type Permission } from '../domain/policy';
import { beginLogin, completeLogin, logout as psLogout, principalsFromClaims, psConfigFromEnv, storedSession } from '../auth/projectshell';
import { upsertProjectShellStaff } from '../auth/provision';
import { Banner } from './components';

const platform = Platform.load(new LocalStorageAdapter(), systemClock, (d) => seed(d));
const psConfig = psConfigFromEnv();

interface AppCtx {
  p: Platform; ctx: Ctx; setCtx: (c: Ctx) => void; version: number;
  run: <T>(fn: (t: Tx) => T, ok?: string) => T | undefined;
  q: <T>(fn: (t: Tx) => T) => T;
  can: (perm: Permission) => boolean;
  notice: { kind: 'ok' | 'error' | 'warn'; text: string } | null;
  setNotice: (n: AppCtx['notice']) => void;
  authMode: 'demo' | 'projectshell';
}
const C = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(C);

function defaultCtx(): Ctx {
  const saved = localStorage.getItem('cnx-ctx');
  if (saved) { try { return JSON.parse(saved); } catch { /* ignore */ } }
  return { userId: 'U-dr-aoife', tenantId: 't-riverside', role: 'gp', workstation: 'demo-ws-1', authSource: 'demo' };
}

export function AppProvider({ children }: { children: ReactNode }) {
  const version = useSyncExternalStore((l) => platform.subscribe(l), () => platform.rev);
  const [ctx, setCtxState] = useState<Ctx>(defaultCtx);
  const [notice, setNotice] = useState<AppCtx['notice']>(null);
  const setCtx = useCallback((c: Ctx) => { setCtxState(c); localStorage.setItem('cnx-ctx', JSON.stringify(c)); }, []);
  const run = useCallback(<T,>(fn: (t: Tx) => T, ok?: string) => {
    try { const r = platform.tx(ctx, fn); if (ok) setNotice({ kind: 'ok', text: ok }); return r; }
    catch (e) { setNotice({ kind: 'error', text: `${(e as Error).name}: ${(e as Error).message}` }); return undefined; }
  }, [ctx]);
  const q = useCallback(<T,>(fn: (t: Tx) => T) => platform.read(ctx, fn), [ctx, version]);
  const value = useMemo<AppCtx>(() => ({ p: platform, ctx, setCtx, version, run, q, can: (perm) => can(ctx.role, perm, ctx.grantedPermissions), notice, setNotice, authMode: ctx.authSource === 'projectshell' ? 'projectshell' : 'demo' }), [ctx, version, run, q, notice, setCtx]);
  return <C.Provider value={value}>{children}</C.Provider>;
}

/** Sign-in: ProjectShell (Entra → user-service) when configured, otherwise the clearly labelled demo switcher. */
function ProjectShellGate({ children }: { children: ReactNode }) {
  const { setCtx, ctx } = useApp();
  const [state, setState] = useState<'checking' | 'ready' | 'signin' | 'error'>(psConfig ? 'checking' : 'ready');
  const [err, setErr] = useState('');
  useEffect(() => {
    if (!psConfig) return;
    (async () => {
      try {
        const s = (await completeLogin(psConfig)) ?? storedSession();
        if (!s) { setState('signin'); return; }
        const pr = principalsFromClaims(s.claims, psConfig);
        if (!pr.roles.length) throw new Error('Your ProjectShell account has no primary-care (PC_*) role in this tenant. Ask an administrator to assign one in ProjectShell user management.');
        upsertProjectShellStaff(platform.db, pr, s.claims.email); platform.persist();
        const role = pr.roles.includes(ctx.role) && ctx.authSource === 'projectshell' ? ctx.role : pr.roles[0];
        setCtx({ userId: pr.userId, tenantId: pr.tenantId, role, grantedPermissions: pr.grantedPermissions, authSource: 'projectshell', workstation: navigator.userAgent.slice(0, 40) });
        setState('ready');
      } catch (e) { setErr((e as Error).message); setState('error'); }
    })();
  }, []);
  if (state === 'checking') return <Spin fullscreen tip="Checking ProjectShell session…" />;
  if (state === 'signin' || state === 'error') return (
    <main style={{ maxWidth: 560, margin: '40px auto' }}>
      <Card title="CuraNexa — sign in">
        <p>Sign-in and user management are provided by ProjectShell (Microsoft Entra ID via user-service).</p>
        {err && <Banner kind="error">{err}</Banner>}
        <Button type="primary" onClick={() => beginLogin(psConfig!)}>Sign in with ProjectShell</Button>
      </Card>
    </main>
  );
  return <>{children}</>;
}

// ---------- Navigation (req 21: role-based, mode-aware) ----------
import { Avatar, Badge, Button, Card, Input, Layout, Menu, Select, Space, Spin, Tag, Tooltip, Typography } from 'antd';
import { BellOutlined, CalendarOutlined, ExperimentOutlined, HomeOutlined, InfoCircleOutlined, MedicineBoxOutlined, PhoneOutlined, SafetyOutlined, SettingOutlined, TeamOutlined, WalletOutlined } from '@ant-design/icons';
import { NAV, PLANNED } from './nav';
import { HomePage, AboutPage } from './pages/home';
import { PatientSearch, RegisterPatient, PatientChart, EncounterPage } from './pages/patients';
import { SchedulePage } from './pages/schedule/SchedulePage';
import { ArrivalsPage } from './pages/schedule/ArrivalsPage';
import { WaitlistPage } from './pages/schedule/WaitlistPage';
import { BloodsPage } from './pages/schedule/BloodsPage';
import { PlannedPage } from './pages/planned';
import { IntakePage } from './pages/ooh/IntakePage';
import { QueuesPage } from './pages/ooh/QueuesPage';
import { DispatchPage } from './pages/ooh/DispatchPage';

const GROUP_ICON: Record<string, ReactNode> = {
  Work: <HomeOutlined />, Scheduling: <CalendarOutlined />, 'OOH operations': <PhoneOutlined />, Clinical: <MedicineBoxOutlined />,
  Investigations: <ExperimentOutlined />, Finance: <WalletOutlined />, 'Reports & governance': <SafetyOutlined />, Administration: <SettingOutlined />, About: <InfoCircleOutlined />,
};

function SideNav() {
  const { ctx, p, can: has } = useApp();
  const loc = useLocation();
  const nav = useNavigate();
  const t = p.db.tenants[ctx.tenantId];
  const items = NAV.map((g) => {
    const children = g.items.filter((i) => (!i.perm || has(i.perm)) && (!i.mode || t.modes.includes(i.mode)))
      .map((i) => ({ key: i.to, label: <span>{i.label}{PLANNED[i.to] && <Tag style={{ marginInlineStart: 6, fontSize: 10 }}>{PLANNED[i.to].phase}</Tag>}</span> }));
    return children.length ? { type: 'group' as const, key: g.group, label: <span>{GROUP_ICON[g.group]} {g.group}</span>, children } : null;
  }).filter(Boolean);
  const selected = NAV.flatMap((g) => g.items).map((i) => i.to).filter((to) => loc.pathname === to || loc.pathname.startsWith(to + '/')).sort((a, b) => b.length - a.length)[0];
  return <Menu mode="inline" items={items as any} selectedKeys={selected ? [selected] : []} onClick={(e) => nav(e.key)} style={{ borderInlineEnd: 0, paddingBottom: 24 }} aria-label="Main navigation" />;
}

function TopBar() {
  const { p, ctx, setCtx, authMode, q, setNotice } = useApp();
  const nav = useNavigate();
  const tenant = p.db.tenants[ctx.tenantId];
  const me = p.db.staff[ctx.userId];
  const myRoles = me?.assignments.filter((a) => a.tenantId === ctx.tenantId) ?? [];
  const alerts = q((t) => t.list('alerts', (a) => !a.resolved && (a.targetStaffIds.includes(ctx.userId) || (!a.targetStaffIds.length && a.targetRole === ctx.role)))).length;
  const options = useMemo(() => Object.values(p.db.tenants).map((tn) => ({
    label: `${tn.name} · ${PROFILE_LABEL[tn.profile]}`,
    options: Object.values(p.db.staff).flatMap((s) => s.assignments.filter((a) => a.tenantId === tn.id).map((a) => ({ value: `${s.id}|${tn.id}|${a.role}`, label: `${s.name} — ${ROLE_LABEL[a.role]}` }))),
  })), [p.db.staff, p.db.tenants]);
  return (
    <Layout.Header style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
      <Typography.Text strong style={{ color: '#fff', fontSize: 18, whiteSpace: 'nowrap' }}>CuraNexa</Typography.Text>
      <Tag color="geekblue">{PROFILE_LABEL[tenant.profile]}</Tag>
      {authMode === 'demo' ? (
        <Tooltip title="Demo switcher: simulates who is signed in. Not authentication.">
          <Select aria-label="Demo user, organisation and role" showSearch optionFilterProp="label" style={{ minWidth: 360 }} value={`${ctx.userId}|${ctx.tenantId}|${ctx.role}`} options={options}
            onChange={(v: string) => {
              const [userId, tenantId, role] = v.split('|');
              const a = p.db.staff[userId].assignments.find((x) => x.tenantId === tenantId && x.role === role)!;
              setCtx({ userId, tenantId, role: role as Role, siteId: a.siteIds[0], workstation: 'demo-ws-1', authSource: 'demo' }); setNotice(null); nav('/home');
            }} />
        </Tooltip>
      ) : (
        <Space>
          <Typography.Text style={{ color: '#fff' }}>{me?.name} · {tenant.name}</Typography.Text>
          {myRoles.length > 1 && <Select aria-label="Active role" value={ctx.role} onChange={(r) => setCtx({ ...ctx, role: r as Role })} options={myRoles.map((a) => ({ value: a.role, label: ROLE_LABEL[a.role] }))} />}
          <Button onClick={async () => { await psLogout(psConfig!); localStorage.removeItem('cnx-ctx'); location.href = '/'; }}>Sign out</Button>
        </Space>
      )}
      <Input.Search aria-label="Patient search" placeholder="Patient: name, DOB, GMS, IHI" allowClear style={{ maxWidth: 300 }} onSearch={(v) => nav(`/patients?q=${encodeURIComponent(v)}`)} />
      <span style={{ flex: 1 }} />
      {authMode === 'demo' ? <Tag color="orange">Mock policy enforcement in browser</Tag> : <Tag color="green">Signed in via ProjectShell</Tag>}
      <Badge count={alerts} size="small"><Button type="text" aria-label={`${alerts} unread alerts`} icon={<BellOutlined style={{ color: '#fff', fontSize: 18 }} />} onClick={() => nav('/home')} /></Badge>
      <Avatar style={{ background: '#0b5cad' }} icon={<TeamOutlined />} aria-hidden />
    </Layout.Header>
  );
}

function Notice() {
  const { notice, setNotice } = useApp();
  const { message } = AntdApp.useApp();
  useEffect(() => {
    if (!notice) return;
    const fn = notice.kind === 'ok' ? message.success : notice.kind === 'warn' ? message.warning : message.error;
    fn({ content: notice.text, duration: notice.kind === 'error' ? 8 : 3 });
    setNotice(null);
  }, [notice, message, setNotice]);
  return null;
}

export function App() {
  return (
    <AppProvider>
      <BrowserRouter>
        <a className="skip" href="#main">Skip to content</a>
        <div className="proto" role="note">CuraNexa PROTOTYPE — synthetic data only — simulated national integrations — not GPIT accredited — not for clinical use</div>
        <ProjectShellGate>
          <Layout style={{ minHeight: 'calc(100vh - 24px)' }}>
            <TopBar />
            <Layout>
              <Layout.Sider width={248} breakpoint="lg" collapsedWidth={0} style={{ borderRight: '1px solid #e5e8ec', overflow: 'auto' }}><SideNav /></Layout.Sider>
              <Layout.Content id="main" tabIndex={-1} style={{ padding: '16px 20px', overflow: 'auto' }}>
                <Routes>
                  <Route path="/" element={<Navigate to="/home" />} />
                  <Route path="/home" element={<HomePage />} />
                  <Route path="/about" element={<AboutPage />} />
                  <Route path="/patients" element={<PatientSearch />} />
                  <Route path="/patients/new" element={<RegisterPatient />} />
                  <Route path="/patients/:id" element={<PatientChart />} />
                  <Route path="/patients/:id/encounter/:encId" element={<EncounterPage />} />
                  <Route path="/schedule" element={<SchedulePage />} />
                  <Route path="/schedule/arrivals" element={<ArrivalsPage />} />
                  <Route path="/schedule/waitlist" element={<WaitlistPage />} />
                  <Route path="/schedule/bloods" element={<BloodsPage />} />
                  <Route path="/ooh/intake" element={<IntakePage />} />
                  <Route path="/ooh/queues" element={<QueuesPage />} />
                  <Route path="/ooh/dispatch" element={<DispatchPage />} />
                  {Object.keys(PLANNED).map((to) => <Route key={to} path={to} element={<PlannedPage path={to} />} />)}
                  <Route path="*" element={<Card>Page not found. <NavLink to="/home">Go to My work</NavLink></Card>} />
                </Routes>
              </Layout.Content>
            </Layout>
          </Layout>
          <Notice />
        </ProjectShellGate>
      </BrowserRouter>
    </AppProvider>
  );
}

export { platform };
