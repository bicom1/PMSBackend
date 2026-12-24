import crypto from 'crypto';
import { FormScan } from '../models/FormScan.js';
import { Submission } from '../models/Submission.js';
import { Department } from '../models/Department.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { safeFilename } from '../utils/strings.js';
import { getStorage } from '../storage/index.js';
import { writeAudit } from './auditService.js';
import { can } from '../permissions/matrix.js';
import { AUDIT, ROLES } from '../constants/index.js';
import { normalizeDepartmentCode } from '../utils/departments.js';

const SCAN_EXTENSIONS = new Set(['pdf', 'png', 'jpg', 'jpeg', 'webp']);
const PAGE_MIMES = {
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
};

function extensionOf(name) {
  return (String(name || '').toLowerCase().match(/\.([a-z0-9]{1,8})$/) || [])[1] || '';
}

function checksum(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex');
}

function assertDepartmentCode(value) {
  const code = normalizeDepartmentCode(value);
  if (code !== 'SKIN' && code !== 'DENTAL') throw new ApiError(400, 'Choose Skin or Dental');
  return code;
}

async function actorDepartmentCodes(actor) {
  const ids = (actor.departments || []).map((id) => String(id));
  if (!ids.length) return [];
  const departments = await Department.find({ _id: { $in: ids } }).select('code').lean();
  return departments.map((item) => normalizeDepartmentCode(item.code)).filter((code) => code === 'SKIN' || code === 'DENTAL');
}

async function assertDepartmentAccess(actor, departmentCode) {
  const allowed = await actorDepartmentCodes(actor);
  if (allowed.length && !allowed.includes(departmentCode)) {
    throw new ApiError(403, 'You cannot scan forms for this department');
  }
}

function present(scan) {
  return {
    id: scan._id,
    departmentCode: scan.departmentCode,
    originalFilename: scan.originalFilename,
    mimeType: scan.mimeType,
    size: scan.size,
    status: scan.status,
    statusLabel: scan.status === 'FILLED' ? 'Filled' : 'Scanned, not filled',
    patientCode: scan.patientCode || '',
    patientName: scan.patientName || '',
    submissionId: scan.submission,
    createdByName: scan.createdByName,
    createdAt: scan.createdAt,
    filledAt: scan.filledAt,
  };
}

async function loadScan(id, actor) {
  const scan = await FormScan.findOne({ _id: id, isDeleted: false });
  if (!scan) throw new ApiError(404, 'Scanned form not found');
  await assertDepartmentAccess(actor, scan.departmentCode);
  if (actor.role === ROLES.RECEPTIONIST && String(scan.createdBy) !== String(actor._id) && scan.status !== 'FILLED') {
    throw new ApiError(403, 'You can open only your own unfinished scans');
  }
  return scan;
}

export async function createScan(file, departmentCode, actor, req) {
  if (!can(actor.role, 'scanForms')) throw new ApiError(403, 'You do not have permission to scan forms');
  const code = assertDepartmentCode(departmentCode);
  await assertDepartmentAccess(actor, code);
  const extension = extensionOf(file?.originalname);
  if (!SCAN_EXTENSIONS.has(extension)) throw new ApiError(400, 'Scan a PDF or image of the form');
  const buffer = file?.buffer;
  if (!buffer?.length) throw new ApiError(400, 'The scanned file is empty');
  if (buffer.length > env.maxScanFileSize) throw new ApiError(400, 'The scanned file must be 25 MB or smaller');
  const mimeType = PAGE_MIMES[extension];
  const storage = await getStorage();
  const stored = await storage.saveFile(buffer, {
    extension,
    contentType: mimeType,
    folder: `form-scans/${code}`,
  });
  const scan = await FormScan.create({
    departmentCode: code,
    storageKey: stored.storageKey,
    mimeType,
    size: buffer.length,
    checksum: checksum(buffer),
    originalFilename: safeFilename(file.originalname || `scan.${extension}`),
    status: 'NOT_FILLED',
    createdBy: actor._id,
    createdByName: actor.fullName,
  });
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_CREATED,
    entityType: 'FormScan',
    entityId: scan._id,
    newValue: { departmentCode: code, status: 'NOT_FILLED' },
    req,
  });
  return present(scan);
}

export async function listScans(query, actor) {
  if (!can(actor.role, 'viewScannedForms')) throw new ApiError(403, 'You do not have permission to view scanned forms');
  const filter = { isDeleted: false };
  if (query.departmentCode) filter.departmentCode = assertDepartmentCode(query.departmentCode);
  if (query.status === 'NOT_FILLED' || query.status === 'FILLED') filter.status = query.status;
  const allowed = await actorDepartmentCodes(actor);
  if (allowed.length) filter.departmentCode = filter.departmentCode
    ? (allowed.includes(filter.departmentCode) ? filter.departmentCode : '__none__')
    : { $in: allowed };
  if (actor.role === ROLES.RECEPTIONIST) filter.createdBy = actor._id;
  const items = await FormScan.find(filter).sort({ createdAt: -1 }).limit(50);
  return items.map(present);
}

export async function getScan(id, actor) {
  if (!can(actor.role, 'viewScannedForms')) throw new ApiError(403, 'You do not have permission to view scanned forms');
  return present(await loadScan(id, actor));
}

export async function readScanFile(id, actor) {
  if (!can(actor.role, 'viewScannedForms')) throw new ApiError(403, 'You do not have permission to view scanned forms');
  const scan = await loadScan(id, actor);
  const storage = await getStorage();
  const buffer = await storage.openFile(scan.storageKey);
  return { buffer, filename: scan.originalFilename || 'scanned-form', mimeType: scan.mimeType };
}

export async function markFilled(id, submissionId, actor, req) {
  if (!can(actor.role, 'scanForms')) throw new ApiError(403, 'You do not have permission to fill scanned forms');
  const scan = await loadScan(id, actor);
  if (scan.status === 'FILLED') return present(scan);
  const submission = await Submission.findOne({ _id: submissionId, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Visit not found');
  const submissionDept = normalizeDepartmentCode(submission.departmentCode);
  if (submissionDept !== scan.departmentCode) {
    throw new ApiError(409, 'This scan belongs to the other department');
  }
  scan.status = 'FILLED';
  scan.submission = submission._id;
  scan.patient = submission.patient;
  scan.patientCode = submission.patientCode;
  scan.patientName = submission.patientName;
  scan.filledAt = new Date();
  await scan.save();
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_SUBMITTED,
    entityType: 'FormScan',
    entityId: scan._id,
    newValue: { status: 'FILLED', patientCode: scan.patientCode, departmentCode: scan.departmentCode },
    req,
  });
  return present(scan);
}
