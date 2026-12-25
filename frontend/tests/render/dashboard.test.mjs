// dashboard render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { EMPTY_MY_DAY } from './helpers/fixtures/dashboard.mjs';
import { DOCTOR, NO_PATIENT_READ } from './helpers/fixtures/staff.mjs';

await check('dashboard renders My Day KPIs, schedule empty states, and quick actions', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, dashboard: EMPTY_MY_DAY });
  const document = bootDom([
    ...CHROME_IDS,
    'page-body',
    'welcome-heading',
    'my-day-date',
    'my-day-title',
    'my-day-subtitle',
    'my-day-clock',
    'my-day-refreshed',
    'my-day-refresh',
    'my-day-status',
  ]);
  await freshPage('dashboard.js');
  await settle();

  const themeSwitcher = document.getElementById('user-area').querySelector('.theme-switcher');
  assert(themeSwitcher, 'theme switcher missing from the authenticated top bar');
  assertEqualLocal(themeSwitcher.querySelectorAll('.theme-switcher__btn').length, 3, 'theme switcher must expose three modes');
  const topAvatar = document.getElementById('user-area').querySelector('.avatar--photo');
  assert(topAvatar, 'doctor top-bar avatar must use a demo profile picture');
  const topPhoto = topAvatar.querySelector('img');
  assert(topPhoto, 'doctor top-bar avatar must contain a local image');
  assertContains(topPhoto.getAttribute('src'), 'assets/images/staff/doctor-', 'seeded doctor top-bar photo must be the dedicated demo image');

  assertContains(textOf(document.getElementById('welcome-heading')), 'Dr Ada Example', 'personalized greeting missing');
  assertContains(textOf(document.getElementById('my-day-title')), 'My Day', 'My Day title missing');
  assertContains(textOf(document.getElementById('my-day-date')), '2026', 'localized dashboard date missing');
  assertContains(textOf(document.getElementById('my-day-refreshed')), 'Last refreshed', 'refresh timestamp missing');

  const body = textOf(document.getElementById('page-body'));
  assertContains(body, "Today's Appointments", 'appointments KPI missing');
  assertContains(body, "Today's Schedule", 'schedule section missing');
  assertContains(body, 'Your schedule is clear for today.', 'empty schedule state missing');
  assertContains(body, 'Upcoming Patient Visits', 'upcoming visits section missing');
  assertContains(body, 'No follow-ups due', 'empty follow-up state missing');
  assertEqualLocal(textOf(document.getElementById('my-day-kpi-followups').querySelector('.kpi-tile__value')), '0', 'follow-up KPI count missing');
  assertContains(body, 'AI Assistant Activity', 'AI activity section missing');
  assertContains(body, 'Recently Completed', 'completed section missing');
  assertContains(body, 'Quick actions', 'quick actions heading missing');
  assert(!body.includes('Recent patients'), 'recent patients must not replace My Day');

  const hrefs = document.getElementById('page-body').querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('patients.html'), 'quick action link to patients missing');
  assert(hrefs.some((href) => href && href.startsWith('appointments.html?date=')), 'appointments KPI date link missing');
  assert(hrefs.some((href) => href === 'messages.html'), 'messages link missing');
  assert(hrefs.some((href) => href === '#my-day-ai'), 'AI activity link missing');
  assertEqualLocal(
    calls.filter((call) => call.url.includes('/api/v1/patients')).length,
    0,
    'My Day must use its aggregate endpoint, not the recent-patients fetch',
  );
  assertEqualLocal(
    calls.filter((call) => call.url.includes('/api/v1/dashboard/my-day')).length,
    1,
    'exactly one My Day aggregate fetch expected',
  );
});

