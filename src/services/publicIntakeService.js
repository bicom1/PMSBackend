import os from 'node:os';
import bcrypt from 'bcryptjs';
import { Department } from '../models/Department.js';
import { Procedure } from '../models/Procedure.js';
import { MasterData } from '../models/MasterData.js';
import { FormField } from '../models/FormField.js';
import { User } from '../models/User.js';
import { QrFormOpen } from '../models/QrFormOpen.js';
import { Submission } from '../models/Submission.js';
import { ApiError } from '../utils/ApiError.js';
import { normalizeDepartmentCode } from '../utils/departments.js';
import { getCurrentPolicy } from './catalogService.js';
import { createSubmission } from './submissionService.js';
import { identifyPatient } from './patientService.js';
import { ROLES } from '../constants/index.js';
import { cacheGet, cacheSet } from '../utils/ttlCache.js';

const QR_USERNAME = 'qr.intake';
const QR_EMAIL = 'qr-intake@internal.local';
let cachedActor = null;
const BUNDLE_TTL_MS = 5 * 60_000;

function lockedDepartment(rawCode) {
  const departmentCode = normalizeDepartmentCode(rawCode);
  if (!['SKIN', 'DENTAL'].includes(departmentCode)) {
    throw new ApiError(400, 'Scan a Skin, Surgery, or Dental QR code');
  }
  return departmentCode;
}

/** Persistent system user so public QR submissions satisfy required createdBy/acknowledgedBy. */
export async function ensureQrIntakeActor() {
  if (cachedActor?._id) return cachedActor;
  let user = await User.findOne({ username: QR_USERNAME });
  if (!user) user = await User.findOne({ email: QR_EMAIL });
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

function lanRank(address) {
  if (address.startsWith('192.168.') && !address.startsWith('192.168.56.') && !address.startsWith('192.168.249.') && !address.startsWith('192.168.241.')) return 0;
  if (address.startsWith('10.')) return 1;
  if (address.startsWith('192.168.')) return 2;
  return 3;
}

export function listLanScanOrigins(port = 5173) {
  const addresses = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      const family = net.family === 4 || net.family === 'IPv4';
      if (family && !net.internal) addresses.push(net.address);
    }
  }
  return [...new Set(addresses)]
    .sort((a, b) => lanRank(a) - lanRank(b) || a.localeCompare(b))
    .map((address) => `http://${address}:${port}`);
}

export async function getPublicIntakeBundle(rawCode) {
  const departmentCode = lockedDepartment(rawCode);
  const hit = cacheGet(`public-intake:${departmentCode}`);
  if (hit) return hit;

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

  const formFields = (fields || []).filter((field) => (
    field.key !== 'doctorId'
    && field.key !== 'referredBy'
    && field.key !== 'formDate'
    && String(field.label || '').trim().toLowerCase() !== 'xyz'
    && field.key !== 'xyz'
  ));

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
  cacheSet(`public-intake:${departmentCode}`, data, BUNDLE_TTL_MS);
  return data;
}

export async function identifyPublicPatient(body) {
  const actor = await ensureQrIntakeActor();
  return identifyPatient({
    ...body,
    departmentCode: lockedDepartment(body.departmentCode),
  }, actor);
}

export async function submitPublicIntake(payload, req) {
  const actor = await ensureQrIntakeActor();
  const departmentCode = lockedDepartment(payload.departmentCode);
  return createSubmission({ ...payload, departmentCode }, actor, req);
}

function presentOpen(item) {
  return {
    id: item._id,
    departmentCode: item.departmentCode,
    status: item.status,
    statusLabel: item.status === 'FILLED' ? 'Filled' : 'Scanned, not filled',
    patientCode: item.patientCode || '',
    patientName: item.patientName || '',
    createdAt: item.createdAt,
    filledAt: item.filledAt,
  };
}

export async function openPublicForm(rawCode, existingId) {
  const departmentCode = lockedDepartment(rawCode);
  if (existingId) {
    const current = await QrFormOpen.findById(existingId);
    if (current && current.departmentCode === departmentCode && current.status === 'NOT_FILLED') {
      return presentOpen(current);
    }
  }
  const created = await QrFormOpen.create({ departmentCode, status: 'NOT_FILLED' });
  return presentOpen(created);
}

export async function fillPublicForm(id, submissionId) {
  const open = await QrFormOpen.findById(id);
  if (!open) throw new ApiError(404, 'Scanned form not found');
  if (open.status === 'FILLED') return presentOpen(open);
  const submission = await Submission.findOne({ _id: submissionId, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Visit not found');
  if (normalizeDepartmentCode(submission.departmentCode) !== open.departmentCode) {
    throw new ApiError(409, 'This scan belongs to the other department');
  }
  open.status = 'FILLED';
  open.submission = submission._id;
  open.patientCode = submission.patientCode;
  open.patientName = submission.patientName;
  open.filledAt = new Date();
  await open.save();
  return presentOpen(open);
}

export async function listQrFormOpens(query, actor) {
  if (!['ADMIN', 'CLINIC_MANAGER', 'RECEPTIONIST'].includes(actor?.role)) {
    throw new ApiError(403, 'You do not have permission to view scanned forms');
  }
  const filter = {};
  if (query.departmentCode) filter.departmentCode = lockedDepartment(query.departmentCode);
  if (query.status === 'NOT_FILLED' || query.status === 'FILLED') filter.status = query.status;
  const items = await QrFormOpen.find(filter).sort({ createdAt: -1 }).limit(50);
  return items.map(presentOpen);
}
