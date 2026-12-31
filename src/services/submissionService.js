import path from 'path';
import { fileURLToPath } from 'url';
import { Department } from '../models/Department.js';
import { Procedure } from '../models/Procedure.js';
import { User } from '../models/User.js';
import { MasterData } from '../models/MasterData.js';
import { Submission } from '../models/Submission.js';
import { SkinSubmissionDetail } from '../models/SkinSubmissionDetail.js';
import { SurgerySubmissionDetail } from '../models/SurgerySubmissionDetail.js';
import { Document } from '../models/Document.js';
import { presentDocument } from './documentService.js';
import { Patient } from '../models/Patient.js';
import { FormField } from '../models/FormField.js';
import { PatientIdentity } from '../models/PatientIdentity.js';
import { ApiError } from '../utils/ApiError.js';
import { calculateAge, clinicToday, isIsoDate } from '../utils/dates.js';
import { mongoOpts, withSession, withTransaction } from '../utils/transaction.js';
import { parsePaging, pageMeta, parseSort } from '../utils/http.js';
import { presentPatient, presentSubmission } from '../utils/presenters.js';
import { getCurrentPolicy } from './catalogService.js';
import { cacheWrap, catalogCacheKey } from '../utils/ttlCache.js';
import { maybeLinkFromRegistration, preparePatientForSubmission } from './patientService.js';
import { buildSubmissionFilter } from './submissionQuery.js';
import { assignedDoctorIds, assignedToDoctorFilter, assertCanAccessPatient, doctorIsAssigned, getSubmissionForActor } from './accessService.js';
import { loadPrescriptions, loadRemarks } from './clinicalService.js';
import { writeAudit } from './auditService.js';
import { markSubmissionNotificationsRead, notifyDoctorOfPatient } from './notificationService.js';
import { applyUnread, markSubmissionOpened, openedIdSet, staffReviewedIdSet } from './recordViewService.js';
import { listVoiceRecordings } from './voiceService.js';
import PDFDocument from 'pdfkit';
import { AUDIT, BOOKING_STATUS, CONSULTATION_STATUS, DENTAL_SELECTS, INTAKE_STAFF_ROLES, ROLES } from '../constants/index.js';
import { isDentalDepartment, normalizeDepartmentCode } from '../utils/departments.js';
import { formatHeight } from '../utils/height.js';

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function optionLabel(type, value) {
  const text = String(value || '').trim();
  if (!text) return { value: '', label: '' };
  return cacheWrap(catalogCacheKey('choice', { type, value: text }), 30 * 60_000, async () => {
    const record = await MasterData.findOne({ type, value: text, isActive: true }).lean();
    if (record) return { value: record.value, label: record.label, allowOther: record.allowOther };
    const byLabel = await MasterData.findOne({
      type,
      isActive: true,
      label: new RegExp(`^${escapeRegex(text)}$`, 'i'),
    }).lean();
    if (byLabel) return { value: byLabel.value, label: byLabel.label, allowOther: byLabel.allowOther };
    return { value: text.slice(0, 80), label: text.slice(0, 80), allowOther: false };
  });
}

async function assertChoice(type, value, label) {
  const resolved = await optionLabel(type, value);
  if (!resolved.value) throw new ApiError(400, `${label} is required`);
  return resolved;
}

function selectedProcedureIds(visit = {}) {
  if (Array.isArray(visit.procedureIds) && visit.procedureIds.length) {
    return [...new Set(visit.procedureIds.map((id) => String(id)).filter(Boolean))];
  }
  if (visit.procedureId) return [String(visit.procedureId)];
  return [];
}

async function resolveProcedures(departmentId, ids, session) {
  if (!ids.length) return [];
  const found = await withSession(
    Procedure.find({ _id: { $in: ids }, department: departmentId, isActive: true }),
    session,
  );
  if (found.length !== ids.length) throw new ApiError(400, 'Procedure is not valid for this department');
  const byId = new Map(found.map((item) => [String(item._id), item]));
  return ids.map((id) => byId.get(String(id)));
}

function applyProcedures(submission, procedures) {
  submission.procedures = procedures.map((item) => item._id);
  submission.procedureNames = procedures.map((item) => item.name);
  submission.procedure = procedures[0]?._id || null;
  submission.procedureName = procedures.map((item) => item.name).join(', ');
}

function selectedDoctorIds(visit = {}) {
  const ids = [];
  if (Array.isArray(visit.doctorIds)) ids.push(...visit.doctorIds);
  if (visit.doctorId) ids.push(visit.doctorId);
  return [...new Set(ids.map((id) => String(id)).filter(Boolean))];
}

function sameIdList(left = [], right = []) {
  if (left.length !== right.length) return false;
  const other = new Set(right.map(String));
  return left.every((id) => other.has(String(id)));
}

async function resolveDoctors(departmentId, ids, session) {
  if (!ids.length) return [];
  const department = await withSession(Department.findById(departmentId).select('_id code'), session);
  const found = await withSession(
    User.find({ _id: { $in: ids }, role: ROLES.DOCTOR, isActive: true }),
    session,
  );
  const departmentIds = [...new Set(found.flatMap((doctor) => (doctor.departments || []).map(String)))];
  const doctorDepartments = departmentIds.length
    ? await withSession(Department.find({ _id: { $in: departmentIds } }).select('_id code'), session)
    : [];
  const departmentById = new Map(doctorDepartments.map((item) => [String(item._id), item]));
  const targetCode = normalizeDepartmentCode(department?.code);
  const allowed = found.filter((doctor) => (doctor.departments || []).some((id) => {
    if (String(id) === String(departmentId)) return true;
    const linked = departmentById.get(String(id));
    return Boolean(linked && targetCode && normalizeDepartmentCode(linked.code) === targetCode);
  }));
  if (allowed.length !== ids.length) throw new ApiError(400, 'Doctor is not assigned to this department');
  const byId = new Map(allowed.map((item) => [String(item._id), item]));
  return ids.map((id) => byId.get(String(id)));
}

