import bcrypt from 'bcryptjs';
import { Department } from '../models/Department.js';
import { Procedure } from '../models/Procedure.js';
import { MasterData } from '../models/MasterData.js';
import { FormField } from '../models/FormField.js';
import { User } from '../models/User.js';
import { ApiError } from '../utils/ApiError.js';
import { normalizeDepartmentCode } from '../utils/departments.js';
import { getCurrentPolicy } from './catalogService.js';
import { createSubmission } from './submissionService.js';
import { identifyPatient } from './patientService.js';
import { ROLES } from '../constants/index.js';

const QR_USERNAME = 'qr.intake';
const QR_EMAIL = 'qr-intake@internal.local';
let cachedActor = null;
const bundleCache = new Map();
const BUNDLE_TTL_MS = 60_000;

/** Persistent system user so public QR submissions satisfy required createdBy/acknowledgedBy. */
export async function ensureQrIntakeActor() {
  if (cachedActor?._id) return cachedActor;
  let user = await User.findOne({ username: QR_USERNAME });
  if (!user) {
    user = await User.findOne({ email: QR_EMAIL });
  }
  if (!user) {
    user = await User.create({
      username: QR_USERNAME,
      email: QR_EMAIL,
      fullName: 'QR Intake',
      role: ROLES.RECEPTIONIST,
      phone: '',
      isActive: true,
      passwordHash: await bcrypt.hash(`qr-${Date.now()}-${Math.random().toString(36).slice(2)}`, 10),
      departments: [],
    });
  }
  cachedActor = {
    _id: user._id,
    id: user._id,
    role: 'PUBLIC_QR',
    fullName: 'QR Intake',
  };
  return cachedActor;
}

export async function getPublicIntakeBundle(rawCode) {
  const departmentCode = normalizeDepartmentCode(rawCode);
  if (!['SKIN', 'DENTAL'].includes(departmentCode)) {
    throw new ApiError(400, 'Choose Skin or Dental');
  }
  const hit = bundleCache.get(departmentCode);
  if (hit && Date.now() - hit.savedAt < BUNDLE_TTL_MS) return hit.data;

  const department = await Department.findOne({ code: departmentCode, isActive: true }).lean();
  if (!department) throw new ApiError(404, 'Department not found');

  const [policy, fields, occupations, nationalities, cities, referrals, procedures, doctors] = await Promise.all([
    getCurrentPolicy(departmentCode),
    FormField.find({ departmentCode, isActive: true }).sort({ section: 1, sortOrder: 1, label: 1 }).limit(300).lean(),
    MasterData.find({ type: 'OCCUPATION', isActive: true }).sort({ sortOrder: 1, label: 1 }).limit(300).lean(),
    MasterData.find({ type: 'NATIONALITY', isActive: true }).sort({ sortOrder: 1, label: 1 }).limit(300).lean(),
    MasterData.find({ type: 'CITY', isActive: true }).sort({ sortOrder: 1, label: 1 }).limit(300).lean(),
    MasterData.find({ type: 'REFERRAL_SOURCE', isActive: true }).sort({ sortOrder: 1, label: 1 }).limit(300).lean(),
    Procedure.find({ departmentCode, isActive: true }).sort({ name: 1 }).limit(300).lean(),
    User.find({ role: ROLES.DOCTOR, isActive: true, departments: department._id }).select('fullName username departments').limit(100).lean(),
  ]);

  let dentalMasters = {};
  if (departmentCode === 'DENTAL') {
    const types = ['ANESTHESIA_TYPE', 'DIET', 'BLOOD_TEST_STATUS', 'SURGERY_LOCATION', 'MRI_STATUS'];
    const lists = await Promise.all(types.map((type) => (
      MasterData.find({ type, isActive: true }).sort({ sortOrder: 1, label: 1 }).limit(300).lean()
    )));
    types.forEach((type, index) => { dentalMasters[type] = lists[index]; });
  }

  // Patients fill personal fields via QR; visit fields stay staff-only.
  const formFields = (fields || []).filter((field) => field.section !== 'visit');

  const data = {
    department: {
      id: department._id,
      code: department.code,
      name: department.name,
      patientIdPrefix: department.patientIdPrefix,
    },
    policy,
    formFields,
    catalog: {
      occupations,
      nationalities,
      cities,
      referrals,
      ...dentalMasters,
    },
    procedures: procedures.map((item) => ({ id: item._id, name: item.name, value: String(item._id), label: item.name })),
    doctors: doctors.map((item) => ({
      id: item._id,
      fullName: item.fullName,
      value: String(item._id),
      label: item.fullName || item.username,
      departments: [{ id: department._id, code: department.code }],
    })),
  };
  bundleCache.set(departmentCode, { savedAt: Date.now(), data });
  return data;
}

export async function identifyPublicPatient(body) {
  const actor = await ensureQrIntakeActor();
  return identifyPatient({
    ...body,
    departmentCode: normalizeDepartmentCode(body.departmentCode),
  }, actor);
}

export async function submitPublicIntake(payload, req) {
  const actor = await ensureQrIntakeActor();
  const departmentCode = normalizeDepartmentCode(payload.departmentCode);
  return createSubmission({ ...payload, departmentCode }, actor, req);
}
