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

async function departmentBreakdown(patientRows, submissionRows) {
  return ['SKIN', 'DENTAL'].map((code) => ({
    department: code,
    patients: patientRows.find((item) => item._id === code)?.count || 0,
    booked: submissionRows.find((item) => item._id.department === code && item._id.status === 'BOOKED')?.count || 0,
    notBooked: submissionRows.find((item) => item._id.department === code && item._id.status === 'NOT_BOOKED')?.count || 0,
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
  const [patientRows, submissionFacet, recent, analytics, formScans] = await Promise.all([
    Patient.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: '$departmentCode', count: { $sum: 1 } } }]),
    Submission.aggregate([
      { $match: { isDeleted: false } },
      {
        $facet: {
          totals: [{
            $group: {
              _id: null,
              total: { $sum: 1 },
              booked: { $sum: { $cond: [{ $eq: ['$bookingStatus', BOOKING_STATUS.BOOKED] }, 1, 0] } },
              notBooked: { $sum: { $cond: [{ $eq: ['$bookingStatus', BOOKING_STATUS.NOT_BOOKED] }, 1, 0] } },
              today: { $sum: { $cond: [{ $eq: ['$formDate', today] }, 1, 0] } },
            },
          }],
          byDepartment: [{ $group: { _id: { department: '$departmentCode', status: '$bookingStatus' }, count: { $sum: 1 } } }],
        },
      },
    ]),
    Submission.find({ isDeleted: false }).sort({ createdAt: -1 }).limit(8).lean(),
    getAnalytics({}, actor),
    formScanStats(actor),
  ]);
  const totals = submissionFacet[0]?.totals?.[0] || { total: 0, booked: 0, notBooked: 0, today: 0 };
  const totalPatients = patientRows.reduce((sum, item) => sum + (item.count || 0), 0);
  return {
    totalPatients,
    totalSubmissions: totals.total || 0,
    booked: totals.booked || 0,
    notBooked: totals.notBooked || 0,
    todayRegistrations: totals.today || 0,
    recent: await recentWithUnread(recent, actor),
    departmentStats: departmentBreakdown(patientRows, submissionFacet[0]?.byDepartment || []),
    analytics,
    formScans,
  };
}

export async function doctorDashboard(actor) {
  if (actor.role !== ROLES.DOCTOR) throw new ApiError(403, 'You do not have permission to view this dashboard');
  const today = clinicToday();
  const assigned = {
    isDeleted: false,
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
  const [base, roleCounts] = await Promise.all([
    managerDashboard(actor),
    User.aggregate([
      { $match: { isActive: true } },
      { $group: { _id: '$role', count: { $sum: 1 } } },
    ]),
  ]);
  const countFor = (role) => roleCounts.find((item) => item._id === role)?.count || 0;
  return {
    ...base,
    activeUsers: roleCounts.reduce((sum, item) => sum + (item.count || 0), 0),
    doctors: countFor(ROLES.DOCTOR),
    managers: countFor(ROLES.CLINIC_MANAGER),
  };
}
