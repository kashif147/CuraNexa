import { Tag } from 'antd';
import type { CaseRoute, CaseState, OOHCase, Priority } from '../../../domain/types';
import { STATUS_COLOUR } from '../../design/theme';

export const STATE_LABEL: Record<CaseState, string> = {
  draft: 'Draft', waiting_triage: 'Waiting triage', in_triage: 'In triage', waiting_despatch: 'Waiting despatch', transmitted_to_centre: 'Sent to centre',
  gp_advice: 'GP advice call', home_visit: 'Home visit', passed: 'Passed', arrived: 'Arrived', in_consultation: 'In consultation', closed: 'Closed', cancelled: 'Cancelled',
};
export const ROUTE_LABEL: Record<CaseRoute, string> = { nurse_triage: 'Nurse triage', direct_with_appointment: 'Direct, with appointment', direct_without_appointment: 'Direct, no appointment' };

export const PriorityTag = ({ p }: { p: Priority }) => <Tag color={STATUS_COLOUR[p] ?? 'default'}>{p}</Tag>;
export const StateTag = ({ s }: { s: CaseState }) => <Tag>{STATE_LABEL[s]}</Tag>;
export const RouteTag = ({ c }: { c: OOHCase }) => c.route === 'nurse_triage' ? null : <Tag color="geekblue">{ROUTE_LABEL[c.route]}</Tag>;
export const waitMins = (now: string, c: OOHCase) => Math.max(0, Math.round((Date.parse(now) - Date.parse(c.queueEnteredAt)) / 60000));
