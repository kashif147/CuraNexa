import type { ProgrammeDefinitionVersion } from '../domain/types';

/**
 * Programme definitions are VERSIONED CONFIGURATION, all marked pending official specification.
 * Datasets, intervals, eligibility and tariffs must be obtained from HSE/PCRS. The fields below are a
 * demo structure informed by RFC §2.12 narrative (CDM: dual return, six-month lab window) — not the official dataset.
 */
export const PROGRAMME_DEFINITIONS: ProgrammeDefinitionVersion[] = [
  {
    id: 'CDM-DEMO-2026.1', programme: 'CDM', version: '2026.1-demo', effectiveFrom: '2026-01-01', status: 'pending_official_specification',
    conditions: ['T90', 'R96', 'R95', 'K77', 'K74', 'K90', 'K78'],
    reviewIntervalMonths: 6, labWindowMonths: 6,
    requiredFields: ['diagnosis_confirmed', 'smoking', 'bp_sys', 'bp_dia', 'weight', 'height', 'bmi', 'chol', 'egfr', 'hba1c_if_diabetes', 'medication_review', 'symptoms', 'social_assessment', 'examination', 'self_management', 'care_plan_agreed'],
    note: 'DEMO dataset. Real CDM Treatment Programme dataset, schedule and Healthlink message format must be obtained from HSE/PCRS. Thresholds intentionally not hardcoded.',
  },
  {
    id: 'VACC-DEMO-2026.1', programme: 'VACC_FLU', version: '2026.1-demo', effectiveFrom: '2026-09-01', status: 'pending_official_specification',
    conditions: [], reviewIntervalMonths: 12, labWindowMonths: 0, requiredFields: ['consent', 'batch', 'site', 'route', 'ppsn_or_no_pps'],
    note: 'Seasonal programme eligibility and return format must be obtained from HSE. NIAC schedule is a placeholder, not clinical guidance.',
  },
  {
    id: 'CERV-DEMO-2026.1', programme: 'CERVICAL', version: '2026.1-demo', effectiveFrom: '2026-01-01', status: 'pending_official_specification',
    conditions: [], reviewIntervalMonths: 36, labWindowMonths: 0, requiredFields: ['consent', 'sample_date'],
    note: 'Screening intervals and eligibility come from CervicalCheck; RFC Tables 10–11 are baseline only. Configurable placeholder.',
  },
];

export const CDM_CONDITION_LABEL: Record<string, string> = {
  T90: 'Type 2 diabetes', R96: 'Asthma', R95: 'COPD', K77: 'Heart failure', K74: 'Ischaemic heart disease', K90: 'Cerebrovascular disease', K78: 'Atrial fibrillation',
};

/** Placeholder schedule — NOT the NIAC schedule. Must be replaced from HSE/NIAC current version. */
export const NIAC_PLACEHOLDER = {
  version: 'PLACEHOLDER-not-clinical',
  note: 'Fictional schedule used only to demonstrate "due" prompts. Obtain the current NIAC/HSE schedule before any real use.',
  items: [
    { vaccineType: 'Influenza (fictional product)', rule: 'Seasonal — clinician-confirmed eligibility', ageMinYears: 0 },
    { vaccineType: 'Childhood primary (fictional product)', rule: 'Under 2 years — dose sequence 1–3', ageMinYears: 0, ageMaxYears: 2 },
  ],
};