function applyDoctors(submission, doctors) {
  submission.doctors = doctors.map((item) => item._id);
  submission.doctorNames = doctors.map((item) => item.fullName);
  submission.doctor = doctors[0]?._id || null;
  submission.doctorName = doctors.map((item) => item.fullName).join(', ');
}

function hasAssignedDoctor(submission) {
  return assignedDoctorIds(submission).length > 0;
}

async function notifyAssignedDoctors(submission, assignedBy, reason, onlyIds = null) {
  const ids = (onlyIds || assignedDoctorIds(submission)).map(String);
  if (!ids.length) return;
  const doctors = await User.find({ _id: { $in: ids }, role: ROLES.DOCTOR, isActive: true });
  await Promise.all(doctors.map((doctor) => notifyDoctorOfPatient({ doctor, submission, assignedBy, reason })));
}

export async function createSubmission(payload, actor, req) {
  if (!INTAKE_STAFF_ROLES.includes(actor.role) && actor.role !== 'PUBLIC_QR') {
    throw new ApiError(403, 'You do not have permission to register patients');
  }
  const result = await withTransaction(async (session) => {
    const departmentCode = normalizeDepartmentCode(payload.departmentCode);
    const department = await withSession(Department.findOne({ code: departmentCode, isActive: true }), session);
    if (!department) throw new ApiError(400, 'Department not found');
    const formDate = payload.visit.formDate || clinicToday();
    if (!isIsoDate(formDate) || formDate > clinicToday()) {
      throw new ApiError(400, 'Form date cannot be in the future');
    }
    const [procedures, doctors, referral, occupation, policy] = await Promise.all([
      resolveProcedures(department._id, selectedProcedureIds(payload.visit), session),
      actor.role === 'PUBLIC_QR'
        ? []
        : resolveDoctors(department._id, selectedDoctorIds(payload.visit), session),
      payload.visit.referredBy
        ? assertChoice('REFERRAL_SOURCE', payload.visit.referredBy, 'Referral source')
        : { value: '', label: '', allowOther: false },
      payload.patient.occupation
        ? assertChoice('OCCUPATION', payload.patient.occupation, 'Occupation')
        : { value: '', label: '', allowOther: false },
      getCurrentPolicy(department.code),
      payload.patient.nationality ? assertChoice('NATIONALITY', payload.patient.nationality, 'Nationality') : null,
      payload.patient.city ? assertChoice('CITY', payload.patient.city, 'City') : null,
    ]);
    const procedure = procedures[0] || null;
    const doctor = doctors[0] || null;
    if (referral.allowOther && !payload.visit.referredByOther?.trim()) {
      throw new ApiError(400, 'Specify the other referral source');
    }
    if (occupation.allowOther && !payload.patient.occupationOther?.trim()) {
      throw new ApiError(400, 'Specify the other occupation');
    }
    if (String(policy.versionId) !== String(payload.policyVersionId)) {
      throw new ApiError(409, 'The clinic policy has changed. Review and acknowledge the latest version.', {
        code: 'POLICY_CHANGED',
        policy,
      });
    }
    const prepared = await preparePatientForSubmission(payload, department, actor, session, req);
    await maybeLinkFromRegistration(prepared.patient, prepared.analysis, payload, actor, session, req);
    const age = calculateAge(payload.patient.dateOfBirth);
    const submissionDocs = await Submission.create([{
      patient: prepared.patient._id,
      patientCode: prepared.patient.patientCode,
      patientName: prepared.patient.fullName,
      contactNumber: prepared.patient.contactNumber,
      normalizedPhone: prepared.patient.normalizedPhone,
      department: department._id,
      departmentCode: department.code,
      procedure: procedure?._id || null,
      procedureName: procedures.map((item) => item.name).join(', '),
      procedures: procedures.map((item) => item._id),
      procedureNames: procedures.map((item) => item.name),
      doctor: doctor?._id || null,
      doctorName: doctors.map((item) => item.fullName).join(', '),
      doctors: doctors.map((item) => item._id),
      doctorNames: doctors.map((item) => item.fullName),
      formDate,
      weightKg: payload.visit.weightKg ?? null,
      heightCm: payload.visit.heightCm ?? null,
      ageAtSubmission: age ?? null,
      referredBy: referral.value || '',
      referredByLabel: referral.label || '',
      referredByOther: payload.visit.referredByOther?.trim() || '',
      bookingStatus: BOOKING_STATUS.NOT_BOOKED,
      consultationStatus: CONSULTATION_STATUS.PENDING,
      doctorHistory: doctors.length ? [{
        toDoctor: doctor._id,
        toDoctorName: doctors.map((item) => item.fullName).join(', '),
        at: new Date(),
        by: actor._id,
        byName: actor.fullName,
        reason: 'Initial assignment',
      }] : [],
      policyAcknowledgement: {
        policyVersionId: policy.versionId,
        versionNumber: policy.version,
        textSnapshot: policy.items,
        acknowledgedAt: new Date(),
        acknowledgedBy: actor._id,
      },
      createdBy: actor._id,
    }], mongoOpts(session));
    const submission = submissionDocs[0];
    if (department.code === 'SKIN') {
      await saveSkinDetails(submission._id, payload.skinDetails?.fields || [], session);
    } else {
      await saveSurgeryDetails(submission._id, payload.surgeryDetails || {}, session);
    }
    await writeAudit({
      actor,
      action: AUDIT.FORM_SUBMITTED,
      entityType: 'Submission',
      entityId: submission._id,
      newValue: {
        patientCode: prepared.patient.patientCode,
        departmentCode: department.code,
        procedure: procedure?.name || '',
        doctor: doctors.map((item) => item.fullName).join(', '),
        returningPatient: !prepared.created,
      },
      req,
    }, session);
    return {
      submission: presentSubmission(submission),
      patient: presentPatient(prepared.patient, { includeCnic: true }),
      returningPatient: !prepared.created,
      _notify: doctors.length ? {
        doctorIds: doctors.map((item) => item._id),
        submission: {
          _id: submission._id,
          patientCode: submission.patientCode,
          patientName: submission.patientName,
          departmentCode: submission.departmentCode,
        },
      } : null,
    };
  });
  if (result?._notify) {
    await notifyAssignedDoctors(result._notify.submission, actor.fullName, 'assigned', result._notify.doctorIds);
    delete result._notify;
  }
  return result;
}

