/*
 * Domain model for the Unified Irish Primary Care prototype.
 * PROTOTYPE ONLY — synthetic data, simulated integrations, mock policy enforcement.
 * Conventions: stable string IDs, tenantId on every scoped entity, UTC ISO timestamps,
 * date-only DOB (YYYY-MM-DD), money in EUR minor units (cents), Europe/Dublin display.
 */

export type ISO = string; // UTC ISO timestamp
export type DateOnly = string; // YYYY-MM-DD

export interface Base {
  id: string;
  tenantId: string;
  version: number;
  createdAt: ISO;
  createdBy: string;
  updatedAt?: ISO;
}

// ---------- Organisation / tenancy ----------
export type ServiceMode = 'practice' | 'ooh';
export type ProviderProfile = 'gp_practice' | 'shannondoc' | 'southdoc' | 'westdoc' | 'hybrid';

export interface Tenant {
  id: string;
  name: string;
  legalController: string; // demo text; actual controller arrangements must be validated
  modes: ServiceMode[];
  profile: ProviderProfile;
  oohProfile?: 'shannondoc' | 'southdoc' | 'westdoc';
  config: TenantConfig;
}

export interface TenantConfig {
  directTransferToTc: boolean; // Administration row 24 "Direct Transfer to TC Centre"
  emergencyTieBreak: 'longest' | 'shortest'; // CallTaker row 141 configurable
  emergencyAckEscalationMinutes: number;
  communicationRetryLimit: number;
  communicationRetryDelayMinutes: number;
  resultOverdueDays: number;
  referralAckHours: number;
  allowDiaryOverride: boolean;
  aiDraftsEnabled: boolean; // PMS-14: disabled by default
  heightWeightUnits: 'SI' | 'imperial';
  antimicrobialCentres: string[]; // SouthDoc antimicrobial config per TC
  nurseAppointmentBooking: boolean;
  preferredCentreRequired: boolean;
  smallCohortThreshold: number;
}

export interface Site {
  id: string;
  tenantId: string;
  name: string;
  kind: 'practice' | 'treatment_centre' | 'call_centre';
  diaryMode?: 'single' | 'multiple'; // OOH centre diary: exactly one mode
  capacity?: number; // single-mode concurrent capacity
  status: 'in' | 'out' | 'restricted';
  directions?: string;
  address: string;
  associatedCentreIds?: string[];
}

export type Role =
  | 'receptionist'
  | 'practice_nurse'
  | 'gp'
  | 'practice_manager'
  | 'claims_officer'
  | 'clinical_lead'
  | 'sysadmin'
  | 'call_taker'
  | 'triage_nurse'
  | 'tc_nurse'
  | 'despatcher'
  | 'ooh_receptionist'
  | 'ooh_gp'
  | 'ooh_admin'
  | 'phlebotomist';

export interface Staff {
  id: string;
  name: string;
  profession: 'gp' | 'nurse' | 'admin' | 'manager' | 'it';
  imcNumber?: string; // FICTIONAL Medical Council number
  nmbiNumber?: string; // FICTIONAL nurse registration number
  nursePrescriber?: boolean;
  active: boolean;
  email: string; // fictional .invalid domain
  assignments: RoleAssignment[];
}

export interface RoleAssignment {
  tenantId: string;
  role: Role;
  siteIds: string[];
  coverType?: 'principal' | 'locum' | 'associate';
}

/** Demo session principal. In production this comes from authenticated server session. */
export interface Ctx {
  userId: string;
  tenantId: string;
  role: Role;
  siteId?: string;
  workstation?: string;
  breakGlass?: { reason: string; at: ISO };
  /** Present when signed in through ProjectShell user-service: canonical permission strings from the JWT. */
  grantedPermissions?: string[];
  authSource?: 'demo' | 'projectshell';
}

// ---------- Patient identity ----------
export type IdentifierType = 'IHI' | 'PPSN' | 'GMS' | 'GPVC' | 'DPS' | 'LOCAL' | 'CASE';
export interface PatientIdentifier {
  type: IdentifierType;
  value: string;
  issuer: string;
  verified: boolean;
  validFrom?: DateOnly;
  validTo?: DateOnly;
  provenance: string;
}

export interface Consent {
  id: string;
  kind: string; // treatment, data sharing, vaccination, etc
  status: 'given' | 'withdrawn' | 'refused';
  recordedAt: ISO;
  recordedBy: string;
  givenBy?: string; // person giving consent if patient lacks capacity
  relationship?: string;
  note?: string;
}

export interface Contact {
  name: string;
  relationship: string;
  phone?: string;
  address?: string;
}

