import crypto from 'crypto';
import { RegistrationForm } from '../models/RegistrationForm.js';
import { Patient } from '../models/Patient.js';
import { Submission } from '../models/Submission.js';
import { Document } from '../models/Document.js';
import { Department } from '../models/Department.js';
import { ApiError } from '../utils/ApiError.js';
import { env } from '../config/env.js';
import { safeFilename, escapeRegex } from '../utils/strings.js';
import { clinicToday } from '../utils/dates.js';
import { parsePaging, pageMeta } from '../utils/http.js';
import { getStorage } from '../storage/index.js';
import { writeAudit } from './auditService.js';
import { can } from '../permissions/matrix.js';
import {
  AUDIT,
  DEPARTMENT_CODES,
  FORM_SCAN_STATUS,
  FORM_SCAN_STATUS_LABELS,
  FORM_SCAN_TYPES,
  ROLES,
  SUBMITTED_FORM_STATUSES,
} from '../constants/index.js';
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

function prefixFor(departmentCode) {
  return DEPARTMENT_CODES[normalizeDepartmentCode(departmentCode)]?.prefix || '';
}

function prefixesFor(departmentCode) {
  const code = normalizeDepartmentCode(departmentCode);
  if (code === 'SKIN') return ['SKN'];
  if (code === 'DENTAL') return ['DNT', 'SRG'];
  return [];
}

function codeMatchesDepartment(patientCode, departmentCode) {
  const value = String(patientCode || '').toUpperCase();
  return prefixesFor(departmentCode).some((prefix) => value.startsWith(`${prefix}-`));
}

function assertDepartmentCode(value) {
  const code = normalizeDepartmentCode(value);
  if (code !== 'SKIN' && code !== 'DENTAL') throw new ApiError(400, 'Choose Skin or Dental');
  return code;
}

