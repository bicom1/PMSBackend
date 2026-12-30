import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { Department } from '../src/models/Department.js';
import { PolicyNote } from '../src/models/PolicyNote.js';
import { PolicyVersion } from '../src/models/PolicyVersion.js';
import { POLICY_ITEMS } from '../src/constants/index.js';
import { clinicToday } from '../src/utils/dates.js';
import { ensureFormFields } from '../src/services/formFieldService.js';

let app;
let helpers;
let fx;

beforeAll(async () => {
  helpers = await import('./helpers.js');
  await helpers.connectTestDb();
  app = (await import('../src/app.js')).createApp();
});

beforeEach(async () => {
  await helpers.resetDatabase();
  fx = await helpers.createFixture();
  const dental = await Department.create({ code: 'DENTAL', name: 'Dental Department', patientIdPrefix: 'DNT' });
  const dentalPolicy = await PolicyNote.create({ key: 'PATIENT_ACK_DENTAL', title: 'Dental policy acknowledgement', isActive: true });
  const dentalPolicyVersion = await PolicyVersion.create({
    policy: dentalPolicy._id,
    version: 1,
    items: POLICY_ITEMS,
    createdBy: fx.users.admin._id,
  });
  dentalPolicy.currentVersion = dentalPolicyVersion._id;
  await dentalPolicy.save();
  fx.dental = dental;
  fx.dentalPolicyVersion = dentalPolicyVersion;
  await ensureFormFields();
});

describe('public QR intake', () => {
  it('returns only the scanned department form', async () => {
    const skin = await request(app).get('/api/public/intake/SKIN');
    expect(skin.status).toBe(200);
    expect(skin.body.data.department.code).toBe('SKIN');
    expect((skin.body.data.formFields || []).some((field) => field.key === 'doctorId')).toBe(false);
    const manager = await helpers.tokenFor(app, 'reception');
    const staffFields = await request(app).get('/api/form-fields').query({ departmentCode: 'SKIN', active: 'true' }).set('Authorization', `Bearer ${manager}`);
    expect(staffFields.status).toBe(200);
    expect((staffFields.body.data || []).some((field) => field.key === 'doctorId')).toBe(false);
    expect((staffFields.body.data || []).map((field) => field.key).sort()).toEqual((skin.body.data.formFields || []).map((field) => field.key).sort());
    expect((skin.body.data.formFields || []).some((field) => field.key === 'referredBy')).toBe(true);
    expect((skin.body.data.formFields || []).some((field) => field.key === 'formDate')).toBe(true);
    expect((skin.body.data.formFields || []).some((field) => field.key === 'xyz')).toBe(false);

    const surgery = await request(app).get('/api/public/intake/SURGERY');
    expect(surgery.status).toBe(200);
    expect(surgery.body.data.department.code).toBe('DENTAL');

    const unknown = await request(app).get('/api/public/intake/CARDIOLOGY');
    expect(unknown.status).toBe(400);
  });

  it('lets a scanned form submit when CNIC is left empty', async () => {
    const created = await request(app)
      .post('/api/public/intake')
      .send({
        departmentCode: 'SKIN',
        mode: 'new',
        policyVersionId: String(fx.policyVersions.skin._id),
        policyAcknowledged: true,
        patient: {
          fullName: 'Ayesha Khan',
          contactNumber: '03001234567',
          cnic: '',
        },
        visit: { referredBy: 'walk_in', formDate: clinicToday() },
      });
    expect(created.status).toBe(201);
    expect(created.body.data.patient.patientCode).toMatch(/^SKN-/);
  });

  it('lets a patient submit the scanned Skin form without login', async () => {
    const created = await request(app)
      .post('/api/public/intake')
      .send({
        departmentCode: 'SKIN',
        mode: 'new',
        policyVersionId: String(fx.policyVersions.skin._id),
        policyAcknowledged: true,
        patient: {
          fullName: 'Ayesha Khan',
          contactNumber: '03001234567',
          cnic: '3520212345671',
        },
        visit: { referredBy: 'walk_in', formDate: clinicToday() },
      });
    expect(created.status).toBe(201);
    expect(created.body.data.patient.patientCode).toMatch(/^SKN-/);
    expect(created.body.data.patient.departmentCode).toBe('SKIN');
    expect(created.body.data.submission.referredBy).toBe('walk_in');
    expect(created.body.data.submission.formDate).toBe(clinicToday());

    const token = await helpers.tokenFor(app, 'admin');
    const inbox = await request(app)
      .get('/api/inbox')
      .set('Authorization', `Bearer ${token}`);
    expect(inbox.status).toBe(200);
    const attention = (inbox.body.data.items || []).find((item) => item.patientCode === created.body.data.patient.patientCode);
    expect(attention).toBeTruthy();
    expect(attention.referredBy).toBe('Walk-in');
    expect(attention.formDate).toBe(clinicToday());
  });

  it('locks a Surgery scan to the Dental form', async () => {
    const created = await request(app)
      .post('/api/public/intake')
      .send({
        departmentCode: 'SURGERY',
        mode: 'new',
        policyVersionId: String(fx.dentalPolicyVersion._id),
        policyAcknowledged: true,
        patient: {
          fullName: 'Bilal Ahmed',
          contactNumber: '03007654321',
          cnic: '3520276543211',
        },
        visit: {},
      });
    expect(created.status).toBe(201);
    expect(created.body.data.patient.patientCode).toMatch(/^DNT-/);
    expect(created.body.data.patient.departmentCode).toBe('DENTAL');
  });

  it('lists a scanned form until the patient fills it', async () => {
    const opened = await request(app)
      .post('/api/public/intake/open')
      .send({ departmentCode: 'SKIN' });
    expect(opened.status).toBe(201);
    expect(opened.body.data.status).toBe('NOT_FILLED');

    const token = await helpers.tokenFor(app, 'admin');
    const pending = await request(app)
      .get('/api/qr-opens')
      .query({ departmentCode: 'SKIN', status: 'NOT_FILLED' })
      .set('Authorization', `Bearer ${token}`);
    expect(pending.status).toBe(200);
    expect(pending.body.data).toHaveLength(1);

    const created = await request(app)
      .post('/api/public/intake')
      .send({
        departmentCode: 'SKIN',
        mode: 'new',
        policyVersionId: String(fx.policyVersions.skin._id),
        policyAcknowledged: true,
        patient: {
          fullName: 'Ayesha Khan',
          contactNumber: '03001234567',
          cnic: '3520212345671',
        },
        visit: {},
      });
    expect(created.status).toBe(201);

    const filled = await request(app)
      .post(`/api/public/intake/open/${opened.body.data.id}/fill`)
      .send({ submissionId: created.body.data.submission.id });
    expect(filled.status).toBe(200);
    expect(filled.body.data.status).toBe('FILLED');

    const after = await request(app)
      .get('/api/qr-opens')
      .query({ departmentCode: 'SKIN', status: 'NOT_FILLED' })
      .set('Authorization', `Bearer ${token}`);
    expect(after.body.data).toHaveLength(0);
  });
});
