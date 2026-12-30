import { FormField } from '../models/FormField.js';
import { ApiError } from '../utils/ApiError.js';
import { slugify } from '../utils/strings.js';
import { writeAudit } from './auditService.js';
import { AUDIT } from '../constants/index.js';
import { DEFAULT_FORM_FIELDS } from '../constants/formFields.js';
import { cacheWrap, catalogCacheKey } from '../utils/ttlCache.js';
import { invalidateCatalogCache } from './catalogService.js';

export async function ensureFormFields() {
  for (const item of DEFAULT_FORM_FIELDS) {
    await FormField.updateOne(
      { departmentCode: item.departmentCode, key: item.key },
      { $setOnInsert: item },
      { upsert: true },
    );
  }
  // Visit fields are staff-filled; keep them optional on existing installs
  await FormField.updateMany(
    { key: { $in: ['doctorId', 'procedureId', 'referredBy', 'formDate'] }, isSystem: true },
    { $set: { required: false } },
  );
  await FormField.updateMany(
    { key: 'cnic', isSystem: true },
    { $set: { required: false, label: 'CNIC / Passport (optional)' } },
  );
  await FormField.updateMany(
    { key: 'heightCm', isSystem: true },
    { $set: { label: 'Height', unit: '', placeholder: 'Select height' } },
  );
  await FormField.updateMany(
    { key: 'doctorId', isSystem: true },
    { $set: { isActive: false, placeholder: 'Select doctors', label: 'Doctors' } },
  );
  await FormField.updateMany(
    { key: 'procedureId', isSystem: true, departmentCode: { $ne: 'SKIN' } },
    { $set: { label: 'Procedure', placeholder: 'Select procedure' } },
  );
  await FormField.updateMany(
    { key: 'procedureId', isSystem: true, departmentCode: 'SKIN' },
    { $set: { label: 'Treatment', placeholder: 'Select treatment' } },
  );
  await FormField.updateMany(
    { $or: [{ key: 'xyz' }, { label: { $regex: '^xyz$', $options: 'i' } }] },
    { $set: { isActive: false } },
  );
  await FormField.updateMany(
    { key: 'referredBy', isSystem: true },
    { $set: { placeholder: 'Select referral source' } },
  );
  const dentalPlaceholders = {
    anesthesiaType: 'Select anesthesia type',
    diet: 'Select diet',
    bloodTestStatus: 'Select blood test status',
    locationOfSurgery: 'Select location of procedure',
    mri: 'Select MRI status',
    surgeryCost: 'Enter any amount (not a payment)',
    followUpSessions: 'Select follow-up sessions',
    anyOther: 'Any other notes',
  };
  for (const [key, placeholder] of Object.entries(dentalPlaceholders)) {
    await FormField.updateMany(
      { departmentCode: { $in: ['DENTAL', 'SURGERY'] }, key, isSystem: true },
      { $set: { placeholder, departmentCode: 'DENTAL' } },
    );
  }
  await FormField.updateMany(
    { departmentCode: 'DENTAL', key: 'surgeryCost', isSystem: true },
    { $set: { label: 'Dental cost' } },
  );
  await FormField.updateMany(
    { departmentCode: 'DENTAL', key: 'locationOfSurgery', isSystem: true },
    { $set: { label: 'Location of procedure' } },
  );
  invalidateCatalogCache();
}

export async function listFormFields(query = {}) {
  return cacheWrap(catalogCacheKey('form-fields', query), 30 * 60_000, async () => {
    const filter = {};
    if (query.departmentCode) filter.departmentCode = query.departmentCode;
    if (query.active === 'true') filter.isActive = true;
    if (query.active === 'false') filter.isActive = false;
    return FormField.find(filter).sort({ section: 1, sortOrder: 1, label: 1 }).limit(300).lean();
  });
}

export async function createFormField(input, actor, req) {
  const key = (input.key || slugify(input.label) || `field_${Date.now()}`).replace(/[^a-z0-9_]/gi, '_').toLowerCase();
  const existing = await FormField.findOne({ departmentCode: input.departmentCode, key });
  if (existing) throw new ApiError(409, 'A field with this key already exists on this form');
  const record = await FormField.create({
    departmentCode: input.departmentCode,
    key,
    label: input.label.trim(),
    section: input.section || 'details',
    fieldType: input.fieldType || 'text',
    optionsSource: input.optionsSource || '',
    required: Boolean(input.required),
    locked: false,
    isSystem: false,
    isActive: input.isActive !== false,
    allowCustom: Boolean(input.allowCustom),
    unit: input.unit || '',
    placeholder: input.placeholder || '',
    sortOrder: input.sortOrder ?? 500,
    metadata: input.metadata || {},
  });
  invalidateCatalogCache();
  await writeAudit({
    actor,
    action: AUDIT.MASTER_DATA_CHANGED,
    entityType: 'FormField',
    entityId: record._id,
    newValue: { departmentCode: record.departmentCode, key: record.key, label: record.label },
    req,
  });
  return record;
}

export async function updateFormField(id, input, actor, req) {
  const record = await FormField.findById(id);
  if (!record) throw new ApiError(404, 'Form field not found');
  const previous = {
    label: record.label,
    required: record.required,
    isActive: record.isActive,
    fieldType: record.fieldType,
    placeholder: record.placeholder,
    sortOrder: record.sortOrder,
    metadata: record.metadata,
  };
  if (input.label !== undefined) record.label = String(input.label).trim();
  if (input.placeholder !== undefined) record.placeholder = String(input.placeholder);
  if (input.required !== undefined) record.required = Boolean(input.required);
  if (input.allowCustom !== undefined) record.allowCustom = Boolean(input.allowCustom);
  if (input.unit !== undefined) record.unit = String(input.unit);
  if (input.sortOrder !== undefined) record.sortOrder = Number(input.sortOrder) || 0;
  if (input.section !== undefined) record.section = input.section;
  if (input.fieldType !== undefined) record.fieldType = input.fieldType;
  if (input.optionsSource !== undefined) record.optionsSource = input.optionsSource || '';
  if (input.metadata !== undefined) record.metadata = { ...record.metadata, ...input.metadata };
  if (input.isActive !== undefined) record.isActive = Boolean(input.isActive);
  record.locked = false;
  await record.save();
  invalidateCatalogCache();
  await writeAudit({
    actor,
    action: AUDIT.MASTER_DATA_CHANGED,
    entityType: 'FormField',
    entityId: record._id,
    previousValue: previous,
    newValue: {
      label: record.label,
      required: record.required,
      isActive: record.isActive,
      fieldType: record.fieldType,
    },
    req,
  });
  return record;
}

export async function deleteFormField(id, actor, req) {
  const record = await FormField.findById(id);
  if (!record) throw new ApiError(404, 'Form field not found');
  const previous = { departmentCode: record.departmentCode, key: record.key, label: record.label, isSystem: record.isSystem };
  if (record.isSystem) {
    record.isActive = false;
    record.locked = false;
    await record.save();
    invalidateCatalogCache();
    await writeAudit({
      actor,
      action: AUDIT.MASTER_DATA_CHANGED,
      entityType: 'FormField',
      entityId: record._id,
      previousValue: previous,
      newValue: { isActive: false, removed: true },
      req,
    });
    return record;
  }
  await record.deleteOne();
  invalidateCatalogCache();
  await writeAudit({
    actor,
    action: AUDIT.MASTER_DATA_CHANGED,
    entityType: 'FormField',
    entityId: record._id,
    previousValue: previous,
    newValue: { deleted: true },
    req,
  });
  return { id };
}