function assertPatientMatchesDepartment(patient, departmentCode) {
  const code = assertDepartmentCode(departmentCode);
  const patientDept = normalizeDepartmentCode(patient.departmentCode);
  if (patientDept !== code) {
    throw new ApiError(409, `This scanner only accepts ${prefixFor(code)} patient IDs`);
  }
  const prefix = prefixFor(code);
  if (!codeMatchesDepartment(patient.patientCode, code)) {
    throw new ApiError(409, `Patient ID must use the ${prefix} series`);
  }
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

function requirePermission(actor, permission, message) {
  if (!can(actor.role, permission)) throw new ApiError(403, message);
}

function formTypeOf(value) {
  return FORM_SCAN_TYPES.some((item) => item.value === value) ? value : 'REGISTRATION';
}

function statusLabel(status) {
  return FORM_SCAN_STATUS_LABELS[status] || status;
}

function recountStatus(form) {
  if ([FORM_SCAN_STATUS.SUBMITTED, FORM_SCAN_STATUS.REVIEWED].includes(form.status)) return form.status;
  if (form.status === FORM_SCAN_STATUS.REJECTED && !form.pages.length) return FORM_SCAN_STATUS.REJECTED;
  if (!form.pages.length) return FORM_SCAN_STATUS.DRAFT;
  if (form.pdfStorageKey) return FORM_SCAN_STATUS.COMPLETED_NOT_SUBMITTED;
  return FORM_SCAN_STATUS.IN_PROGRESS;
}

export function presentForm(form) {
  return {
    id: form._id,
    departmentCode: form.departmentCode,
    patientId: form.patient,
    patientCode: form.patientCode,
    patientName: form.patientName,
    submissionId: form.submission,
    documentId: form.document,
    formType: form.formType,
    formTypeLabel: FORM_SCAN_TYPES.find((item) => item.value === form.formType)?.label || form.formType,
    status: form.status,
    statusLabel: statusLabel(form.status),
    pageCount: form.pages?.length || 0,
    pages: (form.pages || []).map((page, index) => ({
      id: page._id,
      index,
      mimeType: page.mimeType,
      size: page.size,
      originalFilename: page.originalFilename,
      width: page.width,
      height: page.height,
      source: page.source,
    })),
    hasPdf: Boolean(form.pdfStorageKey),
    pdfFilename: form.pdfFilename || '',
    pdfSize: form.pdfSize || 0,
    uploadDate: form.uploadDate,
    createdByName: form.createdByName,
    submittedAt: form.submittedAt,
    submittedByName: form.submittedByName || '',
    reviewedAt: form.reviewedAt,
    reviewedByName: form.reviewedByName || '',
    rejectionReason: form.rejectionReason || '',
    createdAt: form.createdAt,
    updatedAt: form.updatedAt,
  };
}

async function loadForm(id, actor) {
  const form = await RegistrationForm.findOne({ _id: id, isDeleted: false });
  if (!form) throw new ApiError(404, 'Scanned form not found');
  await assertDepartmentAccess(actor, form.departmentCode);
  if (actor.role === ROLES.DOCTOR) {
    if (!SUBMITTED_FORM_STATUSES.includes(form.status)) throw new ApiError(404, 'Scanned form not found');
    const allowed = await actorDepartmentCodes(actor);
    if (allowed.length && !allowed.includes(form.departmentCode)) {
      throw new ApiError(403, 'You cannot open this scanned form');
    }
  }
  if (actor.role === ROLES.RECEPTIONIST && String(form.createdBy) !== String(actor._id)
    && ![FORM_SCAN_STATUS.SUBMITTED, FORM_SCAN_STATUS.REVIEWED, FORM_SCAN_STATUS.REJECTED].includes(form.status)) {
    throw new ApiError(403, 'You can open only your own unfinished scans');
  }
  return form;
}

function assertEditable(form) {
  if ([FORM_SCAN_STATUS.SUBMITTED, FORM_SCAN_STATUS.REVIEWED].includes(form.status)) {
    throw new ApiError(409, 'This form is already submitted');
  }
}

function assertScanFile(file, { pdfOnly = false } = {}) {
  const extension = extensionOf(file?.originalname);
  if (!SCAN_EXTENSIONS.has(extension) || (pdfOnly && extension !== 'pdf')) {
    throw new ApiError(400, pdfOnly ? 'Upload the generated PDF' : 'Each page must be a PDF, PNG, JPG, or WEBP file');
  }
  const buffer = file?.buffer;
  if (!buffer?.length) throw new ApiError(400, 'The file is empty');
  if (buffer.length > env.maxScanFileSize) throw new ApiError(400, 'Each scanned file must be 25 MB or smaller');
  return { buffer, extension, mimeType: PAGE_MIMES[extension] };
}

async function storeBuffer(buffer, { extension, mimeType, departmentCode, patientCode }) {
  const storage = await getStorage();
  const folder = `registration-forms/${departmentCode}/${patientCode}`;
  try {
    return await storage.saveFile(buffer, { extension, contentType: mimeType, folder });
  } catch (error) {
    if (error instanceof ApiError) throw error;
    throw new ApiError(503, 'The scanned file could not be stored. Try again.');
  }
}

async function latestSubmission(patient) {
  return Submission.findOne({
    patient: patient._id,
    isDeleted: false,
    departmentCode: { $in: patient.departmentCode === 'SKIN' ? ['SKIN'] : ['DENTAL', 'SURGERY'] },
  }).sort({ createdAt: -1 });
}

export async function lookupPatients(query, actor) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const departmentCode = assertDepartmentCode(query.departmentCode);
  await assertDepartmentAccess(actor, departmentCode);
  const term = String(query.q || '').trim();
  if (term.length < 2) throw new ApiError(400, 'Enter a patient ID or name');
  const prefix = prefixFor(departmentCode);
  if (/^[A-Z]{3}-/i.test(term) && !codeMatchesDepartment(term, departmentCode)) {
    throw new ApiError(409, `This scanner only accepts ${prefix} patient IDs`);
  }
  const filter = {
    isDeleted: false,
    departmentCode: departmentCode === 'DENTAL' ? { $in: ['DENTAL', 'SURGERY'] } : 'SKIN',
    $or: [
      { patientCode: new RegExp(escapeRegex(term), 'i') },
      { fullName: new RegExp(escapeRegex(term), 'i') },
    ],
  };
  const patients = await Patient.find(filter).sort({ patientCode: 1 }).limit(12).lean();
  return patients
    .filter((patient) => codeMatchesDepartment(patient.patientCode, departmentCode))
    .map((patient) => ({
      id: patient._id,
      patientCode: patient.patientCode,
      fullName: patient.fullName,
      departmentCode,
    }));
}

