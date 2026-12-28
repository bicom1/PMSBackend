import { Notification } from '../models/Notification.js';
import { Submission } from '../models/Submission.js';
import { mongoOpts } from '../utils/transaction.js';
import { publishChange } from './liveService.js';

const queues = new Map();

// Serialize notification creation per doctor so concurrent requests cannot create duplicates.
function withDoctorLock(doctorId, task) {
  const key = String(doctorId);
  const previous = queues.get(key) || Promise.resolve();
  const run = previous.then(task, task);
  const tail = run.catch(() => {});
  queues.set(key, tail);
  tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return run;
}

function present(notification) {
  return {
    id: notification._id,
    submissionId: notification.submission,
    patientCode: notification.patientCode,
    patientName: notification.patientName,
    departmentCode: notification.departmentCode,
    title: notification.title,
    message: notification.message,
    readAt: notification.readAt,
    createdAt: notification.createdAt,
  };
}

function assignedFilter(doctorId) {
  return { isDeleted: false, $or: [{ doctor: doctorId }, { doctors: doctorId }] };
}

export async function notifyDoctorOfPatient({ doctor, submission, assignedBy, reason = 'booked' }, session) {
  const department = submission.departmentCode === 'SKIN' ? 'Skin' : 'Dental';
  const title = reason === 'reassigned'
    ? 'Patient reassigned to you'
    : reason === 'assigned'
      ? 'New patient assigned to you'
      : 'Patient booked';
  const message = reason === 'reassigned'
    ? `${submission.patientName} (${submission.patientCode}) was reassigned to you in ${department}${assignedBy ? ` by ${assignedBy}` : ''}.`
    : reason === 'assigned'
      ? `${submission.patientName} (${submission.patientCode}) was registered in ${department} and assigned to you${assignedBy ? ` by ${assignedBy}` : ''}.`
      : `${submission.patientName} (${submission.patientCode}) is booked in ${department} and is now in your patients${assignedBy ? ` (${assignedBy})` : ''}.`;

  const create = async () => {
    const options = mongoOpts(session);
    const existing = await Notification.findOne({
      recipient: doctor._id,
      $or: [{ patientCode: submission.patientCode }, { submission: submission._id }],
    }, null, options).sort({ createdAt: 1 }).lean();

    if (existing) {
      if (String(existing.submission) !== String(submission._id)) {
        const accessible = await Submission.exists({
          _id: existing.submission,
          ...assignedFilter(doctor._id),
        });
        if (!accessible) {
          await Notification.updateOne(
            { _id: existing._id },
            { $set: { submission: submission._id, patientName: submission.patientName, departmentCode: submission.departmentCode } },
            options,
          );
        }
      }
      return;
    }

    await Notification.updateOne(
      { recipient: doctor._id, patientCode: submission.patientCode },
      {
        $setOnInsert: {
          recipient: doctor._id,
          submission: submission._id,
          patientCode: submission.patientCode,
          patientName: submission.patientName,
          departmentCode: submission.departmentCode,
          title,
          message,
          readAt: null,
        },
      },
      { ...options, upsert: true },
    );
  };

  if (session) return create();
  return withDoctorLock(doctor._id, create);
}

