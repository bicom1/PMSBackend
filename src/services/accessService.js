import { Submission } from '../models/Submission.js';
import { ApiError } from '../utils/ApiError.js';
import { ROLES } from '../constants/index.js';

export function assignedDoctorIds(submission) {
  const ids = [];
  const seen = new Set();
  for (const id of [...(submission?.doctors || []), submission?.doctor].filter(Boolean)) {
    const key = String(id);
    if (seen.has(key)) continue;
    seen.add(key);
    ids.push(id);
  }
  return ids;
}

export function doctorIsAssigned(actor, submission) {
  if (!actor?._id) return false;
  return assignedDoctorIds(submission).some((id) => String(id) === String(actor._id));
}

export function assignedToDoctorFilter(doctorId) {
  return { $or: [{ doctor: doctorId }, { doctors: doctorId }] };
}

export function doctorOwnsSubmission(actor, submission) {
  const inDepartment = (actor.departments || []).some((id) => String(id) === String(submission.department));
  return doctorIsAssigned(actor, submission) && inDepartment;
}

export async function doctorCanAccessSubmission(actor, submission) {
  return doctorOwnsSubmission(actor, submission);
}

export async function getSubmissionForActor(actor, submissionId) {
  const submission = await Submission.findOne({ _id: submissionId, isDeleted: false });
  if (!submission) throw new ApiError(404, 'Submission not found');
  if (actor.role === ROLES.ADMIN || actor.role === ROLES.CLINIC_MANAGER) return submission;
  if (actor.role === ROLES.DOCTOR && await doctorCanAccessSubmission(actor, submission)) return submission;
  throw new ApiError(403, 'You cannot access this patient record');
}

export function assertAssignedDoctor(actor, submission) {
  if (actor.role !== ROLES.DOCTOR) {
    throw new ApiError(403, 'Only the assigned doctor can update clinical records');
  }
  if (!doctorIsAssigned(actor, submission)) {
    throw new ApiError(403, 'Only the assigned doctor can update clinical records');
  }
}

export function assertCanWriteClinicalRemark(actor, submission) {
  if (actor.role === ROLES.CLINIC_MANAGER) return;
  assertAssignedDoctor(actor, submission);
}

export async function assertCanAccessPatient(actor, patient) {
  if (!patient || patient.isDeleted) throw new ApiError(404, 'Patient not found');
  if (actor.role === ROLES.ADMIN || actor.role === ROLES.CLINIC_MANAGER) return patient;
  if (actor.role === ROLES.DOCTOR) {
    const own = await Submission.exists({
      patient: patient._id,
      department: { $in: actor.departments || [] },
      isDeleted: false,
      ...assignedToDoctorFilter(actor._id),
    });
    if (own) return patient;
  }
  throw new ApiError(403, 'You cannot access this patient record');
}
