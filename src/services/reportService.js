import ExcelJS from 'exceljs';
import { Submission } from '../models/Submission.js';
import { Patient } from '../models/Patient.js';
import { Prescription } from '../models/Prescription.js';
import { PrescriptionVersion } from '../models/PrescriptionVersion.js';
import { DoctorRemark } from '../models/DoctorRemark.js';
import { RemarkVersion } from '../models/RemarkVersion.js';
import { ApiError } from '../utils/ApiError.js';
import { decryptString } from '../utils/crypto.js';
import { formatCnic } from '../utils/cnic.js';
import { parsePaging, pageMeta, parseSort } from '../utils/http.js';
import { presentSubmission } from '../utils/presenters.js';
import { buildSubmissionFilter } from './submissionQuery.js';
import { ROLES } from '../constants/index.js';
import { departmentLabel, normalizeDepartmentCode } from '../utils/departments.js';

const BASE_COLUMNS = [
  ['patientCode', 'Patient ID'],
  ['name', 'Name'],
  ['phone', 'Phone'],
  ['cnic', 'CNIC'],
  ['department', 'Department'],
  ['procedure', 'Procedure'],
  ['doctor', 'Doctor'],
  ['referredBy', 'Referred By'],
  ['submissionDate', 'Submission Date'],
  ['bookingStatus', 'Booking Status'],
  ['remarks', 'Remarks'],
];

function assertReportAccess(actor) {
  if (![ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.SALES_AGENT].includes(actor.role)) {
    throw new ApiError(403, 'You do not have permission to view reports');
  }
}

async function rowsFor(docs, actor) {
  const includeClinical = actor.role === ROLES.ADMIN;
  const patientIds = [...new Set(docs.map((doc) => String(doc.patient)))];
  const patients = await Patient.find({ _id: { $in: patientIds } }).select('cnicEncrypted');
  const cnicByPatient = new Map(patients.map((patient) => {
    try {
      return [String(patient._id), formatCnic(decryptString(patient.cnicEncrypted))];
    } catch {
      return [String(patient._id), ''];
    }
  }));
  const clinical = includeClinical ? await clinicalColumns(docs.map((doc) => doc._id)) : new Map();
  return docs.map((doc) => {
    const extra = clinical.get(String(doc._id)) || { prescriptions: '', clinicalRemarks: '' };
    const referred = doc.referredByOther ? `${doc.referredByLabel} (${doc.referredByOther})` : doc.referredByLabel;
    return {
      patientCode: doc.patientCode,
      name: doc.patientName,
      phone: doc.contactNumber || doc.normalizedPhone,
      cnic: cnicByPatient.get(String(doc.patient)) || '',
      department: departmentLabel(doc.departmentCode),
      procedure: doc.procedureName,
      doctor: doc.doctorName,
      referredBy: referred,
      submissionDate: doc.formDate,
      bookingStatus: doc.bookingStatus,
      remarks: doc.operationalRemark || '',
      ...(includeClinical ? extra : {}),
    };
  });
}

async function clinicalColumns(submissionIds) {
  const prescriptions = await Prescription.find({ submission: { $in: submissionIds }, isDeleted: false });
  const versions = await PrescriptionVersion.find({ prescription: { $in: prescriptions.map((item) => item._id) } }).sort({ versionNumber: -1 });
  const remarks = await DoctorRemark.find({ submission: { $in: submissionIds }, isDeleted: false });
  const remarkVersions = await RemarkVersion.find({ remark: { $in: remarks.map((item) => item._id) } }).sort({ versionNumber: -1 });
  const map = new Map();
  for (const id of submissionIds) {
    const ownPrescriptions = prescriptions.filter((item) => String(item.submission) === String(id));
    const text = ownPrescriptions.map((prescription) => {
      const version = versions.find((item) => String(item.prescription) === String(prescription._id));
      if (!version) return '';
      return version.medicines.map((medicine) => medicine.name).join(', ');
    }).filter(Boolean).join(' | ');
    const ownRemarks = remarks.filter((item) => String(item.submission) === String(id));
    const notes = ownRemarks.map((remark) => remarkVersions.find((item) => String(item.remark) === String(remark._id))?.notes || '').filter(Boolean).join(' | ');
    map.set(String(id), { prescriptions: text, clinicalRemarks: notes });
  }
  return map;
}

export async function listReport(query, actor) {
  assertReportAccess(actor);
  const { page, limit, skip } = parsePaging(query);
  const filter = await buildSubmissionFilter(query, actor);
  const sort = parseSort(query, ['formDate', 'createdAt', 'patientName', 'patientCode', 'bookingStatus'], 'formDate');
  const [docs, total] = await Promise.all([
    Submission.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Submission.countDocuments(filter),
  ]);
  return {
    items: docs.map((doc) => {
      const presented = presentSubmission(doc);
      return { ...presented, department: normalizeDepartmentCode(presented.department) };
    }),
    rows: await rowsFor(docs, actor),
    meta: pageMeta(total, page, limit),
    includesClinical: actor.role === ROLES.ADMIN,
  };
}