export interface Patient extends Base {
  given: string;
  family: string;
  dob?: DateOnly;
  dobApproximate?: boolean;
  ageYears?: number; // when DOB unknown (OOH conditional age)
  gender: 'female' | 'male' | 'other' | 'unknown';
  addressLines: string[];
  eircode?: string;
  county?: string;
  currentLocation?: string; // OOH current vs home location
  phones: { mobile?: string; home?: string; other?: string };
  email?: string;
  identifiers: PatientIdentifier[];
  registeredGpId?: string;
  registrationStatus: 'registered' | 'temporary' | 'not_registered' | 'ooh_only';
  status: 'active' | 'inactive' | 'deceased' | 'transferred' | 'merged';
  inactiveReason?: string;
  unknownIdentity?: boolean; // OOH unknown call
  nok?: Contact;
  carer?: Contact;
  language?: string;
  religion?: string;
  ethnicity?: string;
  contactPreference?: 'sms' | 'phone' | 'letter' | 'email';
  consents: Consent[];
  allergyStatus: 'unknown' | 'nkda' | 'has_allergies';
  smoking?: { status: string; recordedAt: ISO };
  alcohol?: { status: string; recordedAt: ISO };
  flags: string[];
  specialNotes: { title: string; text: string; type: string }[];
  mergedInto?: string;
  linkedRecordIds: string[];
  restrictedSections: string[]; // masked sections (e.g. 'mental_health')
  ownGpSurgeryId?: string; // OOH: patient's own GP surgery directory entry
  insurance?: { type: string; cardNumber?: string; expiry?: DateOnly };
  synthetic: true;
}

// ---------- Clinical summary lists ----------
export interface CodedConcept {
  system: 'ICPC-2' | 'ICD-10' | 'SNOMED-CT-FICTIONAL' | 'LOCAL';
  code: string;
  display: string;
  version: string;
  temporary?: boolean;
}

export interface Problem extends Base {
  patientId: string;
  code: CodedConcept;
  status: 'active' | 'resolved' | 'inactive';
  onset?: DateOnly;
  source: string;
  kind: 'medical' | 'surgical' | 'family' | 'social';
  history: { at: ISO; by: string; change: string }[];
}

export interface Allergy extends Base {
  patientId: string;
  substance: string;
  substanceClass?: string; // matches catalogue class for FICTIONAL warning demo
  category: 'drug' | 'non_drug';
  type: 'allergy' | 'intolerance' | 'adverse_reaction';
  reaction: string;
  recordedDate: DateOnly;
  active: boolean;
  inactiveReason?: string;
}

export interface MedicationStatement extends Base {
  patientId: string;
  catalogueId?: string;
  name: string;
  dose: string;
  route: string;
  frequency: string;
  quantity: string;
  startDate: DateOnly;
  endDate?: DateOnly;
  status: 'current' | 'past' | 'entered_in_error';
  origin: 'prescribed_here' | 'external' | 'handwritten';
  prescriberId?: string;
  prescriberName?: string;
  discontinuedReason?: string;
  repeatSeriesId?: string;
}

// ---------- Scheduling ----------
/**
 * A diary owns availability, not clinical ownership (req 04 "Scheduling domain").
 * named_clinician: one practitioner's time. shared_practice: pooled availability across eligible staff; a pooled
 * booking is assigned to a person only by explicit allocation. resource_clinic / bloods: parallel capacity per slot.
 * treatment_centre: OOH centre capacity (single or multiple diary mode on the site).
 */
export type DiaryKind = 'named_clinician' | 'shared_practice' | 'resource_clinic' | 'bloods' | 'treatment_centre';
export interface Diary extends Base {
  siteId: string;
  kind: DiaryKind;
  name: string;
  practitionerId?: string; // named_clinician
  poolStaffIds?: string[]; // shared_practice: eligible clinicians
  capacityPerSlot?: number; // resource_clinic / bloods (configurable demo value)
  appointmentTypes: string[];
  active: boolean;
}

export interface WaitlistEntry extends Base {
  patientId: string;
  diaryId?: string;
  siteId: string;
  appointmentType: string;
  preferredClinicianId?: string;
  priority: 'routine' | 'soon' | 'urgent'; // set by an authorised role; not a clinical rule
  earliest: DateOnly;
  latest?: DateOnly;
  status: 'waiting' | 'offered' | 'booked' | 'expired' | 'removed';
  offer?: { start: ISO; diaryId: string; practitionerId?: string; expiresAt: ISO };
  appointmentId?: string;
  notes?: string;
  history: { status: WaitlistEntry['status']; at: ISO; by: string; reason?: string }[];
}

