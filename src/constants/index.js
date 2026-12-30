export const ROLES = {
  ADMIN: 'ADMIN',
  CLINIC_MANAGER: 'CLINIC_MANAGER',
  DOCTOR: 'DOCTOR',
  RECEPTIONIST: 'RECEPTIONIST',
  SALES_AGENT: 'SALES_AGENT',
};

export const USER_ROLE_VALUES = Object.values(ROLES);

export const DEPARTMENT_CODES = {
  SKIN: { code: 'SKIN', prefix: 'SKN', name: 'Skin Department' },
  DENTAL: { code: 'DENTAL', prefix: 'DNT', name: 'Dental Department' },
};

/** @deprecated Use DEPARTMENT_CODES.DENTAL — kept for legacy imports during migration. */
DEPARTMENT_CODES.SURGERY = DEPARTMENT_CODES.DENTAL;

export const BOOKING_STATUS = {
  BOOKED: 'BOOKED',
  NOT_BOOKED: 'NOT_BOOKED',
};

export const CONSULTATION_STATUS = {
  PENDING: 'PENDING',
  COMPLETED: 'COMPLETED',
};

export const FORM_SCAN_STATUS = {
  DRAFT: 'DRAFT',
  IN_PROGRESS: 'IN_PROGRESS',
  COMPLETED_NOT_SUBMITTED: 'COMPLETED_NOT_SUBMITTED',
  SUBMITTED: 'SUBMITTED',
  REVIEWED: 'REVIEWED',
  REJECTED: 'REJECTED',
};

export const FORM_SCAN_STATUS_LABELS = {
  DRAFT: 'Draft',
  IN_PROGRESS: 'In Progress',
  COMPLETED_NOT_SUBMITTED: 'Completed – Not Submitted',
  SUBMITTED: 'Submitted',
  REVIEWED: 'Reviewed',
  REJECTED: 'Rejected',
};

export const FORM_SCAN_TYPES = [
  { value: 'REGISTRATION', label: 'Patient registration form' },
  { value: 'CONSENT', label: 'Consent form' },
  { value: 'IDENTITY', label: 'Identity document' },
];

export const SUBMITTED_FORM_STATUSES = [FORM_SCAN_STATUS.SUBMITTED, FORM_SCAN_STATUS.REVIEWED];

export const GENDERS = ['Male', 'Female', 'Other'];

export const AUDIT = {
  USER_CREATED: 'USER_CREATED',
  USER_UPDATED: 'USER_UPDATED',
  USER_DEACTIVATED: 'USER_DEACTIVATED',
  USER_REACTIVATED: 'USER_REACTIVATED',
  PASSWORD_RESET: 'PASSWORD_RESET',
  PASSWORD_CHANGED: 'PASSWORD_CHANGED',
  PATIENT_CREATED: 'PATIENT_CREATED',
  PATIENT_UPDATED: 'PATIENT_UPDATED',
  PATIENT_IDENTITY_LINKED: 'PATIENT_IDENTITY_LINKED',
  PATIENT_MERGED: 'PATIENT_MERGED',
  FORM_SUBMITTED: 'FORM_SUBMITTED',
  BOOKING_STATUS_CHANGED: 'BOOKING_STATUS_CHANGED',
  DOCTOR_REASSIGNED: 'DOCTOR_REASSIGNED',
  VISIT_DETAILS_UPDATED: 'VISIT_DETAILS_UPDATED',
  SURGERY_DETAILS_UPDATED: 'SURGERY_DETAILS_UPDATED',
  DENTAL_DETAILS_UPDATED: 'DENTAL_DETAILS_UPDATED',
  SKIN_DETAILS_UPDATED: 'SKIN_DETAILS_UPDATED',
  OPERATIONAL_REMARK_UPDATED: 'OPERATIONAL_REMARK_UPDATED',
  CONSULTATION_STATUS_CHANGED: 'CONSULTATION_STATUS_CHANGED',
  DOCUMENT_UPLOADED: 'DOCUMENT_UPLOADED',
  DOCUMENT_DELETED: 'DOCUMENT_DELETED',
  DOCUMENT_VIEWED: 'DOCUMENT_VIEWED',
  DOCUMENT_DOWNLOADED: 'DOCUMENT_DOWNLOADED',
  FORM_SCAN_CREATED: 'FORM_SCAN_CREATED',
  FORM_SCAN_UPDATED: 'FORM_SCAN_UPDATED',
  FORM_SCAN_SUBMITTED: 'FORM_SCAN_SUBMITTED',
  FORM_SCAN_REVIEWED: 'FORM_SCAN_REVIEWED',
  FORM_SCAN_REJECTED: 'FORM_SCAN_REJECTED',
  FORM_SCAN_PRINTED: 'FORM_SCAN_PRINTED',
  MEDICAL_HISTORY_DOWNLOADED: 'MEDICAL_HISTORY_DOWNLOADED',
  PRESCRIPTION_CREATED: 'PRESCRIPTION_CREATED',
  PRESCRIPTION_VERSIONED: 'PRESCRIPTION_VERSIONED',
  CLINICAL_REMARK_CREATED: 'CLINICAL_REMARK_CREATED',
  CLINICAL_REMARK_VERSIONED: 'CLINICAL_REMARK_VERSIONED',
  CLINICAL_REMARK_DELETED: 'CLINICAL_REMARK_DELETED',
  VOICE_RECORDING_STARTED: 'VOICE_RECORDING_STARTED',
  VOICE_RECORDING_UPDATED: 'VOICE_RECORDING_UPDATED',
  VOICE_AUDIO_SAVED: 'VOICE_AUDIO_SAVED',
  VOICE_AUDIO_PLAYED: 'VOICE_AUDIO_PLAYED',
  VOICE_RECORDING_DELETED: 'VOICE_RECORDING_DELETED',
  MASTER_DATA_CHANGED: 'MASTER_DATA_CHANGED',
  POLICY_CHANGED: 'POLICY_CHANGED',
  DEPARTMENT_UPDATED: 'DEPARTMENT_UPDATED',
  PROCEDURE_CHANGED: 'PROCEDURE_CHANGED',
  SETTINGS_CHANGED: 'SETTINGS_CHANGED',
};

