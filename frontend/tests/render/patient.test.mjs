// patient render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, clickButton, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CONVERSATIONS } from './helpers/fixtures/ai.mjs';
import { ENCOUNTERS, LABS, PATIENT, PATIENT_DIAGNOSES, PRESCRIPTIONS, SUMMARY } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { PATIENT_IDS, PATIENT_TAB_FIXTURE, PATIENT_WRITER, PRINT_BUTTON_FIXTURE } from './helpers/fixtures/patient.mjs';
import { CLIN_ADMIN, DOCTOR, NO_PATIENT_READ, NURSE, PATIENT_NURSE } from './helpers/fixtures/staff.mjs';

const i18n = await import(JS + 'i18n.js');
const ui = await import(JS + 'ui.js');

await check('patient detail renders demographics, summary, labs, prescriptions', async () => {
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'lab-trends-region', 'labs-region', 'prescriptions-region', 'encounters-region', ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  assertContains(textOf(document.getElementById('patient-heading')), 'Ann Test', 'heading not set');
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  const trendsHost = document.getElementById('lab-trends-region');
  const trends = textOf(trendsHost);
  assert(!trends.includes('Lab Results Summary'), 'removed lab summary heading must not render');
  assert(!trends.includes('One chart per test'), 'removed lab summary subtitle must not render');
  assertContains(trends, 'Haemoglobin (HGB) trend values', 'lab trend hidden table missing');
  assertContains(trends, 'Fasting glucose (GLU) trend values', 'second lab trend hidden table missing');
  assertContains(trends, 'Target: 12\u201317 g/dL', 'reference target missing');
  assertContains(trends, 'Target: 70\u201399 mg/dL', 'second reference target missing');
  assertContains(trends, '13.5', 'lab value label missing');
  assertContains(trends, '92', 'second lab value label missing');
  assertEqualLocal(trendsHost.querySelectorAll('.lab-chart').length, 2, 'expected one chart card per test');
  assertEqualLocal(trendsHost.querySelectorAll('.chart-range-band').length, 2, 'expected a reference band per chart');
  assert(trendsHost.querySelectorAll('.lab-chart__value').length >= 4, 'value labels must render beside points');
  const header = textOf(document.getElementById('demographics-region'));
  assertContains(header, 'MRN-0001', 'MRN missing');
  assertEqualLocal(
    document.getElementById('demographics-region').querySelectorAll('.badge').length,
    0,
    'no data-origin badge may render in the patient header',
  );
  assertContains(header, ui.formatDate('1980-05-04'), 'birth date not formatted');

  const summary = textOf(document.getElementById('summary-region'));
  assertContains(summary, 'Amoxicillin (500 mg, Oral)', 'active medication missing');
  assertContains(summary, 'No diagnoses recorded.', 'diagnosis empty state missing');

  const encounters = textOf(document.getElementById('encounters-region'));
  assertContains(encounters, 'Routine follow-up.', 'encounter missing');
  assertContains(encounters, 'office_visit', 'encounter type badge missing');

  const labs = textOf(document.getElementById('labs-region'));
  assertContains(labs, 'Haemoglobin', 'lab name missing');
  assertContains(labs, '13.5', 'lab value missing');
  assertContains(labs, 'g/dL', 'lab unit missing');
  assertContains(labs, '12.0\u201317.0', 'reference range missing');
  assertContains(labs, ui.formatDate('2026-09-14'), 'collected date missing');

  await document.getElementById('tab-prescriptions').dispatch('click');
  await settle();
  const rx = textOf(document.getElementById('prescriptions-region'));
  assertContains(rx, 'Amoxicillin', 'medication missing');
  assertContains(rx, '500 mg', 'dose missing');
  assertContains(rx, 'Oral', 'route missing');
  assertContains(rx, 'Three times daily', 'frequency missing');
});

