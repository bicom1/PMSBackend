import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import bcrypt from 'bcryptjs';
import { User } from '../src/models/User.js';
import { Department } from '../src/models/Department.js';
import { Procedure } from '../src/models/Procedure.js';
import { PolicyNote } from '../src/models/PolicyNote.js';
import { PolicyVersion } from '../src/models/PolicyVersion.js';
import { POLICY_ITEMS, ROLES } from '../src/constants/index.js';

const JPEG = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=',
  'base64',
);

let app;
let helpers;
let fx;
let manager;
let doctor;

beforeAll(async () => {
  helpers = await import('./helpers.js');
  await helpers.connectTestDb();
  app = (await import('../src/app.js')).createApp();
});

beforeEach(async () => {
  await helpers.resetDatabase();
  fx = await helpers.createFixture();
  manager = await helpers.tokenFor(app, 'reception');
  doctor = await helpers.tokenFor(app, 'dr.skin');
  const dentalDepartment = await Department.create({ code: 'DENTAL', name: 'Dental Department', patientIdPrefix: 'DNT' });
  await User.create({
    username: 'dr.dental',
    email: 'dr.dental@clinic.test',
    passwordHash: await bcrypt.hash(helpers.PASSWORD, 4),
    fullName: 'Dental Doctor',
    role: ROLES.DOCTOR,
    departments: [dentalDepartment._id],
  });
  await Procedure.create({
    name: 'Consultation',
    department: dentalDepartment._id,
    departmentCode: 'DENTAL',
    provisional: true,
  });
  const dentalPolicy = await PolicyNote.create({ key: 'PATIENT_ACK_DENTAL', title: 'Dental policy acknowledgement', isActive: true });
  const dentalPolicyVersion = await PolicyVersion.create({
    policy: dentalPolicy._id,
    version: 1,
    items: POLICY_ITEMS,
    createdBy: fx.users.admin._id,
  });
  dentalPolicy.currentVersion = dentalPolicyVersion._id;
  await dentalPolicy.save();
});

describe('simple department form scans', () => {
  it('keeps a scanned form as not filled until the department form is submitted', async () => {
    const scanned = await request(app)
      .post('/api/form-scans')
      .set('Authorization', `Bearer ${manager}`)
      .field('departmentCode', 'SKIN')
      .attach('file', JPEG, { filename: 'skin-form.jpg', contentType: 'image/jpeg' });
    expect(scanned.status).toBe(201);
    expect(scanned.body.data.status).toBe('NOT_FILLED');
    expect(scanned.body.data.departmentCode).toBe('SKIN');

    const pending = await request(app)
      .get('/api/form-scans')
      .query({ departmentCode: 'SKIN', status: 'NOT_FILLED' })
      .set('Authorization', `Bearer ${manager}`);
    expect(pending.body.data).toHaveLength(1);

    const dentalPending = await request(app)
      .get('/api/form-scans')
      .query({ departmentCode: 'DENTAL', status: 'NOT_FILLED' })
      .set('Authorization', `Bearer ${manager}`);
    expect(dentalPending.body.data).toHaveLength(0);

    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    expect(created.status).toBe(201);
    const filled = await request(app)
      .post(`/api/form-scans/${scanned.body.data.id}/fill`)
      .set('Authorization', `Bearer ${manager}`)
      .send({ submissionId: created.body.data.submission.id });
    expect(filled.status).toBe(200);
    expect(filled.body.data.status).toBe('FILLED');
    expect(filled.body.data.patientCode).toMatch(/^SKN-/);

    const after = await request(app)
      .get('/api/form-scans')
      .query({ departmentCode: 'SKIN', status: 'NOT_FILLED' })
      .set('Authorization', `Bearer ${manager}`);
    expect(after.body.data).toHaveLength(0);
  });

  it('blocks doctors from scanning', async () => {
    const denied = await request(app)
      .post('/api/form-scans')
      .set('Authorization', `Bearer ${doctor}`)
      .field('departmentCode', 'SKIN')
      .attach('file', JPEG, { filename: 'skin-form.jpg', contentType: 'image/jpeg' });
    expect(denied.status).toBe(403);
  });
});
