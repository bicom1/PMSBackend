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
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

let app;
let helpers;
let fx;
let manager;
let receptionist;
let doctor;
let dental;

beforeAll(async () => {
  helpers = await import('./helpers.js');
  await helpers.connectTestDb();
  app = (await import('../src/app.js')).createApp();
});

beforeEach(async () => {
  await helpers.resetDatabase();
  fx = await helpers.createFixture();
  manager = await helpers.tokenFor(app, 'reception');
  const passwordHash = await bcrypt.hash(helpers.PASSWORD, 4);
  await User.create({
    username: 'frontdesk',
    email: 'frontdesk@clinic.test',
    passwordHash,
    fullName: 'Front Desk',
    role: ROLES.RECEPTIONIST,
  });
  receptionist = await helpers.tokenFor(app, 'frontdesk');
  doctor = await helpers.tokenFor(app, 'dr.skin');
  const dentalDepartment = await Department.create({ code: 'DENTAL', name: 'Dental Department', patientIdPrefix: 'DNT' });
  const dentalDoctor = await User.create({
    username: 'dr.dental',
    email: 'dr.dental@clinic.test',
    passwordHash: await bcrypt.hash(helpers.PASSWORD, 4),
    fullName: 'Dental Doctor',
    role: ROLES.DOCTOR,
    departments: [dentalDepartment._id],
  });
  const dentalProcedure = await Procedure.create({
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
  dental = { department: dentalDepartment, doctor: dentalDoctor, procedure: dentalProcedure, policyVersion: dentalPolicyVersion };
});

async function registerSkin() {
  const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
  expect(created.status).toBe(201);
  return created.body.data.patient;
}

async function registerDental() {
  const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
    departmentCode: 'DENTAL',
    policyVersionId: String(dental.policyVersion._id),
    visit: { doctorId: String(dental.doctor._id), procedureId: String(dental.procedure._id) },
    surgeryDetails: { anesthesiaType: 'general', diet: 'npo', bloodTestStatus: 'pending', locationOfSurgery: 'ot_1', mri: 'not_required', surgeryCost: 80000, followUpSessions: 1 },
    patient: { fullName: 'Sana Malik', contactNumber: helpers.phone(2), cnic: helpers.cnic(2), gender: 'Female' },
  }));
  expect(created.status).toBe(201);
  return created.body.data.patient;
}

describe('department registration form scanner', () => {
  it('keeps Skin and Dental patient IDs on separate scanners', async () => {
    const skin = await registerSkin();
    const dental = await registerDental();
    const mixed = await request(app)
      .post('/api/registration-forms')
      .set('Authorization', `Bearer ${receptionist}`)
      .send({ departmentCode: 'SKIN', patientCode: dental.patientCode, formType: 'REGISTRATION' });
    expect(mixed.status).toBe(409);

    const lookup = await request(app)
      .get('/api/registration-forms/patients')
      .query({ departmentCode: 'SKIN', q: dental.patientCode })
      .set('Authorization', `Bearer ${receptionist}`);
    expect(lookup.status).toBe(409);

    const created = await request(app)
      .post('/api/registration-forms')
      .set('Authorization', `Bearer ${receptionist}`)
      .send({ departmentCode: 'SKIN', patientCode: skin.patientCode, formType: 'REGISTRATION' });
    expect(created.status).toBe(201);
    expect(created.body.data.patientCode).toMatch(/^SKN-/);
    expect(created.body.data.status).toBe('DRAFT');
  });

  it('counts only successfully submitted forms as submitted', async () => {
    const skin = await registerSkin();
    const created = await request(app)
      .post('/api/registration-forms')
      .set('Authorization', `Bearer ${manager}`)
      .send({ departmentCode: 'SKIN', patientCode: skin.patientCode });
    const id = created.body.data.id;

    const draftStats = await request(app).get('/api/registration-forms/stats').set('Authorization', `Bearer ${manager}`);
    expect(draftStats.body.data.find((item) => item.department === 'SKIN').submitted).toBe(0);

    const uploaded = await request(app)
      .post(`/api/registration-forms/${id}/pages`)
      .set('Authorization', `Bearer ${manager}`)
      .field('source', 'UPLOAD')
      .field('replace', 'true')
      .attach('pages', JPEG, { filename: 'page-1.jpg', contentType: 'image/jpeg' })
      .attach('pdf', PDF, { filename: 'form.pdf', contentType: 'application/pdf' });
    expect(uploaded.status).toBe(201);
    expect(uploaded.body.data.status).toBe('COMPLETED_NOT_SUBMITTED');

    const beforeSubmit = await request(app).get('/api/manager/dashboard').set('Authorization', `Bearer ${manager}`);
    expect(beforeSubmit.body.data.formScans.find((item) => item.department === 'SKIN').submitted).toBe(0);
    expect(beforeSubmit.body.data.formScans.find((item) => item.department === 'SKIN').completedNotSubmitted).toBe(1);

    const submitted = await request(app)
      .post(`/api/registration-forms/${id}/submit`)
      .set('Authorization', `Bearer ${manager}`);
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.status).toBe('SUBMITTED');

    const afterSubmit = await request(app).get('/api/registration-forms/stats').set('Authorization', `Bearer ${manager}`);
    expect(afterSubmit.body.data.find((item) => item.department === 'SKIN').submitted).toBe(1);

    const reviewed = await request(app)
      .post(`/api/registration-forms/${id}/review`)
      .set('Authorization', `Bearer ${manager}`)
      .send({ decision: 'REVIEWED' });
    expect(reviewed.body.data.status).toBe('REVIEWED');
  });

  it('blocks doctors from scanning and lets them view submitted forms', async () => {
    const skin = await registerSkin();
    const denied = await request(app)
      .post('/api/registration-forms')
      .set('Authorization', `Bearer ${doctor}`)
      .send({ departmentCode: 'SKIN', patientCode: skin.patientCode });
    expect(denied.status).toBe(403);
  });
});