export interface DiarySession extends Base {
  diaryId?: string;
  siteId: string;
  practitionerId?: string; // undefined = whole-centre session (single mode)
  date: DateOnly;
  start: ISO;
  end: ISO;
  slotMinutes: number;
  sessionType: string; // e.g. GP routine, nurse clinic, vaccine clinic, OOH centre
  cancelled: boolean;
  location: string;
}

export type AppointmentStatus = 'booked' | 'arrived' | 'waiting' | 'in_consultation' | 'completed' | 'dna' | 'cancelled';
export interface Appointment extends Base {
  siteId: string;
  diaryId?: string;
  appointmentType?: string;
  /** Assigned clinician. For a pooled (shared practice) booking this stays empty until allocation. */
  practitionerId?: string;
  clinicianPreference?: string;
  bookingSource?: 'reception' | 'clinician' | 'patient_app' | 'waitlist' | 'ooh' | 'walk_in' | 'seed';
  /** Bloods: linked laboratory orders. A bloods appointment is not an order (req 05-FR-05). */
  orderIds?: string[];
  arrivedAt?: ISO;
  patientId?: string;
  caseId?: string;
  sessionId?: string;
  start: ISO;
  end: ISO;
  status: AppointmentStatus;
  reason?: string;
  privateComment?: string;
  mode: 'face_to_face' | 'telephone' | 'video' | 'home';
  walkIn?: boolean;
  overrideReason?: string;
  rescheduledFrom?: string;
  statusHistory: { status: AppointmentStatus; at: ISO; by: string }[];
}

export interface DiaryBlock extends Base {
  siteId: string;
  practitionerId?: string;
  start: ISO;
  end: ISO;
  reason: string;
  comments?: string;
  active: boolean;
}

export interface BlockRequest extends Base {
  siteId: string;
  practitionerId?: string;
  start: ISO;
  end: ISO;
  reason: string;
  status: 'requested' | 'approved' | 'rejected';
  decidedBy?: string;
  decisionReason?: string;
  blockId?: string;
}

export interface Shift extends Base {
  staffId: string;
  siteId: string;
  start: ISO;
  end: ISO;
  shiftType: string;
  source: 'manual' | 'rms_import';
}

// ---------- OOH case ----------
export type CaseState =
  | 'draft'
  | 'waiting_triage'
  | 'in_triage'
  | 'waiting_despatch'
  | 'transmitted_to_centre'
  | 'gp_advice'
  | 'home_visit'
  | 'passed'
  | 'arrived'
  | 'in_consultation'
  | 'closed'
  | 'cancelled';

export type Priority = 'Emergency' | 'Urgent' | 'Routine' | 'Non-Triage' | 'Priority Review';

export type CaseRoute = 'nurse_triage' | 'direct_with_appointment' | 'direct_without_appointment';

export interface OOHCase extends Base {
  caseNumber: string;
  patientId: string;
  callerName: string;
  callerRelationship: 'self' | 'parent' | 'carer' | 'relative' | 'other' | 'professional';
  callbackNumber: string;
  callReceivedAt: ISO;
  presentingComplaint: string;
  otherSymptoms?: string;
  comments?: string;
  intakePriority: Priority;
  priorityComment?: string;
  prioritySubcategoryId?: string;
  clinicalPriority?: Priority; // only set explicitly by a clinician
  originalPriority: Priority;
  caseType: 'Treatment Centre' | 'Home Visit' | 'Doctor Advice' | 'Nurse Advice' | 'Video' | 'Non-attender' | 'Test';
  state: CaseState;
  route: CaseRoute;
  triageBypassed: boolean;
  triageStatus: 'not_started' | 'in_progress' | 'completed' | 'bypassed';
  centreId?: string;
  preferredCentreId?: string;
  appointmentId?: string;
  appointmentStatus: 'none' | 'booked' | 'unbooked';
  encounterId?: string;
  lockedBy?: string;
  lockedAt?: ISO;
  multiGroupId?: string;
  isTest: boolean;
  outcomeToOwnGp: boolean;
  outcome?: string;
  assignedNurseId?: string;
  assignedGpId?: string;
  callAttempts: { at: ISO; by: string; result: string; reason?: string }[];
  retriageReason?: string;
  queueEnteredAt: ISO;
  closedAt?: ISO;
  billing?: { status: 'not_required' | 'pending' | 'paid' | 'invoiced' | 'gms_claim'; invoiceId?: string };
  antimicrobial?: { prescribed: 'none' | 'green' | 'red' | 'deferred'; note?: string };
}

export interface CaseEvent extends Base {
  caseId: string;
  at: ISO;
  actorId: string;
  kind: string;
  fromState?: CaseState;
  toState?: CaseState;
  detail: Record<string, unknown>;
}