export const MASTER_TYPES = [
  { type: 'OCCUPATION', label: 'Occupations', description: 'Occupation dropdown options on the patient form' },
  { type: 'NATIONALITY', label: 'Nationalities', description: 'Nationality dropdown options on the patient form' },
  { type: 'CITY', label: 'Cities', description: 'City dropdown options on the patient form' },
  { type: 'REFERRAL_SOURCE', label: 'Referral sources', description: 'Referred-by dropdown options on the patient form' },
  { type: 'REMARK_CATEGORY', label: 'Remark categories', description: 'Clinical remark categories' },
  { type: 'ANESTHESIA_TYPE', label: 'Anesthesia types', description: 'Dental form anesthesia dropdown' },
  { type: 'DIET', label: 'Diet options', description: 'Dental form diet dropdown' },
  { type: 'BLOOD_TEST_STATUS', label: 'Blood test statuses', description: 'Dental form blood test dropdown' },
  { type: 'SURGERY_LOCATION', label: 'Dental locations', description: 'Location of dental procedure dropdown' },
  { type: 'MRI_STATUS', label: 'MRI statuses', description: 'Dental form MRI dropdown' },
  { type: 'SKIN_FIELD', label: 'Skin custom fields', description: 'Extra fields on the Skin patient form' },
  { type: 'DENTAL_FIELD', label: 'Dental custom fields', description: 'Extra fields on the Dental patient form' },
];

export const MASTER_TYPE_KEYS = MASTER_TYPES.map((item) => item.type);

export const POLICY_ITEMS = [
  'All fees should be paid before the start of the procedure.',
  'Take the invoice from the counter on the 3rd floor.',
  'CNIC is optional. Phone number is required at the time of registration.',
  'Follow-up appointments should be booked beforehand.',
  'Blood tests, labs and 30% to 50% advance are mandatory as per surgeon and anesthetist requirement.',
  'Cancellation of the dental procedure will result in zero refund of the advance.',
];

export const POLICY_DEPARTMENTS = [
  { code: 'SKIN', key: 'PATIENT_ACK_SKIN', title: 'Skin policy acknowledgement' },
  { code: 'DENTAL', key: 'PATIENT_ACK_DENTAL', title: 'Dental policy acknowledgement' },
];

export function policyKeyForDepartment(departmentCode) {
  const code = departmentCode === 'SURGERY' ? 'DENTAL' : departmentCode;
  const match = POLICY_DEPARTMENTS.find((item) => item.code === code);
  if (!match) throw new Error(`Unknown policy department: ${departmentCode}`);
  return match.key;
}

export const DENTAL_SELECTS = [
  { key: 'anesthesiaType', type: 'ANESTHESIA_TYPE', label: 'Anesthesia Type' },
  { key: 'diet', type: 'DIET', label: 'Diet' },
  { key: 'bloodTestStatus', type: 'BLOOD_TEST_STATUS', label: 'Blood Test Status' },
  { key: 'locationOfSurgery', type: 'SURGERY_LOCATION', label: 'Location of Procedure' },
  { key: 'mri', type: 'MRI_STATUS', label: 'MRI' },
];

/** @deprecated Use DENTAL_SELECTS */
export const SURGERY_SELECTS = DENTAL_SELECTS;

export const INTAKE_STAFF_ROLES = [ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.RECEPTIONIST];
