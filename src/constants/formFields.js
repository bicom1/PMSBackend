function field(departmentCode, partial) {
  return {
    departmentCode,
    required: false,
    locked: false,
    isSystem: true,
    isActive: true,
    allowCustom: false,
    unit: '',
    placeholder: '',
    optionsSource: '',
    metadata: {},
    ...partial,
  };
}

const shared = (departmentCode) => [
  field(departmentCode, { key: 'contactNumber', label: 'Contact number', section: 'identification', fieldType: 'tel', required: true, placeholder: '0300 1234567', sortOrder: 10 }),
  field(departmentCode, { key: 'fullName', label: 'Patient name', section: 'identification', fieldType: 'text', required: true, placeholder: 'Full name', sortOrder: 20 }),
  field(departmentCode, { key: 'cnic', label: 'CNIC / Passport (optional)', section: 'identification', fieldType: 'text', required: false, placeholder: '12345-1234567-1', sortOrder: 30 }),
  field(departmentCode, { key: 'dateOfBirth', label: 'Date of birth', section: 'personal', fieldType: 'date', required: true, sortOrder: 10 }),
  field(departmentCode, { key: 'age', label: 'Age', section: 'personal', fieldType: 'age', sortOrder: 20 }),
  field(departmentCode, { key: 'gender', label: 'Gender', section: 'personal', fieldType: 'select', optionsSource: 'GENDER', required: true, sortOrder: 30 }),
  field(departmentCode, { key: 'nationality', label: 'Nationality', section: 'personal', fieldType: 'select', optionsSource: 'NATIONALITY', required: true, allowCustom: true, sortOrder: 40 }),
  field(departmentCode, { key: 'occupation', label: 'Occupation', section: 'personal', fieldType: 'select', optionsSource: 'OCCUPATION', required: true, allowCustom: true, sortOrder: 50 }),
  field(departmentCode, { key: 'weightKg', label: 'Weight (kg)', section: 'personal', fieldType: 'select', optionsSource: 'WEIGHT', required: true, allowCustom: true, unit: 'kg', sortOrder: 60 }),
  field(departmentCode, { key: 'heightCm', label: 'Height', section: 'personal', fieldType: 'select', optionsSource: 'HEIGHT', required: true, allowCustom: true, unit: '', sortOrder: 70, placeholder: 'Select height' }),
  field(departmentCode, { key: 'city', label: 'City', section: 'personal', fieldType: 'select', optionsSource: 'CITY', required: true, allowCustom: true, sortOrder: 80 }),
  field(departmentCode, { key: 'address', label: 'Address', section: 'personal', fieldType: 'text', required: true, sortOrder: 90 }),
  field(departmentCode, { key: 'doctorId', label: 'Doctors', section: 'visit', fieldType: 'doctor', required: false, isActive: false, sortOrder: 10, placeholder: 'Select doctors' }),
  field(departmentCode, {
    key: 'procedureId',
    label: departmentCode === 'SKIN' ? 'Treatment' : 'Procedure',
    section: 'visit',
    fieldType: 'procedure',
    required: false,
    sortOrder: 20,
    placeholder: departmentCode === 'SKIN' ? 'Select treatment' : 'Select procedure',
  }),
  field(departmentCode, { key: 'referredBy', label: 'Referred by', section: 'visit', fieldType: 'select', optionsSource: 'REFERRAL_SOURCE', required: false, allowCustom: true, sortOrder: 30, placeholder: 'Select referral source' }),
  field(departmentCode, { key: 'formDate', label: 'Form date', section: 'visit', fieldType: 'date', required: false, sortOrder: 40, placeholder: 'Visit date' }),
];

const dentalDetails = [
  field('DENTAL', { key: 'anesthesiaType', label: 'Anesthesia type', section: 'details', fieldType: 'select', optionsSource: 'ANESTHESIA_TYPE', allowCustom: true, sortOrder: 10, placeholder: 'Select anesthesia type' }),
  field('DENTAL', { key: 'diet', label: 'Diet', section: 'details', fieldType: 'select', optionsSource: 'DIET', allowCustom: true, sortOrder: 20, placeholder: 'Select diet' }),
  field('DENTAL', { key: 'bloodTestStatus', label: 'Blood test status', section: 'details', fieldType: 'select', optionsSource: 'BLOOD_TEST_STATUS', allowCustom: true, sortOrder: 30, placeholder: 'Select blood test status' }),
  field('DENTAL', { key: 'locationOfSurgery', label: 'Location of procedure', section: 'details', fieldType: 'select', optionsSource: 'SURGERY_LOCATION', allowCustom: true, sortOrder: 40, placeholder: 'Select location of procedure' }),
  field('DENTAL', { key: 'mri', label: 'MRI', section: 'details', fieldType: 'select', optionsSource: 'MRI_STATUS', allowCustom: true, sortOrder: 50, placeholder: 'Select MRI status' }),
  field('DENTAL', { key: 'surgeryCost', label: 'Dental cost', section: 'details', fieldType: 'number', sortOrder: 60, placeholder: 'Enter any amount (not a payment)' }),
  field('DENTAL', { key: 'followUpSessions', label: 'Follow-up sessions', section: 'details', fieldType: 'select', optionsSource: 'FOLLOW_UP', allowCustom: true, sortOrder: 70, placeholder: 'Select follow-up sessions' }),
  field('DENTAL', { key: 'anyOther', label: 'Any other', section: 'details', fieldType: 'textarea', sortOrder: 80, placeholder: 'Any other notes' }),
];

export const DEFAULT_FORM_FIELDS = [
  ...shared('SKIN'),
  ...shared('DENTAL'),
  ...dentalDetails,
];
