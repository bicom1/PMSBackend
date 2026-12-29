import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { AuditLog } from '../src/models/AuditLog.js';
import { DocumentAccessLog } from '../src/models/DocumentAccessLog.js';

let app;
let helpers;
let fx;
let manager;
let skinDoctor;
let surgeryDoctor;

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

beforeAll(async () => {
  helpers = await import('./helpers.js');
  await helpers.connectTestDb();
  app = (await import('../src/app.js')).createApp();
});

beforeEach(async () => {
  await helpers.resetDatabase();
  fx = await helpers.createFixture();
  manager = await helpers.tokenFor(app, 'reception');
  skinDoctor = await helpers.tokenFor(app, 'dr.skin');
  surgeryDoctor = await helpers.tokenFor(app, 'dr.surgery');
});

async function bookedSkin() {
  const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
  const booked = await request(app)
    .patch(`/api/submissions/${created.body.data.submission.id}/booking`)
    .set('Authorization', `Bearer ${manager}`)
    .send({ status: 'BOOKED', remark: 'Counter booking' });
  return { created, booked };
}

describe('booking, doctor access, clinical records, and documents', () => {
  it('shows assigned patients to the doctor as soon as the form is submitted', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const id = created.body.data.submission.id;
    const notices = await request(app).get('/api/doctor/notifications').set('Authorization', `Bearer ${skinDoctor}`);
    expect(notices.body.data.unread).toBeGreaterThan(0);
    expect(notices.body.data.items[0].patientCode).toBe('SKN-000001');
    const mine = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${skinDoctor}`);
    expect(mine.body.meta.total).toBe(1);
    expect(mine.body.items[0].patientCode).toBe('SKN-000001');
    const visible = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(visible.status).toBe(200);
    expect(visible.body.data.history).toEqual([]);
    const managerHistory = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(managerHistory.body.data.history.length).toBeGreaterThan(0);
    const completedWhileUnbooked = await request(app).patch(`/api/doctor/patients/${id}/consultation`).set('Authorization', `Bearer ${skinDoctor}`).send({ status: 'COMPLETED' });
    expect(completedWhileUnbooked.status).toBe(200);
    expect(completedWhileUnbooked.body.data.consultationStatus).toBe('COMPLETED');
    const afterOpen = await request(app).get('/api/doctor/notifications').set('Authorization', `Bearer ${skinDoctor}`);
    expect(afterOpen.body.data.unread).toBe(0);
    const booked = await request(app).patch(`/api/submissions/${id}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });
    expect(booked.body.data.bookingStatus).toBe('BOOKED');
    expect(booked.body.data.bookedAt).toBeTruthy();
    const other = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(other.body.meta.total).toBe(0);
    const reversed = await request(app).patch(`/api/submissions/${id}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'NOT_BOOKED' });
    expect(reversed.body.data.bookingHistory).toHaveLength(2);
    const after = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${skinDoctor}`);
    expect(after.body.meta.total).toBe(1);
    const stillVisible = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(stillVisible.status).toBe(200);
  });

  it('lets clinic managers mark consultation complete so status shows completed', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const id = created.body.data.submission.id;
    expect(created.body.data.submission.consultationStatus).toBe('PENDING');
    const byManager = await request(app).patch(`/api/submissions/${id}/consultation`).set('Authorization', `Bearer ${manager}`).send({ status: 'COMPLETED' });
    expect(byManager.status).toBe(200);
    expect(byManager.body.data.consultationStatus).toBe('COMPLETED');
    const detail = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(detail.body.data.submission.consultationStatus).toBe('COMPLETED');
    expect(detail.body.data.capabilities.canUpdateConsultation).toBe(true);
    const reopen = await request(app).patch(`/api/submissions/${id}/consultation`).set('Authorization', `Bearer ${manager}`).send({ status: 'PENDING' });
    expect(reopen.body.data.consultationStatus).toBe('PENDING');
  });

  it('lets clinic managers assign and reassign doctors before and after booking', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const id = created.body.data.submission.id;
    const moved = await request(app).patch(`/api/submissions/${id}/doctor`).set('Authorization', `Bearer ${manager}`).send({ doctorId: fx.users.bothDoctor._id, reason: 'Schedule change' });
    expect(moved.status).toBe(200);
    expect(moved.body.data.doctorName).toBe('Both Doctor');
    await request(app).patch(`/api/submissions/${id}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });
    const reassigned = await request(app).patch(`/api/submissions/${id}/doctor`).set('Authorization', `Bearer ${manager}`).send({ doctorId: fx.users.skinDoctor._id, reason: 'Cover change' });
    expect(reassigned.status).toBe(200);
    expect(reassigned.body.data.doctorName).toBe('Skin Doctor');
    const viaVisit = await request(app).patch(`/api/submissions/${id}/visit`).set('Authorization', `Bearer ${manager}`).send({ doctorId: fx.users.bothDoctor._id });
    expect(viaVisit.status).toBe(200);
    expect(viaVisit.body.data.doctorName).toBe('Both Doctor');
    const multi = await request(app).patch(`/api/submissions/${id}/doctor`).set('Authorization', `Bearer ${manager}`).send({
      doctorIds: [fx.users.skinDoctor._id, fx.users.bothDoctor._id],
      reason: 'Shared care',
    });
    expect(multi.status).toBe(200);
    expect(multi.body.data.doctorIds.map(String).sort()).toEqual([String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)].sort());
    expect(multi.body.data.doctorName).toContain('Skin Doctor');
    expect(multi.body.data.doctorName).toContain('Both Doctor');
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    const skinVisible = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${skinDoctor}`);
    const bothVisible = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${bothDoctor}`);
    expect(skinVisible.status).toBe(200);
    expect(bothVisible.status).toBe(200);
    expect(bothVisible.body.data.capabilities.canEditClinical).toBe(true);
    const bothList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${bothDoctor}`);
    expect(bothList.body.items.some((item) => String(item.id) === String(id))).toBe(true);
    const audit = await AuditLog.findOne({ action: 'DOCTOR_REASSIGNED' });
    expect(audit).toBeTruthy();
    expect(JSON.stringify(audit)).not.toMatch(/42101/);
  });

  it('shows a submitted patient to every doctor selected on the form', async () => {
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    const single = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      visit: { doctorId: String(fx.users.skinDoctor._id), doctorIds: [String(fx.users.skinDoctor._id)] },
    }));
    expect(single.status).toBe(201);
    expect(single.body.data.submission.doctorIds.map(String)).toEqual([String(fx.users.skinDoctor._id)]);
    const singleList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${skinDoctor}`);
    expect(singleList.body.items.some((item) => String(item.id) === String(single.body.data.submission.id))).toBe(true);

    const multi = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Sara Ahmed', contactNumber: '03007654321', cnic: '42101-7654321-1' },
      visit: {
        doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
        doctorId: String(fx.users.skinDoctor._id),
      },
    }));
    expect(multi.status).toBe(201);
    expect(multi.body.data.submission.doctorIds.map(String).sort()).toEqual([
      String(fx.users.skinDoctor._id),
      String(fx.users.bothDoctor._id),
    ].sort());
    const skinList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${skinDoctor}`);
    const bothList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${bothDoctor}`);
    const otherList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(skinList.body.items.some((item) => String(item.id) === String(multi.body.data.submission.id))).toBe(true);
    expect(bothList.body.items.some((item) => String(item.id) === String(multi.body.data.submission.id))).toBe(true);
    expect(otherList.body.items.some((item) => String(item.id) === String(multi.body.data.submission.id))).toBe(false);
    const bothOpen = await request(app).get(`/api/doctor/patients/${multi.body.data.submission.id}`).set('Authorization', `Bearer ${bothDoctor}`);
    const skinOpen = await request(app).get(`/api/doctor/patients/${multi.body.data.submission.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(bothOpen.status).toBe(200);
    expect(skinOpen.status).toBe(200);
    expect(bothOpen.body.data.capabilities.canViewDepartmentDetails).toBe(true);
    expect(skinOpen.body.data.capabilities.canViewDepartmentDetails).toBe(true);
    expect(bothOpen.body.data.patient.fullName).toBe('Sara Ahmed');
    expect(skinOpen.body.data.patient.fullName).toBe('Sara Ahmed');
    expect(bothOpen.body.data.skinDetails).toBeTruthy();
    expect(skinOpen.body.data.skinDetails).toBeTruthy();
    const stranger = await request(app).get(`/api/doctor/patients/${multi.body.data.submission.id}`).set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(stranger.status).toBe(403);
  });

  it('sends each assigned doctor one notification per patient and updates consultations immediately', async () => {
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    const initial = await request(app).get('/api/live').set('Authorization', `Bearer ${bothDoctor}`);
    const waiting = request(app).get('/api/live').query({ version: initial.body.data.version })
      .set('Authorization', `Bearer ${bothDoctor}`).then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const visit = {
      doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
      doctorId: String(fx.users.skinDoctor._id),
    };
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx, { visit }));
    expect(first.status).toBe(201);
    const change = await waiting;
    expect(change.body.data.data).not.toBe(initial.body.data.data);

    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      mode: 'attach',
      existingPatientId: first.body.data.patient.id,
      visit,
    }));
    expect(second.status).toBe(201);
    const secondId = second.body.data.submission.id;
    await request(app).patch(`/api/submissions/${secondId}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });

    const { Notification } = await import('../src/models/Notification.js');
    for (const [token, doctor] of [[skinDoctor, fx.users.skinDoctor], [bothDoctor, fx.users.bothDoctor]]) {
      const [notices, dashboard, consultations] = await Promise.all([
        request(app).get('/api/doctor/notifications').set('Authorization', `Bearer ${token}`),
        request(app).get('/api/doctor/dashboard').set('Authorization', `Bearer ${token}`),
        request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${token}`),
      ]);
      expect(notices.body.data.items).toHaveLength(1);
      expect(notices.body.data.unread).toBe(1);
      expect(dashboard.body.data.unreadNotifications).toBe(1);
      expect(consultations.body.meta.total).toBe(2);
      expect(String(consultations.body.items[0].id)).toBe(String(secondId));
      expect(await Notification.countDocuments({ recipient: doctor._id })).toBe(1);
    }

    const other = await request(app).get('/api/doctor/notifications').set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(other.body.data.items).toHaveLength(0);

    const opened = await request(app).get(`/api/doctor/patients/${secondId}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(opened.status).toBe(200);
    const after = await request(app).get('/api/doctor/notifications').set('Authorization', `Bearer ${skinDoctor}`);
    expect(after.body.data.unread).toBe(0);
    expect(after.body.data.items).toHaveLength(1);
  });

  it('lets an assigned doctor open overview when the patient has more than one form', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      visit: {
        doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
        doctorId: String(fx.users.skinDoctor._id),
      },
    }));
    expect(first.status).toBe(201);
    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      mode: 'attach',
      existingPatientId: first.body.data.patient.id,
      visit: {
        doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
        doctorId: String(fx.users.bothDoctor._id),
      },
    }));
    expect(second.status).toBe(201);
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    const overview = await request(app).get(`/api/doctor/patients/${second.body.data.submission.id}`).set('Authorization', `Bearer ${bothDoctor}`);
    expect(overview.status).toBe(200);
    expect(overview.body.data.patient.fullName).toBe('Ayesha Khan');
    expect(overview.body.data.skinDetails).toBeTruthy();
    expect(overview.body.data.capabilities.canViewDepartmentDetails).toBe(true);
    const directory = await request(app).get('/api/directory/doctors').query({ limit: '100' }).set('Authorization', `Bearer ${bothDoctor}`);
    expect(directory.status).toBe(200);
    expect(JSON.stringify(directory.body)).not.toMatch(/You do not have permission to perform this action/);
    const firstOpen = await request(app).get(`/api/doctor/patients/${first.body.data.submission.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(firstOpen.status).toBe(200);
    expect(firstOpen.body.data.skinDetails).toBeTruthy();
  });

  it('lets admin and clinic managers save multiple doctors on a visit', async () => {
    const admin = await helpers.tokenFor(app, 'admin');
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      visit: { doctorId: '', doctorIds: [] },
    }));
    const id = created.body.data.submission.id;
    const byAdmin = await request(app).patch(`/api/submissions/${id}/visit`).set('Authorization', `Bearer ${admin}`).send({
      doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
      doctorId: String(fx.users.skinDoctor._id),
      procedureIds: [],
      procedureId: null,
      referredBy: '',
      referredByOther: '',
      formDate: '',
    });
    expect(byAdmin.status).toBe(200);
    expect(JSON.stringify(byAdmin.body)).not.toMatch(/Unrecognized key/);
    expect(byAdmin.body.data.doctorIds.map(String).sort()).toEqual([
      String(fx.users.skinDoctor._id),
      String(fx.users.bothDoctor._id),
    ].sort());
    const byManager = await request(app).patch(`/api/submissions/${id}/doctor`).set('Authorization', `Bearer ${manager}`).send({
      doctorIds: [String(fx.users.bothDoctor._id), String(fx.users.skinDoctor._id)],
      doctorId: String(fx.users.bothDoctor._id),
      reason: 'Assigned from overview',
    });
    expect(byManager.status).toBe(200);
    expect(JSON.stringify(byManager.body)).not.toMatch(/Unrecognized key/);
    expect(byManager.body.data.doctorIds.map(String).sort()).toEqual([
      String(fx.users.skinDoctor._id),
      String(fx.users.bothDoctor._id),
    ].sort());
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    const skinList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${skinDoctor}`);
    const bothList = await request(app).get('/api/doctor/patients').set('Authorization', `Bearer ${bothDoctor}`);
    expect(skinList.body.items.some((item) => String(item.id) === String(id))).toBe(true);
    expect(bothList.body.items.some((item) => String(item.id) === String(id))).toBe(true);
  });

  it('shows linked history to the assigned doctor and keeps other doctors out', async () => {
    const skin = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const surgery = await helpers.postIntake(app, manager, helpers.intakePayload(fx, { departmentCode: 'SURGERY', confirmIdentityLink: true }));
    await request(app).patch(`/api/submissions/${surgery.body.data.submission.id}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });
    const detail = await request(app).get(`/api/doctor/patients/${surgery.body.data.submission.id}`).set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(detail.status).toBe(200);
    expect(detail.body.data.history).toEqual([]);
    const denied = await request(app).get(`/api/submissions/${skin.body.data.submission.id}`).set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(denied.status).toBe(403);
    const stranger = await request(app).get(`/api/submissions/${surgery.body.data.submission.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(stranger.status).toBe(403);
  });

  it('versions prescriptions and remarks without overwriting history', async () => {
    const { created } = await bookedSkin();
    const id = created.body.data.submission.id;
    const managerWrite = await request(app).post(`/api/submissions/${id}/prescriptions`).set('Authorization', `Bearer ${manager}`).send({
      prescriptionDate: created.body.data.submission.formDate,
      medicines: [{ name: 'Blocked', dose: '1', frequency: 'daily', duration: '1 day' }],
    });
    expect(managerWrite.status).toBe(403);
    const createdRx = await request(app).post(`/api/submissions/${id}/prescriptions`).set('Authorization', `Bearer ${skinDoctor}`).send({
      prescriptionDate: created.body.data.submission.formDate,
      medicines: [{ name: 'Cream A', dose: 'Thin layer', frequency: 'Nightly', duration: '5 days', instructions: 'Avoid sun' }],
    });
    expect(createdRx.status).toBe(201);
    const version = await request(app).post(`/api/prescriptions/${createdRx.body.data.id}/versions`).set('Authorization', `Bearer ${skinDoctor}`).send({
      prescriptionDate: created.body.data.submission.formDate,
      note: 'Dose clarified',
      medicines: [{ name: 'Cream B', dose: 'Pea size', frequency: 'Twice daily', duration: '7 days' }],
    });
    expect(version.status).toBe(201);
    expect(version.body.data.versions).toHaveLength(2);
    expect(version.body.data.versions.at(-1).medicines[0].name).toBe('Cream A');
    const remark = await request(app).post(`/api/submissions/${id}/remarks`).set('Authorization', `Bearer ${skinDoctor}`).send({ categories: ['facial'], notes: 'Initial observation' });
    expect(remark.status).toBe(201);
    const remarkVersion = await request(app).post(`/api/remarks/${remark.body.data.id}/versions`).set('Authorization', `Bearer ${skinDoctor}`).send({ categories: ['facial', 'threads'], notes: 'Added a second category' });
    expect(remarkVersion.body.data.versions).toHaveLength(2);
    expect(remarkVersion.body.data.versions.at(-1).notes).toBe('Initial observation');
    const admin = await helpers.tokenFor(app, 'admin');
    const adminWrite = await request(app).post(`/api/prescriptions/${createdRx.body.data.id}/versions`).set('Authorization', `Bearer ${admin}`).send({
      prescriptionDate: created.body.data.submission.formDate,
      medicines: [{ name: 'Nope', dose: '1', frequency: 'daily', duration: '1 day' }],
    });
    expect(adminWrite.status).toBe(403);
    const managerView = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(managerView.body.data.prescriptions).toEqual([]);
    const completed = await request(app).patch(`/api/doctor/patients/${id}/consultation`).set('Authorization', `Bearer ${skinDoctor}`).send({ status: 'COMPLETED' });
    expect(completed.body.data.consultationStatus).toBe('COMPLETED');
  });

  it('lets a clinic manager add and edit their own clinical remark', async () => {
    const { created } = await bookedSkin();
    const id = created.body.data.submission.id;
    const managerView = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(managerView.body.data.capabilities.canAddClinicalRemarks).toBe(true);
    expect(managerView.body.data.capabilities.canEditClinical).toBe(false);
    expect(managerView.body.data.prescriptions).toEqual([]);

    const createdVoice = await request(app)
      .post(`/api/submissions/${id}/voice-recordings`)
      .set('Authorization', `Bearer ${manager}`)
      .send({
        clientSessionId: 'manager-text-1',
        mimeType: 'text/plain',
        status: 'ready',
        recordedOn: created.body.data.submission.formDate,
        transcriptDraft: 'Manager noted swelling after consult',
      });
    expect(createdVoice.status).toBe(201);
    expect(createdVoice.body.data.canEdit).toBe(true);
    expect(createdVoice.body.data.doctorName).toBe('Reception User');

    const updatedVoice = await request(app)
      .patch(`/api/voice-recordings/${createdVoice.body.data.id}`)
      .set('Authorization', `Bearer ${manager}`)
      .send({
        transcript: 'Manager noted swelling after consult, review tomorrow',
        transcriptDraft: 'Manager noted swelling after consult, review tomorrow',
        finalizeTranscript: true,
        status: 'ready',
      });
    expect(updatedVoice.status).toBe(200);
    expect(updatedVoice.body.data.transcript).toContain('review tomorrow');

    const doctorRemark = await request(app)
      .post(`/api/submissions/${id}/remarks`)
      .set('Authorization', `Bearer ${skinDoctor}`)
      .send({ categories: ['facial'], notes: 'Doctor observation' });
    expect(doctorRemark.status).toBe(201);

    const managerRemark = await request(app)
      .post(`/api/submissions/${id}/remarks`)
      .set('Authorization', `Bearer ${manager}`)
      .send({ categories: ['facial'], notes: 'Manager follow-up note' });
    expect(managerRemark.status).toBe(201);
    expect(managerRemark.body.data.canEdit).toBe(true);

    const managerEditOwn = await request(app)
      .post(`/api/remarks/${managerRemark.body.data.id}/versions`)
      .set('Authorization', `Bearer ${manager}`)
      .send({ categories: ['facial', 'threads'], notes: 'Manager follow-up note updated' });
    expect(managerEditOwn.status).toBe(201);

    const managerEditDoctor = await request(app)
      .post(`/api/remarks/${doctorRemark.body.data.id}/versions`)
      .set('Authorization', `Bearer ${manager}`)
      .send({ categories: ['facial'], notes: 'Should stay read-only' });
    expect(managerEditDoctor.status).toBe(403);

    const doctorEditManagerVoice = await request(app)
      .patch(`/api/voice-recordings/${createdVoice.body.data.id}`)
      .set('Authorization', `Bearer ${skinDoctor}`)
      .send({ transcript: 'Doctor should not overwrite manager remark', finalizeTranscript: true });
    expect(doctorEditManagerVoice.status).toBe(403);

    const managerRx = await request(app)
      .post(`/api/submissions/${id}/prescriptions`)
      .set('Authorization', `Bearer ${manager}`)
      .send({
        prescriptionDate: created.body.data.submission.formDate,
        medicines: [{ name: 'Blocked', dose: '1', frequency: 'daily', duration: '1 day' }],
      });
    expect(managerRx.status).toBe(403);
  });

  it('notifies admin and clinic managers immediately about new forms and reviews', async () => {
    const admin = await helpers.tokenFor(app, 'admin');
    const initial = await request(app).get('/api/live').set('Authorization', `Bearer ${admin}`);
    expect(initial.status).toBe(200);

    const waitingAdmin = request(app).get('/api/live').query({ version: initial.body.data.version }).set('Authorization', `Bearer ${admin}`).then((res) => res);
    const waitingManager = request(app).get('/api/live').query({ version: initial.body.data.version }).set('Authorization', `Bearer ${manager}`).then((res) => res);
    await new Promise((resolve) => setTimeout(resolve, 100));

    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      visit: {
        doctorId: String(fx.users.skinDoctor._id),
        doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
      },
    }));
    expect(created.status).toBe(201);
    const [adminChange, managerChange] = await Promise.all([waitingAdmin, waitingManager]);
    expect(adminChange.body.data.data).not.toBe(initial.body.data.data);
    expect(managerChange.body.data.data).not.toBe(initial.body.data.data);

    const id = created.body.data.submission.id;
    for (const [token, path] of [[admin, '/api/admin/dashboard'], [manager, '/api/manager/dashboard']]) {
      const dashboard = await request(app).get(path).set('Authorization', `Bearer ${token}`);
      expect(dashboard.body.data.totalPatients).toBe(1);
      expect(dashboard.body.data.totalSubmissions).toBe(1);
      expect(dashboard.body.data.notBooked).toBe(1);
      expect(String(dashboard.body.data.recent[0].id)).toBe(String(id));
      const inbox = await request(app).get('/api/inbox').set('Authorization', `Bearer ${token}`);
      expect(inbox.body.data.unread).toBe(1);
      expect(inbox.body.data.items).toHaveLength(1);
    }

    await request(app).patch(`/api/submissions/${id}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    for (const token of [skinDoctor, bothDoctor]) {
      const notices = await request(app).get('/api/doctor/notifications').set('Authorization', `Bearer ${token}`);
      expect(notices.body.data.unread).toBe(1);
      expect(notices.body.data.items).toHaveLength(1);
    }

    const beforeOpen = await request(app).get('/api/live').set('Authorization', `Bearer ${admin}`);
    await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${admin}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    const afterOpen = await request(app).get('/api/live').set('Authorization', `Bearer ${admin}`);
    expect(afterOpen.body.data.data).not.toBe(beforeOpen.body.data.data);
    const inbox = await request(app).get('/api/inbox').set('Authorization', `Bearer ${manager}`);
    expect(inbox.body.data.unread).toBe(0);
    expect(inbox.body.data.items).toHaveLength(0);
  });

  it('lets a doctor delete only their own clinical remarks and discard a draft', async () => {
    const { created } = await bookedSkin();
    const id = created.body.data.submission.id;
    const detail = await request(app).get(`/api/doctor/patients/${id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(detail.body.data.capabilities.canDeleteClinicalRemarks).toBe(true);

    const own = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${skinDoctor}`)
      .send({ clientSessionId: 'doctor-own-remark', mimeType: 'text/plain', status: 'ready', transcriptDraft: 'Doctor note' });
    expect(own.status).toBe(201);
    expect(own.body.data.canDelete).toBe(true);

    const draft = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${skinDoctor}`)
      .send({ clientSessionId: 'doctor-discard', mimeType: 'audio/webm', status: 'recording' });
    expect(draft.status).toBe(201);
    const discarded = await request(app).delete(`/api/voice-recordings/${draft.body.data.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(discarded.status).toBe(200);

    const managerRemark = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${manager}`)
      .send({ clientSessionId: 'manager-kept', mimeType: 'text/plain', status: 'ready', transcriptDraft: 'Manager note' });
    const denied = await request(app).delete(`/api/voice-recordings/${managerRemark.body.data.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(denied.status).toBe(403);

    const removed = await request(app).delete(`/api/voice-recordings/${own.body.data.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(removed.status).toBe(200);

    const structured = await request(app).post(`/api/submissions/${id}/remarks`).set('Authorization', `Bearer ${skinDoctor}`)
      .send({ categories: ['facial'], notes: 'Doctor structured note' });
    expect(structured.status).toBe(201);
    expect(structured.body.data.canDelete).toBe(true);
    const removedStructured = await request(app).delete(`/api/remarks/${structured.body.data.id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(removedStructured.status).toBe(200);

    const after = await request(app).get(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(after.body.data).toEqual([]);
    const managerList = await request(app).get(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${manager}`);
    expect(managerList.body.data.map((item) => item.id)).toEqual([managerRemark.body.data.id]);
  });

  it('lets a clinic manager see every remark and hides other authors from a doctor', async () => {
    const bothDoctor = await helpers.tokenFor(app, 'dr.both');
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      visit: {
        doctorIds: [String(fx.users.skinDoctor._id), String(fx.users.bothDoctor._id)],
        doctorId: String(fx.users.skinDoctor._id),
      },
    }));
    const id = created.body.data.submission.id;
    await request(app).patch(`/api/submissions/${id}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });

    const skinVoice = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${skinDoctor}`)
      .send({ clientSessionId: 'skin-own', mimeType: 'text/plain', status: 'ready', transcriptDraft: 'Skin doctor note' });
    const bothVoice = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${bothDoctor}`)
      .send({ clientSessionId: 'both-own', mimeType: 'text/plain', status: 'ready', transcriptDraft: 'Both doctor note' });
    const managerVoice = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${manager}`)
      .send({ clientSessionId: 'manager-own', mimeType: 'text/plain', status: 'ready', transcriptDraft: 'Manager note' });
    const skinRemark = await request(app).post(`/api/submissions/${id}/remarks`).set('Authorization', `Bearer ${skinDoctor}`)
      .send({ categories: ['facial'], notes: 'Skin structured note' });
    const managerRemark = await request(app).post(`/api/submissions/${id}/remarks`).set('Authorization', `Bearer ${manager}`)
      .send({ categories: ['facial'], notes: 'Manager structured note' });
    expect([skinVoice.status, bothVoice.status, managerVoice.status, skinRemark.status, managerRemark.status]).toEqual([201, 201, 201, 201, 201]);

    const managerView = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(managerView.body.data.voiceRecordings.map((item) => item.transcriptDraft).sort()).toEqual([
      'Both doctor note',
      'Manager note',
      'Skin doctor note',
    ]);
    expect(managerView.body.data.remarks.map((item) => item.versions[0].notes).sort()).toEqual([
      'Manager structured note',
      'Skin structured note',
    ]);

    const skinView = await request(app).get(`/api/doctor/patients/${id}`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(skinView.body.data.voiceRecordings.map((item) => item.transcriptDraft)).toEqual(['Skin doctor note']);
    expect(skinView.body.data.remarks.map((item) => item.versions[0].notes)).toEqual(['Skin structured note']);

    const bothView = await request(app).get(`/api/doctor/patients/${id}`).set('Authorization', `Bearer ${bothDoctor}`);
    expect(bothView.body.data.voiceRecordings.map((item) => item.transcriptDraft)).toEqual(['Both doctor note']);
    expect(bothView.body.data.remarks).toEqual([]);
  });

  it('lets a clinic manager edit and delete the remarks they added', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const id = created.body.data.submission.id;
    const voice = await request(app).post(`/api/submissions/${id}/voice-recordings`).set('Authorization', `Bearer ${manager}`)
      .send({ clientSessionId: 'manager-delete', mimeType: 'text/plain', status: 'ready', transcriptDraft: 'Original remark' });
    expect(voice.status).toBe(201);
    expect(voice.body.data.canDelete).toBe(true);
    const edited = await request(app).patch(`/api/voice-recordings/${voice.body.data.id}`).set('Authorization', `Bearer ${manager}`)
      .send({ transcript: 'Edited remark', transcriptDraft: 'Edited remark', finalizeTranscript: true });
    expect(edited.status).toBe(200);
    const removed = await request(app).delete(`/api/voice-recordings/${voice.body.data.id}`).set('Authorization', `Bearer ${manager}`);
    expect(removed.status).toBe(200);

    const remark = await request(app).post(`/api/submissions/${id}/remarks`).set('Authorization', `Bearer ${manager}`)
      .send({ categories: ['facial'], notes: 'Manager note' });
    expect(remark.status).toBe(201);
    const removedRemark = await request(app).delete(`/api/remarks/${remark.body.data.id}`).set('Authorization', `Bearer ${manager}`);
    expect(removedRemark.status).toBe(200);

    const saved = await request(app).patch(`/api/submissions/${id}/operational-remark`).set('Authorization', `Bearer ${manager}`).send({ text: 'Clinic note' });
    expect(saved.body.data.operationalRemark).toBe('Clinic note');
    const cleared = await request(app).patch(`/api/submissions/${id}/operational-remark`).set('Authorization', `Bearer ${manager}`).send({ text: '' });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.operationalRemark).toBe('');

    const detail = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(detail.body.data.voiceRecordings).toHaveLength(0);
    expect(detail.body.data.remarks).toHaveLength(0);
  });

  it('accepts a real PDF and rejects invalid files and unauthorized access', async () => {
    const { created } = await bookedSkin();
    const id = created.body.data.submission.id;
    const badExt = await request(app).post(`/api/submissions/${id}/documents`).set('Authorization', `Bearer ${manager}`).attach('files', Buffer.from('hello'), { filename: 'note.exe', contentType: 'application/octet-stream' });
    expect(badExt.status).toBe(400);
    const notes = await request(app).post(`/api/submissions/${id}/documents`).set('Authorization', `Bearer ${manager}`).attach('files', Buffer.from('hello'), { filename: 'note.txt', contentType: 'text/plain' });
    expect(notes.status).toBe(201);
    const tooBig = Buffer.alloc(10 * 1024 * 1024 + 20, 1);
    tooBig.write('%PDF-1.4', 0);
    const oversized = await request(app).post(`/api/submissions/${id}/documents`).set('Authorization', `Bearer ${manager}`).attach('files', tooBig, { filename: 'large.pdf', contentType: 'application/pdf' });
    expect(oversized.status).toBe(400);
    const uploaded = await request(app).post(`/api/submissions/${id}/documents`).set('Authorization', `Bearer ${manager}`).attach('files', pdf, { filename: 'labs.pdf', contentType: 'application/pdf' });
    expect(uploaded.status).toBe(201);
    const documentId = uploaded.body.data[0].id;
    const stranger = await request(app).get(`/api/documents/${documentId}/download`).set('Authorization', `Bearer ${surgeryDoctor}`);
    expect(stranger.status).toBe(403);
    const allowed = await request(app).get(`/api/documents/${documentId}/view`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(allowed.status).toBe(200);
    expect(allowed.headers['content-type']).toMatch(/pdf/);
    const doctorDelete = await request(app).delete(`/api/documents/${documentId}`).set('Authorization', `Bearer ${skinDoctor}`).send({});
    expect(doctorDelete.status).toBe(403);
    const otherManager = await helpers.tokenFor(app, 'reception2');
    const otherDelete = await request(app).delete(`/api/documents/${documentId}`).set('Authorization', `Bearer ${otherManager}`).send({ reason: 'not mine' });
    expect(otherDelete.status).toBe(403);
    const removed = await request(app).delete(`/api/documents/${documentId}`).set('Authorization', `Bearer ${manager}`).send({ reason: 'Uploaded in error' });
    expect(removed.status).toBe(200);
    const access = await DocumentAccessLog.countDocuments({ document: documentId });
    expect(access).toBeGreaterThan(0);
    const deletion = await AuditLog.findOne({ action: 'DOCUMENT_DELETED' });
    expect(deletion).toBeTruthy();
  });

  it('marks a form reviewed for both admin and clinic manager after either opens it once', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const id = created.body.data.submission.id;
    const admin = await helpers.tokenFor(app, 'admin');
    const beforeManager = await request(app).get('/api/inbox').set('Authorization', `Bearer ${manager}`);
    const beforeAdmin = await request(app).get('/api/inbox').set('Authorization', `Bearer ${admin}`);
    expect(beforeManager.body.data.unread).toBeGreaterThan(0);
    expect(beforeAdmin.body.data.unread).toBeGreaterThan(0);
    expect(beforeManager.body.data.items.some((item) => String(item.submissionId) === String(id))).toBe(true);
    expect(beforeAdmin.body.data.items.some((item) => String(item.submissionId) === String(id))).toBe(true);

    const openedByManager = await request(app).get(`/api/submissions/${id}`).set('Authorization', `Bearer ${manager}`);
    expect(openedByManager.status).toBe(200);

    const afterManager = await request(app).get('/api/inbox').set('Authorization', `Bearer ${manager}`);
    const afterAdmin = await request(app).get('/api/inbox').set('Authorization', `Bearer ${admin}`);
    expect(afterManager.body.data.items.some((item) => String(item.submissionId) === String(id))).toBe(false);
    expect(afterAdmin.body.data.items.some((item) => String(item.submissionId) === String(id))).toBe(false);

    const listAdmin = await request(app).get('/api/submissions').set('Authorization', `Bearer ${admin}`);
    const listManager = await request(app).get('/api/submissions').set('Authorization', `Bearer ${manager}`);
    expect(listAdmin.body.items.find((item) => String(item.id) === String(id))?.unread).toBe(false);
    expect(listManager.body.items.find((item) => String(item.id) === String(id))?.unread).toBe(false);
  });

  it('downloads both appointments for admin and clinic manager without giving the manager clinical notes', async () => {
    const skin = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const surgery = await helpers.postIntake(app, manager, helpers.intakePayload(fx, { departmentCode: 'SURGERY', confirmIdentityLink: true }));
    const surgeryId = surgery.body.data.submission.id;
    await request(app).patch(`/api/submissions/${surgeryId}/booking`).set('Authorization', `Bearer ${manager}`).send({ status: 'BOOKED' });
    const prescription = await request(app).post(`/api/submissions/${surgeryId}/prescriptions`).set('Authorization', `Bearer ${surgeryDoctor}`).send({
      prescriptionDate: surgery.body.data.submission.formDate,
      medicines: [{ name: 'Cream A', dose: 'Thin layer', frequency: 'Nightly', duration: '5 days' }],
    });
    expect(prescription.status).toBe(201);
    const managerFile = await request(app).get(`/api/submissions/${skin.body.data.submission.id}/history.pdf`).set('Authorization', `Bearer ${manager}`).buffer(true);
    expect(managerFile.status).toBe(200);
    expect(managerFile.headers['content-type']).toMatch(/pdf/);
    expect(managerFile.headers['content-disposition']).toMatch(/SKN-000001-SRG-000001-medical-history\.pdf/);
    const pdfText = (body) => [...body.toString('latin1').matchAll(/<([0-9A-Fa-f]+)>/g)].map((match) => Buffer.from(match[1], 'hex').toString('latin1')).join('');
    const managerText = pdfText(managerFile.body);
    expect(managerText).not.toContain('Same person, two appointments');
    expect(managerText).toContain('www.enfieldroyalclinics.com.pk');
    expect(managerText).toContain('0332 5488777');
    expect(managerText).toContain('Al-Ammar Center');
    expect(managerText).toContain('F-7 Markaz');
    expect(managerText).toContain('SKN-000001');
    expect(managerText).toContain('SRG-000001');
    expect(managerText).not.toContain('Cream A');
    const admin = await helpers.tokenFor(app, 'admin');
    const adminFile = await request(app).get(`/api/patients/${surgery.body.data.patient.id}/history.pdf`).set('Authorization', `Bearer ${admin}`);
    expect(adminFile.status).toBe(200);
    expect(pdfText(adminFile.body)).toContain('Cream A');
    const denied = await request(app).get(`/api/patients/${skin.body.data.patient.id}/history.pdf`).set('Authorization', `Bearer ${skinDoctor}`);
    expect(denied.status).toBe(403);
  });
});
