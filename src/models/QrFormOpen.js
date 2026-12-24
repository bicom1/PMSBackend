import mongoose from 'mongoose';

const schema = new mongoose.Schema(
  {
    departmentCode: { type: String, enum: ['SKIN', 'DENTAL'], required: true },
    status: { type: String, enum: ['NOT_FILLED', 'FILLED'], default: 'NOT_FILLED' },
    submission: { type: mongoose.Schema.Types.ObjectId, ref: 'Submission', default: null },
    patientCode: { type: String, default: '' },
    patientName: { type: String, default: '' },
    filledAt: { type: Date, default: null },
  },
  { timestamps: true, collection: 'qr_form_opens' },
);

schema.index({ departmentCode: 1, status: 1, createdAt: -1 });

export const QrFormOpen = mongoose.models.QrFormOpen || mongoose.model('QrFormOpen', schema);