await check('My Day renders real appointments, unread messages and AI job activity', async () => {
  const completed = {
    id: 'appt-completed',
    patient_id: 'p1',
    patient_display_name: 'Ann Test',
    patient_mrn: 'MRN-0001',
    doctor_id: 'u1',
    doctor_display_name: 'Dr Ada Example',
    start_at: '2026-12-09T08:00:00Z',
    end_at: '2026-12-09T08:30:00Z',
    duration_minutes: 30,
    appointment_type: 'Routine consultation',
    status: 'completed',
    display_status: 'completed',
  };
  const upcoming = {
    ...completed,
    id: 'appt-upcoming',
    start_at: '2026-12-09T10:30:00Z',
    end_at: '2026-12-09T11:00:00Z',
    appointment_type: 'Follow-up Visit',
    status: 'scheduled',
    display_status: 'scheduled',
  };
  const sample = {
    ...EMPTY_MY_DAY,
    appointments: {
      available: true,
      reason: null,
      counts: { total: 2, upcoming: 1, completed: 1, cancelled: 0, no_show: 0 },
      items: [completed, upcoming],
    },
    upcoming_visits: [upcoming],
    recent_completed: [completed],
    messages: { available: true, reason: null, unread_total: 3 },
    ai_activity: {
      available: true,
      reason: null,
      active_count: 1,
      completed_unacknowledged: 1,
      failed_unacknowledged: 0,
      items: [
        { id: 'job-1', kind: 'assistant', status: 'running', patient_id: null, thread_id: 'thread-1', created_at: '2026-12-09T09:00:00Z', completed_at: null, acknowledged: false },
        { id: 'job-2', kind: 'patient', status: 'completed', patient_id: 'p1', thread_id: null, created_at: '2026-12-09T08:00:00Z', completed_at: '2026-12-09T08:01:00Z', acknowledged: false },
      ],
    },
  };
  globalThis.fetch = makeFetch({ dashboard: sample, me: DOCTOR });
  const document = bootDom([
    ...CHROME_IDS,
    'page-body',
    'welcome-heading',
    'my-day-date',
    'my-day-title',
    'my-day-subtitle',
    'my-day-clock',
    'my-day-refreshed',
    'my-day-refresh',
    'my-day-status',
  ]);
  await freshPage('dashboard.js');
  await settle(40);

  assertEqualLocal(
    textOf(document.getElementById('my-day-kpi-appointments').querySelector('.kpi-tile__value')),
    '2',
    'today appointment count missing',
  );
  assertContains(textOf(document.getElementById('my-day-kpi-appointments')), '1 upcoming · 1 completed', 'appointment breakdown missing');
  assertEqualLocal(
    textOf(document.getElementById('my-day-kpi-messages').querySelector('.kpi-tile__value')),
    '3',
    'unread count missing',
  );
  assertEqualLocal(
    textOf(document.getElementById('my-day-kpi-ai').querySelector('.kpi-tile__value')),
    '1',
    'active AI job count missing',
  );
  const schedule = textOf(document.getElementById('my-day-schedule'));
  assertContains(schedule, 'Ann Test', 'schedule patient missing');
  assertContains(schedule, 'Routine consultation', 'schedule type missing');
  assertContains(schedule, 'Completed', 'schedule status missing');
  assertContains(textOf(document.getElementById('my-day-upcoming')), 'Prepare Patient Brief', 'brief action missing');
  assertContains(textOf(document.getElementById('my-day-ai')), 'AI Assistant', 'AI task kind missing');
  assertContains(textOf(document.getElementById('my-day-completed')), 'Ann Test', 'completed appointment missing');
  const hrefs = document.getElementById('page-body').querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('appointments.html?appointment=appt-upcoming'), 'appointment detail link missing');
  assert(hrefs.includes('patient.html?id=p1&brief=1#tab-ai-patient'), 'patient brief link missing');
  assert(hrefs.includes('ai.html?thread=thread-1&job=job-1'), 'AI job link missing');
  assert(hrefs.includes('patient.html?id=p1&job=job-2#tab-ai-patient'), 'patient AI job link missing');
  assert(hrefs.includes('appointments.html?view=history'), 'appointment history link missing');
});

await check('dashboard hides patient content without patient:read and keeps admin access', async () => {
  const noPatientDashboard = {
    ...EMPTY_MY_DAY,
    current_user: { id: 'u8', display_name: 'Oli Ops', roles: [] },
    appointments: { ...EMPTY_MY_DAY.appointments, available: false, reason: 'Appointment access is not enabled for this account.' },
    messages: { available: false, reason: 'Message access is not enabled for this account.', unread_total: null },
    ai_activity: { ...EMPTY_MY_DAY.ai_activity, available: false, reason: 'AI activity requires patient-record access.' },
  };
  globalThis.fetch = makeFetch({ me: NO_PATIENT_READ, dashboard: noPatientDashboard });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading', 'my-day-refresh', 'my-day-status']);
  await freshPage('dashboard.js');
  await settle();

  const body = textOf(document.getElementById('page-body'));
  assert(!body.includes('MRN-'), 'no patient identifiers may render without patient:read');
  assertContains(body, 'Staff management', 'admin quick action missing');
  const hrefs = document.getElementById('page-body').querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(!hrefs.includes('patients.html'), 'patient search link must be hidden without patient:read');
});

await check('My Day shows recorded follow-ups and links to the patient follow-up tab', async () => {
  const dashboard = {
    ...EMPTY_MY_DAY,
    follow_ups: {
      available: true,
      reason: null,
      active_count: 2,
      overdue_count: 1,
      items: [
        {
          id: 'fu-overdue',
          patient_id: 'p1',
          patient_display_name: 'Ann Test',
          patient_mrn: 'MRN-0001',
          reason: 'Overdue potassium check',
          due_date: '2026-12-01',
          status: 'due',
          overdue: true,
        },
        {
          id: 'fu-booked',
          patient_id: 'p1',
          patient_display_name: 'Ann Test',
          patient_mrn: 'MRN-0001',
          reason: 'Booked review',
          due_date: '2026-12-20',
          status: 'booked',
          overdue: false,
        },
      ],
    },
  };
  globalThis.fetch = makeFetch({ me: DOCTOR, dashboard });
  const document = bootDom([
    ...CHROME_IDS,
    'page-body',
    'welcome-heading',
    'my-day-date',
    'my-day-title',
    'my-day-subtitle',
    'my-day-clock',
    'my-day-refreshed',
    'my-day-refresh',
    'my-day-status',
  ]);
  await freshPage('dashboard.js');
  await settle();

  const body = textOf(document.getElementById('page-body'));
  assertContains(body, 'Overdue potassium check', 'follow-up reason missing from My Day');
  assertContains(body, 'Booked', 'follow-up status missing from My Day');
  assertContains(textOf(document.getElementById('my-day-kpi-followups')), '2', 'active follow-up count missing');
  assertContains(textOf(document.getElementById('my-day-kpi-followups')), '1 overdue', 'overdue note missing');
  const hrefs = document.getElementById('page-body').querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('patient.html?id=p1#tab-followups'), 'follow-up link to patient tab missing');
});

report();
