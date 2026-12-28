// analytics render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, clickButton, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { json, makeFetch } from './helpers/fetch.mjs';
import { ANALYTICS_DAYS, ANALYTICS_IDS, ANALYTICS_SUMMARY } from './helpers/fixtures/analytics.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { CLIN_ADMIN, DOCTOR, NURSE } from './helpers/fixtures/staff.mjs';

const i18n = await import(JS + 'i18n.js');

await check('analytics page renders range-aware KPIs and every aggregate section', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, analytics: ANALYTICS_SUMMARY });
  const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
  await freshPage('analytics.js');
  await settle();

  const analyticsCalls = calls.filter((call) => call.url.includes('/analytics/summary'));
  assertEqualLocal(analyticsCalls.length, 1, 'one request must feed every analytics section');
  assertContains(analyticsCalls[0].url, 'start=', 'the selected range start must be sent');
  assertContains(analyticsCalls[0].url, 'end=', 'the selected range end must be sent');

  const kpi = document.getElementById('kpi-region');
  const kpiText = textOf(kpi);
  assertContains(kpiText, 'Registered patients', 'KPI labels missing');
  assertContains(kpiText, '45', 'lifetime patient count missing');
  assertContains(kpiText, 'New patients', 'new-patient KPI missing');
  assertContains(kpiText, '8', 'new-patient count missing');
  assertContains(kpiText, '+60.0% vs the preceding 14 days', 'comparison note missing');
  assertContains(kpiText, 'Laboratory tests', 'lab KPI missing');
  assertContains(kpiText, 'Total prescriptions', 'lifetime prescription KPI missing');
  assertContains(kpiText, 'Prescriptions written', 'prescription KPI missing');
  assertContains(kpiText, 'Active prescriptions', 'active prescription KPI missing');
  assertContains(kpiText, 'Appointments', 'appointment KPI missing');
  assertContains(kpiText, 'AI requests', 'AI KPI missing');
  assertEqualLocal(kpi.querySelectorAll('.kpi-tile').length, 9, 'nine KPI tiles expected');
  assertContains(textOf(document.getElementById('analytics-generated-at')), '14 Oct 2026', 'generated-at line missing');
  assertContains(textOf(document.getElementById('analytics-period-label')), '1 Oct 2026', 'period start missing');
  assertContains(textOf(document.getElementById('analytics-period-label')), '14 Oct 2026', 'period end missing');
  assertContains(textOf(document.getElementById('analytics-period-label')), '14 days', 'period length missing');

  const patients = document.getElementById('patients-region');
  assertContains(textOf(patients), 'Encounter volume', 'encounter trend panel missing');
  assertContains(textOf(patients), 'office_visit', 'encounter type bars missing');
  assert(patients.querySelector('svg.chart'), 'encounter line chart missing');
  assertEqualLocal(patients.querySelectorAll('.chart-legend__item').length, 1, 'one encounter series expected');

  const appointments = document.getElementById('appointments-region');
  assertContains(textOf(appointments), 'Calendar utilization', 'utilization KPI missing');
  assertContains(textOf(appointments), '50.0%', 'utilization percent missing');
  assertContains(textOf(appointments), '360 booked / 720 available minutes', 'utilization denominator missing');
  assertContains(textOf(appointments), 'Appointments by status', 'status panel missing');
  assertContains(textOf(appointments), 'Analytics Probe', 'visit type bars missing');
  assertContains(textOf(appointments), 'Monday', 'weekday distribution missing');
  assertContains(textOf(appointments), '08:00', 'hour distribution missing');
  assertEqualLocal(appointments.querySelectorAll('.analytics-status-legend__item').length, 7, 'seven status categories expected');
  const statusDonut = appointments.querySelector('.analytics-status-donut');
  assert(statusDonut, 'appointment status donut missing');
  assertEqualLocal(statusDonut.getAttribute('role'), 'img', 'status donut must be exposed as an image');
  assertContains(statusDonut.getAttribute('aria-label') || '', 'Scheduled', 'status donut aria-label missing categories');
  const segments = appointments.querySelectorAll('.donut__segment');
  assert(segments.length >= 1, 'status donut segments missing');
  assertContains(segments[0].getAttribute('stroke-dasharray') || '', ' ', 'status segments must use dasharray attributes');

  const labs = document.getElementById('labs-region');
  assertContains(textOf(labs), '34.0%', 'abnormal rate missing');
  assertContains(textOf(labs), '17 of 50', 'abnormal denominator missing');
  assertContains(textOf(labs), 'Unclassified', 'classification missing');
  assertContains(textOf(labs), 'Glucose, fasting (GLU)', 'top abnormal tests missing');
  assertContains(textOf(labs), 'Document status mix', 'lab status mix missing');
  assert(labs.querySelector('svg.donut'), 'abnormal-rate donut missing');

  const prescriptions = document.getElementById('prescriptions-region');
  assertContains(textOf(prescriptions), 'Stopped / discontinued', 'discontinued label missing');
  assertContains(textOf(prescriptions), 'Lifetime prescriptions by status', 'lifetime status panel missing');
  assertContains(textOf(prescriptions), 'Completed', 'completed status missing');

  const security = document.getElementById('security-region');
  assertContains(textOf(security), 'Successful sign-ins', 'sign-in KPI missing');
  assertContains(textOf(security), 'Permission denials', 'denial KPI missing');
  assertContains(textOf(security), 'Clinical-record reads over time', 'record-read chart missing');
  assertContains(textOf(security), 'Permission denials over time', 'denial chart missing');

  const ai = document.getElementById('ai-region');
  assertContains(textOf(ai), 'MCP tool calls', 'tool panel missing');
  assertContains(textOf(ai), 'get_patient_summary', 'tool name missing');
  assertContains(textOf(ai), 'Failures', 'tool failures column missing');
  assertContains(textOf(ai), 'Not available', 'unpersisted metrics must be marked unavailable');
  assertContains(textOf(ai), 'Provider health', 'provider health panel missing');

  const quality = document.getElementById('quality-region');
  assertContains(textOf(quality), 'Lab results missing reference ranges', 'quality check missing');
  assertContains(textOf(quality), 'Optional metadata', 'quality kind missing');

  const health = document.getElementById('health-region');
  assertContains(textOf(health), 'Backend', 'backend health missing');
  assertContains(textOf(health), 'Operational', 'backend state missing');
  assertContains(textOf(health), 'Connected', 'database state missing');
  assertContains(textOf(health), 'API error rate', 'API error rate missing');

  const staff = document.getElementById('staff-region');
  assertContains(textOf(staff), 'Active staff accounts', 'staff KPI missing');
  assertContains(textOf(staff), 'Doctor', 'doctor role missing');
  assertContains(textOf(staff), 'Admin', 'admin role missing');

  for (const regionId of [
    'patients-region',
    'appointments-region',
    'labs-region',
    'prescriptions-region',
    'security-region',
    'ai-region',
    'staff-region',
  ]) {
    const region = document.getElementById(regionId);
    assert(
      region.querySelectorAll('.visually-hidden').length >= 1,
      `${regionId} must carry a visually-hidden data table`,
    );
  }
});