async function mapCustomFields(departmentCode, fields, session) {
  const { FormField } = await import('../models/FormField.js');
  const definitions = await withSession(FormField.find({
    departmentCode,
    isActive: true,
    isSystem: false,
  }), session);
  const byKey = new Map(definitions.map((item) => [item.key, item]));
  for (const field of fields) {
    if (!byKey.has(field.key)) continue;
  }
  for (const definition of definitions) {
    if (definition.required) {
      const found = fields.find((field) => field.key === definition.key && String(field.value || '').trim());
      if (!found) throw new ApiError(400, `${definition.label} is required`);
    }
  }
  return fields
    .filter((field) => byKey.has(field.key))
    .map((field) => ({
      key: field.key,
      label: byKey.get(field.key).label,
      value: String(field.value || '').slice(0, 2000),
    }));
}

async function saveSkinDetails(submissionId, fields, session) {
  await SkinSubmissionDetail.create([{
    submission: submissionId,
    pendingClinicConfirmation: true,
    fields: await mapCustomFields('SKIN', fields, session),
  }], mongoOpts(session));
}

async function saveSurgeryDetails(submissionId, details, session) {
  const stored = { submission: submissionId, pendingClinicConfirmation: true };
  for (const select of DENTAL_SELECTS) {
    const selected = await optionLabel(select.type, details[select.key] || '');
    stored[select.key] = selected.value;
    stored[`${select.key}Label`] = selected.label;
  }
  stored.surgeryCost = details.surgeryCost ?? null;
  stored.followUpSessions = details.followUpSessions ?? null;
  stored.anyOther = details.anyOther?.trim() || '';
  stored.fields = await mapCustomFields('DENTAL', details.fields || [], session);
  await SurgerySubmissionDetail.create([stored], mongoOpts(session));
}

function capabilitiesFor(actor, submission) {
  const assignedDoctor = actor.role === ROLES.DOCTOR && doctorIsAssigned(actor, submission);
  const isSurgery = isDentalDepartment(submission.departmentCode);
  const isStaff = [ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role);
  return {
    canBook: isStaff,
    canReassign: isStaff,
    canChangeDoctor: isStaff,
    canUpload: isStaff,
    // Overview clinical remarks (ex-operational): staff add, doctors read.
    canEditOperational: isStaff,
    canViewOperational: isStaff || actor.role === ROLES.DOCTOR,
    canEditSurgeryDetails: isStaff && isSurgery,
    canEditDentalDetails: isStaff && isSurgery,
    canEditSkinDetails: isStaff && String(submission.departmentCode || '').toUpperCase() === 'SKIN',
    canViewDepartmentDetails: isStaff || actor.role === ROLES.DOCTOR,
    canViewClinical: actor.role !== ROLES.CLINIC_MANAGER,
    // Doctor clinical remarks tab (voice/notes): doctors, admin, and clinic managers.
    canViewClinicalRemarks: actor.role === ROLES.DOCTOR || actor.role === ROLES.ADMIN || actor.role === ROLES.CLINIC_MANAGER,
    canDeleteClinicalRemarks: actor.role === ROLES.CLINIC_MANAGER || actor.role === ROLES.ADMIN || assignedDoctor,
    canAddClinicalRemarks: assignedDoctor || actor.role === ROLES.CLINIC_MANAGER,
    canEditClinical: assignedDoctor,
    canUpdateConsultation: assignedDoctor || isStaff,
  };
}

async function linkedVisitFor(patient, knownOther) {
  const other = knownOther === undefined ? await findOtherDepartmentByCnic(patient) : knownOther;
  if (!other) return null;
  const otherSubmission = await Submission.findOne({ patient: other._id, isDeleted: false })
    .sort({ formDate: -1, createdAt: -1 })
    .lean();
  if (!otherSubmission) {
    return {
      patientId: other._id,
      patientCode: other.patientCode,
      departmentCode: other.departmentCode,
      submissionId: null,
      doctorId: null,
      doctorName: '',
      procedure: '',
      formDate: '',
    };
  }
  return {
    patientId: other._id,
    patientCode: other.patientCode,
    departmentCode: other.departmentCode,
    submissionId: otherSubmission._id,
      doctorId: otherSubmission.doctor || null,
      doctorIds: assignedDoctorIds(otherSubmission),
      doctorName: (otherSubmission.doctorNames && otherSubmission.doctorNames.length)
        ? otherSubmission.doctorNames.join(', ')
        : (otherSubmission.doctorName || ''),
    procedure: otherSubmission.procedureName || '',
    formDate: otherSubmission.formDate || '',
    bookingStatus: otherSubmission.bookingStatus,
  };
}

function presentSurgeryDetails(detail) {
  if (!detail) return null;
  const raw = typeof detail.toObject === 'function' ? detail.toObject() : detail;
  return {
    ...raw,
    anesthesiaTypeLabel: raw.anesthesiaTypeLabel || raw.anesthesiaType || '',
    dietLabel: raw.dietLabel || raw.diet || '',
    bloodTestStatusLabel: raw.bloodTestStatusLabel || raw.bloodTestStatus || '',
    locationOfSurgeryLabel: raw.locationOfSurgeryLabel || raw.locationOfSurgery || '',
    mriLabel: raw.mriLabel || raw.mri || '',
    surgeryCost: raw.surgeryCost == null ? null : raw.surgeryCost,
    followUpSessions: raw.followUpSessions == null ? null : raw.followUpSessions,
    anyOther: raw.anyOther || '',
    fields: Array.isArray(raw.fields) ? raw.fields : [],
  };
}

