import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    departmentCode: { type: String, enum: ['SKIN', 'DENTAL'], required: true },
    storageKey: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    checksum: { type: String, required: true },
    originalFilename: { type: String, default: '' },
    status: { type: String, enum: ['NOT_FILLED', 'FILLED'], default: 'NOT_FILLED' },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', default: null },
    patientCode: { type: String, default: '' },
    patientName: { type: String, default: '' },
    submission: { type: mongoose.Schema.Types.ObjectId, ref: 'Submission', default: null },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdByName: { type: String, required: true },
    filledAt: { type: Date, default: null },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'form_scans' },
);

schema.index({ departmentCode: 1, status: 1, isDeleted: 1, createdAt: -1 });
schema.index({ createdBy: 1, status: 1, isDeleted: 1 });

export const FormScan = mongoose.models.FormScan || mongoose.model('FormScan', schema);
