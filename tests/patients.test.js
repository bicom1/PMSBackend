import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

let app;
let helpers;
let fx;
let manager;

beforeAll(async () => {
  helpers = await import('./helpers.js');
  await helpers.connectTestDb();
  app = (await import('../src/app.js')).createApp();
});

beforeEach(async () => {
  await helpers.resetDatabase();
  fx = await helpers.createFixture();
  manager = await helpers.tokenFor(app, 'reception');
});

describe('patient registration and identification', () => {
  it('creates independent skin and surgery patient IDs', async () => {
    const skin = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    expect(skin.status).toBe(201);
    expect(skin.body.data.patient.patientCode).toBe('SKN-000001');
    const surgery = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      departmentCode: 'SURGERY',
      patient: { fullName: 'Sana Malik', contactNumber: helpers.phone(2), cnic: helpers.cnic(2), gender: 'Female' },
    }));
    expect(surgery.status).toBe(201);
    expect(surgery.body.data.patient.patientCode).toBe('SRG-000001');
  });

  it('attaches a returning patient instead of issuing a new ID', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      mode: 'attach',
      existingPatientId: first.body.data.patient.id,
      visit: { weightKg: 63 },
    }));
    expect(second.status).toBe(201);
    expect(second.body.data.returningPatient).toBe(true);
    expect(second.body.data.patient.patientCode).toBe('SKN-000001');
    const list = await request(app).get('/api/submissions').set('Authorization', `Bearer ${manager}`);
    expect(list.body.meta.total).toBe(2);
  });

  it('registers a patient when CNIC is left empty', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { cnic: '', contactNumber: helpers.phone(11), fullName: 'No Cnic Patient' },
    }));
    expect(created.status).toBe(201);
    expect(created.body.data.patient.patientCode).toBe('SKN-000001');
    expect(created.body.data.patient.cnic || '').toBe('');
  });

  it('adds a family member on the same phone with a related ID', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { cnic: '', contactNumber: helpers.phone(12), fullName: 'Ayesha Khan' },
    }));
    expect(first.body.data.patient.patientCode).toBe('SKN-000001');
    const blocked = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Hamza Khan', cnic: '', gender: 'Male', contactNumber: helpers.phone(12) },
    }));
    expect(blocked.status).toBe(409);
    expect(blocked.body.errors.code).toBe('PHONE_CONFLICT');
    expect(blocked.body.errors.phoneConflicts[0].fullName).toBe('Ayesha Khan');
    const family = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      acknowledgePhoneConflict: true,
      householdPatientId: first.body.data.patient.id,
      patient: { fullName: 'Hamza Khan', cnic: '', gender: 'Male', contactNumber: helpers.phone(12) },
    }));
    expect(family.status).toBe(201);
    expect(family.body.data.patient.patientCode).toBe('SKN-000001.1');
    expect(family.body.data.patient.id).not.toBe(first.body.data.patient.id);
  });

  it('does not treat a shared phone number as the same person', async () => {
    await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const blocked = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Hamza Khan', cnic: helpers.cnic(8), gender: 'Male', contactNumber: '03001234567' },
    }));
    expect(blocked.status).toBe(409);
    expect(blocked.body.errors.code).toBe('PHONE_CONFLICT');
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      acknowledgePhoneConflict: true,
      patient: { fullName: 'Hamza Khan', cnic: helpers.cnic(8), gender: 'Male', contactNumber: '03001234567' },
    }));
    expect(created.status).toBe(201);
    expect(created.body.data.patient.patientCode).toBe('SKN-000002');
  });

  it('attaches when the CNIC matches even if the name differs', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const blocked = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Sara Khan' },
    }));
    expect(blocked.status).toBe(409);
    expect(blocked.body.errors.code).toBe('EXISTING_PATIENT');
    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      mode: 'attach',
      existingPatientId: first.body.data.patient.id,
      patient: { fullName: 'Sara Khan' },
    }));
    expect(second.status).toBe(201);
    expect(second.body.data.returningPatient).toBe(true);
    expect(second.body.data.patient.patientCode).toBe('SKN-000001');
    expect(second.body.data.patient.fullName).toBe('Sara Khan');
    expect(first.body.data.patient.patientCode).toBe('SKN-000001');
  });

  it('can register a matching patient as a new record when asked', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { cnic: '', contactNumber: helpers.phone(21), fullName: 'Repeat Patient' },
    }));
    const blocked = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { cnic: '', contactNumber: helpers.phone(21), fullName: 'Repeat Patient' },
    }));
    expect(blocked.status).toBe(409);
    expect(blocked.body.errors.code).toBe('EXISTING_PATIENT');
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      acknowledgeExistingMatch: true,
      patient: { cnic: '', contactNumber: helpers.phone(21), fullName: 'Repeat Patient' },
    }));
    expect(created.status).toBe(201);
    expect(created.body.data.returningPatient).toBe(false);
    expect(created.body.data.patient.patientCode).toBe('SKN-000002');
    expect(created.body.data.patient.id).not.toBe(first.body.data.patient.id);
  });

  it('links Skin and Surgery on the same CNIC even when the name differs', async () => {
    const skin = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const surgery = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      departmentCode: 'SURGERY',
      confirmIdentityLink: false,
      patient: { fullName: 'Different Name' },
    }));
    expect(surgery.status).toBe(201);
    expect(surgery.body.data.patient.patientCode).toBe('SRG-000001');
    expect(skin.body.data.patient.patientCode).toBe('SKN-000001');
    const detail = await request(app).get(`/api/patients/${surgery.body.data.patient.id}`).set('Authorization', `Bearer ${manager}`);
    expect(detail.body.data.linked.patientCode).toBe('SKN-000001');
  });

  it('links a verified person across departments and keeps sequences separate', async () => {
    const skin = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const surgery = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      departmentCode: 'SURGERY',
      confirmIdentityLink: true,
    }));
    expect(surgery.status).toBe(201);
    expect(surgery.body.data.patient.patientCode).toBe('SRG-000001');
    expect(skin.body.data.patient.patientCode).toBe('SKN-000001');
    const detail = await request(app).get(`/api/patients/${surgery.body.data.patient.id}`).set('Authorization', `Bearer ${manager}`);
    expect(detail.body.data.linked.patientCode).toBe('SKN-000001');
  });

  it('issues unique IDs when registrations happen together', async () => {
    const calls = await Promise.all([1, 2, 3, 4, 5].map((serial) => helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: `Patient ${serial}`, contactNumber: helpers.phone(serial), cnic: helpers.cnic(serial) },
    }))));
    expect(calls.every((res) => res.status === 201)).toBe(true);
    const codes = new Set(calls.map((res) => res.body.data.patient.patientCode));
    expect(codes.size).toBe(5);
  });

  it('accepts a typed value when it is not in the dropdown', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      departmentCode: 'SURGERY',
      patient: { nationality: 'Afghanistan', occupation: 'Pilot', city: 'Gilgit' },
      visit: { weightKg: 22.5, heightCm: 67, referredBy: 'Instagram' },
      surgeryDetails: {
        anesthesiaType: 'Local with sedation',
        diet: 'Clear liquids',
        bloodTestStatus: 'Sent out',
        locationOfSurgery: 'Ward 3',
        mri: 'Booked externally',
        followUpSessions: 18,
      },
    }));
    expect(created.status).toBe(201);
    expect(created.body.data.patient.nationality).toBe('Afghanistan');
    expect(created.body.data.patient.city).toBe('Gilgit');
    expect(created.body.data.patient.occupation).toBe('Pilot');
    expect(created.body.data.submission.heightCm).toBe(67);
    expect(created.body.data.submission.referredByLabel).toBe('Instagram');
    const detail = await request(app).get(`/api/submissions/${created.body.data.submission.id}`).set('Authorization', `Bearer ${manager}`);
    expect(detail.body.data.surgeryDetails.locationOfSurgeryLabel).toBe('Ward 3');
    expect(detail.body.data.surgeryDetails.followUpSessions).toBe(18);
  });

  it('accepts an international phone and passport, and rejects incomplete ones', async () => {
    const created = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { contactNumber: '+44 7700 900123', cnic: 'P1234567', nationality: 'United Kingdom' },
    }));
    expect(created.status).toBe(201);
    expect(created.body.data.patient.cnic).toBe('P1234567');
    const badPhone = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { contactNumber: '12345', cnic: helpers.cnic(9) },
    }));
    expect(badPhone.status).toBe(400);
    const badCnic = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { contactNumber: helpers.phone(19), cnic: '12345' },
    }));
    expect(badCnic.status).toBe(400);
  });

  it('keeps one patient when two submissions race for the same CNIC', async () => {
    const payload = helpers.intakePayload(fx);
    const [first, second] = await Promise.all([
      helpers.postIntake(app, manager, payload),
      helpers.postIntake(app, manager, payload),
    ]);
    const ok = [first, second].filter((item) => item.status === 201);
    expect(ok.length).toBeGreaterThanOrEqual(1);
    expect([first.status, second.status].every((status) => status === 201 || status === 409)).toBe(true);
    if (ok.length === 2) {
      expect(ok[0].body.data.patient.patientCode).toBe(ok[1].body.data.patient.patientCode);
    }
    const list = await request(app).get('/api/patients').set('Authorization', `Bearer ${manager}`);
    expect(list.body.items.filter((item) => item.patientCode === 'SKN-000001')).toHaveLength(1);
  });

  it('restarts patient IDs from the start after old records are deleted', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Hamza Khan', contactNumber: helpers.phone(2), cnic: helpers.cnic(2), gender: 'Male' },
    }));
    expect(first.body.data.patient.patientCode).toBe('SKN-000001');
    expect(second.body.data.patient.patientCode).toBe('SKN-000002');

    const { Patient } = await import('../src/models/Patient.js');
    const { Submission } = await import('../src/models/Submission.js');
    const { PatientIdCounter } = await import('../src/models/PatientIdCounter.js');
    await Submission.deleteMany({});
    await Patient.deleteMany({});
    await PatientIdCounter.updateOne({ departmentCode: 'SKIN' }, { $set: { sequence: 10 } });

    const restarted = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'New Patient', contactNumber: helpers.phone(3), cnic: helpers.cnic(3) },
    }));
    expect(restarted.status).toBe(201);
    expect(restarted.body.data.patient.patientCode).toBe('SKN-000001');
  });

  it('restarts dental patient IDs from the start after old records are deleted', async () => {
    const { Department } = await import('../src/models/Department.js');
    const { Procedure } = await import('../src/models/Procedure.js');
    const { PolicyNote } = await import('../src/models/PolicyNote.js');
    const { PolicyVersion } = await import('../src/models/PolicyVersion.js');
    const { POLICY_ITEMS } = await import('../src/constants/index.js');
    const dental = await Department.create({ code: 'DENTAL', name: 'Dental Department', patientIdPrefix: 'DNT' });
    fx.users.surgeryDoctor.departments = [dental._id];
    await fx.users.surgeryDoctor.save();
    const procedure = await Procedure.create({ name: 'Consultation', department: dental._id, departmentCode: 'DENTAL', provisional: true });
    const policy = await PolicyNote.create({ key: 'PATIENT_ACK_DENTAL', title: 'Dental policy acknowledgement', isActive: true });
    const version = await PolicyVersion.create({ policy: policy._id, version: 1, items: POLICY_ITEMS, createdBy: fx.users.admin._id });
    policy.currentVersion = version._id;
    await policy.save();

    const dentalPayload = (serial) => helpers.intakePayload(fx, {
      departmentCode: 'DENTAL',
      policyVersionId: String(version._id),
      patient: { fullName: `Dental ${serial}`, contactNumber: helpers.phone(20 + serial), cnic: helpers.cnic(20 + serial) },
      visit: { procedureId: String(procedure._id), doctorId: String(fx.users.surgeryDoctor._id) },
    });

    const first = await helpers.postIntake(app, manager, dentalPayload(1));
    expect(first.status).toBe(201);
    expect(first.body.data.patient.patientCode).toBe('DNT-000001');

    const { Patient } = await import('../src/models/Patient.js');
    const { Submission } = await import('../src/models/Submission.js');
    const { PatientIdCounter } = await import('../src/models/PatientIdCounter.js');
    await Submission.deleteMany({ departmentCode: 'DENTAL' });
    await Patient.deleteMany({ departmentCode: 'DENTAL' });
    await PatientIdCounter.updateOne({ departmentCode: 'DENTAL' }, { $set: { sequence: 10 } }, { upsert: true });

    const restarted = await helpers.postIntake(app, manager, dentalPayload(2));
    expect(restarted.status).toBe(201);
    expect(restarted.body.data.patient.patientCode).toBe('DNT-000001');
  });

  it('continues after the highest remaining ID when earlier records are deleted', async () => {
    const first = await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Hamza Khan', contactNumber: helpers.phone(2), cnic: helpers.cnic(2), gender: 'Male' },
    }));
    expect(first.body.data.patient.patientCode).toBe('SKN-000001');
    expect(second.body.data.patient.patientCode).toBe('SKN-000002');

    const { Patient } = await import('../src/models/Patient.js');
    const { Submission } = await import('../src/models/Submission.js');
    await Submission.deleteMany({ patientCode: 'SKN-000001' });
    await Patient.deleteMany({ patientCode: 'SKN-000001' });

    const next = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'New Patient', contactNumber: helpers.phone(3), cnic: helpers.cnic(3) },
    }));
    expect(next.status).toBe(201);
    expect(next.body.data.patient.patientCode).toBe('SKN-000003');
  });

  it('keeps later IDs only while those earlier records still exist', async () => {
    await helpers.postIntake(app, manager, helpers.intakePayload(fx));
    const second = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'Hamza Khan', contactNumber: helpers.phone(2), cnic: helpers.cnic(2), gender: 'Male' },
    }));
    expect(second.body.data.patient.patientCode).toBe('SKN-000002');

    const third = await helpers.postIntake(app, manager, helpers.intakePayload(fx, {
      patient: { fullName: 'New Patient', contactNumber: helpers.phone(3), cnic: helpers.cnic(3) },
    }));
    expect(third.status).toBe(201);
    expect(third.body.data.patient.patientCode).toBe('SKN-000003');
  });
});