export async function createForm(input, actor, req) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const departmentCode = assertDepartmentCode(input.departmentCode);
  await assertDepartmentAccess(actor, departmentCode);
  const patientCode = String(input.patientCode || '').trim().toUpperCase();
  const prefix = prefixFor(departmentCode);
  if (!codeMatchesDepartment(patientCode, departmentCode)) {
    throw new ApiError(409, `Enter a ${prefix} patient ID for this scanner`);
  }
  const patient = await Patient.findOne({
    patientCode,
    isDeleted: false,
    departmentCode: departmentCode === 'DENTAL' ? { $in: ['DENTAL', 'SURGERY'] } : 'SKIN',
  });
  if (!patient) throw new ApiError(404, `No ${prefix} patient found for ${patientCode}`);
  assertPatientMatchesDepartment(patient, departmentCode);
  const submission = await latestSubmission(patient);
  const form = await RegistrationForm.create({
    departmentCode,
    patient: patient._id,
    patientCode: patient.patientCode,
    patientName: patient.fullName,
    submission: submission?._id || null,
    formType: formTypeOf(input.formType),
    status: FORM_SCAN_STATUS.DRAFT,
    uploadDate: clinicToday(),
    createdBy: actor._id,
    createdByName: actor.fullName,
  });
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_CREATED,
    entityType: 'RegistrationForm',
    entityId: form._id,
    newValue: { departmentCode, patientCode: form.patientCode, formType: form.formType },
    req,
  });
  return presentForm(form);
}

export async function listForms(query, actor) {
  requirePermission(actor, 'viewScannedForms', 'You do not have permission to view scanned forms');
  const { page, limit, skip } = parsePaging(query);
  const filter = { isDeleted: false };
  if (query.departmentCode) {
    filter.departmentCode = assertDepartmentCode(query.departmentCode);
    await assertDepartmentAccess(actor, filter.departmentCode);
  } else {
    const allowed = await actorDepartmentCodes(actor);
    if (allowed.length) filter.departmentCode = { $in: allowed };
  }
  if (query.status) filter.status = query.status;
  if (query.search) {
    const term = query.search.trim();
    filter.$or = [
      { patientCode: new RegExp(escapeRegex(term), 'i') },
      { patientName: new RegExp(escapeRegex(term), 'i') },
    ];
  }
  if (actor.role === ROLES.DOCTOR) filter.status = { $in: SUBMITTED_FORM_STATUSES };
  if (actor.role === ROLES.RECEPTIONIST) {
    filter.$and = [
      {
        $or: [
          { createdBy: actor._id },
          { status: { $in: [...SUBMITTED_FORM_STATUSES, FORM_SCAN_STATUS.REJECTED] } },
        ],
      },
    ];
  }
  const [items, total] = await Promise.all([
    RegistrationForm.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit),
    RegistrationForm.countDocuments(filter),
  ]);
  return { items: items.map(presentForm), meta: pageMeta(total, page, limit) };
}

export async function getForm(id, actor) {
  requirePermission(actor, 'viewScannedForms', 'You do not have permission to view scanned forms');
  return presentForm(await loadForm(id, actor));
}