export interface TriageAssessment extends Base {
  caseId: string;
  mode: 'full' | 'rapid';
  nurseId: string;
  startedAt: ISO;
  endedAt?: ISO;
  symptoms?: string;
  characteristics?: string;
  pastHistory?: string;
  onset?: string;
  location?: string;
  aggravating?: string;
  relieving?: string;
  notes?: string;
  medication?: string;
  allergyStatus?: 'nkda' | 'allergy' | 'unknown';
  allergyDetails?: string;
  adviceToBringItems?: boolean;
  priorityConfirmed?: Priority;
  disposition?: 'nurse_advice' | 'doctor_advice' | 'home_visit' | 'treatment_centre' | 'despatch';
  outcome?: string;
  status: 'draft' | 'completed';
}

export interface NurseState {
  id: string; // staff id
  tenantId: string;
  onShift: boolean;
  temporarilyUnavailable: boolean;
  currentCaseId?: string;
  currentCasePriority?: Priority;
  currentCallStartedAt?: ISO;
}

export interface Alert extends Base {
  kind: 'emergency' | 'emergency_broadcast' | 'emergency_unassigned' | 'transmitted_case' | 'home_visit' | 'block_request' | 'threshold' | 'referral_no_ack' | 'result_overdue' | 'message_failed' | 'expired_vaccine' | 'repeat_review' | 'general';
  targetStaffIds: string[];
  targetRole?: Role;
  caseId?: string;
  patientId?: string;
  message: string;
  acknowledgedBy?: string;
  acknowledgedAt?: ISO;
  escalated?: boolean;
  resolved: boolean;
}

// ---------- Encounters and notes ----------
export type EncounterType = 'face_to_face' | 'walk_in' | 'telephone' | 'video' | 'home' | 'admin' | 'ooh_centre' | 'ooh_home_visit' | 'ooh_advice';
export interface Encounter extends Base {
  patientId: string;
  mode: ServiceMode;
  type: EncounterType;
  appointmentId?: string;
  caseId?: string;
  clinicianId: string; // actual author
  responsibleClinicianId: string;
  status: 'open' | 'signed' | 'entered_in_error';
  serviceDate: ISO; // actual date service delivered
  entryDate: ISO; // when recorded
  backEntry: boolean;
  backEntryReason?: string;
  presentingComplaint?: string;
  diagnosis?: CodedConcept;
  safetyNet?: string;
  followUp?: string;
  instructionsGiven?: { text: string; documentId?: string; at: ISO };
  enteredInErrorReason?: string;
}

export interface NoteVersion extends Base {
  encounterId: string;
  patientId: string;
  seq: number;
  kind: 'original' | 'amendment' | 'addendum';
  content: {
    history?: string;
    examination?: string;
    assessment?: string;
    plan?: string;
    freeText?: string;
  };
  status: 'draft' | 'signed';
  authorId: string;
  contributors: string[];
  signedBy?: string;
  signedAt?: ISO;
  amendReason?: string;
  previousVersionId?: string;
  contentHash?: string;
  aiDraftId?: string;
}

export interface Observation extends Base {
  patientId: string;
  encounterId?: string;
  code: 'BP_SYS' | 'BP_DIA' | 'PULSE' | 'TEMP' | 'RR' | 'PAIN' | 'HEIGHT' | 'WEIGHT' | 'BMI' | 'SPO2' | 'HBA1C' | 'CHOL' | 'EGFR' | 'PEFR' | 'SMOKING';
  value: number | string;
  unit: string;
  takenAt: ISO;
  source: string; // e.g. 'clinician entry', 'Healthlink result R-…'
  enteredInError?: boolean;
}

// ---------- Prescribing ----------
export interface CatalogueItem {
  id: string;
  generic: string;
  brand?: string;
  strength: string;
  form: string;
  defaultRoute: string;
  drugClass: string;
  irishGeneric: boolean;
  controlled?: boolean;
  ost?: boolean;
  fictionalInteractsWith?: string[]; // classes — FICTIONAL demo flag only
  gmsReimbursable: boolean;
  catalogueVersion: string;
}

export interface PrescriptionItem {
  catalogueId: string;
  name: string;
  strength: string;
  form: string;
  dose: string;
  route: string;
  frequency: string;
  durationDays: number;
  quantity: string;
  instructions?: string;
  indication?: string;
  warnings: string[];
  overrideReason?: string;
}

