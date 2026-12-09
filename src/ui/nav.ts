/*
 * Role-based navigation (req 21). A link shows only when the active role holds its permission and the
 * organisation runs the matching service mode. Server-side checks still apply: hiding a link is not security.
 * PLANNED marks screens that are in the roadmap but not built yet, with the phase and the requirements they cover.
 */
import type { Permission } from '../domain/policy';

export interface NavItem { to: string; label: string; perm?: Permission; mode?: 'practice' | 'ooh' }

export const NAV: { group: string; items: NavItem[] }[] = [
  { group: 'Work', items: [{ to: '/home', label: 'My work' }, { to: '/patients', label: 'Patients', perm: 'patient.read' }, { to: '/tasks', label: 'Tasks & inbox', perm: 'task.manage' }] },
  { group: 'Scheduling', items: [
    { to: '/schedule', label: 'Diaries', perm: 'diary.view' },
    { to: '/schedule/arrivals', label: 'Arrival board', perm: 'diary.view', mode: 'practice' },
    { to: '/schedule/waitlist', label: 'Waiting list', perm: 'waitlist.manage', mode: 'practice' },
    { to: '/schedule/bloods', label: 'Bloods clinic', perm: 'diary.view', mode: 'practice' },
  ] },
  { group: 'OOH operations', items: [
    { to: '/ooh/intake', label: 'Call intake', perm: 'case.intake', mode: 'ooh' },
    { to: '/ooh/queues', label: 'Shared queues', perm: 'case.view', mode: 'ooh' },
    { to: '/ooh/centre-board', label: 'Centre board', perm: 'case.view', mode: 'ooh' },
    { to: '/ooh/dispatch', label: 'Mobile GP dispatch', perm: 'case.despatch', mode: 'ooh' },
    { to: '/ooh/roster', label: 'Duty roster', perm: 'roster.view', mode: 'ooh' },
  ] },
  { group: 'Clinical', items: [
    { to: '/nurse', label: 'Nurse assessments', perm: 'encounter.create', mode: 'practice' },
    { to: '/results', label: 'Results inbox', perm: 'result.review', mode: 'practice' },
    { to: '/prescribing', label: 'Repeat prescriptions', perm: 'repeat.request', mode: 'practice' },
    { to: '/referrals', label: 'Referrals', perm: 'referral.create', mode: 'practice' },
    { to: '/programmes', label: 'CDM & recalls', perm: 'programme.review', mode: 'practice' },
    { to: '/vaccines', label: 'Vaccinations', perm: 'vaccine.administer', mode: 'practice' },
  ] },
  { group: 'Finance', items: [{ to: '/finance', label: 'Billing & cash-up', perm: 'finance.view' }, { to: '/claims', label: 'PCRS claims (simulated)', perm: 'claim.manage', mode: 'practice' }] },
  { group: 'Reports & governance', items: [{ to: '/reports', label: 'Reports', perm: 'report.view' }, { to: '/audit', label: 'Audit trail', perm: 'audit.view' }] },
  { group: 'Administration', items: [{ to: '/admin/organisation', label: 'Organisation & sites', perm: 'admin.config' }, { to: '/admin/diaries', label: 'Diary templates', perm: 'diary.edit_sessions' }, { to: '/admin/integrations', label: 'Simulated integrations', perm: 'integration.view' }] },
  { group: 'About', items: [{ to: '/about', label: 'Prototype status' }] },
];

export const PLANNED: Record<string, { phase: string; reqs: string[]; summary: string }> = {
  '/tasks': { phase: 'P3', reqs: ['05-FR-01', '08', '09'], summary: 'Personal and team task inbox with ownership, ageing and handover.' },
  '/ooh/intake': { phase: 'P2', reqs: ['06', 'OOH FR-01..04', 'V3-AT'], summary: 'Call intake with direct transmit to a treatment centre, with or without an appointment, per provider configuration.' },
  '/ooh/queues': { phase: 'P2', reqs: ['04-FR-05', '06', 'OOH FR-05..07'], summary: 'Shared nurse, despatch, centre and GP queues filtered across centres; waiting time from actual queue entry.' },
  '/ooh/centre-board': { phase: 'P2', reqs: ['04 Centre board', 'OOH FR-10'], summary: 'Booked and unbooked cases, triage status, duty GP status and current site.' },
  '/ooh/dispatch': { phase: 'P2', reqs: ['17', '04-FR-05'], summary: 'Allocate home visits to mobile GPs covering several centres; one place at a time.' },
  '/ooh/roster': { phase: 'P2', reqs: ['17'], summary: 'Duty roster and multi-centre shifts.' },
  '/nurse': { phase: 'P1', reqs: ['05 NUR-01..04'], summary: 'Independent nurse assessment templates, observations, handover to GP.' },
  '/results': { phase: 'P3', reqs: ['08', '05 BLD-06'], summary: 'Results inbox, sign-off and covering results owner.' },
  '/prescribing': { phase: 'P3', reqs: ['07'], summary: 'Repeat prescription requests and approvals (synthetic catalogue only).' },
  '/referrals': { phase: 'P3', reqs: ['09'], summary: 'Referrals and clinical correspondence through simulated Healthlink.' },
  '/programmes': { phase: 'P4', reqs: ['11', '12'], summary: 'Chronic disease management programme and recalls.' },
  '/vaccines': { phase: 'P4', reqs: ['12'], summary: 'Vaccination administration and stock.' },
  '/finance': { phase: 'P4', reqs: ['10'], summary: 'Private billing, receipts and cash-up.' },
  '/claims': { phase: 'P4', reqs: ['10'], summary: 'PCRS claims against a clearly labelled simulator. No real tariffs.' },
  '/reports': { phase: 'P6', reqs: ['OOH report register'], summary: 'Operational reports; real-time reporting read models later move to the PostgreSQL reporting service.' },
  '/audit': { phase: 'P0/P6', reqs: ['22', 'V3-AT-034'], summary: 'Audit trail viewer with hash-chain verification.' },
  '/admin/organisation': { phase: 'P0', reqs: ['20-FR-05', 'Spectrum provider flags'], summary: 'Organisation lifecycle, sites and provider-specific configuration.' },
  '/admin/diaries': { phase: 'P1', reqs: ['04 SCH-01..03'], summary: 'Session templates, recurrence and session cancellation with reallocation.' },
  '/admin/integrations': { phase: 'P3', reqs: ['18'], summary: 'Simulated national integrations workbench. Simulation is not compliance.' },
};