await check('patient English view localizes seeded Bulgarian clinical vocabulary', async () => {
  const previousLanguage = i18n.getLanguage();
  i18n.setLanguage('en');
  try {
    const bgSummary = {
      ...SUMMARY,
      latest_labs: [
        { test_name: 'Калий (K)', value_num: '5.68', unit: 'mmol/L', collected_at: '2026-10-07' },
      ],
      active_prescriptions: [
        {
          medication_name: 'Амлодипин',
          dose_amount: '10',
          dose_unit: 'mg',
          route: 'перорално',
          frequency: 'веднъж дневно',
        },
      ],
      diagnoses: [
        { id: 'dx-bg', code: 'N18.3', name: 'Хронична бъбречна болест, стадий 3', status: 'active' },
      ],
      encounters: [
        {
          id: 'e-bg',
          encounter_type: 'chronic disease review',
          occurred_at: '2026-10-07',
          summary: 'Контрол на хронично заболяване — преглед на медикаментите.',
        },
      ],
      medication_responses: [
        {
          medication: 'Амлодипин',
          trend: 'improved',
          metric_name: 'Systolic blood pressure',
          baseline: { value: 159 },
          current: { value: 134 },
          unit: 'mmHg',
        },
      ],
    };
    const bgLabs = {
      ...LABS,
      items: [{ ...LABS.items[0], test_name: 'Калий (K)', test_code: 'K', unit: 'mmol/L' }],
    };
    const bgRx = {
      ...PRESCRIPTIONS,
      items: [{
        ...PRESCRIPTIONS.items[0],
        medication_name: 'Амлодипин',
        route: 'перорално',
        frequency: 'веднъж дневно',
      }],
    };
    globalThis.fetch = makeFetch({
      patient: PATIENT,
      summary: bgSummary,
      labs: bgLabs,
      prescriptions: bgRx,
    });
    const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();

    const summary = textOf(document.getElementById('summary-region'));
    assertContains(summary, 'Amlodipine', 'English summary medication missing');
    assertContains(summary, 'Potassium (K)', 'English summary lab missing');
    assertContains(summary, 'Chronic kidney disease, stage 3', 'English diagnosis missing');
    assert(!summary.includes('Амлодипин') && !summary.includes('Калий (K)'), 'Bulgarian clinical text leaked into English summary');
    const encounters = textOf(document.getElementById('encounters-region'));
    assertContains(encounters, 'Chronic disease review — medication review.', 'English encounter summary missing');

    await document.getElementById('tab-labs').dispatch('click');
    await settle();
    assertContains(textOf(document.getElementById('labs-region')), 'Potassium (K)', 'English lab table missing');
    assert(!textOf(document.getElementById('labs-region')).includes('Калий (K)'), 'Bulgarian lab name leaked into English labs');

    await document.getElementById('tab-prescriptions').dispatch('click');
    await settle();
    const rx = textOf(document.getElementById('prescriptions-region'));
    assertContains(rx, 'Amlodipine', 'English medication row missing');
    assertContains(rx, 'oral', 'English route missing');
    assertContains(rx, 'once daily', 'English frequency missing');
    assert(!rx.includes('перорално') && !rx.includes('веднъж дневно'), 'Bulgarian directions leaked into English prescriptions');

    i18n.setLanguage('bg');
    i18n.applyLanguage(document.body);
    await settle();
    assertContains(textOf(document.getElementById('prescriptions-region')), 'Амлодипин', 'Bulgarian medication not restored');
    assertContains(textOf(document.getElementById('labs-region')), 'Калий (K)', 'Bulgarian lab name not restored');
  } finally {
    i18n.setLanguage(previousLanguage);
  }
});

await check('patient lab statuses and pagination summary localize in Bulgarian', async () => {
  const previousLanguage = i18n.getLanguage();
  try {
    i18n.setLanguage('en');
    const labs = {
      items: [
        { ...LABS.items[0], id: 'l1', status: 'final' },
        { ...LABS.items[0], id: 'l2', status: 'preliminary' },
      ],
      total: 31,
      limit: 20,
      offset: 0,
    };
    globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs, prescriptions: PRESCRIPTIONS });
    const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();

    await document.getElementById('tab-labs').dispatch('click');
    await settle();
    const en = textOf(document.getElementById('labs-region'));
    assertContains(en, 'Final', 'English final lab status missing');
    assertContains(en, 'Preliminary', 'English preliminary lab status missing');
    assertContains(en, 'Showing 1\u20132 of 31 lab results', 'English lab pagination summary missing');

    i18n.setLanguage('bg');
    i18n.applyLanguage(document.body);
    await settle();
    const bg = textOf(document.getElementById('labs-region'));
    assertContains(bg, 'Окончателен', 'Bulgarian final lab status missing');
    assertContains(bg, 'Предварителен', 'Bulgarian preliminary lab status missing');
    assertContains(bg, 'Показани 1\u20132 от 31 лабораторни резултати', 'Bulgarian lab pagination summary missing');
  } finally {
    i18n.setLanguage(previousLanguage);
  }
});

