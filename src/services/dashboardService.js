import { Patient } from '../models/Patient.js';
import { Submission } from '../models/Submission.js';
import { User } from '../models/User.js';
import { clinicToday } from '../utils/dates.js';
import { presentSubmission } from '../utils/presenters.js';
import { getAnalytics } from './reportService.js';
import { ApiError } from '../utils/ApiError.js';
import { BOOKING_STATUS, CONSULTATION_STATUS, ROLES } from '../constants/index.js';
import { listNotifications } from './notificationService.js';
import { applyUnread, openedIdSet, staffReviewedIdSet } from './recordViewService.js';
import { formScanStats } from './registrationFormService.js';
import { assignedToDoctorFilter } from './accessService.js';

async function recentWithUnread(recent, actor) {
  const presented = recent.map(presentSubmission);
  const ids = presented.map((item) => item.id);
  if ([ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    return applyUnread(presented, await staffReviewedIdSet(ids));
  }
  return applyUnread(presented, await openedIdSet(actor._id, 'SUBMISSION', ids));
}

async function departmentBreakdown() {
  const [patients, submissions] = await Promise.all([
    Patient.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: '$departmentCode', count: { $sum: 1 } } }]),
    Submission.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: { department: '$departmentCode', status: '$bookingStatus' }, count: { $sum: 1 } } }]),
  ]);
  return ['SKIN', 'DENTAL'].map((code) => ({
    department: code,
    patients: patients.find((item) => item._id === code)?.count || 0,
    booked: submissions.find((item) => item._id.department === code && item._id.status === 'BOOKED')?.count || 0,
    notBooked: submissions.find((item) => item._id.department === code && item._id.status === 'NOT_BOOKED')?.count || 0,
  }));
}

export async function receptionistDashboard(actor) {
  if (actor.role !== ROLES.RECEPTIONIST) {
    throw new ApiError(403, 'You do not have permission to view this dashboard');
  }
  const today = clinicToday();
  const [todayRegistrations, totalSubmissions, recent, formScans] = await Promise.all([
    Submission.countDocuments({ isDeleted: false, formDate: today }),
    Submission.countDocuments({ isDeleted: false }),
    Submission.find({ isDeleted: false }).sort({ createdAt: -1 }).limit(8).lean(),
    formScanStats(actor),
  ]);
  return {
    todayRegistrations,
    totalSubmissions,
    formScans,
    recent: recent.map(presentSubmission),
    departments: [
      { code: 'SKIN', label: 'Skin', path: '/reception/patients/new/skin' },
      { code: 'DENTAL', label: 'Dental', path: '/reception/patients/new/dental' },
    ],
  };
}

export async function managerDashboard(actor) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to view this dashboard');
  }
  const today = clinicToday();
  const [totalPatients, totalSubmissions, booked, notBooked, todayRegistrations, recent, departmentStats, analytics, formScans] = await Promise.all([
    Patient.countDocuments({ isDeleted: false }),
    Submission.countDocuments({ isDeleted: false }),
    Submission.countDocuments({ isDeleted: false, bookingStatus: BOOKING_STATUS.BOOKED }),
    Submission.countDocuments({ isDeleted: false, bookingStatus: BOOKING_STATUS.NOT_BOOKED }),
    Submission.countDocuments({ isDeleted: false, formDate: today }),
    Submission.find({ isDeleted: false }).sort({ createdAt: -1 }).limit(8).lean(),
    departmentBreakdown(),
    getAnalytics({}, actor),
    formScanStats(actor),
  ]);
  return {
    totalPatients,
    totalSubmissions,
    booked,
    notBooked,
    todayRegistrations,
    recent: await recentWithUnread(recent, actor),
    departmentStats,
    analytics,
    formScans,
  };
}

export async function doctorDashboard(actor) {
  if (actor.role !== ROLES.DOCTOR) throw new ApiError(403, 'You do not have permission to view this dashboard');
  const today = clinicToday();
  const assigned = {
    isDeleted: false,
    department: { $in: actor.departments || [] },
    ...assignedToDoctorFilter(actor._id),
  };
  const booked = { ...assigned, bookingStatus: BOOKING_STATUS.BOOKED };
  const [myPatients, totalBooked, todaysPatients, pendingConsultations, completedConsultations, recent, notices, formScans] = await Promise.all([
    Submission.countDocuments(assigned),
    Submission.countDocuments(booked),
    Submission.countDocuments({ ...assigned, formDate: today }),
    Submission.countDocuments({ ...booked, consultationStatus: CONSULTATION_STATUS.PENDING }),
    Submission.countDocuments({ ...booked, consultationStatus: CONSULTATION_STATUS.COMPLETED }),
    Submission.find(assigned).sort({ createdAt: -1 }).limit(8).lean(),
    listNotifications(actor),
    formScanStats(actor),
  ]);
  return {
    myPatients,
    totalBooked,
    todaysPatients,
    pendingConsultations,
    completedConsultations,
    unreadNotifications: notices.unread,
    recent: await recentWithUnread(recent, actor),
    formScans,
  };
}

export async function adminDashboard(actor) {
  if (actor.role !== ROLES.ADMIN) throw new ApiError(403, 'You do not have permission to view this dashboard');
  const [base, users, doctors, managers] = await Promise.all([
    managerDashboard(actor),
    User.countDocuments({ isActive: true }),
    User.countDocuments({ role: ROLES.DOCTOR, isActive: true }),
    User.countDocuments({ role: ROLES.CLINIC_MANAGER, isActive: true }),
  ]);
  return { ...base, activeUsers: users, doctors, managers };
}