export interface Prescription extends Base {
  patientId: string;
  encounterId?: string;
  caseId?: string;
  items: PrescriptionItem[];
  scheme: 'GMS' | 'private';
  kind: 'acute' | 'repeat';
  repeatSeriesId?: string;
  status: 'draft' | 'approved' | 'issued' | 'transmitted' | 'cancelled' | 'entered_in_error';
  preparedBy: string;
  prescriberId?: string;
  approvedAt?: ISO;
  issuedAt?: ISO;
  pharmacyId?: string;
  channel?: 'print' | 'healthmail';
  documentId?: string;
  idempotencyKey: string;
  errorReason?: string;
  events: { at: ISO; by: string; kind: string; detail?: string }[];
}

export interface RepeatSeries extends Base {
  patientId: string;
  item: PrescriptionItem;
  scheme: 'GMS' | 'private';
  maxIssues: number;
  issuesCount: number;
  reviewDate: DateOnly;
  active: boolean;
}

export interface RepeatRequest extends Base {
  patientId: string;
  seriesId: string;
  source: 'reception' | 'phone' | 'portal' | 'pharmacy';
  status: 'requested' | 'reviewed' | 'approved' | 'rejected' | 'issued';
  requestedBy: string;
  reviewedBy?: string;
  decisionReason?: string;
  prescriptionId?: string;
  flags: string[];
}

// ---------- Orders, results, referrals ----------
export interface DiagnosticOrder extends Base {
  patientId: string;
  encounterId?: string;
  placerOrderNumber: string;
  category: 'lab' | 'radiology';
  tests: string[];
  clinicalContext: string;
  status: 'ordered' | 'collected' | 'sent' | 'received' | 'reviewed' | 'completed' | 'cancelled';
  requesterId: string;
  labelDocumentId?: string;
  messageId?: string;
}

export interface ResultAnalyte {
  code: string;
  name: string;
  value: string;
  numeric?: number;
  unit?: string;
  range?: string;
  abnormalFlag?: 'H' | 'L' | 'A' | 'N' | '';
}

export interface DiagnosticResult extends Base {
  patientId?: string; // undefined while quarantined
  orderId?: string;
  messageId: string;
  messageControlId: string;
  sender: string;
  collectedAt: ISO;
  receivedAt: ISO;
  testGroup: string;
  analytes: ResultAnalyte[]; // derived display copy; ORIGINAL kept in original + originalHash
  original: string; // frozen inbound payload as received
  originalHash: string;
  abnormal: boolean;
  matchStatus: 'auto_matched' | 'manual_matched' | 'quarantined';
  matchConfidence: number;
  responsibleGpId?: string;
  reviewStatus: 'unreviewed' | 'seen' | 'signed_off';
  reviews: { at: ISO; by: string; action: string; note?: string; delegateTo?: string }[];
  annotations: { at: ISO; by: string; text: string }[];
  patientCommunication?: { method: string; message: string; at: ISO; by: string };
  escalated?: boolean;
}

export type ReferralPathway = 'general' | 'cancer_breast' | 'cancer_lung' | 'cancer_ovarian' | 'cancer_prostate' | 'specialist_skin' | 'specialist_endoscopy' | 'specialist_ophthalmology' | 'internal';
export interface Referral extends Base {
  patientId: string;
  encounterId?: string;
  pathway: ReferralPathway;
  template: string;
  recipient: string;
  urgency: 'routine' | 'soon' | 'urgent';
  reason: string;
  diagnosis?: string;
  history?: string;
  medicationSummary?: string;
  insurance?: string;
  attachments: string[];
  includeResults: string[];
  status: 'draft' | 'submitted' | 'acknowledged' | 'rejected' | 'superseded' | 'response_received' | 'closed';
  submittedAt?: ISO;
  ackAt?: ISO;
  rejectionReason?: string;
  correctsReferralId?: string;
  responseText?: string;
  responseAckMessageId?: string;
  messageIds: string[];
  chasedAt?: ISO;
}

// ---------- Tasks, documents ----------
export type TaskStatus = 'created' | 'performed' | 'held' | 'cancelled' | 'pended' | 'denied' | 'resolved';
export interface ClinicalTask extends Base {
  title: string;
  detail?: string;
  patientId?: string;
  link?: { kind: 'encounter' | 'result' | 'referral' | 'claim' | 'case' | 'document' | 'recall' | 'repeat' | 'vaccine'; id: string };
  priority: 'low' | 'normal' | 'high' | 'urgent';
  ownerId?: string;
  ownerRole?: Role;
  due?: ISO;
  status: TaskStatus;
  automated: boolean;
  history: { at: ISO; by: string; status: TaskStatus; note?: string }[];
  escalated?: boolean;
}

