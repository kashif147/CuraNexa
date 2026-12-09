import type { Role } from '../domain/types';

/** ProjectShell user-service role codes (category CRM) → platform roles. Seeded by integrations/projectshell/seed-primary-care-rbac.js */
export const PS_ROLE_CODES: Record<string, Role> = {
  PC_RECEPTIONIST: 'receptionist', PC_PRACTICE_NURSE: 'practice_nurse', PC_GP: 'gp', PC_PRACTICE_MANAGER: 'practice_manager',
  PC_CLAIMS_OFFICER: 'claims_officer', PC_CLINICAL_LEAD: 'clinical_lead', PC_SYSADMIN: 'sysadmin', PC_CALL_TAKER: 'call_taker',
  PC_TRIAGE_NURSE: 'triage_nurse', PC_TC_NURSE: 'tc_nurse', PC_DESPATCHER: 'despatcher', PC_OOH_RECEPTIONIST: 'ooh_receptionist',
  PC_OOH_GP: 'ooh_gp', PC_OOH_ADMIN: 'ooh_admin',
};
export const ROLE_TO_PS_CODE = Object.fromEntries(Object.entries(PS_ROLE_CODES).map(([k, v]) => [v, k])) as Record<Role, string>;