export async function addPages(id, files, actor, req, meta = {}) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const form = await loadForm(id, actor);
  assertEditable(form);
  const pages = files?.pages || [];
  const pdfFile = files?.pdf?.[0];
  if (meta.replace) {
    form.pages = [];
    form.pdfStorageKey = '';
    form.pdfSize = 0;
    form.pdfChecksum = '';
    form.pdfFilename = '';
  }
  if (!pages.length && !pdfFile) throw new ApiError(400, 'Add at least one scanned page or a PDF');
  if (form.pages.length + pages.length > 20) throw new ApiError(400, 'A form can have up to 20 pages');
  const source = ['SCANNER', 'CAMERA', 'UPLOAD'].includes(meta.source) ? meta.source : 'UPLOAD';
  for (const file of pages) {
    const { buffer, extension, mimeType } = assertScanFile(file);
    const saved = await storeBuffer(buffer, {
      extension,
      mimeType,
      departmentCode: form.departmentCode,
      patientCode: form.patientCode,
    });
    form.pages.push({
      storageKey: saved.storageKey,
      mimeType,
      size: buffer.length,
      checksum: checksum(buffer),
      originalFilename: safeFilename(file.originalname),
      width: Number(meta.width) || 0,
      height: Number(meta.height) || 0,
      source,
    });
    if (extension === 'pdf' && !pdfFile && !form.pdfStorageKey) {
      form.pdfStorageKey = saved.storageKey;
      form.pdfSize = buffer.length;
      form.pdfChecksum = checksum(buffer);
      form.pdfFilename = safeFilename(file.originalname);
    }
  }
  if (pdfFile) {
    const { buffer, mimeType } = assertScanFile(pdfFile, { pdfOnly: true });
    const saved = await storeBuffer(buffer, {
      extension: 'pdf',
      mimeType,
      departmentCode: form.departmentCode,
      patientCode: form.patientCode,
    });
    form.pdfStorageKey = saved.storageKey;
    form.pdfSize = buffer.length;
    form.pdfChecksum = checksum(buffer);
    form.pdfFilename = safeFilename(pdfFile.originalname || `${form.patientCode}-form.pdf`);
  } else if (pages.length) {
    form.pdfStorageKey = '';
    form.pdfSize = 0;
    form.pdfChecksum = '';
    form.pdfFilename = '';
  }
  form.status = recountStatus(form);
  if (form.status === FORM_SCAN_STATUS.REJECTED) form.status = form.pdfStorageKey
    ? FORM_SCAN_STATUS.COMPLETED_NOT_SUBMITTED
    : FORM_SCAN_STATUS.IN_PROGRESS;
  await form.save();
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_UPDATED,
    entityType: 'RegistrationForm',
    entityId: form._id,
    newValue: { pages: form.pages.length, status: form.status, patientCode: form.patientCode },
    req,
  });
  return presentForm(form);
}

export async function savePdf(id, file, actor, req) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const form = await loadForm(id, actor);
  assertEditable(form);
  if (!form.pages.length) throw new ApiError(400, 'Scan at least one page before generating the PDF');
  if (!file) throw new ApiError(400, 'Upload the generated PDF');
  const { buffer, mimeType } = assertScanFile(file, { pdfOnly: true });
  const saved = await storeBuffer(buffer, {
    extension: 'pdf',
    mimeType,
    departmentCode: form.departmentCode,
    patientCode: form.patientCode,
  });
  form.pdfStorageKey = saved.storageKey;
  form.pdfSize = buffer.length;
  form.pdfChecksum = checksum(buffer);
  form.pdfFilename = safeFilename(file.originalname || `${form.patientCode}-form.pdf`);
  form.status = FORM_SCAN_STATUS.COMPLETED_NOT_SUBMITTED;
  await form.save();
  return presentForm(form);
}

export async function removePage(id, pageId, actor, req) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const form = await loadForm(id, actor);
  assertEditable(form);
  const before = form.pages.length;
  form.pages = form.pages.filter((page) => String(page._id) !== String(pageId));
  if (form.pages.length === before) throw new ApiError(404, 'Page not found');
  form.pdfStorageKey = '';
  form.pdfSize = 0;
  form.pdfChecksum = '';
  form.pdfFilename = '';
  form.status = recountStatus(form);
  await form.save();
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_UPDATED,
    entityType: 'RegistrationForm',
    entityId: form._id,
    newValue: { pages: form.pages.length, status: form.status },
    req,
  });
  return presentForm(form);
}

