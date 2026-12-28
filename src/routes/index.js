import { Router } from 'express';
import mongoose from 'mongoose';
import { requireAuth, authorize } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { uploadPdfs, uploadVoiceAudio, uploadScanPages, uploadScanPdf, uploadScanFile } from '../middleware/upload.js';
import { INTAKE_STAFF_ROLES, ROLES } from '../constants/index.js';
import * as auth from '../controllers/authController.js';
import * as users from '../controllers/userController.js';
import * as catalog from '../controllers/catalogController.js';
import * as formFields from '../controllers/formFieldController.js';
import * as patients from '../controllers/patientController.js';
import * as submissions from '../controllers/submissionController.js';
import * as voice from '../controllers/voiceController.js';
import * as reports from '../controllers/reportController.js';
import * as registrationForms from '../controllers/registrationFormController.js';
import * as formScans from '../controllers/formScanController.js';
import * as publicIntake from '../controllers/publicIntakeController.js';
import * as schemas from '../validators/schemas.js';
import { waitForChanges } from '../services/liveService.js';
import { authLimiter, publicIntakeLimiter } from '../middleware/rateLimiter.js';

const staff = [ROLES.ADMIN, ROLES.CLINIC_MANAGER];
const intakeStaff = [...INTAKE_STAFF_ROLES];
const clinicalReaders = [ROLES.ADMIN, ROLES.DOCTOR];
const remarkReaders = [ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR];
const reportReaders = [ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.SALES_AGENT];
const auditReaders = [ROLES.ADMIN, ROLES.SALES_AGENT];
const catalogReaders = [ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR, ROLES.RECEPTIONIST];