await check('analytics localizes and merges known visit types in both English and Bulgarian', async () => {
  const previousLanguage = i18n.getLanguage();
  const localizedSummary = {
    ...ANALYTICS_SUMMARY,
    appointments: {
      ...ANALYTICS_SUMMARY.appointments,
      by_visit_type: [
        { visit_type: 'Urgent Consultation', count: 2 },
        { visit_type: 'Контролна визита', count: 3 },
        { visit_type: 'Follow-up Visit', count: 1 },
        { visit_type: 'Consultation', count: 4 },
        { visit_type: 'Routine Check-up', count: 2 },
        { visit_type: 'Analytics Probe', count: 1 },
      ],
    },
  };
  await i18n.setLanguage('en');
  try {
    globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls: [], analytics: localizedSummary });
    const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
    await freshPage('analytics.js');
    await settle();

    const region = () => document.getElementById('appointments-region');
    const typePanel = () => region()
      .querySelectorAll('.analytics-panel')
      .find((panel) => textOf(panel).includes('Analytics Probe'));
    const followRows = () => typePanel()
      .querySelectorAll('.bar-row')
      .filter((row) => textOf(row).includes('Follow-up Visit'));

    let panelText = textOf(typePanel());
    assertContains(panelText, 'Follow-up Visit', 'English canonical follow-up label missing');
    assertContains(panelText, 'Analytics Probe', 'custom appointment type must remain unchanged');
    assert(!panelText.includes('Контролна визита'), 'Bulgarian appointment type leaked into English analytics');
    assertEqualLocal(followRows().length, 1, 'mixed-language follow-up rows must merge');
    assertContains(textOf(followRows()[0]), '4', 'merged follow-up count missing');
    await followRows()[0].dispatch('click');
    await settle();
    assertContains(
      textOf(typePanel().querySelector('.chart-readout')),
      'Follow-up Visit: 4',
      'English readout missing canonical follow-up label',
    );

    i18n.setLanguage('bg');
    await settle();
    panelText = textOf(typePanel());
    assertContains(panelText, 'Контролно посещение', 'Bulgarian follow-up label missing');
    assertContains(panelText, 'Спешна консултация', 'Bulgarian urgent-consultation label missing');
    assertContains(panelText, 'Консултация', 'Bulgarian consultation label missing');
    assertContains(panelText, 'Профилактичен преглед', 'Bulgarian routine check-up label missing');
    assertContains(panelText, 'Analytics Probe', 'custom appointment type must remain unchanged in Bulgarian');
    assert(
      !panelText.includes('Urgent Consultation')
        && !panelText.includes('Контролна визита')
        && !panelText.includes('Routine Check-up'),
      'English/Bulgarian mixed visit-type labels leaked into Bulgarian analytics',
    );
    const bgFollowRows = typePanel()
      .querySelectorAll('.bar-row')
      .filter((row) => textOf(row).includes('Контролно посещение'));
    assertEqualLocal(bgFollowRows.length, 1, 'merged Bulgarian follow-up row missing');
    assertContains(textOf(bgFollowRows[0]), '4', 'merged Bulgarian follow-up count missing');
    await bgFollowRows[0].dispatch('click');
    await settle();
    assertContains(
      textOf(typePanel().querySelector('.chart-readout')),
      'Контролно посещение: 4',
      'Bulgarian readout missing localized follow-up label',
    );
  } finally {
    i18n.setLanguage(previousLanguage);
    await settle();
  }
});

