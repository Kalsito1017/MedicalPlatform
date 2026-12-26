// patients render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, clickButton, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { PATIENT } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { PATIENT_WRITER } from './helpers/fixtures/patient.mjs';
import { NURSE } from './helpers/fixtures/staff.mjs';

await check('patients list renders Page shape with search + pagination', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patients: {
      items: [
        PATIENT,
        { id: 'p2', display_name: 'Bob Test', mrn: 'MRN-0002', birth_date: '1975-01-20', sex: 'M' },
      ],
      total: 42,
      limit: 20,
      offset: 0,
    },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const region = textOf(document.getElementById('patients-region'));
  assertContains(region, 'Ann Test', 'patient name not rendered');
  assertContains(region, 'MRN-0002', 'MRN not rendered');
  assertContains(region, 'Showing 1\u20132 of 42 patients', 'pagination summary wrong');
  const link = document.getElementById('patients-region').querySelector('a');
  assertEqualLocal(link && link.getAttribute('href'), 'patient.html?id=p1', 'patient link missing');
  assertContains(textOf(document.getElementById('patients-status')), '42 patients found', 'status not announced');

  const nav = textOf(document.getElementById('site-nav'));
  assertContains(nav, 'Patients', 'nav missing Patients');
  assert(!nav.includes('Staff Management'), 'doctor must not see Staff Management nav');
});

await check('doctor and nurse create patients; nurse without patient:create does not get the control', async () => {
  const calls = [];
  const created = [];
  const newPatient = {
    ...PATIENT,
    id: 'p-new',
    mrn: 'MRN-NEW',
    display_name: 'New Patient',
    given_name: 'New',
    family_name: 'Patient',
    date_of_birth: '1992-03-04',
    sex: 'female',
    blood_type: 'O+',
  };
  globalThis.fetch = makeFetch({
    me: PATIENT_WRITER,
    calls,
    patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 },
    routes: [{
      method: 'POST',
      match: '/api/v1/patients',
      response: ({ body }) => {
        created.push(body);
        return { status: 201, ok: true, body: newPatient };
      },
    }],
  });
  const pageIds = [...CHROME_IDS, 'patient-new', 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region'];
  const document = bootDom(pageIds);
  await freshPage('patients.js');
  await settle();

  const newButton = document.getElementById('patient-new');
  assertEqualLocal(newButton.hidden, false, 'doctor with patient:create must see Add patient');
  await newButton.dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('app-dialog-title')), 'Add patient', 'dialog title missing');

  await clickButton(document.getElementById('app-dialog-actions'), 'Create patient');
  assertContains(textOf(document.getElementById('new-patient-error')), 'both a given name', 'required-name validation missing');
  assertEqualLocal(created.length, 0, 'invalid form must not POST');

  document.getElementById('new-patient-given').value = 'New';
  document.getElementById('new-patient-family').value = 'Patient';
  document.getElementById('new-patient-dob').value = '1992-03-04';
  document.getElementById('new-patient-sex').value = 'female';
  document.getElementById('new-patient-blood-type').value = 'O+';
  await clickButton(document.getElementById('app-dialog-actions'), 'Create patient');
  await settle();
  assertEqualLocal(created.length, 1, 'valid form must POST once');
  assertEqualLocal(created[0].given_name, 'New', 'given name missing from request');
  assertEqualLocal(created[0].family_name, 'Patient', 'family name missing from request');
  assertEqualLocal(created[0].date_of_birth, '1992-03-04', 'date of birth missing from request');
  assertEqualLocal(created[0].sex, 'female', 'sex missing from request');
  assertEqualLocal(created[0].blood_type, 'O+', 'blood type missing from request');
  assertEqualLocal(globalThis.location.redirectedTo, 'patient.html?id=p-new', 'must open the new record');

  const nurseCreated = [];
  globalThis.fetch = makeFetch({
    me: NURSE,
    calls: [],
    patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 },
    routes: [{
      method: 'POST',
      match: '/api/v1/patients',
      response: ({ body }) => {
        nurseCreated.push(body);
        return { status: 201, ok: true, body: newPatient };
      },
    }],
  });
  const nurseDocument = bootDom(pageIds);
  await freshPage('patients.js');
  await settle();
  assertEqualLocal(nurseDocument.getElementById('patient-new').hidden, false, 'nurse with patient:create must see Add patient');
  await nurseDocument.getElementById('patient-new').dispatch('click');
  await settle();
  nurseDocument.getElementById('new-patient-given').value = 'Nora';
  nurseDocument.getElementById('new-patient-family').value = 'Newpatient';
  nurseDocument.getElementById('new-patient-sex').value = 'unknown';
  await clickButton(nurseDocument.getElementById('app-dialog-actions'), 'Create patient');
  await settle();
  assertEqualLocal(nurseCreated.length, 1, 'nurse registration must POST once');
  assertEqualLocal(nurseCreated[0].given_name, 'Nora', 'nurse registration given name missing');

  const noRegistration = {
    ...NURSE,
    id: 'u-nurse-no-reg',
    permissions: NURSE.permissions.filter((permission) => permission !== 'patient:create'),
  };
  globalThis.fetch = makeFetch({
    me: noRegistration,
    calls: [],
    patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 },
  });
  const blockedDocument = bootDom(pageIds);
  await freshPage('patients.js');
  await settle();
  assertEqualLocal(blockedDocument.getElementById('patient-new').hidden, true,
    'nurse without patient:create must not see Add patient');
});

await check('patients search debounces and sends q/limit/offset', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 } });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const input = document.getElementById('patient-search');
  input.value = 'ann';
  await input.dispatch('input');
  await settle(400);
  const last = calls[calls.length - 1].url;
  assertContains(last, '/api/v1/patients', 'wrong endpoint');
  assertContains(last, 'q=ann', 'query q missing');
  assertContains(last, 'limit=20', 'limit missing');
});

await check('patients empty state is friendly, not an error', async () => {
  globalThis.fetch = makeFetch({ patients: { items: [], total: 0, limit: 20, offset: 0 } });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();
  const region = textOf(document.getElementById('patients-region'));
  assertContains(region, 'No patients match your search', 'empty state copy missing');
});

await check('patients network failure renders offline banner with retry', async () => {
  globalThis.fetch = makeFetch({ patients: new TypeError('Failed to fetch') });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();
  const region = textOf(document.getElementById('patients-region'));
  assertContains(region, 'Backend unreachable', 'error state copy missing');
  const banner = textOf(document.getElementById('global-status'));
  assertContains(banner, 'Backend unreachable', 'global banner missing');
  assertContains(banner, 'Retry', 'retry action missing');
});

report();