export interface Document extends Base {
  patientId?: string;
  kind: 'letter' | 'scanned' | 'prescription' | 'sick_cert' | 'sick_cert_employer' | 'referral' | 'summary' | 'label' | 'care_plan' | 'instructions' | 'a_and_e_letter' | 'receipt' | 'export' | 'mncms' | 'maternity_claim' | 'vaccine_return' | 'medical_cert' | 'transfer';
  title: string;
  content: string; // rendered text (always watermarked)
  contentHash: string;
  mimeType: string;
  scanned?: { fileName: string; format: 'TIFF' | 'JPEG' | 'PDF'; consultant?: string; institution?: string; scannedBy: string; letterType: string };
  linkedTo?: { kind: string; id: string };
  status: 'current' | 'entered_in_error';
  watermark: string;
}

// ---------- Programmes ----------
export interface ProgrammeDefinitionVersion {
  id: string;
  programme: 'CDM' | 'OCF' | 'PP' | 'VACC_FLU' | 'VACC_CHILD' | 'MATERNITY' | 'CERVICAL';
  version: string;
  effectiveFrom: DateOnly;
  status: 'pending_official_specification';
  conditions: string[];
  reviewIntervalMonths: number;
  requiredFields: string[];
  labWindowMonths: number;
  note: string;
}

export interface ProgrammeEnrolment extends Base {
  patientId: string;
  programme: string;
  definitionVersion: string;
  conditions: string[];
  status: 'eligible' | 'enrolled' | 'declined' | 'excluded' | 'withdrawn';
  pcrsRegistrationChecked?: { at: ISO; status: 'registered' | 'not_registered' | 'unavailable' };
  lastReviewAt?: ISO;
  nextReviewDue?: DateOnly;
  exclusionReason?: string;
}

export interface ProgrammeReview extends Base {
  patientId: string;
  enrolmentId: string;
  definitionVersion: string;
  period: string; // e.g. 2026-H2
  fields: Record<string, { value: string; source: string; at?: ISO; confirmed: boolean }>;
  status: 'draft' | 'complete' | 'returned' | 'acked' | 'return_rejected';
  clinicianId: string;
  carePlanId?: string;
  returnMessageIds: string[];
  idempotencyKey: string;
}

export interface CarePlan extends Base {
  patientId: string;
  title: string;
  versions: { seq: number; at: ISO; by: string; goals: string[]; selfManagement: string; followUp: string; fromTemplate?: string }[];
}

export interface Recall extends Base {
  patientId: string;
  programme: string;
  reason: string;
  dueDate: DateOnly;
  status: 'due' | 'invited' | 'booked' | 'completed' | 'declined' | 'cancelled';
  attempts: { at: ISO; method: string; by: string }[];
}

export interface VaccineBatch extends Base {
  product: string;
  vaccineType: string;
  manufacturer: string;
  batch: string;
  expiry: DateOnly;
  quantity: number;
  active: boolean;
  inactiveReason?: string;
}

export interface Immunisation extends Base {
  patientId: string;
  batchId?: string;
  product: string;
  manufacturer: string;
  batch: string;
  expiry: DateOnly;
  site: string;
  route: string;
  dose: string;
  doseSequence: number;
  primaryOrBooster: 'primary' | 'booster';
  givenAt: ISO;
  administeredBy: string;
  status: 'given' | 'not_given' | 'historical';
  notGivenReason?: string;
  consent: 'given' | 'objected' | 'not_recorded';
  adverseReaction?: string;
  expiredAtAdministration?: boolean;
  incidentTaskId?: string;
  claimMessageId?: string;
}

export interface PregnancyEpisode extends Base {
  patientId: string;
  edd: DateOnly;
  gravida: number;
  parity: number;
  obstetricHistory: string;
  status: 'antenatal' | 'postnatal' | 'closed';
  visits: { at: ISO; by: string; gestationWeeks: number; bp?: string; urine?: string; fundalHeight?: string; notes?: string }[];
  claimDocumentId?: string;
  dischargeResultMessageId?: string;
}

export interface ScreeningEpisode extends Base {
  patientId: string;
  programme: 'cervical';
  status: 'due' | 'invited' | 'consented' | 'sample_taken' | 'result_received' | 'colposcopy_referred' | 'completed' | 'declined';
  consent?: 'given' | 'declined';
  sampleTakenAt?: ISO;
  result?: string;
  followUp?: string;
  history: { at: ISO; by: string; status: string; note?: string }[];
}

export interface SickCert extends Base {
  patientId: string;
  clinicianId: string;
  weeks: number;
  startDate: DateOnly;
  endDate: DateOnly;
  diagnosis: CodedConcept;
  status: 'issued' | 'submitted' | 'acked' | 'rejected';
  documentId: string;
  employerDocumentId: string;
  messageId?: string;
}

