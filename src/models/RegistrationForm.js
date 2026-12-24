import mongoose from 'mongoose';
import { FORM_SCAN_STATUS } from '../constants/index.js';

const pageSchema = new mongoose.Schema(
  {
    storageKey: { type: String, required: true },
    mimeType: { type: String, required: true },
    size: { type: Number, required: true },
    checksum: { type: String, required: true },
    originalFilename: { type: String, default: '' },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    source: { type: String, enum: ['SCANNER', 'CAMERA', 'UPLOAD'], default: 'UPLOAD' },
  },
  { _id: true },
);

const schema = new mongoose.Schema(
  {
    departmentCode: { type: String, enum: ['SKIN', 'DENTAL'], required: true },
    patient: { type: mongoose.Schema.Types.ObjectId, ref: 'Patient', required: true },
    patientCode: { type: String, required: true },
    patientName: { type: String, required: true },
    submission: { type: mongoose.Schema.Types.ObjectId, ref: 'Submission', default: null },
    document: { type: mongoose.Schema.Types.ObjectId, ref: 'Document', default: null },
    formType: { type: String, enum: ['REGISTRATION', 'CONSENT', 'IDENTITY'], default: 'REGISTRATION' },
    status: { type: String, enum: Object.values(FORM_SCAN_STATUS), default: FORM_SCAN_STATUS.DRAFT },
    pages: { type: [pageSchema], default: [] },
    pdfStorageKey: { type: String, default: '' },
    pdfSize: { type: Number, default: 0 },
    pdfChecksum: { type: String, default: '' },
    pdfFilename: { type: String, default: '' },
    uploadDate: { type: String, required: true },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    createdByName: { type: String, required: true },
    submittedAt: { type: Date, default: null },
    submittedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    submittedByName: { type: String, default: '' },
    reviewedAt: { type: Date, default: null },
    reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    reviewedByName: { type: String, default: '' },
    rejectionReason: { type: String, default: '' },
    isDeleted: { type: Boolean, default: false },
  },
  { timestamps: true, collection: 'registration_forms' },
);

schema.index({ departmentCode: 1, status: 1, isDeleted: 1, createdAt: -1 });
schema.index({ patient: 1, departmentCode: 1, isDeleted: 1 });
schema.index({ patientCode: 1, departmentCode: 1 });

export const RegistrationForm = mongoose.models.RegistrationForm || mongoose.model('RegistrationForm', schema);