await check('analytics two-month range picker applies presets and custom ranges', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, analytics: ANALYTICS_SUMMARY });
  const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
  await freshPage('analytics.js');
  await settle();

  const trigger = document.getElementById('analytics-range-trigger');
  const popover = document.getElementById('analytics-range-popover');
  const cancel = document.getElementById('analytics-range-cancel');
  const label = document.getElementById('analytics-range-label');
  const analyticsCalls = () => calls.filter((call) => call.url.includes('/analytics/summary'));

  assertEqualLocal(document.getElementById('analytics-range-apply'), null, 'range Apply button must be removed');
  assertEqualLocal(popover.hidden, true, 'range picker must start closed');
  assertContains(textOf(label), '2026', 'initial range label missing');
  await trigger.dispatch('click');
  assertEqualLocal(popover.hidden, false, 'range picker did not open');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'true', 'trigger must expose expanded state');
  assertEqualLocal(document.getElementById('analytics-range-presets').querySelectorAll('button').length, 6, 'preset list incomplete');
  assertEqualLocal(document.getElementById('analytics-range-calendar').querySelectorAll('.date-range__month').length, 2, 'two month grids required');

  const beforePreset = analyticsCalls().length;
  await clickButton(document.getElementById('analytics-range-presets'), 'Last 7 Days');
  await settle();
  assertEqualLocal(popover.hidden, true, 'preset click must apply and close the picker');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'false', 'preset click must collapse the trigger');
  assertEqualLocal(analyticsCalls().length, beforePreset + 1, 'preset click must load the new period once');
  let last = new URL(analyticsCalls().at(-1).url, 'http://testserver');
  const sevenStart = Date.parse(`${last.searchParams.get('start')}T00:00:00Z`);
  const sevenEnd = Date.parse(`${last.searchParams.get('end')}T00:00:00Z`);
  assertEqualLocal((sevenEnd - sevenStart) / 86400000 + 1, 7, 'seven-day preset range mismatch');

  const beforeCancel = analyticsCalls().length;
  await trigger.dispatch('click');
  const calendar = document.getElementById('analytics-range-calendar');
  const startDay = [...calendar.querySelectorAll('[data-date]')]
    .find((node) => !node.classList.contains('date-range__day--outside'));
  assert(startDay, 'custom range start day missing');
  const startIso = startDay.dataset.date;
  const endDate = new Date(`${startIso}T00:00:00Z`);
  endDate.setUTCDate(endDate.getUTCDate() + 9);
  const endIso = endDate.toISOString().slice(0, 10);
  await startDay.dispatch('click');
  assertEqualLocal(popover.hidden, false, 'choosing the first custom day must keep the picker open');
  assertEqualLocal(analyticsCalls().length, beforeCancel, 'choosing the first custom day must not fetch yet');
  await cancel.dispatch('click');
  await settle();
  assertEqualLocal(analyticsCalls().length, beforeCancel, 'cancel must not apply or fetch');
  assertEqualLocal(popover.hidden, true, 'cancel must close the picker');

  await trigger.dispatch('click');
  const freshCalendar = document.getElementById('analytics-range-calendar');
  const freshStartDay = [...freshCalendar.querySelectorAll('[data-date]')]
    .find((node) => node.dataset.date === startIso);
  assert(freshStartDay, 'custom range start day missing after reopen');
  await freshStartDay.dispatch('click');
  const endDay = [...freshCalendar.querySelectorAll('[data-date]')]
    .find((node) => node.dataset.date === endIso);
  assert(endDay, 'custom range end day missing');
  await endDay.dispatch('click');
  await settle();
  assertEqualLocal(popover.hidden, true, 'completing the custom range must apply and close the picker');
  last = new URL(analyticsCalls().at(-1).url, 'http://testserver');
  assertEqualLocal(last.searchParams.get('start'), startIso, 'custom range start wrong');
  assertEqualLocal(last.searchParams.get('end'), endIso, 'custom range end wrong');

  await document.getElementById('analytics-range-clear').dispatch('click');
  await settle();
  last = new URL(analyticsCalls().at(-1).url, 'http://testserver');
  const resetStart = Date.parse(`${last.searchParams.get('start')}T00:00:00Z`);
  const resetEnd = Date.parse(`${last.searchParams.get('end')}T00:00:00Z`);
  assertEqualLocal((resetEnd - resetStart) / 86400000 + 1, 30, 'clear must restore the 30-day default');
});