// ---------- Finance ----------
export interface EligibilityCheck extends Base {
  patientId: string;
  identifier: string;
  scheme: 'GMS' | 'GPVC' | 'DPS';
  result: 'eligible' | 'expired' | 'mismatch' | 'not_found' | 'unavailable';
  validTo?: DateOnly;
  assignedGp?: string;
  checkedAt: ISO;
  source: 'pcrs_mock' | 'cache';
  stale: boolean;
  billingDecision?: string;
}

export interface PanelImport extends Base {
  fileName: string;
  fileHash: string;
  status: 'previewed' | 'committed' | 'rolled_back' | 'duplicate_file';
  rows: PanelRow[];
  summary: { total: number; valid: number; invalid: number; matched: number; created: number; updated: number };
  createdPatientIds: string[];
  updatedPatients: { id: string; before: unknown }[];
}

export interface PanelRow {
  line: number;
  raw: Record<string, string>;
  errors: string[];
  matchPatientId?: string;
  action: 'create' | 'update' | 'skip' | 'invalid' | 'review';
}

export type ClaimStatus = 'draft' | 'validation_exception' | 'ready' | 'submitted' | 'acknowledged' | 'accepted' | 'rejected' | 'paid' | 'part_paid' | 'reconciled' | 'void' | 'superseded';
export interface Claim extends Base {
  patientId: string;
  scheme: 'GMS_STC' | 'GMS_CAPITATION' | 'CDM' | 'VACCINATION' | 'MATERNITY' | 'OOH' | 'GPVC';
  itemCode: string;
  serviceDate: DateOnly;
  amount: number; // cents, demo fee schedule
  status: ClaimStatus;
  idempotencyKey: string;
  batchId?: string;
  correctsClaimId?: string;
  errors: string[];
  messageIds: string[];
  paidAmount?: number;
  originalSubmission?: string; // immutable copy at submission
  history: { at: ISO; by: string; status: ClaimStatus; note?: string }[];
}

export interface ClaimBatch extends Base {
  claimIds: string[];
  controlTotal: number;
  count: number;
  status: 'open' | 'submitted';
}

export interface Invoice extends Base {
  patientId: string;
  number: string;
  items: { description: string; amount: number; code?: string }[];
  total: number;
  balance: number;
  status: 'open' | 'paid' | 'part_paid' | 'refunded' | 'void';
  caseId?: string;
  encounterId?: string;
  siteId?: string;
  gpId?: string;
}

export interface Payment extends Base {
  invoiceId: string;
  amount: number; // negative for refund
  method: 'cash' | 'card' | 'cheque' | 'stripe_mock' | 'sumup_mock' | 'sagepay_mock' | 'refund';
  status: 'succeeded' | 'failed' | 'pending_approval' | 'approved';
  reason?: string;
  approvedBy?: string;
  receiptNumber?: string;
  siteId?: string;
}

// ---------- Integration ----------
export type Partner = 'Healthlink' | 'Healthmail' | 'PCRS' | 'IHI' | 'MN-CMS' | 'DSP' | 'HSE-CDM' | 'Fax' | 'SMS' | 'Lab';
export type MessageStatus = 'queued' | 'sent' | 'acked' | 'rejected' | 'timeout' | 'failed' | 'cancelled' | 'received' | 'quarantined' | 'matched' | 'duplicate';
export interface IntegrationMessage extends Base {
  direction: 'outbound' | 'inbound';
  partner: Partner;
  messageType: string;
  messageVersion: string;
  correlationId: string;
  idempotencyKey: string;
  patientId?: string;
  encounterId?: string;
  payload: string;
  payloadHash: string;
  status: MessageStatus;
  retryCount: number;
  maxRetries: number;
  nextAttemptAt?: ISO;
  ack?: string;
  error?: string;
  attempts: { at: ISO; outcome: string; detail?: string }[];
  relatedEntity?: { kind: string; id: string };
  sentByUserId?: string;
  workstation?: string;
  fictional: true;
}

// ---------- Governance ----------
export interface AuditEvent {
  id: string;
  seq: number;
  at: ISO;
  tenantId: string;
  actorId: string;
  role: string;
  workstation?: string;
  action: string; // read, create, update, sign, export, print, disclose, login, permission, denied …
  entity: string;
  entityId?: string;
  patientId?: string;
  outcome: 'success' | 'denied' | 'error';
  reason?: string;
  before?: unknown;
  after?: unknown;
  prevHash: string;
  hash: string;
}

export interface TransferPackage extends Base {
  fromTenantId: string;
  toTenantId: string;
  sourcePatientId: string;
  sourceCaseId?: string;
  legalBasis: string;
  summary: string; // minimum necessary
  status: 'sent' | 'received' | 'matched' | 'rejected';
  patientHint?: { given: string; family: string; dob?: string; ihi?: string };
  matchedPatientId?: string;
  provenance: { sourceSystem: string; author: string; at: ISO; hash: string };
}

