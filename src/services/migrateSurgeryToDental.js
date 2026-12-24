import mongoose from 'mongoose';
import { Department } from '../models/Department.js';
import { FormField } from '../models/FormField.js';
import { MasterData } from '../models/MasterData.js';
import { Notification } from '../models/Notification.js';
import { Patient } from '../models/Patient.js';
import { PatientIdCounter } from '../models/PatientIdCounter.js';
import { PolicyNote } from '../models/PolicyNote.js';
import { Procedure } from '../models/Procedure.js';
import { Submission } from '../models/Submission.js';
import { User } from '../models/User.js';
import { VoiceRecording } from '../models/VoiceRecording.js';
import { ROLES } from '../constants/index.js';

async function remapDoctorDepartments(fromDepartmentId, toDepartmentId) {
  if (!fromDepartmentId || !toDepartmentId) return;
  if (String(fromDepartmentId) === String(toDepartmentId)) return;
  await User.updateMany(
    { role: ROLES.DOCTOR, departments: fromDepartmentId },
    { $addToSet: { departments: toDepartmentId } },
  );
  await User.updateMany(
    { role: ROLES.DOCTOR },
    { $pull: { departments: fromDepartmentId } },
  );
}

/**
 * Move procedures from one department to another without unique-index collisions.
 * If the destination already has the same name, keep destination and retarget submissions.
 */
async function mergeProcedures(fromDepartmentId, toDepartmentId) {
  if (!fromDepartmentId || !toDepartmentId) return;
  if (String(fromDepartmentId) === String(toDepartmentId)) {
    await Procedure.updateMany(
      { department: toDepartmentId, departmentCode: 'SURGERY' },
      { $set: { departmentCode: 'DENTAL' } },
    );
    return;
  }

  const source = await Procedure.find({ department: fromDepartmentId });
  for (const procedure of source) {
    const existing = await Procedure.findOne({
      department: toDepartmentId,
      name: procedure.name,
    });
    if (existing) {
      await Submission.updateMany(
        { procedure: procedure._id },
        { $set: { procedure: existing._id, procedureName: existing.name } },
      );
      await Procedure.deleteOne({ _id: procedure._id });
      continue;
    }
    procedure.department = toDepartmentId;
    procedure.departmentCode = 'DENTAL';
    await procedure.save();
  }
}

async function mergeFormFieldsToDental() {
  const legacy = await FormField.find({ departmentCode: 'SURGERY' });
  for (const field of legacy) {
    const existing = await FormField.findOne({ departmentCode: 'DENTAL', key: field.key });
    if (existing) {
      await FormField.deleteOne({ _id: field._id });
      continue;
    }
    field.departmentCode = 'DENTAL';
    await field.save();
  }
}

/**
 * One-shot migration: rename department SURGERY → DENTAL across live data.
 * Keeps existing SRG-* patient codes; new IDs use DNT after counter rename.
 */