async function findOtherDepartmentByCnic(patient) {
  if (!patient) return null;
  const otherCode = patient.departmentCode === 'SKIN' ? 'DENTAL' : 'SKIN';
  const [identity, byCnic] = await Promise.all([
    patient.identity ? PatientIdentity.findById(patient.identity).lean() : null,
    patient.cnicHash
      ? Patient.findOne({
        isDeleted: false,
        cnicHash: patient.cnicHash,
        departmentCode: otherCode,
      }).lean()
      : null,
  ]);
  if (identity?.isActive !== false) {
    const otherId = patient.departmentCode === 'SKIN' ? identity?.surgeryPatient : identity?.skinPatient;
    if (otherId && String(otherId) !== String(patient._id)) {
      if (byCnic && String(byCnic._id) === String(otherId)) return byCnic;
      const linked = await Patient.findOne({ _id: otherId, isDeleted: false }).lean();
      if (linked) return linked;
    }
  }
  // Same CNIC in the other department is the same patient, even if the name differs.
  return byCnic;
}

async function historyFor(patient, anchor, actor, other = undefined) {
  const canSeeLinked = [ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR].includes(actor.role);
  const linked = !canSeeLinked ? null : (other === undefined ? await findOtherDepartmentByCnic(patient) : other);
  const [same, linkedSubmissions] = await Promise.all([
    Submission.find({ patient: patient._id, isDeleted: false }).sort({ formDate: -1, createdAt: -1 }).limit(100).lean(),
    linked
      ? Submission.find({ patient: linked._id, isDeleted: false }).sort({ formDate: -1, createdAt: -1 }).limit(100).lean()
      : [],
  ]);
  const [sameHistory, linkedHistory] = await Promise.all([
    decorateHistory(same, actor, anchor),
    linked ? decorateHistory(linkedSubmissions, actor, anchor) : [],
  ]);
  const groups = [{
    departmentCode: patient.departmentCode,
    patientCode: patient.patientCode,
    patientName: patient.fullName,
    linked: false,
    submissions: sameHistory,
  }];
  if (!canSeeLinked) return groups;
  if (linked) {
    groups[0].sameCnic = true;
    groups.push({
      departmentCode: linked.departmentCode,
      patientCode: linked.patientCode,
      patientName: linked.fullName,
      linked: true,
      sameCnic: true,
      submissions: linkedHistory,
    });
  }
  return groups;
}

async function decorateHistory(submissions, actor, anchor) {
  const ids = submissions.map((item) => item._id);
  const includeClinical = actor.role !== ROLES.CLINIC_MANAGER;
  const [skins, surgeries, prescriptions, remarks] = await Promise.all([
    SkinSubmissionDetail.find({ submission: { $in: ids } }).lean(),
    SurgerySubmissionDetail.find({ submission: { $in: ids } }).lean(),
    includeClinical ? loadPrescriptions(ids, actor, anchor) : [],
    includeClinical ? loadRemarks(ids, actor, anchor) : [],
  ]);
  const skinById = new Map(skins.map((item) => [String(item.submission), item]));
  const surgeryById = new Map(surgeries.map((item) => [String(item.submission), item]));
  return submissions.map((item) => {
    const presented = {
      ...presentSubmission(item),
      skinDetails: skinById.get(String(item._id)) || null,
      surgeryDetails: presentSurgeryDetails(surgeryById.get(String(item._id)) || null),
    };
    if (!includeClinical) return presented;
    return {
      ...presented,
      prescriptions: prescriptions.filter((entry) => String(entry.submissionId) === String(item.id)).map((entry) => ({ ...entry, canEdit: false })),
      remarks: remarks.filter((entry) => String(entry.submissionId) === String(item.id)).map((entry) => ({ ...entry, canEdit: false })),
    };
  });
}

export async function getSubmissionDetail(id, actor) {
  const submission = await getSubmissionForActor(actor, id);
  const opened = Promise.all([
    markSubmissionOpened(actor, submission._id),
    markSubmissionNotificationsRead(actor, submission._id, submission.patientCode),
  ]);
  const patient = await Patient.findById(submission.patient).lean() || {
    _id: submission.patient,
    patientCode: submission.patientCode,
    department: submission.department,
    departmentCode: submission.departmentCode,
    fullName: submission.patientName,
    contactNumber: submission.contactNumber || '',
    normalizedPhone: submission.normalizedPhone || '',
    dateOfBirth: '',
    gender: '',
    nationality: '',
    occupation: '',
    city: '',
    address: '',
    cnicHash: '',
    identity: null,
  };
  const canSeeLinked = [ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR].includes(actor.role);
  const includePrescriptions = actor.role !== ROLES.CLINIC_MANAGER;
  const includeDoctorRemarks = [ROLES.ADMIN, ROLES.DOCTOR, ROLES.CLINIC_MANAGER].includes(actor.role);
  const [other, departmentFields, skinDetails, surgeryDetails, documents, prescriptions, remarks, voiceRecordings] = await Promise.all([
    canSeeLinked ? findOtherDepartmentByCnic(patient) : null,
    FormField.find({
      departmentCode: submission.departmentCode,
      isActive: true,
      isSystem: false,
    }).sort({ section: 1, sortOrder: 1, label: 1 }).limit(100).lean(),
    submission.departmentCode === 'SKIN' ? SkinSubmissionDetail.findOne({ submission: submission._id }).lean() : null,
    isDentalDepartment(submission.departmentCode) ? SurgerySubmissionDetail.findOne({ submission: submission._id }).lean() : null,
    Document.find({
      submission: submission._id,
      ...(actor.role === ROLES.ADMIN ? {} : { isDeleted: false }),
    }).sort({ createdAt: -1 }).lean(),
    includePrescriptions ? loadPrescriptions([submission._id], actor, submission) : [],
    includeDoctorRemarks ? loadRemarks([submission._id], actor, submission) : [],
    listVoiceRecordings(submission._id, actor),
  ]);
  const [linkedVisit, history] = await Promise.all([
    canSeeLinked ? linkedVisitFor(patient, other) : null,
    actor.role === ROLES.DOCTOR ? Promise.resolve([]) : historyFor(patient, submission, actor, other),
  ]);
  await opened;
  return {
    submission: presentSubmission(submission),
    patient: presentPatient(patient, { includeCnic: true }),
    skinDetails,
    surgeryDetails: presentSurgeryDetails(surgeryDetails),
    departmentFields: departmentFields
      .filter((field) => field.key !== 'xyz' && String(field.label || '').trim().toLowerCase() !== 'xyz')
      .map((field) => ({
      key: field.key,
      label: field.label,
      fieldType: field.fieldType,
      section: field.section,
      placeholder: field.placeholder || '',
      unit: field.unit || '',
    })),
    linkedVisit,
    documents: documents.map((document) => presentDocument(document, actor)),
    prescriptions,
    remarks,
    voiceRecordings,
    history,
    capabilities: capabilitiesFor(actor, submission),
  };
}

