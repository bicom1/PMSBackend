import { RecordView } from '../models/RecordView.js';
import { Submission } from '../models/Submission.js';
import { ROLES } from '../constants/index.js';
import { publishChange } from './liveService.js';
import { clearLandingCache } from './landingCache.js';

export async function markRecordOpened(userId, recordType, recordId) {
  if (!userId || !recordId) return;
  await RecordView.updateOne(
    { user: userId, recordType, record: recordId },
    { $set: { openedAt: new Date() } },
    { upsert: true },
  );
  clearLandingCache();
}

const staffUnreadFilter = {
  $or: [{ staffReviewedAt: null }, { staffReviewedAt: { $exists: false } }],
};

export async function markSubmissionOpened(actor, submissionId) {
  if (!actor?._id || !submissionId) return;
  await markRecordOpened(actor._id, 'SUBMISSION', submissionId);
  // One open by admin OR clinic manager counts as reviewed for both roles.
  if ([ROLES.ADMIN, ROLES.CLINIC_MANAGER].includes(actor.role)) {
    const result = await Submission.updateOne(
      { _id: submissionId, ...staffUnreadFilter },
      { $set: { staffReviewedAt: new Date(), staffReviewedBy: actor._id } },
    );
    if (result.modifiedCount > 0) publishChange('data');
  }
}

export async function openedIdSet(userId, recordType, ids) {
  if (!ids.length) return new Set();
  const opened = await RecordView.find({
    user: userId,
    recordType,
    record: { $in: ids },
  }).select('record').lean();
  return new Set(opened.map((item) => String(item.record)));
}

export async function staffReviewedIdSet(ids) {
  if (!ids.length) return new Set();
  const reviewed = await Submission.find({
    _id: { $in: ids },
    staffReviewedAt: { $ne: null },
  }).select('_id').lean();
  return new Set(reviewed.map((item) => String(item._id)));
}

export function applyUnread(items, opened, idField = 'id') {
  return items.map((item) => ({
    ...item,
    unread: !opened.has(String(item[idField])),
  }));
}

export async function listUnreadSubmissions(_actor) {
  const filter = { isDeleted: false, ...staffUnreadFilter };
  const [items, unread] = await Promise.all([
    Submission.find(filter).sort({ createdAt: -1 }).limit(50).select('patientCode patientName departmentCode createdAt staffReviewedAt formDate referredBy referredByLabel referredByOther').lean(),
    Submission.countDocuments(filter),
  ]);
  return {
    unread,
    items: items.map((item) => ({
      id: item._id,
      submissionId: item._id,
      patientCode: item.patientCode,
      patientName: item.patientName,
      departmentCode: item.departmentCode,
      formDate: item.formDate || '',
      referredBy: item.referredByOther || item.referredByLabel || item.referredBy || '',
      title: 'Unread record',
      message: `${item.patientName} (${item.patientCode}) has not been opened by admin or clinic manager yet.`,
      readAt: null,
      createdAt: item.createdAt,
    })),
  };
}