await check('patient diagnosis block shows ICD-10 codes and gates assignment by role', async () => {
  const summaryWithDiagnoses = { ...SUMMARY, diagnoses: PATIENT_DIAGNOSES.items };

  globalThis.fetch = makeFetch({
    me: PATIENT_WRITER,
    patient: PATIENT,
    summary: summaryWithDiagnoses,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  let document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const doctorSummary = document.getElementById('summary-region');
  const doctorText = textOf(doctorSummary);
  assertContains(doctorText, 'Diagnoses and ICD-10', 'diagnosis block missing');
  assertContains(doctorText, 'I10', 'ICD-10 code missing');
  assertContains(doctorText, 'Essential (primary) hypertension', 'ICD-10 description missing');
  const doctorButtons = doctorSummary.querySelectorAll('button').map(textOf);
  assert(
    doctorButtons.some((label) => label === 'Change ICD-10 code'),
    'a patient:write account must get the code-assignment action',
  );

  globalThis.fetch = makeFetch({
    me: PATIENT_NURSE,
    patient: PATIENT,
    summary: summaryWithDiagnoses,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  const nurseSummary = document.getElementById('summary-region');
  assertContains(textOf(nurseSummary), 'I10', 'nurse must still see the recorded code');
  const nurseButtons = nurseSummary.querySelectorAll('button').map(textOf);
  assert(
    !nurseButtons.some((label) => label === 'Change ICD-10 code' || label === 'Assign ICD-10 code'),
    'a read-only nurse must not get the code-assignment action',
  );
});

await check('patient summary shows last visit, vitals and treatment response; Outcomes tab charts them', async () => {
  const enrichedSummary = {
    ...SUMMARY,
    last_visit: {
      id: 'e1',
      occurred_at: '2026-09-14T09:30:00Z',
      encounter_type: 'office_visit',
      summary: 'Routine follow-up.',
      weight_kg: '70.50',
      height_cm: '165.00',
      systolic_bp: 128,
      diastolic_bp: 78,
      heart_rate: 72,
    },
    visit_count: 6,
    vitals: {
      weight_kg: '70.50',
      height_cm: '165.00',
      measured_at: '2026-09-14T09:30:00Z',
      systolic_bp: 128,
      diastolic_bp: 78,
      heart_rate: 72,
      oxygen_saturation: 98,
    },
    medication_responses: [{
      prescription_id: 'rx1',
      medication: 'Metformin',
      status: 'active',
      started_on: '2026-02-10',
      metric_code: 'HBA1C',
      metric_name: 'HbA1c',
      unit: '%',
      baseline: { measured_at: '2026-01-18T08:00:00Z', value: '9.4' },
      follow_up: { measured_at: '2026-06-02T08:00:00Z', value: '7.2' },
      current: { measured_at: '2026-10-14T08:00:00Z', value: '7.0' },
      delta: '-2.4',
      trend: 'improved',
      points: [
        { measured_at: '2026-01-18T08:00:00Z', value: '9.4' },
        { measured_at: '2026-06-02T08:00:00Z', value: '7.2' },
        { measured_at: '2026-10-14T08:00:00Z', value: '7.0' },
      ],
    }],
  };
  const outcomeEncounters = {
    items: [
      { ...ENCOUNTERS.items[0], systolic_bp: 128, diastolic_bp: 78, heart_rate: 72 },
      { id: 'e2', patient_id: 'p1', occurred_at: '2026-06-02T09:00:00Z', encounter_type: 'chronic disease review', summary: 'Review.', weight_kg: '73.00', systolic_bp: 146, diastolic_bp: 92, heart_rate: 80 },
      { id: 'e3', patient_id: 'p1', occurred_at: '2026-02-10T09:00:00Z', encounter_type: 'chronic disease review', summary: 'Baseline.', weight_kg: '75.00', systolic_bp: 158, diastolic_bp: 98, heart_rate: 84 },
    ],
    total: 3,
    limit: 100,
    offset: 0,
  };
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: enrichedSummary,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    encounters: outcomeEncounters,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const summary = textOf(document.getElementById('summary-region'));
  assertContains(summary, 'Last visit', 'last visit block missing');
  assertContains(summary, '128/78', 'BP summary missing');
  assertContains(summary, 'Metformin', 'treatment response missing');
  assertContains(summary, 'HbA1c: 9.4', 'baseline value missing');
  assertContains(summary, 'Improved', 'trend label missing');

  await document.getElementById('tab-outcomes').dispatch('click');
  await settle();
  const outcomes = textOf(document.getElementById('outcomes-region'));
  assertContains(outcomes, 'Blood pressure', 'BP chart missing');
  assertContains(outcomes, 'Weight', 'weight chart missing');
  assertContains(outcomes, 'Medication response', 'response section missing');
  assertContains(outcomes, 'Recent visits', 'visit history missing');
  assertContains(outcomes, '158/98', 'BP visit reading missing');
  assert(document.getElementById('outcomes-region').querySelectorAll('.chart').length >= 2, 'vitals charts missing');
});

await check('patient detail isolates a 403 lab section from the rest', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: { status: 403 },
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'labs-region', 'prescriptions-region', 'encounters-region', ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('labs-region')), 'You do not have permission', '403 copy missing');
  await document.getElementById('tab-prescriptions').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('prescriptions-region')), 'Amoxicillin', 'prescriptions should still render');
});

await check('admin removes a patient while doctor and nurse do not get the control', async () => {
  const deletions = [];
  const routes = [{
    method: 'DELETE',
    match: '/api/v1/patients/p1',
    response: () => {
      deletions.push('p1');
      return { status: 204, ok: true };
    },
  }];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const remove = document.getElementById('remove-patient');
  assertEqualLocal(remove.hidden, false, 'admin must see Remove patient');
  remove.dispatch('click', {});
  await settle(30);
  assertContains(textOf(document.getElementById('app-dialog-body')), 'will disappear from search', 'remove confirmation missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Remove patient');
  await settle(60);
  assertEqualLocal(deletions.length, 1, 'DELETE patient request missing');
  assertEqualLocal(globalThis.location.redirectedTo, 'patients.html', 'admin must return to the patient list');

  for (const user of [DOCTOR, NURSE]) {
    globalThis.fetch = makeFetch({
      me: user,
      patient: PATIENT,
      summary: SUMMARY,
      labs: LABS,
      prescriptions: PRESCRIPTIONS,
    });
    const other = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();
    assertEqualLocal(other.getElementById('remove-patient').hidden, true, `${user.roles[0]} must not see Remove patient`);
  }
});