const CLINIC_LOGO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../assets/enfield-logo.png');
const CLINIC_SITE = 'www.enfieldroyalclinics.com.pk';
const CLINIC_PHONE = '0332 5488777';
const CLINIC_ADDRESS = '3rd Floor, Al-Ammar Center, next to Khyber Bank, F-7 Markaz, Islamabad, 44000';

function departmentTitle(code) {
  if (code === 'SKIN') return 'Skin';
  if (code === 'DENTAL' || code === 'SURGERY') return 'Dental';
  return code || 'Department';
}

function shown(value) {
  if (value == null || value === '') return '-';
  return String(value);
}

function prettyStatus(value) {
  return shown(value).replaceAll('_', ' ').toLowerCase().replace(/\b\w/g, (letter) => letter.toUpperCase());
}

function renderHistoryPdf({ patient, history, includeClinical, documentsBySubmission }) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      compress: false,
      margins: { top: 158, bottom: 58, left: 40, right: 40 },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    let painting = false;

    function paintChrome() {
      if (painting) return;
      painting = true;
      const width = doc.page.width;
      doc.save();
      doc.rect(0, 0, width, 132).fill('#0b1f33');
      try {
        doc.image(CLINIC_LOGO, 28, 24, { fit: [84, 84] });
      } catch {
        // The letterhead still prints if the logo file cannot be read.
      }
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(16)
        .text('Enfield Royal Clinics', 124, 22, { width: width - 156, height: 22, lineBreak: false });
      doc.font('Helvetica').fontSize(11).fillColor('#99f6e4')
        .text('Medical history', 124, 46, { width: width - 156, height: 16, lineBreak: false });
      doc.fontSize(9).fillColor('#e2e8f0')
        .text(CLINIC_SITE, 124, 66, { width: width - 156, height: 14, lineBreak: false });
      doc.text(CLINIC_ADDRESS, 124, 82, { width: width - 156, height: 28 });
      doc.text(`Phone: ${CLINIC_PHONE}`, 124, 112, { width: width - 156, height: 14, lineBreak: false });
      doc.rect(0, 132, width, 4).fill('#0f766e');
      doc.rect(0, doc.page.height - 42, width, 42).fill('#0b1f33');
      doc.fillColor('#e2e8f0').fontSize(8)
        .text(`Enfield Royal Clinics   |   ${CLINIC_SITE}   |   ${CLINIC_PHONE}`, 40, doc.page.height - 26, {
          width: width - 80,
          height: 14,
          align: 'center',
          lineBreak: false,
        });
      doc.restore();
      doc.x = doc.page.margins.left;
      doc.y = doc.page.margins.top;
      painting = false;
    }

    function ensureRoom(height) {
      if (doc.y + height <= doc.page.height - doc.page.margins.bottom) return;
      doc.addPage();
    }

    function sectionHeading(title) {
      ensureRoom(36);
      const y = doc.y;
      doc.save();
      doc.roundedRect(40, y, doc.page.width - 80, 24, 4).fill('#0f766e');
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(11)
        .text(title, 52, y + 6, { width: doc.page.width - 110, height: 14, lineBreak: false });
      doc.restore();
      doc.x = 40;
      doc.y = y + 34;
      doc.fillColor('#0b1f33');
    }

    function detailLine(pairs) {
      doc.font('Helvetica').fontSize(10).fillColor('#334155')
        .text(pairs.map(([label, value]) => `${label}:  ${shown(value)}`).join('      '), { width: doc.page.width - 80 });
    }

    paintChrome();
    doc.on('pageAdded', paintChrome);

    const appointments = [...history].sort((left, right) => String(left.departmentCode).localeCompare(String(right.departmentCode)));
    doc.fillColor('#0b1f33').font('Helvetica-Bold').fontSize(18).text(patient.fullName, { width: doc.page.width - 80 });
    doc.moveDown(0.35);
    detailLine([['Phone', patient.contactNumber], ['CNIC', patient.cnic]]);
    detailLine([['Date of birth', patient.dateOfBirth], ['Age', patient.age], ['Gender', patient.gender]]);
    detailLine([['City', patient.city]]);
    detailLine([['Address', patient.address]]);

    appointments.forEach((group) => {
      doc.moveDown(0.8);
      sectionHeading(`${departmentTitle(group.departmentCode)} form   |   ${group.patientCode}`);
      doc.font('Helvetica').fontSize(10).fillColor('#475569').text(group.patientName || patient.fullName);
      if (!group.submissions?.length) {
        doc.moveDown(0.2);
        doc.fillColor('#334155').text('No form in this department yet.');
        return;
      }
      group.submissions.forEach((item, index) => {
        doc.moveDown(0.55);
        ensureRoom(88);
        doc.fillColor('#0b1f33').font('Helvetica-Bold').fontSize(12)
          .text(`${index + 1}.  ${shown(item.procedure)}`, { width: doc.page.width - 80 });
        doc.moveDown(0.15);
        detailLine([['Date', item.formDate], ['Doctor', item.doctorName]]);
        detailLine([['Booking', prettyStatus(item.bookingStatus)], ['Consultation', prettyStatus(item.consultationStatus)]]);
        detailLine([
          ['Weight', item.weightKg ? `${item.weightKg} kg` : ''],
          ['Height', item.heightCm ? formatHeight(item.heightCm) : ''],
          ['Age at visit', item.ageAtSubmission],
        ]);
        detailLine([['Referred by', item.referredByOther || item.referredByLabel]]);
        detailLine([['Clinic manager remark', item.operationalRemark]]);
        item.surgeryDetails?.fields?.forEach((field) => detailLine([[field.label, field.value]]));
        item.skinDetails?.fields?.forEach((field) => detailLine([[field.label, field.value]]));
        const files = documentsBySubmission.get(String(item.id)) || [];
        if (files.length) detailLine([['Documents', files.join(', ')]]);
        if (includeClinical) {
          item.prescriptions?.forEach((prescription) => {
            const current = prescription.versions?.find((version) => version.versionNumber === prescription.currentVersion) || prescription.versions?.[0];
            const medicines = current?.medicines?.map((medicine) => medicine.name).filter(Boolean).join(', ') || '-';
            detailLine([[`Prescription v${prescription.currentVersion}`, medicines]]);
          });
          item.remarks?.forEach((note) => {
            const current = note.versions?.[0];
            const categories = current?.categoryLabels?.join(', ') || '-';
            detailLine([['Clinical remark', `${categories} - ${shown(current?.notes)}`]]);
          });
        }
      });
    });
    doc.end();
  });
}