export async function getAnalytics(query, actor) {
  assertReportAccess(actor);
  const filter = await buildSubmissionFilter(query, actor);
  const minPatients = Number(query.minPatients) > 0 ? Number(query.minPatients) : 0;
  const [[facet], departmentPatients] = await Promise.all([
    Submission.aggregate([
      { $match: filter },
      {
        $facet: {
          perDay: [{ $group: { _id: '$formDate', count: { $sum: 1 } } }, { $sort: { _id: 1 } }],
          perDoctor: [{ $group: { _id: '$doctorName', booked: { $sum: { $cond: [{ $eq: ['$bookingStatus', 'BOOKED'] }, 1, 0] } }, notBooked: { $sum: { $cond: [{ $eq: ['$bookingStatus', 'NOT_BOOKED'] }, 1, 0] } } } }, { $sort: { booked: -1 } }],
          perProcedure: [{ $group: { _id: { department: '$departmentCode', procedure: '$procedureName' }, count: { $sum: 1 } } }, { $sort: { count: -1 } }],
          conversion: [{ $group: { _id: '$bookingStatus', count: { $sum: 1 } } }],
          doctorStats: [
            {
              $group: {
                _id: { doctor: '$doctorName', department: '$departmentCode', doctorId: '$doctor' },
                registrations: { $sum: 1 },
                booked: { $sum: { $cond: [{ $eq: ['$bookingStatus', 'BOOKED'] }, 1, 0] } },
                notBooked: { $sum: { $cond: [{ $eq: ['$bookingStatus', 'NOT_BOOKED'] }, 1, 0] } },
                pending: { $sum: { $cond: [{ $eq: ['$consultationStatus', 'PENDING'] }, 1, 0] } },
                completed: { $sum: { $cond: [{ $eq: ['$consultationStatus', 'COMPLETED'] }, 1, 0] } },
              },
            },
            ...(minPatients ? [{ $match: { registrations: { $gte: minPatients } } }] : []),
            { $sort: { registrations: -1 } },
          ],
        },
      },
    ]),
    Patient.aggregate([{ $match: { isDeleted: false } }, { $group: { _id: '$departmentCode', patients: { $sum: 1 } } }]),
  ]);
  const perDay = facet?.perDay || [];
  const perDoctor = facet?.perDoctor || [];
  const perProcedure = facet?.perProcedure || [];
  const conversion = facet?.conversion || [];
  const doctorStats = facet?.doctorStats || [];
  const booked = conversion.find((item) => item._id === 'BOOKED')?.count || 0;
  const notBooked = conversion.find((item) => item._id === 'NOT_BOOKED')?.count || 0;
  const total = booked + notBooked;
  return {
    submissionsPerDay: perDay.map((item) => ({ date: item._id, count: item.count })),
    bookingsPerDoctor: perDoctor.map((item) => ({ doctor: item._id || 'Unassigned', booked: item.booked, notBooked: item.notBooked })),
    proceduresPerDepartment: perProcedure.map((item) => ({ department: normalizeDepartmentCode(item._id.department), procedure: item._id.procedure || 'Unassigned', count: item.count })),
    conversion: { booked, notBooked, rate: total ? Math.round((booked / total) * 1000) / 10 : 0 },
    departmentPatients: departmentPatients.map((item) => ({ department: normalizeDepartmentCode(item._id), patients: item.patients })),
    doctorStats: doctorStats.map((item) => ({
      doctor: item._id.doctor || 'Unassigned',
      doctorId: item._id.doctorId || null,
      department: normalizeDepartmentCode(item._id.department),
      patients: item.registrations,
      registrations: item.registrations,
      booked: item.booked,
      notBooked: item.notBooked,
      pending: item.pending,
      completed: item.completed,
      bookingRate: item.registrations ? Math.round((item.booked / item.registrations) * 1000) / 10 : 0,
      completionRate: item.registrations ? Math.round((item.completed / item.registrations) * 1000) / 10 : 0,
    })),
  };
}

function columnsFor(actor) {
  const columns = [...BASE_COLUMNS];
  if (actor.role === ROLES.ADMIN) {
    columns.push(['prescriptions', 'Prescriptions'], ['clinicalRemarks', 'Clinical Remarks']);
  }
  return columns;
}

function csvEscape(value) {
  const text = value == null ? '' : String(value);
  if (/[",\n\r]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

export async function exportReport(query, actor, format) {
  assertReportAccess(actor);
  const filter = await buildSubmissionFilter(query, actor);
  const total = await Submission.countDocuments(filter);
  if (total > 10000) throw new ApiError(400, 'Export is limited to 10000 rows. Narrow the filters.');
  const docs = await Submission.find(filter).sort({ formDate: -1, createdAt: -1 }).lean();
  const rows = await rowsFor(docs, actor);
  const columns = columnsFor(actor);
  if (format === 'csv') {
    const header = columns.map((column) => csvEscape(column[1])).join(',');
    const body = rows.map((row) => columns.map((column) => csvEscape(row[column[0]])).join(',')).join('\n');
    return {
      body: `\uFEFF${header}\n${body}`,
      contentType: 'text/csv; charset=utf-8',
      filename: 'cpms-report.csv',
    };
  }
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Submissions');
  sheet.columns = columns.map((column) => ({ header: column[1], key: column[0], width: 24 }));
  rows.forEach((row) => sheet.addRow(row));
  sheet.getRow(1).font = { bold: true };
  const buffer = await workbook.xlsx.writeBuffer();
  return {
    body: Buffer.from(buffer),
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    filename: 'cpms-report.xlsx',
  };
}