await check('patient hidden tabs defer their data requests until opened', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    ...PATIENT_TAB_FIXTURE,
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const called = (fragment) => calls.some((call) => call.url.includes(fragment));
  assert(!called('/labs'), 'labs must not be fetched before the Labs tab opens');
  assert(!called('/prescriptions'), 'prescriptions must not be fetched before the Prescriptions tab opens');
  assert(!called('/ai/conversations'), 'AI history must not be fetched before the AI Patient tab opens');
  assert(!called('/encounters'), 'outcomes must not be fetched before the Outcomes tab opens');

  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  assert(called('/labs'), 'Labs tab must fetch the lab table');
  assert(called('/labs/trends'), 'Labs tab must fetch the trend chart');

  await document.getElementById('tab-prescriptions').dispatch('click');
  await settle();
  assert(called('/prescriptions'), 'Prescriptions tab must fetch on first open');

  await document.getElementById('tab-outcomes').dispatch('click');
  await settle();
  assert(called('/summary'), 'Outcomes tab must reuse the summary response data');
  assert(called('/encounters'), 'Outcomes tab must fetch encounter vitals on first open');

  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  assert(called('/ai/conversations'), 'AI Patient tab must fetch patient-filtered history on first open');
});

await check('print action prepares a complete record without opening any tab', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: {
      ...LABS,
      items: [
        ...LABS.items,
        {
          id: 'l2',
          test_code: 'GLU',
          test_name: 'Fasting glucose',
          value_num: '104.0',
          unit: 'mg/dL',
          ref_low: '70.0',
          ref_high: '99.0',
          status: 'final',
          collected_at: '2026-08-01T07:30:00Z',
        },
      ],
      total: 2,
    },
    prescriptions: PRESCRIPTIONS,
    encounters: ENCOUNTERS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE]);
  globalThis.location.search = '?id=p1';
  const previousPrint = globalThis.print;
  let printed = 0;
  globalThis.print = () => { printed += 1; };

  await freshPage('patient.js');
  await settle();

  const button = document.getElementById('print-patient-record');
  assert(button, 'print button missing');
  assertEqualLocal(button.tagName, 'BUTTON', 'print action must be a real button');
  assertEqualLocal(button.getAttribute('type'), 'button', 'print action must not submit');
  assertEqualLocal(button.getAttribute('aria-describedby'), 'print-status', 'print action must describe its status');
  assert(!button.hidden, 'print button must be visible with patient:read');
  assert(!calls.some((call) => call.url.includes('/encounters')), 'print data must not load before the click');

  await button.dispatch('click');
  for (let attempt = 0; attempt < 50 && printed === 0; attempt += 1) {
    await settle(10);
  }
  assertEqualLocal(printed, 1, 'native print must be called once');

  const report = textOf(document.getElementById('print-record'));
  for (const expected of [
    'Patient Medical Record',
    'Ann Test',
    'MRN-0001',
    'Patient Information',
    'Patient Summary',
    'Diagnoses and ICD-10 Codes',
    'Essential (primary) hypertension',
    'Encounter History',
    'Laboratory Results',
    'Prescriptions',
    'Routine follow-up.',
    'Haemoglobin',
    'HIGH \u2191',
    'Amoxicillin',
  ]) {
    assertContains(report, expected, `print report missing ${expected}`);
  }
  assertContains(textOf(document.getElementById('print-status')), 'Print dialog opened', 'print status missing');

  if (previousPrint === undefined) delete globalThis.print;
  else globalThis.print = previousPrint;
});

await check('print failure names the failed section and never opens print', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: { status: 500 },
    prescriptions: PRESCRIPTIONS,
    encounters: ENCOUNTERS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE]);
  globalThis.location.search = '?id=p1';
  const previousPrint = globalThis.print;
  let printed = 0;
  globalThis.print = () => { printed += 1; };

  await freshPage('patient.js');
  await settle();
  await document.getElementById('print-patient-record').dispatch('click');
  for (let attempt = 0; attempt < 30; attempt += 1) {
    if (textOf(document.getElementById('print-status')).includes('laboratory results')) break;
    await settle(10);
  }

  assertEqualLocal(printed, 0, 'print must not open when a section fails');
  const status = textOf(document.getElementById('print-status'));
  assertContains(status, 'laboratory results', 'failed section must be named');
  assertContains(status, 'not printed', 'failure must state the report was not printed');
  assertContains(status, 'Retry', 'failure must offer retry');

  if (previousPrint === undefined) delete globalThis.print;
  else globalThis.print = previousPrint;
});