export async function reorderPages(id, order, actor) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const form = await loadForm(id, actor);
  assertEditable(form);
  if (!Array.isArray(order) || order.length !== form.pages.length) {
    throw new ApiError(400, 'Send the full page order');
  }
  const byId = new Map(form.pages.map((page) => [String(page._id), page]));
  const next = order.map((pageId) => byId.get(String(pageId)));
  if (next.some((page) => !page) || new Set(order.map(String)).size !== order.length) {
    throw new ApiError(400, 'Page order is invalid');
  }
  form.pages = next;
  form.pdfStorageKey = '';
  form.pdfFilename = '';
  form.status = recountStatus(form);
  await form.save();
  return presentForm(form);
}

export async function submitForm(id, actor, req) {
  requirePermission(actor, 'scanForms', 'You do not have permission to scan forms');
  const form = await loadForm(id, actor);
  if (form.status === FORM_SCAN_STATUS.SUBMITTED || form.status === FORM_SCAN_STATUS.REVIEWED) {
    throw new ApiError(409, 'This form is already submitted');
  }
  if (!form.pages.length || !form.pdfStorageKey) {
    throw new ApiError(400, 'Generate the PDF before submitting this form');
  }
  const patient = await Patient.findOne({ _id: form.patient, isDeleted: false });
  if (!patient) throw new ApiError(404, 'Patient not found');
  assertPatientMatchesDepartment(patient, form.departmentCode);
  const submission = form.submission
    ? await Submission.findOne({ _id: form.submission, isDeleted: false })
    : await latestSubmission(patient);
  if (submission && normalizeDepartmentCode(submission.departmentCode) !== form.departmentCode) {
    throw new ApiError(409, 'This form cannot be attached to a visit from another department');
  }
  form.submission = submission?._id || form.submission;
  if (submission) {
    const storage = await getStorage();
    const buffer = await storage.openFile(form.pdfStorageKey);
    const document = await Document.create({
      submission: submission._id,
      patient: patient._id,
      originalFilename: form.pdfFilename || `${form.patientCode}-registration-form.pdf`,
      storageKey: form.pdfStorageKey,
      mimeType: 'application/pdf',
      size: form.pdfSize || buffer.length,
      checksum: form.pdfChecksum || checksum(buffer),
      uploadedBy: actor._id,
      uploadedByName: actor.fullName,
      category: form.formType === 'CONSENT' ? 'CONSENT' : form.formType === 'IDENTITY' ? 'IDENTITY' : 'SCAN',
      note: `${form.departmentCode === 'SKIN' ? 'Skin' : 'Dental'} scanned ${FORM_SCAN_TYPES.find((item) => item.value === form.formType)?.label || 'form'}`,
    });
    form.document = document._id;
    await writeAudit({
      actor,
      action: AUDIT.DOCUMENT_UPLOADED,
      entityType: 'Document',
      entityId: document._id,
      newValue: { filename: document.originalFilename, patientCode: form.patientCode, source: 'FORM_SCAN' },
      req,
    });
  }
  form.status = FORM_SCAN_STATUS.SUBMITTED;
  form.submittedAt = new Date();
  form.submittedBy = actor._id;
  form.submittedByName = actor.fullName;
  form.rejectionReason = '';
  await form.save();
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_SUBMITTED,
    entityType: 'RegistrationForm',
    entityId: form._id,
    newValue: { patientCode: form.patientCode, departmentCode: form.departmentCode, status: form.status },
    req,
  });
  return presentForm(form);
}