async function syncAssignedPatients(actor, locked = false) {
  const submissions = await Submission.find(assignedFilter(actor._id))
    .select('patientCode patientName departmentCode').sort({ createdAt: -1 }).limit(100).lean();
  if (!submissions.length) return;

  const existing = await Notification.find({
    recipient: actor._id,
    patientCode: { $in: [...new Set(submissions.map((item) => item.patientCode))] },
  }).select('patientCode submission').sort({ createdAt: 1 }).lean();

  const known = new Map();
  for (const item of existing) {
    if (!known.has(item.patientCode)) known.set(item.patientCode, []);
    known.get(item.patientCode).push(item);
  }

  const missing = new Map();
  for (const item of submissions) {
    if (!known.has(item.patientCode) && !missing.has(item.patientCode)) missing.set(item.patientCode, item);
  }

  const writes = [...missing.values()].map((item) => ({
    updateOne: {
      filter: { recipient: actor._id, patientCode: item.patientCode },
      update: {
        $setOnInsert: {
          recipient: actor._id,
          submission: item._id,
          patientCode: item.patientCode,
          patientName: item.patientName,
          departmentCode: item.departmentCode,
          title: 'Patient assigned to you',
          message: `${item.patientName} (${item.patientCode}) is assigned to you in ${item.departmentCode === 'SKIN' ? 'Skin' : 'Dental'}.`,
          readAt: null,
        },
      },
      upsert: true,
    },
  }));

  // Keep the existing notification if its original form is no longer assigned to this doctor.
  const currentIds = new Set(submissions.map((item) => String(item._id)));
  const latestByPatient = new Map();
  for (const item of submissions) {
    if (!latestByPatient.has(item.patientCode)) latestByPatient.set(item.patientCode, item);
  }
  const possiblyHidden = [];
  for (const [code, notices] of known) {
    if (!notices.some((notice) => currentIds.has(String(notice.submission)))) possiblyHidden.push({ code, notice: notices[0] });
  }
  if (possiblyHidden.length) {
    const accessible = await Submission.find({
      _id: { $in: possiblyHidden.flatMap(({ code }) => known.get(code).map((notice) => notice.submission)) },
      ...assignedFilter(actor._id),
    }).distinct('_id');
    const accessibleIds = new Set(accessible.map(String));
    for (const { code, notice } of possiblyHidden) {
      if (known.get(code).some((item) => accessibleIds.has(String(item.submission)))) continue;
      const replacement = latestByPatient.get(code);
      writes.push({
        updateOne: {
          filter: { _id: notice._id },
          update: { $set: { submission: replacement._id, patientName: replacement.patientName, departmentCode: replacement.departmentCode } },
        },
      });
    }
  }

  if (!writes.length) return;
  if (locked) {
    await Notification.bulkWrite(writes);
    return;
  }
  await withDoctorLock(actor._id, () => syncAssignedPatients(actor, true));
}

async function readNotifications(actor) {
  await syncAssignedPatients(actor);
  const items = await Notification.find({ recipient: actor._id }).sort({ createdAt: -1 }).lean();
  if (!items.length) return { items: [], unread: 0 };
  const assignedIds = await Submission.find({
    _id: { $in: items.map((item) => item.submission) },
    ...assignedFilter(actor._id),
  }).distinct('_id');
  const visibleIds = new Set(assignedIds.map(String));
  const unique = new Map();
  for (const item of items) {
    if (!visibleIds.has(String(item.submission))) continue;
    const key = String(item.patientCode || item.submission);
    const previous = unique.get(key);
    if (!previous) {
      unique.set(key, { ...item });
    } else {
      // Existing duplicates: retain the first notification for this patient.
      const readAt = previous.readAt || item.readAt || null;
      unique.set(key, { ...item, readAt });
    }
  }
  const visible = [...unique.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  return {
    items: visible.slice(0, 30).map(present),
    unread: visible.filter((item) => !item.readAt).length,
  };
}

export function listNotifications(actor) {
  return readNotifications(actor);
}

export async function markSubmissionNotificationsRead(actor, submissionId, patientCode) {
  const filter = {
    recipient: actor._id,
    readAt: null,
    $or: [{ submission: submissionId }, ...(patientCode ? [{ patientCode }] : [])],
  };
  const result = await Notification.updateMany(filter, { readAt: new Date() });
  if (result.modifiedCount > 0) publishChange('data');
}

export async function markNotificationsRead(actor, { ids = [], all = false } = {}) {
  const filter = { recipient: actor._id, readAt: null };
  if (!all && !ids.length) return listNotifications(actor);
  if (!all) {
    const selected = await Notification.find({ recipient: actor._id, _id: { $in: ids } }).distinct('patientCode');
    filter.patientCode = { $in: selected };
  }
  const result = await Notification.updateMany(filter, { readAt: new Date() });
  if (result.modifiedCount > 0) publishChange('data');
  return listNotifications(actor);
}