export async function exportMedicalHistory(actor, { submissionId, patientId } = {}) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to download medical history');
  }
  let anchor = null;
  let patient;
  if (submissionId) {
    anchor = await getSubmissionForActor(actor, submissionId);
    patient = await Patient.findById(anchor.patient);
  } else {
    patient = await Patient.findById(patientId);
  }
  await assertCanAccessPatient(actor, patient);
  const history = await historyFor(patient, anchor, actor);
  const submissionIds = history.flatMap((group) => group.submissions.map((item) => item.id));
  const documents = await Document.find({ submission: { $in: submissionIds }, isDeleted: false }).select('submission originalFilename').lean();
  const documentsBySubmission = new Map();
  documents.forEach((file) => {
    const key = String(file.submission);
    const names = documentsBySubmission.get(key) || [];
    names.push(file.originalFilename);
    documentsBySubmission.set(key, names);
  });
  const presented = presentPatient(patient, { includeCnic: true });
  const buffer = await renderHistoryPdf({
    patient: presented,
    history,
    includeClinical: actor.role === ROLES.ADMIN,
    documentsBySubmission,
  });
  const codes = history.map((group) => group.patientCode).filter(Boolean).join('-') || presented.patientCode;
  await writeAudit({
    actor,
    action: AUDIT.MEDICAL_HISTORY_DOWNLOADED,
    entityType: 'Patient',
    entityId: patient._id,
    newValue: { patientCodes: history.map((group) => group.patientCode), departmentCodes: history.map((group) => group.departmentCode) },
  });
  return { buffer, filename: `${codes}-medical-history.pdf` };
}

async function withUnreadSubmissions(items, actor) {
  const presented = items.map(presentSubmission);
  const ids = presented.map((item) => item.id);
  if ([ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    const opened = await staffReviewedIdSet(ids);
    return applyUnread(presented, opened);
  }
  const opened = await openedIdSet(actor._id, 'SUBMISSION', ids);
  return applyUnread(presented, opened);
}

export async function listSubmissions(query, actor) {
  if (actor.role === ROLES.DOCTOR) {
    throw new ApiError(403, 'Doctors can only view booked patients assigned to them');
  }
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to view submissions');
  }
  const { page, limit, skip } = parsePaging(query);
  const filter = await buildSubmissionFilter(query, actor);
  const sort = parseSort(query, ['formDate', 'createdAt', 'patientName', 'patientCode', 'bookingStatus'], 'formDate');
  const [items, total] = await Promise.all([
    Submission.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Submission.countDocuments(filter),
  ]);
  return { items: await withUnreadSubmissions(items, actor), meta: pageMeta(total, page, limit) };
}

export async function listMyPatients(query, actor) {
  if (actor.role !== ROLES.DOCTOR) throw new ApiError(403, 'Only doctors can view this list');
  const { page, limit, skip } = parsePaging(query);
  const scoped = { ...query, doctorId: undefined };
  const filter = await buildSubmissionFilter(scoped, actor);
  filter.$and = [...(filter.$and || []), assignedToDoctorFilter(actor._id)];
  const sort = { ...parseSort(query, ['formDate', 'createdAt', 'patientName', 'patientCode'], 'formDate') };
  if (!sort.createdAt) sort.createdAt = -1;
  sort._id = -1;
  const [items, total] = await Promise.all([
    Submission.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Submission.countDocuments(filter),
  ]);
  return { items: await withUnreadSubmissions(items, actor), meta: pageMeta(total, page, limit) };
}