await check('print action is hidden without patient:read', async () => {
  globalThis.fetch = makeFetch({
    me: NO_PATIENT_READ,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    encounters: ENCOUNTERS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  assertEqualLocal(document.getElementById('print-patient-record').hidden, true, 'print must be hidden without patient:read');
});

await check('patient detail shows friendly state without an id', async () => {
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'labs-region', 'prescriptions-region', 'encounters-region']);
  globalThis.location.search = '';
  await freshPage('patient.js');
  await settle();
  assertContains(textOf(document.getElementById('page-body')), 'No patient selected', 'missing-id copy');
});

await check('patient header renders the avatar initials and copies the MRN', async () => {
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const header = textOf(document.getElementById('demographics-region'));
  assertEqualLocal(
    document.getElementById('demographics-region').querySelectorAll('.badge').length,
    0,
    'no data-origin badge may render in the patient header',
  );
  assertContains(header, 'MRN: MRN-0001', 'MRN missing');
  assertContains(header, ui.formatDate('1980-05-04'), 'birth date not shown in the header meta line');
  assertEqualLocal(textOf(document.getElementById('patient-avatar')), 'AT', 'avatar initials wrong');
  assertContains(textOf(document.getElementById('patient-heading')), 'Ann Test', 'heading not set');

  const copied = [];
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    configurable: true,
  });
  await clickButton(document.getElementById('demographics-region'), 'Copy MRN');
  await settle();
  assertEqualLocal(copied[0], 'MRN-0001', 'copy button did not copy the MRN');
  assertContains(textOf(document.getElementById('demographics-region')), 'copied to the clipboard', 'copy feedback missing');
});