await check('analytics empty states are honest when a period has no activity', async () => {
  const zeroCounts = {
    successful_signins: 0,
    failed_signins: 0,
    permission_denials: 0,
    patient_reads: 0,
    lab_reads: 0,
    prescription_reads: 0,
    ai_requests: 0,
  };
  const emptyTrend = ANALYTICS_DAYS.map((day) => ({ day }));
  const emptyish = {
    ...ANALYTICS_SUMMARY,
    activity: {
      new_patients: 0,
      encounters: 0,
      lab_results: 0,
      prescriptions_written: 0,
      appointments: 0,
      ai_requests: 0,
      successful_signins: 0,
      failed_signins: 0,
      permission_denials: 0,
    },
    previous_activity: {
      new_patients: 0,
      encounters: 0,
      lab_results: 0,
      prescriptions_written: 0,
      appointments: 0,
      ai_requests: 0,
      successful_signins: 0,
      failed_signins: 0,
      permission_denials: 0,
    },
    comparisons: Object.fromEntries(
      Object.keys(ANALYTICS_SUMMARY.comparisons).map((key) => [key, { current: 0, previous: 0, change_pct: null }]),
    ),
    patients: {
      ...ANALYTICS_SUMMARY.patients,
      new_patients: 0,
      returning_patients: 0,
      active_patients: 0,
      encounters: 0,
      avg_encounters_per_day: 0,
      by_encounter_type: [],
      trend: emptyTrend.map((entry) => ({ ...entry, encounters: 0 })),
    },
    appointments: {
      ...ANALYTICS_SUMMARY.appointments,
      total: 0,
      by_status: { scheduled: 0, confirmed: 0, completed: 0, cancelled: 0, no_show: 0 },
      by_visit_type: [],
      by_weekday: ANALYTICS_SUMMARY.appointments.by_weekday.map((entry) => ({ ...entry, count: 0 })),
      by_hour: ANALYTICS_SUMMARY.appointments.by_hour.map((entry) => ({ ...entry, count: 0 })),
      trend: emptyTrend.map((entry) => ({ ...entry, total: 0, completed: 0, cancelled: 0, no_show: 0 })),
      utilization: { booked_minutes: 0, available_minutes: 0, utilization_pct: null, doctors_with_schedule: 0 },
    },
    labs: {
      ...ANALYTICS_SUMMARY.labs,
      total: 0,
      status_mix: { final: 0, preliminary: 0, pending: 0 },
      abnormal_rate: { abnormal: 0, total: 0, pct: 0 },
      classification: {
        normal: 0,
        high: 0,
        low: 0,
        unclassified: 0,
        missing_reference_ranges: 0,
        reference_coverage_pct: 0,
      },
      top_abnormal_tests: [],
      trend: emptyTrend.map((entry) => ({ ...entry, total: 0, evaluable: 0, abnormal: 0 })),
    },
    prescriptions: {
      ...ANALYTICS_SUMMARY.prescriptions,
      total: 0,
      by_status: { active: 0, completed: 0, stopped: 0, cancelled: 0 },
      lifetime_by_status: { active: 0, completed: 0, stopped: 0, cancelled: 0 },
      trend: emptyTrend.map((entry) => ({ ...entry, prescriptions: 0 })),
    },
    security: { totals: zeroCounts, trend: emptyTrend.map((entry) => ({ ...entry, ...zeroCounts })), timezone: 'UTC' },
    ai_usage: {
      ...ANALYTICS_SUMMARY.ai_usage,
      total_requests: 0,
      successful: 0,
      failed: 0,
      denied: 0,
      success_rate: null,
      top_tools: [],
    },
    data_quality: { checks: [] },
    staff: { active_total: 0, inactive_total: 0, by_role: [] },
  };
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, analytics: emptyish });
  const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
  await freshPage('analytics.js');
  await settle();

  assertContains(textOf(document.getElementById('kpi-region')), 'No activity in this or the preceding 14 days', 'zero comparison must be explained');
  assertContains(textOf(document.getElementById('patients-region')), 'No encounters in this period', 'empty encounter state missing');
  assertContains(textOf(document.getElementById('appointments-region')), 'No appointments in this period', 'empty appointment state missing');
  assertContains(textOf(document.getElementById('labs-region')), 'No evaluable laboratory results', 'zero lab denominator must be explained');
  assertContains(textOf(document.getElementById('prescriptions-region')), 'No prescriptions written in this period', 'empty prescription state missing');
  assertContains(textOf(document.getElementById('security-region')), 'No sign-in events in this period', 'empty sign-in state missing');
  assertContains(textOf(document.getElementById('ai-region')), 'No MCP tool calls in this period', 'empty tool state missing');
  assertContains(textOf(document.getElementById('quality-region')), 'No data-quality checks available', 'empty quality state missing');
  assertContains(textOf(document.getElementById('staff-region')), 'No active staff account holds a role', 'empty staff state missing');
});