export async function updateBooking(id, input, actor, req) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to change booking status');
  }
  const submission = await Submission.findOne({ _id: id, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  if (input.status === BOOKING_STATUS.BOOKED && !hasAssignedDoctor(submission)) {
    throw new ApiError(400, 'Assign a doctor before marking the visit as booked');
  }
  const from = submission.bookingStatus;
  if (from !== input.status) {
    submission.bookingStatus = input.status;
    if (input.status === BOOKING_STATUS.BOOKED) {
      submission.bookedAt = new Date();
      submission.bookedBy = actor._id;
    }
    submission.bookingHistory.push({
      fromStatus: from,
      toStatus: input.status,
      at: new Date(),
      by: actor._id,
      byName: actor.fullName,
      remark: input.remark || '',
    });
    await submission.save();
    if (input.status === BOOKING_STATUS.BOOKED) {
      await notifyAssignedDoctors(submission, actor.fullName, 'booked');
    }
    await writeAudit({
      actor,
      action: AUDIT.BOOKING_STATUS_CHANGED,
      entityType: 'Submission',
      entityId: submission._id,
      previousValue: { bookingStatus: from },
      newValue: { bookingStatus: input.status, patientCode: submission.patientCode, remark: input.remark || '' },
      req,
    });
  }
  return presentSubmission(submission);
}

export async function reassignDoctor(id, input, actor, req) {
  const submission = await Submission.findOne({ _id: id, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to reassign the doctor');
  }
  const nextIds = selectedDoctorIds(input);
  if (!nextIds.length) throw new ApiError(400, 'Select at least one doctor');
  const doctors = await resolveDoctors(submission.department, nextIds);
  const previousIds = assignedDoctorIds(submission).map(String);
  if (sameIdList(previousIds, nextIds)) return presentSubmission(submission);
  const previous = {
    doctorId: submission.doctor,
    doctorIds: previousIds,
    doctorName: submission.doctorName,
  };
  const addedIds = nextIds.filter((id) => !previousIds.includes(String(id)));
  submission.doctorHistory.push({
    fromDoctor: submission.doctor,
    fromDoctorName: submission.doctorName,
    toDoctor: doctors[0]._id,
    toDoctorName: doctors.map((item) => item.fullName).join(', '),
    at: new Date(),
    by: actor._id,
    byName: actor.fullName,
    reason: input.reason || '',
  });
  applyDoctors(submission, doctors);
  await submission.save();
  await notifyAssignedDoctors(
    submission,
    actor.fullName,
    previousIds.length ? 'reassigned' : 'assigned',
    addedIds.length ? addedIds : nextIds,
  );
  await writeAudit({
    actor,
    action: AUDIT.DOCTOR_REASSIGNED,
    entityType: 'Submission',
    entityId: submission._id,
    previousValue: previous,
    newValue: { doctorName: submission.doctorName, doctorIds: nextIds, reason: input.reason || '' },
    req,
  });
  return presentSubmission(submission);
}

export async function updateVisitDetails(id, input, actor, req) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to update visit details');
  }
  const submission = await Submission.findOne({ _id: id, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  const previous = {
    doctorId: submission.doctor,
    doctorName: submission.doctorName,
    procedureId: submission.procedure,
    procedureName: submission.procedureName,
    referredBy: submission.referredBy,
    referredByOther: submission.referredByOther,
    formDate: submission.formDate,
  };

  if (Object.prototype.hasOwnProperty.call(input, 'procedureIds') || Object.prototype.hasOwnProperty.call(input, 'procedureId')) {
    const procedures = await resolveProcedures(submission.department, selectedProcedureIds(input));
    applyProcedures(submission, procedures);
  }

  if (Object.prototype.hasOwnProperty.call(input, 'doctorIds') || Object.prototype.hasOwnProperty.call(input, 'doctorId')) {
    const nextIds = selectedDoctorIds(input);
    const previousIds = assignedDoctorIds(submission).map(String);
    if (!nextIds.length) {
      if (submission.bookingStatus === BOOKING_STATUS.BOOKED) {
        throw new ApiError(400, 'Assign a doctor before marking the visit as booked');
      }
      if (previousIds.length) {
        submission.doctorHistory.push({
          fromDoctor: submission.doctor,
          fromDoctorName: submission.doctorName,
          toDoctor: null,
          toDoctorName: '',
          at: new Date(),
          by: actor._id,
          byName: actor.fullName,
          reason: 'Cleared from visit details',
        });
      }
      applyDoctors(submission, []);
    } else if (!sameIdList(previousIds, nextIds)) {
      const doctors = await resolveDoctors(submission.department, nextIds);
      const addedIds = nextIds.filter((id) => !previousIds.includes(String(id)));
      submission.doctorHistory.push({
        fromDoctor: submission.doctor,
        fromDoctorName: submission.doctorName,
        toDoctor: doctors[0]._id,
        toDoctorName: doctors.map((item) => item.fullName).join(', '),
        at: new Date(),
        by: actor._id,
        byName: actor.fullName,
        reason: input.reason || 'Updated from visit details',
      });
      applyDoctors(submission, doctors);
      await notifyAssignedDoctors(
        submission,
        actor.fullName,
        previousIds.length ? 'reassigned' : 'assigned',
        addedIds.length ? addedIds : nextIds,
      );
    }
  }

  if (Object.prototype.hasOwnProperty.call(input, 'referredBy') || Object.prototype.hasOwnProperty.call(input, 'referredByOther')) {
    const referral = input.referredBy
      ? await assertChoice('REFERRAL_SOURCE', input.referredBy, 'Referral source')
      : { value: '', label: '', allowOther: false };
    if (referral.allowOther && !String(input.referredByOther || '').trim()) {
      throw new ApiError(400, 'Specify the other referral source');
    }
    submission.referredBy = referral.value || '';
    submission.referredByLabel = referral.label || '';
    submission.referredByOther = String(input.referredByOther || '').trim();
  }

  if (Object.prototype.hasOwnProperty.call(input, 'formDate')) {
    const formDate = input.formDate || clinicToday();
    if (!isIsoDate(formDate) || formDate > clinicToday()) {
      throw new ApiError(400, 'Form date cannot be in the future');
    }
    submission.formDate = formDate;
  }

  await submission.save();
  await writeAudit({
    actor,
    action: AUDIT.VISIT_DETAILS_UPDATED,
    entityType: 'Submission',
    entityId: submission._id,
    previousValue: previous,
    newValue: {
      doctorName: submission.doctorName,
      procedureName: submission.procedureName,
      referredBy: submission.referredBy,
      formDate: submission.formDate,
    },
    req,
  });
  return presentSubmission(submission);
}

export async function updateSkinDetails(id, input, actor, req) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to update skin details');
  }
  const submission = await Submission.findOne({ _id: id, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  if (submission.departmentCode !== 'SKIN') {
    throw new ApiError(400, 'Skin details are only available on skin forms');
  }

  const { FormField } = await import('../models/FormField.js');
  const definitions = await FormField.find({
    departmentCode: 'SKIN',
    isActive: true,
    isSystem: false,
  }).sort({ section: 1, sortOrder: 1, label: 1 });
  const inputByKey = new Map((input.fields || []).map((field) => [field.key, String(field.value || '').trim().slice(0, 2000)]));
  const nextFields = definitions.map((definition) => ({
    key: definition.key,
    label: definition.label,
    value: inputByKey.has(definition.key) ? inputByKey.get(definition.key) : '',
  }));

  let detail = await SkinSubmissionDetail.findOne({ submission: submission._id });
  if (!detail) {
    detail = new SkinSubmissionDetail({ submission: submission._id, pendingClinicConfirmation: true, fields: [] });
  }
  const previous = { fields: detail.fields || [] };
  const existingByKey = new Map((detail.fields || []).map((field) => [field.key, field.value || '']));
  detail.fields = nextFields.map((field) => ({
    key: field.key,
    label: field.label,
    value: inputByKey.has(field.key) ? inputByKey.get(field.key) : (existingByKey.get(field.key) || ''),
  }));
  await detail.save();
  await writeAudit({
    actor,
    action: AUDIT.SKIN_DETAILS_UPDATED,
    entityType: 'SkinSubmissionDetail',
    entityId: detail._id,
    previousValue: previous,
    newValue: { fields: detail.fields },
    req,
  });
  return detail.toObject();
}

export async function updateSurgeryDetails(id, input, actor, req) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to update dental details');
  }
  const submission = await Submission.findOne({ _id: id, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  if (!isDentalDepartment(submission.departmentCode)) {
    throw new ApiError(400, 'Dental details are only available on dental forms');
  }

  let detail = await SurgerySubmissionDetail.findOne({ submission: submission._id });
  if (!detail) {
    detail = new SurgerySubmissionDetail({ submission: submission._id, pendingClinicConfirmation: true });
  }
  const previous = {
    anesthesiaType: detail.anesthesiaType,
    diet: detail.diet,
    bloodTestStatus: detail.bloodTestStatus,
    locationOfSurgery: detail.locationOfSurgery,
    mri: detail.mri,
    surgeryCost: detail.surgeryCost,
    followUpSessions: detail.followUpSessions,
    anyOther: detail.anyOther,
  };

  for (const select of DENTAL_SELECTS) {
    if (!Object.prototype.hasOwnProperty.call(input, select.key)) continue;
    const raw = String(input[select.key] || '').trim();
    if (!raw) {
      detail[select.key] = '';
      detail[`${select.key}Label`] = '';
      continue;
    }
    const selected = await optionLabel(select.type, raw);
    detail[select.key] = selected.value;
    detail[`${select.key}Label`] = selected.label;
  }

  if (Object.prototype.hasOwnProperty.call(input, 'surgeryCost')) {
    const raw = input.surgeryCost;
    detail.surgeryCost = raw === '' || raw == null ? null : Number(raw);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'followUpSessions')) {
    const raw = input.followUpSessions;
    detail.followUpSessions = raw === '' || raw == null ? null : Number(raw);
  }
  if (Object.prototype.hasOwnProperty.call(input, 'anyOther')) {
    detail.anyOther = String(input.anyOther || '').trim();
  }
  if (Object.prototype.hasOwnProperty.call(input, 'fields')) {
    const { FormField } = await import('../models/FormField.js');
    const definitions = await FormField.find({
      departmentCode: 'DENTAL',
      isActive: true,
      isSystem: false,
    }).sort({ section: 1, sortOrder: 1, label: 1 });
    const inputByKey = new Map((input.fields || []).map((field) => [field.key, String(field.value || '').trim().slice(0, 2000)]));
    const existingByKey = new Map((detail.fields || []).map((field) => [field.key, field.value || '']));
    detail.fields = definitions.map((definition) => ({
      key: definition.key,
      label: definition.label,
      value: inputByKey.has(definition.key) ? inputByKey.get(definition.key) : (existingByKey.get(definition.key) || ''),
    }));
  }

  await detail.save();
  await writeAudit({
    actor,
    action: AUDIT.SURGERY_DETAILS_UPDATED,
    entityType: 'SurgerySubmissionDetail',
    entityId: detail._id,
    previousValue: previous,
    newValue: {
      anesthesiaType: detail.anesthesiaType,
      diet: detail.diet,
      bloodTestStatus: detail.bloodTestStatus,
      locationOfSurgery: detail.locationOfSurgery,
      mri: detail.mri,
      surgeryCost: detail.surgeryCost,
      followUpSessions: detail.followUpSessions,
      anyOther: detail.anyOther,
    },
    req,
  });
  return presentSurgeryDetails(detail);
}

export async function updateOperationalRemark(id, text, actor, req) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to update operational remarks');
  }
  const submission = await Submission.findOne({ _id: id, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  const next = text.trim();
  if (next === (submission.operationalRemark || '')) return presentSubmission(submission);
  const previous = submission.operationalRemark;
  submission.operationalRemarkHistory.push({
    text: next,
    author: actor._id,
    authorName: actor.fullName,
    at: new Date(),
  });
  submission.operationalRemark = next;
  await submission.save();
  await writeAudit({
    actor,
    action: AUDIT.OPERATIONAL_REMARK_UPDATED,
    entityType: 'Submission',
    entityId: submission._id,
    previousValue: { operationalRemark: previous },
    newValue: { operationalRemark: submission.operationalRemark },
    req,
  });
  return presentSubmission(submission);
}

export async function updateConsultation(id, status, actor, req) {
  const submission = await getSubmissionForActor(actor, id);
  const assignedDoctor = actor.role === ROLES.DOCTOR && doctorIsAssigned(actor, submission);
  const staff = actor.role === ROLES.ADMIN || actor.role === ROLES.CLINIC_MANAGER;
  if (!assignedDoctor && !staff) {
    throw new ApiError(403, 'Only the assigned doctor, clinic manager, or admin can update consultation status');
  }
  if (![CONSULTATION_STATUS.PENDING, CONSULTATION_STATUS.COMPLETED].includes(status)) {
    throw new ApiError(400, 'Consultation status must be PENDING or COMPLETED');
  }
  const previous = submission.consultationStatus;
  submission.consultationStatus = status;
  submission.consultationCompletedAt = status === CONSULTATION_STATUS.COMPLETED ? new Date() : null;
  submission.consultationCompletedBy = status === CONSULTATION_STATUS.COMPLETED ? actor._id : null;
  await submission.save();
  await writeAudit({
    actor,
    action: AUDIT.CONSULTATION_STATUS_CHANGED,
    entityType: 'Submission',
    entityId: submission._id,
    previousValue: { consultationStatus: previous },
    newValue: { consultationStatus: status, patientCode: submission.patientCode },
    req,
  });
  return presentSubmission(submission);
}