await check('patient record tabs switch panels with the ARIA tabs pattern', async () => {
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    {
      id: 'patient-tabs',
      class: 'tabs',
      attrs: { role: 'tablist' },
      children: [
        {
          id: 'tab-summary',
          tag: 'button',
          class: 'tab is-active',
          attrs: { role: 'tab', 'aria-controls': 'panel-summary', 'aria-selected': 'true' },
          text: 'Summary',
        },
        {
          id: 'tab-labs',
          tag: 'button',
          class: 'tab',
          attrs: { role: 'tab', 'aria-controls': 'panel-labs', 'aria-selected': 'false', tabindex: '-1' },
          text: 'Labs',
        },
        {
          id: 'tab-ai-patient',
          tag: 'button',
          class: 'tab',
          attrs: { role: 'tab', 'aria-controls': 'panel-ai-patient', 'aria-selected': 'false', tabindex: '-1' },
          text: 'AI Patient',
        },
      ],
    },
    { id: 'panel-summary', class: 'tab-panel', attrs: { role: 'tabpanel' } },
    { id: 'panel-labs', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
    { id: 'panel-ai-patient', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const summaryPanel = document.getElementById('panel-summary');
  const labsPanel = document.getElementById('panel-labs');
  const aiPanel = document.getElementById('panel-ai-patient');
  assertEqualLocal(summaryPanel.hidden, false, 'summary panel must start visible');
  assertEqualLocal(labsPanel.hidden, true, 'labs panel must start hidden');
  assertEqualLocal(aiPanel.hidden, true, 'AI Patient panel must start hidden');
  assertContains(
    textOf(document.getElementById('ai-patient-context')),
    'About: Ann Test \u00b7 MRN MRN-0001',
    'AI Patient must show the patient context',
  );

  await document.getElementById('tab-labs').dispatch('click');
  assertEqualLocal(labsPanel.hidden, false, 'labs panel must show after clicking its tab');
  assertEqualLocal(summaryPanel.hidden, true, 'summary panel must hide after switching');
  assertEqualLocal(document.getElementById('tab-labs').getAttribute('aria-selected'), 'true', 'aria-selected not set on the new tab');
  assertEqualLocal(document.getElementById('tab-summary').getAttribute('aria-selected'), 'false', 'aria-selected not cleared on the old tab');

  await document.getElementById('tab-ai-patient').dispatch('click');
  assertEqualLocal(aiPanel.hidden, false, 'AI Patient panel must show after clicking its tab');
  assertEqualLocal(labsPanel.hidden, true, 'labs panel must hide after switching to AI Patient');
  assertEqualLocal(document.getElementById('tab-ai-patient').getAttribute('aria-selected'), 'true', 'AI Patient tab must be selected');

  await document.getElementById('tab-ai-patient').dispatch('keydown', { key: 'ArrowLeft' });
  assertEqualLocal(labsPanel.hidden, false, 'arrow key must move selection back to the labs tab');
  assertEqualLocal(aiPanel.hidden, true, 'AI Patient panel must hide after arrow-key navigation');
});

await check('patient labs show previous deltas and apply abnormal/date filters', async () => {
  const calls = [];
  const labs = {
    items: [
      {
        id: 'lab-k1',
        patient_id: 'p1',
        test_code: 'K',
        test_name: 'Potassium',
        value_num: '5.800',
        unit: 'mmol/L',
        ref_low: '3.500',
        ref_high: '5.100',
        status: 'final',
        collected_at: '2026-10-10T08:00:00Z',
        flag: 'high',
        previous_value_num: '4.200',
        previous_collected_at: '2026-09-01T08:00:00Z',
        change_abs: '1.600',
        change_pct: '38.10',
      },
      {
        id: 'lab-k2',
        patient_id: 'p1',
        test_code: 'K',
        test_name: 'Potassium',
        value_num: '4.200',
        unit: 'mmol/L',
        ref_low: '3.500',
        ref_high: '5.100',
        status: 'final',
        collected_at: '2026-09-01T08:00:00Z',
        flag: 'normal',
        previous_value_num: null,
        previous_collected_at: null,
        change_abs: null,
        change_pct: null,
      },
    ],
    total: 2,
    limit: 20,
    offset: 0,
  };
  globalThis.fetch = makeFetch({ calls, patient: PATIENT, summary: SUMMARY, labs, prescriptions: PRESCRIPTIONS });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    ...PATIENT_TAB_FIXTURE,
    { id: 'labs-abnormal-only', tag: 'input' },
    { id: 'labs-from-date', tag: 'input' },
    { id: 'labs-to-date', tag: 'input' },
    { id: 'labs-filters-clear', tag: 'button' },
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-labs').dispatch('click');
  await settle();

  const region = document.getElementById('labs-region');
  const text = textOf(region);
  assertContains(text, 'Change', 'change column missing');
  assertContains(text, 'Prev 4.2', 'previous value missing from delta cell');
  assertContains(text, '+1.6 (+38.1%) ↑', 'absolute/percent delta and direction missing');
  assertContains(text, 'No previous result', 'missing previous-result fallback missing');

  const latestLabsUrl = () => calls.filter((call) => call.url.includes('/patients/p1/labs?')).pop()?.url || '';
  const abnormal = document.getElementById('labs-abnormal-only');
  abnormal.checked = true;
  await abnormal.dispatch('change');
  await settle();
  assertContains(latestLabsUrl(), 'abnormal_only=true', 'abnormal-only toggle must be sent to the API');
  assertContains(latestLabsUrl(), 'offset=0', 'filter change must reset to the first page');

  const fromDate = document.getElementById('labs-from-date');
  const toDate = document.getElementById('labs-to-date');
  fromDate.value = '2026-10-01';
  toDate.value = '2026-10-02';
  await fromDate.dispatch('change');
  await settle();
  assertContains(latestLabsUrl(), 'from_date=2026-10-01', 'from date filter missing from request');
  assertContains(latestLabsUrl(), 'to_date=2026-10-02', 'to date filter missing from request');

  await document.getElementById('labs-filters-clear').dispatch('click');
  await settle();
  assertEqualLocal(abnormal.checked, false, 'clear must uncheck abnormal-only');
  assertEqualLocal(fromDate.value, '', 'clear must reset from date');
  assertEqualLocal(toDate.value, '', 'clear must reset to date');
  const clearedUrl = latestLabsUrl();
  assert(!clearedUrl.includes('abnormal_only'), 'cleared filters must omit abnormal_only');
  assert(!clearedUrl.includes('from_date'), 'cleared filters must omit from_date');
  assert(!clearedUrl.includes('to_date'), 'cleared filters must omit to_date');
});

await check('patient Follow-ups tab lists records, updates status and creates a new follow-up', async () => {
  const calls = [];
  let items = [
    {
      id: 'fu-1',
      patient_id: 'p1',
      encounter_id: null,
      reason: 'Review potassium in two weeks',
      due_date: '2026-10-20',
      status: 'due',
      overdue: false,
      created_by: 'u1',
      completed_at: null,
      created_at: '2026-10-01T08:00:00Z',
      updated_at: '2026-10-01T08:00:00Z',
    },
  ];
  let nextId = 1;
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/patients/p1/follow-ups',
      response: () => ({ items: items.slice(), total: items.length, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: '/api/v1/patients/p1/follow-ups',
      response: ({ body }) => {
        const row = {
          id: `fu-new-${nextId += 1}`,
          patient_id: 'p1',
          encounter_id: null,
          reason: body.reason,
          due_date: body.due_date,
          status: 'due',
          overdue: false,
          created_by: 'u1',
          completed_at: null,
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        };
        items = [row, ...items];
        return { status: 201, ok: true, body: row };
      },
    },
    {
      method: 'PATCH',
      match: /\/api\/v1\/patients\/p1\/follow-ups\/[^/]+$/,
      response: ({ body, path }) => {
        const id = path.split('/').pop();
        items = items.map((item) => (
          item.id === id
            ? {
                ...item,
                status: body.status,
                completed_at: body.status === 'completed' ? new Date().toISOString() : null,
              }
            : item
        ));
        return { status: 200, ok: true, body: items.find((item) => item.id === id) };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: PATIENT_WRITER,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    routes,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    ...PATIENT_TAB_FIXTURE,
    { id: 'followup-form', tag: 'form' },
    { id: 'followup-reason', tag: 'input' },
    { id: 'followup-due-date', tag: 'input' },
    { id: 'followup-submit', tag: 'button' },
    { id: 'followup-error', tag: 'p', attrs: { hidden: '' } },
    { id: 'followups-status', tag: 'p' },
    { id: 'followups-region', tag: 'div' },
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const form = document.getElementById('followup-form');
  assertEqualLocal(form.hidden, false, 'followup:write must see the follow-up form');
  await document.getElementById('tab-followups').dispatch('click');
  await settle();
  const region = document.getElementById('followups-region');
  assertContains(textOf(region), 'Review potassium in two weeks', 'recorded follow-up missing');
  assertContains(textOf(region), 'Mark completed', 'follow-up action missing');

  await clickButton(region, 'Mark completed');
  await settle();
  const patch = calls.find((call) => (call.init.method || 'GET') === 'PATCH' && call.url.endsWith('/follow-ups/fu-1'));
  assert(patch, 'follow-up status update missing');
  assertEqualLocal(JSON.parse(patch.init.body).status, 'completed', 'follow-up patch status wrong');
  assertContains(textOf(region), 'Completed', 'completed status not rendered');
  assertContains(textOf(region), 'Reopen', 'terminal follow-up must offer reopen');

  const reasonInput = document.getElementById('followup-reason');
  const dueInput = document.getElementById('followup-due-date');
  reasonInput.value = 'Repeat thyroid panel';
  dueInput.value = '2026-11-15';
  await form.dispatch('submit');
  await settle();
  const post = calls.find((call) => call.url.endsWith('/patients/p1/follow-ups') && (call.init.method || 'GET') === 'POST');
  assert(post, 'follow-up creation request missing');
  assertEqualLocal(JSON.parse(post.init.body).due_date, '2026-11-15', 'follow-up due date missing');
  assertContains(textOf(region), 'Repeat thyroid panel', 'new follow-up not rendered');
  assertEqualLocal(reasonInput.value, '', 'follow-up reason must clear after save');
});

await check('patient follow-ups stay read-only without followup:write even when patient:write exists', async () => {
  let item = {
    id: 'fu-ro-1',
    patient_id: 'p1',
    encounter_id: null,
    reason: 'Read-only follow-up requirement',
    due_date: '2026-10-20',
    status: 'due',
    overdue: false,
    created_by: 'u1',
    completed_at: null,
    created_at: '2026-10-01T08:00:00Z',
    updated_at: '2026-10-01T08:00:00Z',
  };
  const routes = [{
    method: 'GET',
    match: '/api/v1/patients/p1/follow-ups',
    response: () => ({ items: [item], total: 1, limit: 100, offset: 0 }),
  }];
  const readOnlyFollowups = {
    ...PATIENT_WRITER,
    permissions: PATIENT_WRITER.permissions.filter((permission) => permission !== 'followup:write'),
  };
  globalThis.fetch = makeFetch({
    me: readOnlyFollowups,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    routes,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    ...PATIENT_TAB_FIXTURE,
    { id: 'followup-form', tag: 'form' },
    { id: 'followup-reason', tag: 'input' },
    { id: 'followup-due-date', tag: 'input' },
    { id: 'followup-submit', tag: 'button' },
    { id: 'followup-error', tag: 'p', attrs: { hidden: '' } },
    { id: 'followups-status', tag: 'p' },
    { id: 'followups-region', tag: 'div' },
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  assertEqualLocal(document.getElementById('followup-form').hidden, true, 'followup:write must gate the follow-up form');
  await document.getElementById('tab-followups').dispatch('click');
  await settle();
  const region = textOf(document.getElementById('followups-region'));
  assertContains(region, 'Read-only follow-up requirement', 'follow-ups must still be readable');
  assert(!region.includes('Mark completed'), 'read-only follow-ups must not show status actions');
});

await check('patient Timeline tab loads merged events, filters and read-only note dialog', async () => {
  const calls = [];
  const timelinePage = {
    items: [
      {
        kind: 'lab',
        id: 'lab-1',
        patient_id: 'p1',
        occurred_at: '2026-10-10T08:00:00Z',
        date_precision: 'datetime',
        title: 'Potassium',
        subtitle: 'K',
        status: 'high',
        lab_test_code: 'K',
        lab_test_name: 'Potassium',
        lab_value_num: '5.800',
        lab_unit: 'mmol/L',
        lab_ref_low: '3.500',
        lab_ref_high: '5.100',
        lab_flag: 'high',
      },
      {
        kind: 'note',
        id: 'note-1',
        patient_id: 'p1',
        occurred_at: '2026-10-09T09:00:00Z',
        date_precision: 'datetime',
        title: 'progress_note',
        subtitle: 'Dr Ada Example',
        note_type: 'progress_note',
        author_display_name: 'Dr Ada Example',
      },
    ],
    total: 2,
    limit: 20,
    offset: 0,
    available_types: ['encounter', 'lab', 'prescription', 'followup', 'appointment', 'note'],
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/patients/p1/timeline',
      response: () => timelinePage,
    },
    {
      method: 'GET',
      match: '/api/v1/patients/p1/notes/note-1',
      response: {
        id: 'note-1',
        patient_id: 'p1',
        encounter_id: null,
        note_type: 'progress_note',
        symptoms: 'Synthetic symptom text',
        assessment: 'Synthetic assessment',
        proposed_plan: 'Synthetic plan',
        body: 'Synthetic note body',
        author_display_name: 'Dr Ada Example',
        created_at: '2026-10-09T09:00:00Z',
        updated_at: '2026-10-09T09:00:00Z',
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    routes,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...PATIENT_IDS,
    ...PATIENT_TAB_FIXTURE,
    { id: 'timeline-filters', tag: 'form' },
    { id: 'timeline-type', tag: 'select' },
    { id: 'timeline-from', tag: 'input' },
    { id: 'timeline-to', tag: 'input' },
    { id: 'timeline-clear', tag: 'button' },
    { id: 'timeline-status', tag: 'div' },
    { id: 'timeline-region', tag: 'div' },
    { id: 'timeline-pagination', tag: 'div' },
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  assert(!calls.some((call) => call.url.includes('/timeline')), 'timeline must load lazily on tab open');
  await document.getElementById('tab-timeline').dispatch('click');
  await settle();
  const region = document.getElementById('timeline-region');
  const text = textOf(region);
  assertContains(text, 'Potassium', 'timeline lab event missing');
  assertContains(text, 'Clinical note', 'timeline note event missing');
  assertContains(text, 'Progress note', 'note type label missing');

  assertEqualLocal(document.getElementById('timeline-apply'), null, 'timeline Apply filters button must be removed');

  document.getElementById('timeline-type').value = 'lab';
  await document.getElementById('timeline-type').dispatch('change');
  await settle();
  const timelineCall = calls.filter((call) => call.url.includes('/patients/p1/timeline')).at(-1);
  assertContains(timelineCall.url, 'types=lab', 'timeline type filter not sent dynamically');

  const beforeDates = calls.filter((call) => call.url.includes('/patients/p1/timeline')).length;
  document.getElementById('timeline-from').value = '2026-10-01';
  await document.getElementById('timeline-from').dispatch('change');
  await settle();
  const datedCall = calls.filter((call) => call.url.includes('/patients/p1/timeline')).at(-1);
  assertContains(datedCall.url, 'from_date=2026-10-01', 'timeline From date not sent dynamically');
  assertEqualLocal(calls.filter((call) => call.url.includes('/patients/p1/timeline')).length, beforeDates + 1, 'From date change must reload once');

  document.getElementById('timeline-to').value = '2026-10-02';
  await document.getElementById('timeline-to').dispatch('change');
  await settle();
  const rangeCall = calls.filter((call) => call.url.includes('/patients/p1/timeline')).at(-1);
  assertContains(rangeCall.url, 'from_date=2026-10-01', 'timeline range missing From date');
  assertContains(rangeCall.url, 'to_date=2026-10-02', 'timeline range missing To date');

  const beforeInvalid = calls.filter((call) => call.url.includes('/patients/p1/timeline')).length;
  document.getElementById('timeline-to').value = '2026-09-01';
  await document.getElementById('timeline-to').dispatch('change');
  await settle();
  assertContains(textOf(document.getElementById('timeline-status')), 'From date must be on or before To date.', 'invalid timeline range must explain the error');
  assertEqualLocal(calls.filter((call) => call.url.includes('/patients/p1/timeline')).length, beforeInvalid, 'invalid timeline range must not send a request');

  await document.getElementById('timeline-clear').dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('timeline-from').value, '', 'Clear filters must reset From date');
  assertEqualLocal(document.getElementById('timeline-to').value, '', 'Clear filters must reset To date');
  assertEqualLocal(document.getElementById('timeline-type').value, '', 'Clear filters must reset event type');
  assertEqualLocal(textOf(document.getElementById('timeline-status')), '', 'Clear filters must clear the range error');
  const clearedCall = calls.filter((call) => call.url.includes('/patients/p1/timeline')).at(-1);
  assert(!clearedCall.url.includes('types='), 'cleared timeline request must drop type filter');
  assert(!clearedCall.url.includes('from_date='), 'cleared timeline request must drop From date');
  assert(!clearedCall.url.includes('to_date='), 'cleared timeline request must drop To date');

  await clickButton(region, 'Open note');
  await settle();
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Synthetic symptom text', 'note detail missing');
  assert(calls.some((call) => call.url.endsWith('/patients/p1/notes/note-1')), 'note detail endpoint not called');
  await clickButton(document.getElementById('app-dialog-actions'), 'Close');
});

report();
