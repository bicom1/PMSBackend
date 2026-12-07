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
import { VoiceRecording } from '../models/VoiceRecording.js';

const COLLECTIONS = [
  'patients',
  'submissions',
  'procedures',
  'formfields',
  'notifications',
  'voicerecordings',
];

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
  } else if (surgeryDept && dentalDept) {
    // Prefer DENTAL doc; retarget references from SURGERY dept id → DENTAL id where needed.
    await Patient.updateMany({ department: surgeryDept._id }, { $set: { department: dentalDept._id, departmentCode: 'DENTAL' } });
    await Submission.updateMany({ department: surgeryDept._id }, { $set: { department: dentalDept._id, departmentCode: 'DENTAL' } });
    await Procedure.updateMany({ department: surgeryDept._id }, { $set: { department: dentalDept._id, departmentCode: 'DENTAL' } });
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
  } else {
    await Department.updateOne(
      { code: 'DENTAL' },
      { $set: { name: 'Dental Department', patientIdPrefix: 'DNT', description: 'Dental department intake.' } },
    );
  }

  for (const name of COLLECTIONS) {
    try {
      await db.collection(name).updateMany(
        { departmentCode: 'SURGERY' },
        { $set: { departmentCode: 'DENTAL' } },
      );
    } catch {
      // collection may not exist yet
    }
  }

  await FormField.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await Patient.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await Submission.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await Procedure.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await Notification.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });
  await VoiceRecording.updateMany({ departmentCode: 'SURGERY' }, { $set: { departmentCode: 'DENTAL' } });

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

  await MasterData.updateMany({ type: 'SURGERY_FIELD' }, { $set: { type: 'DENTAL_FIELD' } });

  return { migrated: true };
}