export function registerRoutes(app) {
  app.get('/', (_req, res) => {
    res.json({ success: true, data: { name: 'Clinic Patient Management System API' } });
  });

  app.get('/api/health', (_req, res) => {
    const db = mongoose.connection.readyState === 1 ? 'up' : 'down';
    res.setHeader('Cache-Control', 'no-store');
    res.status(db === 'up' ? 200 : 503).json({
      success: db === 'up',
      data: { service: 'cpms-api', database: db, time: new Date().toISOString() },
    });
  });

  app.get('/api/branding', catalog.branding);

  const authRouter = Router();
  authRouter.get('/setup', auth.setup);
  authRouter.post('/signup', validate(schemas.signupSchema), auth.signup);
  authRouter.post('/login', validate(schemas.loginSchema), auth.login);
  authRouter.post('/refresh', auth.refresh);
  authRouter.post('/logout', auth.logout);
  authRouter.get('/me', requireAuth, auth.me);
  authRouter.post('/change-password', requireAuth, validate(schemas.changePasswordSchema), auth.changePassword);
  app.use('/api/auth', authRouter);

  const publicRouter = Router();
  publicRouter.get('/scan-bases', publicIntake.scanBases);
  publicRouter.get('/intake/:departmentCode', publicIntake.bundle);
  publicRouter.post('/intake/identify', publicIntakeLimiter, validate(schemas.identifySchema), publicIntake.identify);
  publicRouter.post('/intake', publicIntakeLimiter, validate(schemas.submissionSchema), publicIntake.submit);
  publicRouter.post('/intake/open', publicIntakeLimiter, validate(schemas.qrFormOpenSchema), publicIntake.openForm);
  publicRouter.post('/intake/open/:id/fill', publicIntakeLimiter, validate(schemas.qrFormOpenFillSchema), publicIntake.fillForm);
  app.use('/api/public', publicRouter);

  app.get('/api/qr-opens', requireAuth, authorize(...intakeStaff), validate(schemas.formScanListSchema), publicIntake.listOpens);

  app.get('/api/directory/doctors', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR, ROLES.RECEPTIONIST, ROLES.SALES_AGENT), validate(schemas.userListSchema), users.doctors);

  const userRouter = Router();
  userRouter.use(requireAuth, authorize(ROLES.ADMIN));
  userRouter.get('/', validate(schemas.userListSchema), users.list);
  userRouter.post('/', validate(schemas.userCreateSchema), users.create);
  userRouter.patch('/:id', validate(schemas.userUpdateSchema), users.update);
  userRouter.post('/:id/reset-password', validate(schemas.resetPasswordSchema), users.resetPassword);
  app.use('/api/users', userRouter);

  const catalogRouter = Router();
  catalogRouter.get('/departments', requireAuth, authorize(...catalogReaders), validate(schemas.catalogListSchema), catalog.departments);
  catalogRouter.patch('/departments/:id', requireAuth, authorize(ROLES.ADMIN), validate(schemas.departmentUpdateSchema), catalog.updateDepartment);
  catalogRouter.get('/procedures', requireAuth, authorize(...catalogReaders), validate(schemas.catalogListSchema), catalog.procedures);
  catalogRouter.post('/procedures', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.procedureCreateSchema), catalog.createProcedure);
  catalogRouter.patch('/procedures/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.procedureUpdateSchema), catalog.updateProcedure);
  catalogRouter.get('/master-data/types', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), catalog.masterTypes);
  catalogRouter.get('/master-data', requireAuth, authorize(...catalogReaders, ROLES.SALES_AGENT), validate(schemas.catalogListSchema), catalog.masterData);
  catalogRouter.post('/master-data', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.masterCreateSchema), catalog.createMaster);
  catalogRouter.patch('/master-data/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.masterUpdateSchema), catalog.updateMaster);
  catalogRouter.delete('/master-data/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.masterDeleteSchema), catalog.deleteMaster);
  catalogRouter.get('/form-fields', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR, ROLES.RECEPTIONIST), validate(schemas.formFieldListSchema), formFields.list);
  catalogRouter.post('/form-fields', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.formFieldCreateSchema), formFields.create);
  catalogRouter.patch('/form-fields/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.formFieldUpdateSchema), formFields.update);
  catalogRouter.delete('/form-fields/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.formFieldDeleteSchema), formFields.remove);
  catalogRouter.get('/policy/current', requireAuth, authorize(...catalogReaders), catalog.currentPolicy);
  catalogRouter.get('/policy/versions', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), catalog.policyVersions);
  catalogRouter.post('/policy/versions', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER), validate(schemas.policySchema), catalog.publishPolicy);
  catalogRouter.get('/settings', requireAuth, authorize(ROLES.ADMIN), catalog.settings);
  catalogRouter.patch('/settings', requireAuth, authorize(ROLES.ADMIN), validate(schemas.settingsSchema), catalog.updateSettings);
  app.use('/api', catalogRouter);

  const patientRouter = Router();
  patientRouter.use(requireAuth);
  patientRouter.post('/identify', authorize(...intakeStaff), validate(schemas.identifySchema), patients.identify);
  patientRouter.get('/', validate(schemas.patientListSchema), patients.list);
  patientRouter.post('/link', authorize(...staff), validate(schemas.linkSchema), patients.link);
  patientRouter.post('/merge', authorize(ROLES.ADMIN), validate(schemas.mergeSchema), patients.merge);
  patientRouter.get('/:id/history.pdf', authorize(...staff), validate(schemas.idSchema), patients.historyPdf);
  patientRouter.get('/:id/documents', validate(schemas.idSchema), patients.documentsForPatient);
  patientRouter.get('/:id', validate(schemas.idSchema), patients.getOne);
  patientRouter.patch('/:id', authorize(ROLES.ADMIN), validate(schemas.correctPatientSchema), patients.correct);
  app.use('/api/patients', patientRouter);

  const submissionRouter = Router();
  submissionRouter.use(requireAuth);
  submissionRouter.post('/', authorize(...intakeStaff), validate(schemas.submissionSchema), submissions.create);
  submissionRouter.get('/', validate(schemas.submissionListSchema), submissions.list);
  submissionRouter.get('/:id/history.pdf', authorize(...staff), validate(schemas.idSchema), submissions.historyPdf);
  submissionRouter.get('/:id', validate(schemas.idSchema), submissions.detail);
  submissionRouter.patch('/:id/booking', authorize(...staff), validate(schemas.bookingSchema), submissions.booking);
  submissionRouter.patch('/:id/doctor', authorize(...staff), validate(schemas.reassignSchema), submissions.reassign);
  submissionRouter.patch('/:id/visit', authorize(...staff), validate(schemas.visitUpdateSchema), submissions.visit);
  submissionRouter.patch('/:id/surgery-details', authorize(...staff), validate(schemas.surgeryDetailsUpdateSchema), submissions.surgeryDetails);
  submissionRouter.patch('/:id/dental-details', authorize(...staff), validate(schemas.surgeryDetailsUpdateSchema), submissions.dentalDetails);
  submissionRouter.patch('/:id/skin-details', authorize(...staff), validate(schemas.skinDetailsUpdateSchema), submissions.skinDetails);
  submissionRouter.patch('/:id/consultation', authorize(...staff), validate(schemas.consultationSchema), submissions.consultation);
  submissionRouter.patch('/:id/operational-remark', authorize(...staff), validate(schemas.remarkTextSchema), submissions.operationalRemark);
  submissionRouter.post('/:id/documents', authorize(...staff), validate(schemas.idSchema), uploadPdfs, submissions.upload);
  submissionRouter.post('/:id/prescriptions', authorize(ROLES.DOCTOR), validate(schemas.prescriptionSchema), submissions.createPrescription);
  submissionRouter.post('/:id/remarks', authorize(ROLES.DOCTOR, ROLES.CLINIC_MANAGER), validate(schemas.clinicalRemarkSchema), submissions.createRemark);
  submissionRouter.get('/:id/voice-recordings', authorize(...remarkReaders), validate(schemas.idSchema), voice.listForSubmission);
  submissionRouter.post('/:id/voice-recordings', authorize(ROLES.DOCTOR, ROLES.CLINIC_MANAGER), validate(schemas.voiceCreateSchema), voice.create);
  app.use('/api/submissions', submissionRouter);

  const doctorRouter = Router();
  doctorRouter.use(requireAuth, authorize(ROLES.DOCTOR));
  doctorRouter.get('/dashboard', submissions.doctorHome);
  doctorRouter.get('/notifications', submissions.notificationsList);
  doctorRouter.post('/notifications/read', validate(schemas.notificationReadSchema), submissions.notificationsRead);
  doctorRouter.get('/patients', validate(schemas.submissionListSchema), submissions.myPatients);
  doctorRouter.get('/patients/:id', validate(schemas.idSchema), submissions.detail);
  doctorRouter.patch('/patients/:id/consultation', validate(schemas.consultationSchema), submissions.consultation);
  doctorRouter.post('/voice/realtime-session', voice.realtimeSession);
  app.use('/api/doctor', doctorRouter);

  app.get('/api/live', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR, ROLES.RECEPTIONIST), waitForChanges);
  app.get('/api/inbox', requireAuth, authorize(...staff), submissions.inbox);
  app.get('/api/manager/dashboard', requireAuth, authorize(...staff), submissions.managerHome);
  app.get('/api/reception/dashboard', requireAuth, authorize(ROLES.RECEPTIONIST), submissions.receptionistHome);
  app.get('/api/admin/dashboard', requireAuth, authorize(ROLES.ADMIN), submissions.adminHome);

  app.post('/api/prescriptions/:id/versions', requireAuth, authorize(ROLES.DOCTOR), validate(schemas.prescriptionSchema), submissions.versionPrescription);
  app.get('/api/prescriptions/:id/pdf', requireAuth, authorize(...clinicalReaders), validate(schemas.idSchema), submissions.prescriptionPdf);
  app.post('/api/remarks/:id/versions', requireAuth, authorize(ROLES.DOCTOR, ROLES.CLINIC_MANAGER), validate(schemas.clinicalRemarkSchema), submissions.versionRemark);
  app.post('/api/voice/realtime-session', requireAuth, authorize(ROLES.DOCTOR, ROLES.CLINIC_MANAGER), voice.realtimeSession);
  app.delete('/api/remarks/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR), validate(schemas.idSchema), submissions.deleteRemark);

  app.patch('/api/voice-recordings/:id', requireAuth, authorize(ROLES.DOCTOR, ROLES.CLINIC_MANAGER), validate(schemas.voiceUpdateSchema), voice.update);
  app.delete('/api/voice-recordings/:id', requireAuth, authorize(ROLES.ADMIN, ROLES.CLINIC_MANAGER, ROLES.DOCTOR), validate(schemas.idSchema), voice.remove);
  app.post('/api/voice-recordings/:id/audio', requireAuth, authorize(ROLES.DOCTOR, ROLES.CLINIC_MANAGER), validate(schemas.idSchema), uploadVoiceAudio, voice.uploadAudio);
  app.get('/api/voice-recordings/:id/audio', requireAuth, authorize(...remarkReaders), validate(schemas.idSchema), voice.playAudio);

  const formRouter = Router();
  formRouter.use(requireAuth);
  formRouter.get('/stats', registrationForms.stats);
  formRouter.get('/patients', validate(schemas.registrationFormLookupSchema), registrationForms.lookup);
  formRouter.get('/', validate(schemas.registrationFormListSchema), registrationForms.list);
  formRouter.post('/', authorize(...intakeStaff), validate(schemas.registrationFormCreateSchema), registrationForms.create);
  formRouter.get('/:id', validate(schemas.registrationFormIdSchema), registrationForms.detail);
  formRouter.post('/:id/pages', authorize(...intakeStaff), validate(schemas.registrationFormIdSchema), uploadScanPages, registrationForms.addPages);
  formRouter.post('/:id/pdf', authorize(...intakeStaff), validate(schemas.registrationFormIdSchema), uploadScanPdf, registrationForms.savePdf);
  formRouter.patch('/:id/pages', authorize(...intakeStaff), validate(schemas.registrationFormReorderSchema), registrationForms.reorder);
  formRouter.delete('/:id/pages/:pageId', authorize(...intakeStaff), validate(schemas.registrationFormPageSchema), registrationForms.removePage);
  formRouter.post('/:id/submit', authorize(...intakeStaff), validate(schemas.registrationFormIdSchema), registrationForms.submit);
  formRouter.post('/:id/review', authorize(...staff), validate(schemas.registrationFormReviewSchema), registrationForms.review);
  formRouter.get('/:id/pdf', validate(schemas.registrationFormIdSchema), registrationForms.viewPdf);
  formRouter.get('/:id/pdf/download', validate(schemas.registrationFormIdSchema), registrationForms.downloadPdf);
  formRouter.get('/:id/pages/:pageId', validate(schemas.registrationFormPageSchema), registrationForms.viewPage);
  formRouter.post('/:id/print', validate(schemas.registrationFormPrintSchema), registrationForms.printed);
  app.use('/api/registration-forms', formRouter);

  const formScanRouter = Router();
  formScanRouter.use(requireAuth);
  formScanRouter.get('/', validate(schemas.formScanListSchema), formScans.list);
  formScanRouter.post('/', authorize(...intakeStaff), uploadScanFile, validate(schemas.formScanCreateSchema), formScans.create);
  formScanRouter.get('/:id', validate(schemas.formScanIdSchema), formScans.detail);
  formScanRouter.get('/:id/file', validate(schemas.formScanIdSchema), formScans.viewFile);
  formScanRouter.post('/:id/fill', authorize(...intakeStaff), validate(schemas.formScanFillSchema), formScans.fill);
  app.use('/api/form-scans', formScanRouter);

  app.get('/api/documents/:id/view', requireAuth, validate(schemas.idSchema), submissions.viewDocument);
  app.get('/api/documents/:id/download', requireAuth, validate(schemas.idSchema), submissions.downloadDocument);
  app.delete('/api/documents/:id', requireAuth, authorize(...staff), validate(schemas.deleteDocumentSchema), submissions.removeDocument);

  const reportRouter = Router();
  reportRouter.use(requireAuth, authorize(...reportReaders));
  reportRouter.get('/', validate(schemas.submissionListSchema), reports.list);
  reportRouter.get('/analytics', validate(schemas.submissionListSchema), reports.analytics);
  reportRouter.get('/export.csv', validate(schemas.submissionListSchema), reports.exportCsv);
  reportRouter.get('/export.xlsx', validate(schemas.submissionListSchema), reports.exportXlsx);
  app.use('/api/reports', reportRouter);

  const auditRouter = Router();
  auditRouter.use(requireAuth, authorize(...auditReaders));
  auditRouter.get('/', validate(schemas.submissionListSchema), reports.audit);
  auditRouter.patch('/:id', reports.rejectAuditChange);
  auditRouter.delete('/:id', reports.rejectAuditChange);
  app.use('/api/audit-logs', auditRouter);
}
