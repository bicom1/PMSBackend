import { Department } from '../models/Department.js';
import { Patient } from '../models/Patient.js';
import { MasterData } from '../models/MasterData.js';
import { Procedure } from '../models/Procedure.js';
import { PolicyNote } from '../models/PolicyNote.js';
import { PolicyVersion } from '../models/PolicyVersion.js';
import { POLICY_DEPARTMENTS, POLICY_ITEMS } from '../constants/index.js';
import { INTAKE_OPTIONS, SKIN_PROCEDURES, SURGERY_PROCEDURES } from '../constants/intakeOptions.js';
import { ensureFormFields } from './formFieldService.js';
import { migrateSurgeryToDental } from './migrateSurgeryToDental.js';
import { ensureQrIntakeActor } from './publicIntakeService.js';
import { invalidateCatalogCache } from './catalogService.js';

const DENTAL_PROCEDURES = SURGERY_PROCEDURES;

async function ensurePatientIndexes() {
  const indexes = await Patient.collection.indexes().catch(() => []);
  const current = indexes.find((item) => item.name === 'department_1_cnicHash_1');
  if (current && current.partialFilterExpression?.cnicHash?.$gt !== '') {
    await Patient.collection.dropIndex('department_1_cnicHash_1').catch(() => {});
  }
  await Patient.syncIndexes();
}

export async function ensureClinicFoundation() {
  await migrateSurgeryToDental();
  await ensurePatientIndexes();
  await ensureFormFields();
  await ensureQrIntakeActor();
  const departments = [
    { code: 'SKIN', name: 'Skin Department', patientIdPrefix: 'SKN', description: 'Skin department intake.' },
    { code: 'DENTAL', name: 'Dental Department', patientIdPrefix: 'DNT', description: 'Dental department intake.' },
  ];
  for (const department of departments) {
    await Department.updateOne(
      { code: department.code },
      {
        $set: {
          name: department.name,
          patientIdPrefix: department.patientIdPrefix,
          description: department.description,
          isActive: true,
        },
        $setOnInsert: { code: department.code },
      },
      { upsert: true },
    );
  }

  for (const item of INTAKE_OPTIONS) {
    await MasterData.updateOne(
      { type: item.type, value: item.value, department: null },
      { $setOnInsert: { ...item, department: null, isActive: true } },
      { upsert: true },
    );
  }

  const skin = await Department.findOne({ code: 'SKIN' });
  const dental = await Department.findOne({ code: 'DENTAL' });
  const procedureSets = [
    [skin, 'SKIN', SKIN_PROCEDURES],
    [dental, 'DENTAL', DENTAL_PROCEDURES],
  ];
  for (const [department, departmentCode, names] of procedureSets) {
    if (!department) continue;
    for (const name of names) {
      await Procedure.updateOne(
        { department: department._id, name },
        departmentCode === 'SKIN'
          ? {
            $set: { isActive: true, departmentCode },
            $setOnInsert: { name, department: department._id, provisional: true },
          }
          : { $setOnInsert: { name, department: department._id, departmentCode, isActive: true, provisional: true } },
        { upsert: true },
      );
    }
    if (departmentCode === 'SKIN') {
      await Procedure.updateMany(
        { department: department._id, name: { $nin: names } },
        { $set: { isActive: false } },
      );
    }
  }
  invalidateCatalogCache();

  const legacy = await PolicyNote.findOne({ key: 'PATIENT_ACK' });
  let legacyItems = POLICY_ITEMS;
  if (legacy?.currentVersion) {
    const legacyVersion = await PolicyVersion.findById(legacy.currentVersion);
    if (legacyVersion?.items?.length) legacyItems = legacyVersion.items;
  }

  for (const dept of POLICY_DEPARTMENTS) {
    let policy = await PolicyNote.findOne({ key: dept.key });
    if (!policy) {
      policy = await PolicyNote.create({ key: dept.key, title: dept.title, isActive: true });
    }
    let currentVersion = policy.currentVersion
      ? await PolicyVersion.findById(policy.currentVersion)
      : null;
    if (!currentVersion) {
      currentVersion = await PolicyVersion.findOne({ policy: policy._id }).sort({ version: -1 });
    }
    if (!currentVersion) {
      currentVersion = await PolicyVersion.create({
        policy: policy._id,
        version: 1,
        items: legacyItems,
      });
    } else if (!currentVersion.items?.length) {
      currentVersion.items = legacyItems;
      await currentVersion.save();
    } else if (currentVersion.items.includes('CNIC is mandatory at the time of registration.')) {
      currentVersion.items = currentVersion.items.map((item) => (
        item === 'CNIC is mandatory at the time of registration.'
          ? 'CNIC is optional. Phone number is required at the time of registration.'
          : item
      ));
      await currentVersion.save();
    }
    if (String(policy.currentVersion || '') !== String(currentVersion._id) || !policy.isActive || policy.title !== dept.title) {
      policy.currentVersion = currentVersion._id;
      policy.isActive = true;
      policy.title = dept.title;
      await policy.save();
    }
  }
}