export async function migrateSurgeryToDental() {
  const db = mongoose.connection.db;
  if (!db) return { skipped: true };

  const surgeryDept = await Department.findOne({ code: 'SURGERY' });
  let dentalDept = await Department.findOne({ code: 'DENTAL' });

  if (surgeryDept && !dentalDept) {
    await Department.updateOne(
      { _id: surgeryDept._id },
      {
        $set: {
          code: 'DENTAL',
          name: 'Dental Department',
          description: 'Dental department intake.',
          patientIdPrefix: 'DNT',
        },
      },
    );
    dentalDept = await Department.findById(surgeryDept._id);
    await Procedure.updateMany(
      { department: dentalDept._id },
      { $set: { departmentCode: 'DENTAL' } },
    );
  } else if (surgeryDept && dentalDept) {
    await Patient.updateMany(
      { department: surgeryDept._id },
      { $set: { department: dentalDept._id, departmentCode: 'DENTAL' } },
    );
    await Submission.updateMany(
      { department: surgeryDept._id },
      { $set: { department: dentalDept._id, departmentCode: 'DENTAL' } },
    );
    await mergeProcedures(surgeryDept._id, dentalDept._id);
    await remapDoctorDepartments(surgeryDept._id, dentalDept._id);
    await Department.deleteOne({ _id: surgeryDept._id });
  } else if (!dentalDept) {
    await Department.updateOne(
      { code: 'DENTAL' },
      {
        $setOnInsert: {
          code: 'DENTAL',
          name: 'Dental Department',
          patientIdPrefix: 'DNT',
          description: 'Dental department intake.',
          isActive: true,
        },
      },
      { upsert: true },
    );
    dentalDept = await Department.findOne({ code: 'DENTAL' });
  } else {
    await Department.updateOne(
      { code: 'DENTAL' },
      { $set: { name: 'Dental Department', patientIdPrefix: 'DNT', description: 'Dental department intake.' } },
    );
  }

  // Any leftover SURGERY-coded procedures (by code only).
  if (dentalDept) {
    const leftover = await Procedure.find({ departmentCode: 'SURGERY' });
    for (const procedure of leftover) {
      const existing = await Procedure.findOne({
        department: dentalDept._id,
        name: procedure.name,
        _id: { $ne: procedure._id },
      });
      if (existing) {
        await Submission.updateMany(
          { procedure: procedure._id },
          { $set: { procedure: existing._id, procedureName: existing.name } },
        );
        await Procedure.deleteOne({ _id: procedure._id });
      } else {
        procedure.department = dentalDept._id;
        procedure.departmentCode = 'DENTAL';
        await procedure.save();
      }
    }
  }

  await Patient.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await Submission.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await Notification.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await VoiceRecording.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await mergeFormFieldsToDental();

  const surgeryCounter = await PatientIdCounter.findOne({ departmentCode: 'SURGERY' });
  const dentalCounter = await PatientIdCounter.findOne({ departmentCode: 'DENTAL' });
  if (surgeryCounter && !dentalCounter) {
    await PatientIdCounter.updateOne({ _id: surgeryCounter._id }, { $set: { departmentCode: 'DENTAL' } });
  } else if (surgeryCounter && dentalCounter) {
    const next = Math.max(surgeryCounter.sequence || 0, dentalCounter.sequence || 0);
    await PatientIdCounter.updateOne({ _id: dentalCounter._id }, { $set: { sequence: next } });
    await PatientIdCounter.deleteOne({ _id: surgeryCounter._id });
  }

  await FormField.updateMany(
    { departmentCode: 'DENTAL', key: 'surgeryCost', isSystem: true },
    { $set: { label: 'Dental cost', placeholder: 'Enter any amount (not a payment)' } },
  );
  await FormField.updateMany(
    { departmentCode: 'DENTAL', key: 'locationOfSurgery', isSystem: true },
    { $set: { label: 'Location of procedure', placeholder: 'Select location of procedure' } },
  );

  const legacyPolicy = await PolicyNote.findOne({ key: 'PATIENT_ACK_SURGERY' });
  const dentalPolicy = await PolicyNote.findOne({ key: 'PATIENT_ACK_DENTAL' });
  if (legacyPolicy && !dentalPolicy) {
    legacyPolicy.key = 'PATIENT_ACK_DENTAL';
    legacyPolicy.title = 'Dental policy acknowledgement';
    await legacyPolicy.save();
  } else if (legacyPolicy && dentalPolicy && String(legacyPolicy._id) !== String(dentalPolicy._id)) {
    if (!dentalPolicy.currentVersion && legacyPolicy.currentVersion) {
      dentalPolicy.currentVersion = legacyPolicy.currentVersion;
      dentalPolicy.title = 'Dental policy acknowledgement';
      dentalPolicy.isActive = true;
      await dentalPolicy.save();
    }
  }

  try {
    await MasterData.updateMany({ type: 'SURGERY_FIELD' }, { $set: { type: 'DENTAL_FIELD' } });
  } catch {
    // ignore type collisions on master data
  }

  return { migrated: true };
}