export async function reviewForm(id, input, actor, req) {
  requirePermission(actor, 'reviewForms', 'You do not have permission to review scanned forms');
  const form = await loadForm(id, actor);
  if (form.status !== FORM_SCAN_STATUS.SUBMITTED) {
    throw new ApiError(409, 'Only a successfully submitted form can be reviewed');
  }
  const decision = input.decision === 'REJECTED' ? FORM_SCAN_STATUS.REJECTED : FORM_SCAN_STATUS.REVIEWED;
  if (decision === FORM_SCAN_STATUS.REJECTED && String(input.reason || '').trim().length < 5) {
    throw new ApiError(400, 'Enter a short reason before rejecting this form');
  }
  form.status = decision;
  form.reviewedAt = new Date();
  form.reviewedBy = actor._id;
  form.reviewedByName = actor.fullName;
  form.rejectionReason = decision === FORM_SCAN_STATUS.REJECTED ? String(input.reason).trim().slice(0, 400) : '';
  await form.save();
  await writeAudit({
    actor,
    action: decision === FORM_SCAN_STATUS.REJECTED ? AUDIT.FORM_SCAN_REJECTED : AUDIT.FORM_SCAN_REVIEWED,
    entityType: 'RegistrationForm',
    entityId: form._id,
    newValue: { status: form.status, reason: form.rejectionReason, patientCode: form.patientCode },
    req,
  });
  return presentForm(form);
}

export async function readFormFile(id, actor, { pageId, pdf = false } = {}) {
  requirePermission(actor, 'viewScannedForms', 'You do not have permission to view scanned forms');
  const form = await loadForm(id, actor);
  const storage = await getStorage();
  if (pdf) {
    if (!form.pdfStorageKey) throw new ApiError(404, 'PDF is not ready');
    const buffer = await storage.openFile(form.pdfStorageKey);
    return { buffer, filename: form.pdfFilename || `${form.patientCode}-form.pdf`, mimeType: 'application/pdf' };
  }
  const page = form.pages.find((item) => String(item._id) === String(pageId));
  if (!page) throw new ApiError(404, 'Page not found');
  const buffer = await storage.openFile(page.storageKey);
  return { buffer, filename: page.originalFilename || `page.${page.mimeType.split('/')[1] || 'jpg'}`, mimeType: page.mimeType };
}

export async function recordPrint(id, actor, req, details = {}) {
  requirePermission(actor, 'viewScannedForms', 'You do not have permission to print scanned forms');
  const form = await loadForm(id, actor);
  if (!form.pdfStorageKey) throw new ApiError(400, 'Generate the PDF before printing');
  await writeAudit({
    actor,
    action: AUDIT.FORM_SCAN_PRINTED,
    entityType: 'RegistrationForm',
    entityId: form._id,
    newValue: {
      patientCode: form.patientCode,
      printer: String(details.printer || '').slice(0, 120),
      copies: Number(details.copies) || 1,
    },
    req,
  });
  return { id: form._id, printed: true };
}

function emptyStatusCounts() {
  return Object.fromEntries(Object.values(FORM_SCAN_STATUS).map((status) => [status, 0]));
}

export async function formScanStats(actor) {
  requirePermission(actor, 'viewScannedForms', 'You do not have permission to view scanned forms');
  const allowed = actor ? await actorDepartmentCodes(actor) : [];
  const match = { isDeleted: false };
  if (allowed.length) match.departmentCode = { $in: allowed };
  if (actor?.role === ROLES.DOCTOR) match.status = { $in: SUBMITTED_FORM_STATUSES };
  const rows = await RegistrationForm.aggregate([
    { $match: match },
    { $group: { _id: { department: '$departmentCode', status: '$status' }, count: { $sum: 1 } } },
  ]);
  return ['SKIN', 'DENTAL'].map((department) => {
    const statuses = emptyStatusCounts();
    rows.filter((row) => row._id.department === department).forEach((row) => {
      statuses[row._id.status] = row.count;
    });
    const submitted = SUBMITTED_FORM_STATUSES.reduce((sum, status) => sum + (statuses[status] || 0), 0);
    return {
      department,
      statuses,
      submitted,
      drafts: statuses.DRAFT,
      inProgress: statuses.IN_PROGRESS,
      completedNotSubmitted: statuses.COMPLETED_NOT_SUBMITTED,
      reviewed: statuses.REVIEWED,
      rejected: statuses.REJECTED,
    };
  });
}
