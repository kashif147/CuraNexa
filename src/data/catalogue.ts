import type { CatalogueItem, CodedConcept } from '../domain/types';

/**
 * FICTIONAL medication catalogue. Product names, classes and "interaction" links are invented for workflow
 * demonstration only. Production requires a licensed Irish drug database updated at least quarterly (RFC DC.1.7.1),
 * a validated clinical decision support engine and no pharmaceutical advertising.
 */
const V = 'FICT-2026Q4';
export const CATALOGUE: CatalogueItem[] = [
  { id: 'MED-DMP', generic: 'Demoprofen', brand: 'Demofen (FICTIONAL)', strength: '400 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-nsaid', irishGeneric: true, fictionalInteractsWith: ['fict-anticoag'], gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-SMC', generic: 'Samplacillin', brand: 'Samplamox (FICTIONAL)', strength: '500 mg', form: 'capsule', defaultRoute: 'oral', drugClass: 'fict-penicillin', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-TMY', generic: 'Testomycin', strength: '250 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-macrolide', irishGeneric: false, fictionalInteractsWith: ['fict-statin'], gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-PLS', generic: 'Placebostatin', brand: 'Statiplac (FICTIONAL)', strength: '20 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-statin', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-MCK', generic: 'Mockarin', strength: '5 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-anticoag', irishGeneric: false, fictionalInteractsWith: ['fict-nsaid'], gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-FCP', generic: 'Fictopril', strength: '10 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-ace', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-SMF', generic: 'Simuformin', brand: 'Glucosim (FICTIONAL)', strength: '500 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-biguanide', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-AIR', generic: 'Airmockol', strength: '100 microgram/dose', form: 'inhaler', defaultRoute: 'inhalation', drugClass: 'fict-saba', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-SRD', generic: 'Steroidemo', strength: '200 microgram/dose', form: 'inhaler', defaultRoute: 'inhalation', drugClass: 'fict-ics', irishGeneric: false, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-PPZ', generic: 'Protondemo', strength: '20 mg', form: 'capsule', defaultRoute: 'oral', drugClass: 'fict-ppi', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-OST', generic: 'Substidemo (OST, FICTIONAL)', strength: '1 mg/mL', form: 'oral solution', defaultRoute: 'oral', drugClass: 'fict-ost', irishGeneric: false, controlled: true, ost: true, gmsReimbursable: true, catalogueVersion: V },
  { id: 'MED-PRC', generic: 'Paracetademo', strength: '500 mg', form: 'tablet', defaultRoute: 'oral', drugClass: 'fict-analgesic', irishGeneric: true, gmsReimbursable: true, catalogueVersion: V },
];

export const FORMULARY_DEFAULT = CATALOGUE.filter((c) => !c.ost).map((c) => c.id);

/** Terminology fixtures: small demo subsets with version labels. Real use needs licensed, current releases. */
export const ICPC2: CodedConcept[] = [
  ['T90', 'Diabetes non-insulin dependent'], ['R96', 'Asthma'], ['R95', 'Chronic obstructive pulmonary disease'], ['K77', 'Heart failure'],
  ['K74', 'Ischaemic heart disease with angina'], ['K90', 'Stroke/cerebrovascular accident'], ['K78', 'Atrial fibrillation/flutter'], ['K86', 'Hypertension uncomplicated'],
  ['R74', 'Upper respiratory infection acute'], ['H71', 'Acute otitis media/myringitis'], ['U71', 'Cystitis/urinary infection other'], ['L03', 'Low back symptom/complaint'],
  ['P76', 'Depressive disorder'], ['A03', 'Fever'], ['S18', 'Laceration/cut'], ['D73', 'Gastroenteritis presumed infection'], ['R78', 'Acute bronchitis/bronchiolitis'], ['W78', 'Pregnancy'],
].map(([code, display]) => ({ system: 'ICPC-2', code, display, version: 'ICPC-2 demo subset 2026' }));

export const ICD10: CodedConcept[] = [
  ['J06.9', 'Acute upper respiratory infection, unspecified'], ['M54.5', 'Low back pain'], ['F32.9', 'Depressive episode, unspecified'], ['A09', 'Gastroenteritis and colitis of unspecified origin'],
  ['S61.9', 'Open wound of wrist and hand, unspecified'], ['J20.9', 'Acute bronchitis, unspecified'], ['E11.9', 'Type 2 diabetes mellitus without complications'], ['J45.9', 'Asthma, unspecified'],
].map(([code, display]) => ({ system: 'ICD-10', code, display, version: 'ICD-10 demo subset 2026' }));

export const ICPC_TO_ICD10: Record<string, string> = { R74: 'J06.9', L03: 'M54.5', P76: 'F32.9', D73: 'A09', S18: 'S61.9', R78: 'J20.9', T90: 'E11.9', R96: 'J45.9' };

export function lookupCode(q: string, systems: CodedConcept['system'][] = ['ICPC-2', 'ICD-10']): CodedConcept[] {
  const s = q.toLowerCase();
  return [...ICPC2, ...ICD10].filter((c) => systems.includes(c.system) && (c.code.toLowerCase().includes(s) || c.display.toLowerCase().includes(s)));
}

export function localCode(display: string): CodedConcept {
  return { system: 'LOCAL', code: `LOC-${display.slice(0, 6).toUpperCase().replace(/\W/g, '')}`, display, version: 'local', temporary: true };
}