export interface MigrationBatch extends Base {
  sourceSystem: string;
  status: 'staged' | 'trial_loaded' | 'committed' | 'rolled_back';
  mapping: Record<string, string>;
  rows: { line: number; raw: Record<string, string>; errors: string[]; resolved?: boolean }[];
  createdPatientIds: string[];
  reconciliation?: { staged: number; loaded: number; exceptions: number };
}

export interface Lookup {
  id: string;
  tenantId: string;
  category: string;
  value: string;
  active: boolean;
  meta?: Record<string, unknown>;
}

export interface DirectoryEntry {
  id: string;
  tenantId: string;
  kind: 'surgery' | 'pharmacy' | 'hospital' | 'garda' | 'nursing_home' | 'employer' | 'lab' | 'provider';
  name: string;
  address: string;
  communication?: 'HL7' | 'Fax' | 'None' | 'Healthmail';
  healthmail?: string; // fictional .invalid address
  fax?: string;
  ocsCode?: string;
  linkedTenantId?: string; // when the surgery is itself a tenant on this platform (own-GP handover)
  active: boolean;
}

export interface Complaint extends Base {
  subject: string;
  detail: string;
  caseId?: string;
  status: 'open' | 'closed';
  actions: { at: ISO; by: string; text: string }[];
}

export interface AiDraft extends Base {
  patientId: string;
  encounterId?: string;
  kind: 'note' | 'letter' | 'summary';
  text: string;
  sources: string[];
  status: 'draft' | 'accepted_into_note' | 'discarded';
  label: string;
}

export interface Backup {
  id: string;
  at: ISO;
  by: string;
  size: number;
  snapshot: string;
}

export interface Db {
  schemaVersion: number;
  meta: { seq: number; seededAt: ISO; auditSeq: number; lastAuditHash: string; offline: boolean; partnerModes: Record<string, string> };
  tenants: Record<string, Tenant>;
  sites: Record<string, Site>;
  staff: Record<string, Staff>;
  patients: Record<string, Patient>;
  problems: Record<string, Problem>;
  allergies: Record<string, Allergy>;
  medications: Record<string, MedicationStatement>;
  diaries: Record<string, Diary>;
  waitlist: Record<string, WaitlistEntry>;
  sessions: Record<string, DiarySession>;
  appointments: Record<string, Appointment>;
  blocks: Record<string, DiaryBlock>;
  blockRequests: Record<string, BlockRequest>;
  shifts: Record<string, Shift>;
  cases: Record<string, OOHCase>;
  caseEvents: Record<string, CaseEvent>;
  triage: Record<string, TriageAssessment>;
  nurseStates: Record<string, NurseState>;
  alerts: Record<string, Alert>;
  encounters: Record<string, Encounter>;
  notes: Record<string, NoteVersion>;
  observations: Record<string, Observation>;
  prescriptions: Record<string, Prescription>;
  repeatSeries: Record<string, RepeatSeries>;
  repeatRequests: Record<string, RepeatRequest>;
  orders: Record<string, DiagnosticOrder>;
  results: Record<string, DiagnosticResult>;
  referrals: Record<string, Referral>;
  tasks: Record<string, ClinicalTask>;
  documents: Record<string, Document>;
  enrolments: Record<string, ProgrammeEnrolment>;
  reviews: Record<string, ProgrammeReview>;
  carePlans: Record<string, CarePlan>;
  recalls: Record<string, Recall>;
  vaccineBatches: Record<string, VaccineBatch>;
  immunisations: Record<string, Immunisation>;
  pregnancies: Record<string, PregnancyEpisode>;
  screenings: Record<string, ScreeningEpisode>;
  sickCerts: Record<string, SickCert>;
  eligibility: Record<string, EligibilityCheck>;
  panelImports: Record<string, PanelImport>;
  claims: Record<string, Claim>;
  claimBatches: Record<string, ClaimBatch>;
  invoices: Record<string, Invoice>;
  payments: Record<string, Payment>;
  messages: Record<string, IntegrationMessage>;
  audit: AuditEvent[];
  transfers: Record<string, TransferPackage>;
  migrations: Record<string, MigrationBatch>;
  lookups: Record<string, Lookup>;
  directory: Record<string, DirectoryEntry>;
  complaints: Record<string, Complaint>;
  aiDrafts: Record<string, AiDraft>;
  backups: Backup[];
}

export type Collection = Exclude<keyof Db, 'schemaVersion' | 'meta' | 'audit' | 'backups'>;