await check('analytics server-error state is honest and offers a retry', async () => {
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    analytics: {
      status: 503,
      code: 'dependency_unavailable',
      message: 'Analytics is temporarily unavailable.',
    },
  });
  const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
  await freshPage('analytics.js');
  await settle();

  const errorRegion = document.getElementById('analytics-error-region');
  assertContains(textOf(errorRegion), 'Analytics is temporarily unavailable.', 'server error message missing');
  assert(errorRegion.querySelector('.state-panel--error'), 'error panel missing');
  assertContains(textOf(errorRegion), 'Try again', 'retry action missing');
  assertEqualLocal(document.getElementById('kpi-region').querySelectorAll('.kpi-tile').length, 0, 'no fake KPI data on error');
});

await check('analytics first load shows the heart loader and replaces it with the summary', async () => {
  let releaseSummary = null;
  globalThis.fetch = async (url, init = {}) => {
    const path = url.split('?')[0];
    if (path.endsWith('/auth/me')) return json(200, CLIN_ADMIN);
    if (path.endsWith('/analytics/summary')) {
      return new Promise((resolve) => {
        releaseSummary = () => resolve(json(200, ANALYTICS_SUMMARY));
      });
    }
    throw new Error(`unstubbed request: ${url}`);
  };
  const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
  await freshPage('analytics.js');
  await settle();

  const kpi = document.getElementById('kpi-region');
  assert(kpi.querySelector('.loading-block'), 'first load must show the loading placeholder');
  assert(kpi.querySelector('.heart-loader__img'), 'the placeholder must show the heart loader');
  assertContains(textOf(kpi), 'Loading key numbers', 'the placeholder must announce its label');

  releaseSummary();
  await settle();
  assertContains(textOf(kpi), '45', 'content must replace the placeholder');
  assertEqualLocal(kpi.querySelector('.loading-block'), null, 'the placeholder must be gone');
  assertEqualLocal(kpi.querySelector('.heart-loader__img'), null, 'the heart must be gone');
});

await check('analytics Refresh re-fetches through the SWR cache-hit path', async () => {
  let summaryCalls = 0;
  let releaseSecond = null;
  globalThis.fetch = async (url, init = {}) => {
    const path = url.split('?')[0];
    if (path.endsWith('/auth/me')) return json(200, CLIN_ADMIN);
    if (path.endsWith('/analytics/summary')) {
      summaryCalls += 1;
      if (summaryCalls === 1) return json(200, ANALYTICS_SUMMARY);
      return new Promise((resolve) => {
        releaseSecond = () =>
          resolve(json(200, { ...ANALYTICS_SUMMARY, counts: { ...ANALYTICS_SUMMARY.counts, patients: 46 } }));
      });
    }
    throw new Error(`unstubbed request: ${url}`);
  };
  const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
  await freshPage('analytics.js');
  await settle();
  assertContains(textOf(document.getElementById('kpi-region')), '45', 'first load must render the totals');

  await document.getElementById('analytics-refresh').dispatch('click');
  await settle();
  assertEqualLocal(summaryCalls, 2, 'Refresh must re-fetch through the SWR key');
  assertContains(textOf(document.getElementById('kpi-region')), '45', 'cached data must render instantly');
  assertEqualLocal(document.querySelector('.loading-block'), null, 'a cache hit must not show the heart loader');
  assert(document.querySelector('.sync-chip'), 'the background refresh must be marked');

  releaseSecond();
  await settle();
  assertContains(textOf(document.getElementById('kpi-region')), '46', 'the revalidated payload must update the DOM');
  assertEqualLocal(document.querySelector('.sync-chip'), null, 'the updating indicator must clear');
});

await check('analytics page renders the permission-denied panel for non-admins', async () => {
  for (const user of [DOCTOR, NURSE]) {
    const calls = [];
    globalThis.fetch = makeFetch({ me: user, calls, analytics: ANALYTICS_SUMMARY });
    const document = bootDom([...CHROME_IDS, ...ANALYTICS_IDS]);
    await freshPage('analytics.js');
    await settle();

    const body = textOf(document.getElementById('page-body'));
    assertContains(body, 'You do not have permission', `${user.roles[0]} must see the denial panel`);
    assertContains(body, 'analytics:read', 'the denial must name the missing permission');
    assertContains(body, 'Back to dashboard', 'the denial must offer a way out');
    assert(
      !calls.some((call) => call.url.includes('/analytics/summary')),
      `${user.roles[0]} must never fetch the summary`,
    );
    assert(
      !textOf(document.getElementById('site-nav')).includes('Analytics'),
      `${user.roles[0]} must not see the Analytics nav item`,
    );
  }
});

await check('nav item gating: Analytics appears only with analytics:read', async () => {
  const patientsPage = [...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region'];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, patients: { items: [], total: 0, limit: 20, offset: 0 } });
  let document = bootDom(patientsPage);
  await freshPage('patients.js');
  await settle();
  assertContains(
    textOf(document.getElementById('site-nav')),
    'Analytics',
    'admin must see the Analytics nav item',
  );

  for (const user of [DOCTOR, NURSE]) {
    globalThis.fetch = makeFetch({ me: user, patients: { items: [], total: 0, limit: 20, offset: 0 } });
    document = bootDom(patientsPage);
    await freshPage('patients.js');
    await settle();
    assert(
      !textOf(document.getElementById('site-nav')).includes('Analytics'),
      `${user.roles[0]} must not see the Analytics nav item`,
    );
  }
});

await check('command palette offers "Open Analytics" only to permitted users', async () => {
  const patientsPage = [...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region'];

  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, patients: { items: [], total: 0, limit: 50, offset: 0 } });
  let document = bootDom(patientsPage);
  await freshPage('patients.js');
  await settle();
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  await settle();
  assertContains(
    textOf(document.getElementById('command-menu-list')),
    'Open Analytics',
    'the admin palette must offer Open Analytics',
  );

  globalThis.fetch = makeFetch({ me: DOCTOR, patients: { items: [], total: 0, limit: 50, offset: 0 } });
  document = bootDom(patientsPage);
  await freshPage('patients.js');
  await settle();
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  await settle();
  assert(
    !textOf(document.getElementById('command-menu-list')).includes('Open Analytics'),
    'the doctor palette must not offer Open Analytics',
  );
});

report();
