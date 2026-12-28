// appointments render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, buttonByText, clickButton, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { APPOINTMENT, APPT_ADMIN, APPT_DOCTOR, APPT_END, APPT_HISTORY_UNMARKED, APPT_IDS, APPT_NURSE_READ_ONLY, APPT_PATIENT_WRITER, APPT_SLOTS, APPT_START, CLINIC_TODAY, appointmentRoutes } from './helpers/fixtures/appointments.mjs';
import { PATIENT } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { EMPTY_MY_DAY } from './helpers/fixtures/dashboard.mjs';
import { NURSE } from './helpers/fixtures/staff.mjs';

await check('appointments page renders the month calendar and role-aware nav', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    me: APPT_DOCTOR,
    calls,
    routes: appointmentRoutes(calls),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  assertContains(textOf(document.getElementById('site-nav')), 'Appointments', 'nav item missing');
  assertContains(textOf(document.getElementById('appointments-context')), 'Europe/Sofia', 'clinic timezone missing');
  assertContains(textOf(document.getElementById('appointments-calendar')), 'Ann Test', 'appointment missing from month view');
  const currentMonth = new Intl.DateTimeFormat('en-GB', {
    month: 'short', timeZone: 'Europe/Sofia',
  }).format(new Date());
  assertContains(textOf(document.getElementById('appointments-range')), currentMonth, 'month label missing');
  assert(document.getElementById('appointments-calendar').querySelector('.calendar-grid'), 'month grid missing');
  assert(!document.getElementById('appointment-new').hidden, 'new appointment must be visible for a writer');
  assert(!document.getElementById('voice-open').hidden, 'voice scheduling action must be visible for a writer');
  assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, false, 'voice modal must start closed');
  assert(document.getElementById('doctor-picker').hidden, 'doctor picker must be hidden for a doctor');

  const chip = document.getElementById('appointments-calendar').querySelector('.appointment-chip');
  assert(chip, 'appointment chip missing');
  await chip.dispatch('click');
  await settle();
  const doctorIdentity = document.getElementById('app-dialog-body').querySelector('.doctor-identity');
  assert(doctorIdentity, 'appointment detail doctor identity missing');
  const detailAvatar = doctorIdentity.querySelector('.avatar--photo');
  assert(detailAvatar && detailAvatar.querySelector('img'), 'appointment detail doctor must show the demo portrait');
  await clickButton(document.getElementById('app-dialog-actions'), 'Close');
});

await check('voice scheduling opens as a guarded modal and restores focus', async () => {
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, routes: appointmentRoutes([]) });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const trigger = document.getElementById('voice-open');
  const dialog = document.getElementById('voice-scheduling-dialog');
  const close = document.getElementById('voice-modal-close');
  const confirm = document.getElementById('voice-close-confirm');
  const keep = document.getElementById('voice-close-keep');
  const discard = document.getElementById('voice-close-discard');
  assertEqualLocal(dialog.open, false, 'voice modal must start closed');
  await trigger.dispatch('click');
  assertEqualLocal(dialog.open, true, 'voice-open must open the modal');
  assert(document.body.classList.contains('voice-modal-open'), 'open modal must lock background scrolling');
  assertEqualLocal(document.activeElement, close, 'focus must move into the modal');
  // The shim's fixture is flat; nest the first/last controls so the explicit
  // Tab-cycle contract can be exercised without real layout.
  dialog.append(close, document.getElementById('voice-example-use'));
  await dialog.dispatch('keydown', { key: 'Tab', shiftKey: true, preventDefault() {} });
  assertEqualLocal(document.activeElement.id, 'voice-example-use', 'Shift+Tab must wrap to the last modal control');
  await dialog.dispatch('keydown', { key: 'Tab', preventDefault() {} });
  assertEqualLocal(document.activeElement.id, 'voice-modal-close', 'Tab must wrap back to the first modal control');

  const transcript = document.getElementById('voice-transcript');
  transcript.value = 'Book Ann Test tomorrow at 09:00.';
  await transcript.dispatch('input');
  await close.dispatch('click');
  await settle(30);
  assertEqualLocal(dialog.open, true, 'close must be guarded while a transcript exists');
  assertEqualLocal(confirm.hidden, false, 'close confirmation must appear for unsaved work');
  assertEqualLocal(document.activeElement, keep, 'confirmation must focus Keep working');

  await keep.dispatch('click');
  assertEqualLocal(confirm.hidden, true, 'Keep working must return to the modal');
  assertEqualLocal(document.activeElement.id, 'voice-transcript', 'Keep working must focus the editable transcript');
  await close.dispatch('click');
  await settle(20);
  assertEqualLocal(confirm.hidden, false, 'second close attempt must show the guard again');
  await dialog.dispatch('cancel', { preventDefault() {} });
  await settle(20);
  assertEqualLocal(confirm.hidden, true, 'Escape must dismiss the close confirmation');
  assertEqualLocal(dialog.open, true, 'Escape must keep the modal open when work exists');
  assertEqualLocal(document.activeElement.id, 'voice-transcript', 'Escape dismissal must return focus to the work area');
  await close.dispatch('click');
  await settle(20);
  await discard.dispatch('click');
  await settle(260);
  assertEqualLocal(dialog.open, false, 'Discard and close must close the modal');
  assertEqualLocal(transcript.value, '', 'discard must clear the unsaved transcript');
  assert(!document.body.classList.contains('voice-modal-open'), 'closing must unlock background scrolling');
  assertEqualLocal(document.activeElement, trigger, 'focus must return to Voice Scheduling');

  await trigger.dispatch('click');
  await dialog.dispatch('cancel', { preventDefault() {} });
  await settle(260);
  assertEqualLocal(dialog.open, false, 'Escape cancellation must close an empty modal');
});

await check('appointments year view and explicit month/year navigation', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    me: APPT_DOCTOR,
    calls,
    routes: appointmentRoutes(calls),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const prev = document.getElementById('calendar-prev');
  const next = document.getElementById('calendar-next');
  assertEqualLocal(textOf(prev), 'Previous month', 'month previous label');
  assertEqualLocal(textOf(next), 'Next month', 'month next label');
  const initialRange = textOf(document.getElementById('appointments-range'));
  await next.dispatch('click');
  await settle();
  assert(
    textOf(document.getElementById('appointments-range')) !== initialRange,
    'next month did not move the range',
  );

  const yearButton = document
    .getElementById('view-switcher')
    .querySelectorAll('[data-view]')
    .find((node) => node.dataset.view === 'year');
  await yearButton.dispatch('click');
  await settle(40);

  const calendar = document.getElementById('appointments-calendar');
  assert(calendar.querySelector('.year-grid'), 'year grid missing');
  assertEqualLocal(calendar.querySelectorAll('.year-month').length, 12, 'year must show 12 months');
  assertEqualLocal(
    calendar.querySelectorAll('.year-month__day').length,
    12 * 42,
    'year day cells incomplete',
  );
  assertEqualLocal(textOf(prev), 'Previous year', 'year previous label');
  assertEqualLocal(textOf(next), 'Next year', 'year next label');
  assert(/\b\d{4}\b/.test(textOf(document.getElementById('appointments-range'))), 'year range label missing');

  const yearRange = textOf(document.getElementById('appointments-range'));
  await next.dispatch('click');
  await settle(40);
  assert(
    textOf(document.getElementById('appointments-range')) !== yearRange,
    'next year did not move the range',
  );

  const monthHead = calendar.querySelector('.year-month__head');
  await monthHead.dispatch('click');
  await settle();
  assert(calendar.querySelector('.calendar-grid'), 'month view did not open from year');
  assertEqualLocal(textOf(prev), 'Previous month', 'month labels not restored');
});

await check('appointment detail Reschedule and Cancel work for a doctor under deferred dialog close', async () => {
  const calls = [];
  const patches = [];
  const cancels = [];
  const nextStart = new Date(APPT_START.getTime() + 30 * 60 * 1000).toISOString();
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/appointments/slots',
      response: {
        ...APPT_SLOTS,
        slots: [
          { start_at: APPT_START.toISOString(), end_at: APPT_END.toISOString(), local_start: '09:00', local_end: '09:30', available: true, reason: 'available' },
          { start_at: nextStart, end_at: new Date(Date.parse(nextStart) + 30 * 60 * 1000).toISOString(), local_start: '09:30', local_end: '10:00', available: true, reason: 'available' },
        ],
      },
    },
    {
      method: 'PATCH',
      match: '/api/v1/appointments/a1',
      response: ({ body }) => {
        patches.push(body);
        return { ...APPOINTMENT, ...body, start_at: body.start_at, duration_minutes: body.duration_minutes };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/a1/cancel',
      response: () => {
        cancels.push(true);
        return { ...APPOINTMENT, status: 'cancelled' };
      },
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  // Real browsers defer the native close callback inside a view transition.
  // Reusing the shared dialog must wait for the close event, not race it.
  document.startViewTransition = (update) => {
    const done = Promise.resolve().then(() => {
      return update();
    });
    return { updateCallbackDone: done, ready: done, finished: done, skipTransition() {} };
  };

  const chip = document.getElementById('appointments-calendar').querySelector('.appointment-chip');
  assert(chip, 'appointment chip missing');
  await chip.dispatch('click');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Reschedule');
  await settle(30);
  assertEqualLocal(document.getElementById('app-dialog-title').textContent, 'Reschedule appointment', 'reschedule form did not open after close');
  assert(document.getElementById('app-dialog').open, 'reschedule dialog must stay open');

  const slotButtons = document.getElementById('app-dialog-body').querySelectorAll('.slot-button');
  assert(slotButtons.length >= 2, 'reschedule form must show selectable slots');
  await slotButtons[1].dispatch('click');
  await clickButton(document.getElementById('app-dialog-actions'), 'Save changes');
  await settle(60);
  assertEqualLocal(patches.length, 1, 'reschedule PATCH missing');
  assertEqualLocal(patches[0].start_at, nextStart, 'reschedule must send the newly selected time');
  assertEqualLocal(document.getElementById('app-dialog').open, false, 'reschedule dialog must close after save');

  const chipAgain = document.getElementById('appointments-calendar').querySelector('.appointment-chip');
  assert(chipAgain, 'appointment chip missing after reschedule');
  await chipAgain.dispatch('click');
  await settle();
  // The detail button opens a confirmation and its async handler stays pending
  // until the user answers it; fire the click without awaiting the handler.
  buttonByText(document.getElementById('app-dialog-actions'), 'Cancel appointment').dispatch('click', {});
  await settle(30);
  assertContains(textOf(document.getElementById('app-dialog-body')), 'The time is released for other patients', 'cancel confirmation missing');
  assert(document.getElementById('app-dialog').open, 'cancel confirmation must stay open');
  await clickButton(document.getElementById('app-dialog-actions'), 'Cancel appointment');
  await settle(60);
  assertEqualLocal(cancels.length, 1, 'cancel POST missing');
  assertEqualLocal(document.getElementById('app-dialog').open, false, 'cancel dialog must close after confirmation');
});

await check('admin removes cancelled appointments and expired cancelled rows are pruned', async () => {
  const calls = [];
  const removed = [];
  const staff = {
    items: [{ id: 'u1', email: 'doctor@example.com', display_name: 'Dr Ada Example', roles: ['doctor'], is_active: true }],
  };
  const oldUpdated = new Date(Date.now() - 6 * 60 * 1000).toISOString();
  const freshCancelled = {
    ...APPOINTMENT,
    status: 'cancelled',
    updated_at: new Date().toISOString(),
  };
  const oldCancelled = {
    ...APPOINTMENT,
    id: 'a2',
    patient_display_name: 'Old Cancelled',
    status: 'cancelled',
    updated_at: oldUpdated,
  };
  let items = [freshCancelled, oldCancelled];
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/appointments',
      response: () => ({ items, total: items.length, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/a1/remove-from-calendar',
      response: () => {
        removed.push('a1');
        items = items.filter((item) => item.id !== 'a1');
        return { status: 204, ok: true };
      },
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_ADMIN, calls, staff, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const calendar = document.getElementById('appointments-calendar');
  assertContains(textOf(calendar), 'Ann Test', 'fresh cancelled appointment missing');
  assert(!textOf(calendar).includes('Old Cancelled'), 'expired cancelled appointment must be pruned');

  const chip = calendar.querySelector('.appointment-chip');
  await chip.dispatch('click');
  await settle();
  assertContains(
    textOf(document.getElementById('app-dialog-actions')),
    'Remove from calendar',
    'admin remove action missing',
  );
  buttonByText(document.getElementById('app-dialog-actions'), 'Remove from calendar').dispatch('click', {});
  await settle(30);
  assertContains(
    textOf(document.getElementById('app-dialog-body')),
    'The cancelled appointment will no longer appear',
    'remove confirmation missing',
  );
  await clickButton(document.getElementById('app-dialog-actions'), 'Remove from calendar');
  await settle(60);
  assertEqualLocal(removed.length, 1, 'remove API was not called');
  assert(!textOf(document.getElementById('appointments-calendar')).includes('Ann Test'), 'removed appointment still rendered');

  // Doctors may cancel, but only an Admin gets the immediate removal action.
  globalThis.fetch = makeFetch({
    me: APPT_DOCTOR,
    calls: [],
    routes: [
      {
        method: 'GET',
        match: '/api/v1/appointments',
        response: { items: [freshCancelled], total: 1, limit: 100, offset: 0 },
      },
      ...appointmentRoutes([]),
    ],
  });
  const doctorDocument = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();
  const doctorChip = doctorDocument
    .getElementById('appointments-calendar')
    .querySelector('.appointment-chip');
  await doctorChip.dispatch('click');
  await settle();
  assert(
    !textOf(doctorDocument.getElementById('app-dialog-actions')).includes('Remove from calendar'),
    'doctor must not get the admin removal action',
  );
});

await check('appointment history separates past records, filters, paginates, and exports', async () => {
  const calls = [];
  const staff = {
    items: [{ id: 'u1', email: 'doctor@example.com', display_name: 'Dr Ada Example', roles: ['doctor'], is_active: true }],
  };
  globalThis.fetch = makeFetch({
    me: APPT_ADMIN,
    calls,
    staff,
    routes: appointmentRoutes(calls),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  await clickButton(document.getElementById('appointments-mode-switcher'), 'History');
  await settle();
  assertEqualLocal(document.getElementById('appointments-calendar-card').hidden, true, 'calendar must hide in history mode');
  assertEqualLocal(document.getElementById('appointments-history').hidden, false, 'history must show in history mode');
  const regionText = textOf(document.getElementById('appointments-history-region'));
  assertContains(regionText, 'Ann Test', 'history patient missing');
  assertContains(regionText, 'MRN-0001', 'history MRN missing');
  assertContains(regionText, 'Past — Status not updated', 'unmarked past status missing');
  assertContains(regionText, 'Completed', 'completed status missing');
  assertContains(textOf(document.getElementById('appointments-history-pagination')), 'Showing 1–2 of 2', 'history pagination summary missing');

  const historyCall = calls.find((call) => call.url.includes('/appointments/history') && !call.url.includes('/export'));
  assert(historyCall, 'history endpoint not called');

  assertEqualLocal(document.getElementById('appointments-history-apply'), null, 'history Apply filters button must be removed');
  const historyCalls = () => calls.filter((call) => call.url.includes('/appointments/history') && !call.url.includes('/export'));
  const startInput = document.getElementById('appointments-history-start');
  const endInput = document.getElementById('appointments-history-end');
  const startDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const endDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  startInput.value = startDate;
  endInput.value = endDate;
  document.getElementById('appointments-history-search').value = 'Ann';
  document.getElementById('appointments-history-status-filter').value = 'past_unmarked';
  document.getElementById('appointments-history-type').value = 'General Consultation';
  await document.getElementById('appointments-history-status-filter').dispatch('change');
  await settle();
  const filtered = historyCalls().at(-1);
  assertContains(filtered.url, 'q=Ann', 'history patient search not sent');
  assertContains(filtered.url, 'status=past_unmarked', 'history status filter not sent');
  assertContains(filtered.url, 'visit_type=General+Consultation', 'history visit type filter not sent');
  assertContains(filtered.url, 'start=', 'history start date not sent');
  assertContains(filtered.url, 'end=', 'history end date not sent');

  const beforeDebounce = historyCalls().length;
  document.getElementById('appointments-history-search').value = 'Ann T';
  await document.getElementById('appointments-history-search').dispatch('input');
  document.getElementById('appointments-history-search').value = 'Ann Test';
  await document.getElementById('appointments-history-search').dispatch('input');
  await settle(100);
  assertEqualLocal(historyCalls().length, beforeDebounce, 'history text search must debounce');
  await settle(300);
  assertEqualLocal(historyCalls().length, beforeDebounce + 1, 'history text search must reload once');
  assertContains(historyCalls().at(-1).url, 'q=Ann+Test', 'debounced history search query missing');

  const beforeInvalid = historyCalls().length;
  endInput.value = startDate;
  startInput.value = endDate;
  await startInput.dispatch('change');
  await settle();
  assertContains(textOf(document.getElementById('appointments-history-error')), 'The history range end must be on or after its start.', 'invalid history date order error missing');
  assertEqualLocal(historyCalls().length, beforeInvalid, 'invalid history range must not send a request');
  startInput.value = startDate;
  endInput.value = endDate;
  await endInput.dispatch('change');
  await settle();
  assertEqualLocal(textOf(document.getElementById('appointments-history-error')), '', 'valid history range must clear error');
  assertEqualLocal(historyCalls().length, beforeInvalid + 1, 'valid history date change must reload once');

  await document.getElementById('appointments-history-export').dispatch('click');
  assertContains(
    globalThis.location.redirectedTo || '',
    '/appointments/history/export.csv',
    'history export URL missing',
  );
  assertContains(globalThis.location.redirectedTo || '', 'start=', 'export start missing');
  assertContains(globalThis.location.redirectedTo || '', 'end=', 'export end missing');
  assertContains(globalThis.location.redirectedTo || '', 'q=Ann', 'export search missing');
});

await check('appointment history patient search shows live name suggestions and selects them', async () => {
  const calls = [];
  const patients = {
    items: [{ id: 'p1', display_name: 'Elena Georgieva', mrn: 'MRN-0001' }],
    total: 1,
    limit: 8,
    offset: 0,
  };
  globalThis.fetch = makeFetch({
    me: APPT_DOCTOR,
    calls,
    patients,
    routes: appointmentRoutes(calls),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();
  await clickButton(document.getElementById('appointments-mode-switcher'), 'History');
  await settle();

  const input = document.getElementById('appointments-history-search');
  const list = document.getElementById('appointments-history-suggestions');
  input.value = 'Ел';
  await input.dispatch('input');
  await settle(350);

  assertEqualLocal(list.hidden, false, 'patient suggestion list must open while typing');
  assertContains(textOf(list), 'Elena Georgieva', 'patient name suggestion missing');
  assertContains(textOf(list), 'MRN-0001', 'patient MRN suggestion missing');
  assertEqualLocal(input.getAttribute('aria-expanded'), 'true', 'combobox must report expanded');
  assert(
    calls.some((call) => call.url.includes('/patients?') && call.url.includes('limit=8')),
    'patient suggestion query was not sent',
  );

  const option = list.querySelector('[role="option"]');
  assert(option, 'patient suggestion option missing');
  await option.dispatch('pointerdown', {});
  await settle();

  assertEqualLocal(input.value, 'Elena Georgieva', 'selecting a suggestion must fill the search field');
  assertEqualLocal(list.hidden, true, 'suggestion list must close after selection');
  const selectedCall = calls
    .filter((call) => call.url.includes('/appointments/history') && !call.url.includes('/export'))
    .at(-1);
  assertContains(selectedCall.url, 'q=Elena+Georgieva', 'selected patient must filter appointment history');

  // Keyboard path: arrow down highlights the first option; Enter selects it.
  input.value = 'Ел';
  await input.dispatch('input');
  await settle(350);
  await input.dispatch('keydown', { key: 'ArrowDown' });
  assertEqualLocal(
    input.getAttribute('aria-activedescendant'),
    'appointments-history-suggestion-0',
    'ArrowDown must activate the first suggestion',
  );
  const activeOption = list.querySelector('[role="option"]');
  assertEqualLocal(activeOption.getAttribute('aria-selected'), 'true', 'active option must be marked selected');
  await input.dispatch('keydown', { key: 'Enter' });
  await settle();
  assertEqualLocal(input.value, 'Elena Georgieva', 'Enter must select the active suggestion');
  assertEqualLocal(list.hidden, true, 'suggestion list must close after keyboard selection');
});

await check('appointment history detail shows lifecycle and doctor status actions', async () => {
  const patches = [];
  const routes = [
    {
      method: 'PATCH',
      match: /\/api\/v1\/appointments\/h1$/,
      response: ({ body }) => {
        patches.push(body);
        return { ...APPT_HISTORY_UNMARKED, status: body.status };
      },
    },
    ...appointmentRoutes([]),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  await clickButton(document.getElementById('appointments-mode-switcher'), 'History');
  await settle();
  const viewButton = buttonByText(document.getElementById('appointments-history-region'), 'View');
  assert(viewButton, 'history detail action missing');
  await viewButton.dispatch('click');
  await settle(30);
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Lifecycle', 'lifecycle section missing');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Created', 'lifecycle event missing');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Scheduled for', 'created lifecycle summary missing');
  assert(
    !textOf(document.getElementById('app-dialog-body')).includes('— →'),
    'lifecycle must not render empty from-values',
  );
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Dr Ada Example', 'lifecycle actor missing');

  buttonByText(document.getElementById('app-dialog-actions'), 'Mark completed').dispatch('click', {});
  await settle(30);
  assertContains(textOf(document.getElementById('app-dialog-body')), 'records the appointment outcome', 'completed confirmation missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Mark as completed');
  await settle(60);
  assertEqualLocal(patches.length, 1, 'completed PATCH missing');
  assertEqualLocal(patches[0].status, 'completed', 'completed status missing');

  // Nurses without appointment:write (clinic policy disabled) stay strictly read-only.
  globalThis.fetch = makeFetch({ me: APPT_NURSE_READ_ONLY, routes: appointmentRoutes([]) });
  const nurseDocument = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();
  await clickButton(nurseDocument.getElementById('appointments-mode-switcher'), 'History');
  await settle();
  assertEqualLocal(nurseDocument.getElementById('appointments-history-export').hidden, true, 'nurse must not get history export');
  const nurseView = buttonByText(nurseDocument.getElementById('appointments-history-region'), 'View');
  await nurseView.dispatch('click');
  await settle(30);
  const nurseActions = textOf(nurseDocument.getElementById('app-dialog-actions'));
  assert(!nurseActions.includes('Mark completed'), 'nurse must not get Mark completed');
  assert(!nurseActions.includes('Mark no-show'), 'nurse must not get Mark no-show');
  assert(!nurseActions.includes('Reschedule'), 'nurse must not get Reschedule');
  assert(!nurseActions.includes('Cancel appointment'), 'nurse must not get Cancel');
});

await check('active calendar refetches when the next appointment reaches end_at', async () => {
  const calls = [];
  let calendarCalls = 0;
  const expiring = {
    ...APPOINTMENT,
    id: 'expiring',
    start_at: new Date(Date.now() - 5 * 60 * 1000).toISOString(),
    end_at: new Date(Date.now() + 120).toISOString(),
  };
  globalThis.fetch = makeFetch({
    me: APPT_DOCTOR,
    calls,
    routes: [
      {
        method: 'GET',
        match: '/api/v1/appointments',
        response: () => {
          calendarCalls += 1;
          return calendarCalls === 1
            ? { items: [expiring], total: 1, limit: 100, offset: 0 }
            : { items: [], total: 0, limit: 100, offset: 0 };
        },
      },
      ...appointmentRoutes(calls),
    ],
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();
  assertContains(textOf(document.getElementById('appointments-calendar')), 'Ann Test', 'expiring appointment must start visible');
  await settle(700);
  assert(calendarCalls >= 2, 'calendar must refetch after the appointment end time');
  assert(!textOf(document.getElementById('appointments-calendar')).includes('Ann Test'), 'expired appointment must leave the active calendar');
});

await check('appointment form selects a slot and stores a custom Other visit type', async () => {
  const calls = [];
  const created = [];
  globalThis.fetch = makeFetch({
    me: APPT_DOCTOR,
    calls,
    patients: { items: [PATIENT], total: 1, limit: 8, offset: 0 },
    routes: appointmentRoutes(calls, { createdAt: created }),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  await document.getElementById('appointment-new').dispatch('click');
  await settle();
  const search = document.getElementById('appointment-patient-search');
  search.value = 'Ann';
  await search.dispatch('input');
  await settle(400);
  const patientResult = document
    .getElementById('app-dialog-body')
    .querySelectorAll('.patient-result')[0];
  assert(patientResult, 'patient search result missing');
  await patientResult.dispatch('click');

  const slotButton = document.getElementById('app-dialog-body').querySelector('.slot-button');
  assert(slotButton, 'slot missing');
  assert(!slotButton.disabled, 'available slot must be clickable');
  await slotButton.dispatch('click');

  const typeSelect = document.getElementById('appointment-type');
  typeSelect.value = 'other';
  await typeSelect.dispatch('change');
  const customType = document.getElementById('appointment-type-custom');
  assert(customType && !customType.hidden, 'custom visit type field missing for Other');
  customType.value = 'Home visit';

  await clickButton(document.getElementById('app-dialog-actions'), 'Create appointment');
  await settle(60);
  assertEqualLocal(created.length, 1, 'custom-type appointment was not created');
  assertEqualLocal(created[0].appointment_type, 'Home visit', 'custom visit type not sent');
  assertEqualLocal(created[0].duration_minutes, 30, 'duration wrong');
});

await check('appointment picker creates and selects a new patient when none match', async () => {
  const calls = [];
  const createdPatients = [];
  const createdAppointments = [];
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
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/patients',
      response: { items: [], total: 0, limit: 8, offset: 0 },
    },
    {
      method: 'POST',
      match: '/api/v1/patients',
      response: ({ body }) => {
        createdPatients.push(body);
        return { status: 201, ok: true, body: newPatient };
      },
    },
    ...appointmentRoutes(calls, { createdAt: createdAppointments }),
  ];
  globalThis.fetch = makeFetch({ me: APPT_PATIENT_WRITER, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  await document.getElementById('appointment-new').dispatch('click');
  await settle();
  const search = document.getElementById('appointment-patient-search');
  search.value = 'Nobody';
  await search.dispatch('input');
  await settle(400);

  const body = document.getElementById('app-dialog-body');
  assertContains(textOf(body), 'No matching patients', 'empty patient search state missing');
  assertContains(textOf(body), 'Add new patient', 'create-patient fallback missing');
  await clickButton(body, 'Add new patient');
  await settle();
  assertContains(textOf(body), 'Add a new patient', 'inline patient form missing');

  document.getElementById('new-patient-given').value = 'New';
  document.getElementById('new-patient-family').value = 'Patient';
  document.getElementById('new-patient-dob').value = '1992-03-04';
  document.getElementById('new-patient-sex').value = 'female';
  document.getElementById('new-patient-blood-type').value = 'O+';
  await clickButton(body, 'Create patient');
  await settle(60);
  assertEqualLocal(createdPatients.length, 1, 'patient create request missing');
  assertEqualLocal(createdPatients[0].given_name, 'New', 'patient given name missing');
  assertContains(document.getElementById('appointment-patient-search').value, 'New Patient', 'new patient not selected');

  const slotButton = body.querySelector('.slot-button');
  assert(slotButton, 'appointment slot missing after patient creation');
  await slotButton.dispatch('click');
  await clickButton(document.getElementById('app-dialog-actions'), 'Create appointment');
  await settle(60);
  assertEqualLocal(createdAppointments.length, 1, 'appointment create request missing');
  assertEqualLocal(createdAppointments[0].patient_id, 'p-new', 'new patient not used for appointment');
});

await check('appointments page is a read-only clinic view when nurse scheduling is disabled', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    me: APPT_NURSE_READ_ONLY,
    calls,
    routes: appointmentRoutes(calls),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  assertContains(textOf(document.getElementById('site-nav')), 'Appointments', 'nurse nav item missing');
  assertContains(
    textOf(document.getElementById('appointments-context')),
    'Read-only clinic calendar',
    'read-only context missing',
  );
  assertContains(textOf(document.getElementById('appointments-calendar')), 'Ann Test', 'clinic appointment missing');
  assert(document.getElementById('appointment-new').hidden, 'nurse must not get a new-appointment button');
  assert(document.getElementById('voice-open').hidden, 'nurse must not get voice scheduling');
  assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, false, 'nurse must not get an open voice modal');
  assert(document.getElementById('availability-open').hidden, 'nurse must not get availability controls');
  assert(document.getElementById('doctor-picker').hidden, 'nurse must not get the admin doctor picker');
  assert(
    !calls.some((call) => call.url.includes('/appointments/availability')),
    'read-only nurse must not request availability',
  );
  assert(
    !calls.some((call) => call.url.includes('/appointments/slots')),
    'read-only nurse must not request slots',
  );

  const dayButton = document
    .getElementById('view-switcher')
    .querySelectorAll('[data-view]')
    .find((node) => node.dataset.view === 'day');
  await dayButton.dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('appointments-calendar')), 'Ann Test', 'nurse day schedule missing');
  assert(
    !textOf(document.getElementById('appointments-calendar')).includes('Available times'),
    'nurse day view must not expose booking slots',
  );
  assert(
    !calls.some((call) => call.url.includes('/appointments/slots')),
    'nurse day view must not request slots',
  );
});

await check('appointments admin day view, availability dialog, and voice proposal confirmation', async () => {
  const calls = [];
  const created = [];
  const interpretBodies = [];
  globalThis.fetch = makeFetch({
    me: APPT_ADMIN,
    calls,
    staff: {
      items: [{ id: 'u1', email: 'doctor@example.com', display_name: 'Dr Ada Example', roles: ['doctor'], is_active: true }],
      total: 1,
      limit: 100,
      offset: 0,
    },
    routes: appointmentRoutes(calls, { createdAt: created, interpretBodies }),
  });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  assert(!document.getElementById('doctor-picker').hidden, 'admin must see the doctor picker');
  assertEqualLocal(document.getElementById('doctor-select').value, 'u1', 'admin doctor selection not applied');

  const dayButton = document
    .getElementById('view-switcher')
    .querySelectorAll('[data-view]')
    .find((node) => node.dataset.view === 'day');
  await dayButton.dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('appointments-calendar')), 'Working hours', 'day view working hours missing');
  assertContains(textOf(document.getElementById('appointments-calendar')), 'Available times', 'day view slots missing');

  await document.getElementById('availability-open').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Default duration', 'availability dialog missing');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Use standard weekdays', 'standard week helper missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Cancel');
  await settle();

  await document.getElementById('appointment-new').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Patient', 'new appointment form missing');
  assertContains(textOf(document.getElementById('app-dialog-actions')), 'Create appointment', 'explicit create action missing');
  const dialogClose = document.getElementById('app-dialog').querySelector('.dialog__close');
  assert(dialogClose, 'appointment dialog close button missing');
  await dialogClose.dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('app-dialog').open, false, 'dialog close button must close the appointment form');
  await document.getElementById('appointment-new').dispatch('click');
  await settle();

  const typeSelect = document.getElementById('appointment-type');
  assert(typeSelect, 'visit type select missing');
  assertEqualLocal(typeSelect.querySelectorAll('option').length, 19, 'visit catalogue incomplete');
  assertEqualLocal(typeSelect.value, 'general', 'default visit type should be General Consultation');
  typeSelect.value = 'new_patient';
  await typeSelect.dispatch('change');
  assertEqualLocal(document.getElementById('appointment-duration').value, '45', 'duration should follow New Patient Consultation');
  typeSelect.value = 'other';
  await typeSelect.dispatch('change');
  const customType = document.getElementById('appointment-type-custom');
  assert(customType && !customType.hidden, 'custom visit type input must appear for Other');

  const slotButton = document.getElementById('app-dialog-body').querySelector('.slot-button');
  assert(slotButton, 'available slot button missing');
  assert(!slotButton.disabled, 'available slot must not be disabled');
  assert(!slotButton.hasAttribute('disabled'), 'disabled=false must not leave a disabled attribute');
  await slotButton.dispatch('click');
  assert(slotButton.classList.contains('is-selected'), 'clicking a slot must select it');
  assertEqualLocal(slotButton.getAttribute('aria-pressed'), 'true', 'selected slot must expose aria-pressed');

  await clickButton(document.getElementById('app-dialog-actions'), 'Cancel');
  await settle();
  await document.getElementById('voice-open').dispatch('click');
  assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, true, 'voice modal must open before voice review');

  const transcript = document.getElementById('voice-transcript');
  assert(
    document.getElementById('voice-example-use'),
    'voice example insert button missing',
  );
  assertContains(textOf(document.getElementById('voice-example-text')), 'Example:', 'voice example text missing');
  const voiceLanguage = document.getElementById('voice-language');
  voiceLanguage.value = 'en';
  await voiceLanguage.dispatch('change');
  assertContains(textOf(document.getElementById('voice-example-text')), 'Book a 30-minute follow-up visit', 'English example not shown');
  await document.getElementById('voice-example-use').dispatch('click');
  assertContains(transcript.value, 'Elena Georgieva', 'example request not inserted');
  assertEqualLocal(document.getElementById('voice-interpret').disabled, false, 'example must enable the propose action');

  transcript.value = 'Book Ann Test tomorrow at 09:00.';
  await transcript.dispatch('input');
  await document.getElementById('voice-interpret').dispatch('click');
  await settle(50);
  assertContains(textOf(document.getElementById('voice-proposal')), 'AI-generated', 'proposal is not labelled AI-generated');
  assertContains(textOf(document.getElementById('voice-proposal')), 'Review & create', 'proposal confirmation action missing');
  const interpretCall = calls.find((call) => call.url.includes('/appointments/interpret'));
  assert(interpretCall, 'interpret request missing');
  assertContains(interpretCall.url, 'doctor_id=u1', 'admin interpret must be scoped to the selected doctor');
  assertEqualLocal(interpretBodies[0].text, 'Book Ann Test tomorrow at 09:00.', 'transcript text not sent');

  await clickButton(document.getElementById('voice-proposal'), 'Review & create');
  await settle();
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Ann Test', 'proposal patient not prefilled');
  assertContains(textOf(document.getElementById('app-dialog-actions')), 'Create appointment', 'confirmation form missing');
  const nestedClose = document.getElementById('app-dialog').querySelector('.dialog__close');
  assert(nestedClose, 'nested appointment dialog close button missing');
  await nestedClose.dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('app-dialog').open, false, 'nested close button must close the appointment form');
  assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, true, 'closing the appointment form must keep the voice modal');
  await clickButton(document.getElementById('voice-proposal'), 'Review & create');
  await settle();

  await clickButton(document.getElementById('app-dialog-actions'), 'Create appointment');
  await settle(60);
  assertEqualLocal(created.length, 1, `explicit confirmation did not create exactly one appointment (dialog: ${textOf(document.getElementById('app-dialog-body'))})`);
  assertEqualLocal(created[0].patient_id, 'p1', 'created appointment patient wrong');
  assertEqualLocal(created[0].doctor_id, 'u1', 'admin creation must target the selected doctor');
  await settle(260);
  assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, false, 'successful creation must close the voice modal');
});

await check('EN/BG switcher translates the shell and restores English', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes: appointmentRoutes([]) });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const host = document.querySelector('.language-switcher');
  assert(host, 'language switcher missing from the top bar');
  const buttons = host.querySelectorAll('.language-switcher__btn');
  assertEqualLocal(buttons.length, 2, 'expected EN and BG buttons');
  const bg = buttons.find((button) => button.dataset.language === 'bg');
  const en = buttons.find((button) => button.dataset.language === 'en');
  assert(bg && en, 'EN/BG buttons missing');
  assertEqualLocal(en.getAttribute('aria-pressed'), 'true', 'English must be the test default');

  await bg.dispatch('click');
  await settle();
  assertEqualLocal(document.documentElement.getAttribute('lang'), 'bg', 'BG must set the document language');
  assertContains(textOf(document.getElementById('site-nav')), 'Табло', 'navigation was not translated');
  assertEqualLocal(bg.getAttribute('aria-pressed'), 'true', 'BG button must be active');

  await en.dispatch('click');
  await settle();
  assertEqualLocal(document.documentElement.getAttribute('lang'), 'en', 'EN must restore the document language');
  assertContains(textOf(document.getElementById('site-nav')), 'Dashboard', 'English navigation was not restored');
});

await check('appointments page lists follow-ups and books one into a prefilled appointment', async () => {
  const calls = [];
  const created = [];
  const patched = [];
  const dashboard = {
    ...EMPTY_MY_DAY,
    follow_ups: {
      available: true,
      reason: null,
      active_count: 1,
      overdue_count: 0,
      items: [
        {
          id: 'fu-book-1',
          patient_id: 'p1',
          patient_display_name: 'Ann Test',
          patient_mrn: 'MRN-0001',
          reason: 'Review potassium in two weeks',
          due_date: CLINIC_TODAY,
          status: 'due',
          overdue: false,
        },
      ],
    },
  };
  const routes = [
    ...appointmentRoutes(calls, { createdAt: created }),
    {
      method: 'PATCH',
      match: '/api/v1/patients/p1/follow-ups/fu-book-1',
      response: ({ body }) => {
        patched.push(body);
        return {
          status: 200,
          ok: true,
          body: {
            id: 'fu-book-1',
            patient_id: 'p1',
            reason: 'Review potassium in two weeks',
            due_date: CLINIC_TODAY,
            status: body.status,
            overdue: false,
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: APPT_PATIENT_WRITER,
    calls,
    dashboard,
    routes,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...APPT_IDS,
    'appointments-followups',
    'appointments-followups-status',
    'appointments-followups-region',
  ]);
  await freshPage('appointments.js');
  await settle();

  const region = document.getElementById('appointments-followups-region');
  const text = textOf(region);
  assertContains(text, 'Ann Test', 'follow-up patient missing from appointments page');
  assertContains(text, 'Review potassium in two weeks', 'follow-up reason missing from appointments page');
  assertContains(text, 'Book appointment', 'follow-up booking action missing');
  assertContains(text, 'View follow-ups', 'follow-up link missing');

  await clickButton(region, 'Book appointment');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'follow-up booking dialog must open');
  const typeSelect = document.getElementById('appointment-type');
  assertEqualLocal(typeSelect.value, 'follow_up', 'follow-up booking must preselect Follow-up Visit');
  const notes = document.getElementById('appointment-notes');
  assertContains(notes.value, 'Follow-up: Review potassium in two weeks', 'follow-up context missing from notes');
  const dateInput = document.getElementById('appointment-date');
  assertEqualLocal(dateInput.value, CLINIC_TODAY, 'follow-up due date must prefill the appointment date');
  const slot = document.getElementById('app-dialog-body').querySelector('.slot-button');
  assert(slot, 'slot choices missing for follow-up booking');
  await slot.dispatch('click');
  await clickButton(document.getElementById('app-dialog-actions'), 'Create appointment');
  await settle(30);

  assertEqualLocal(created.length, 1, 'appointment must be created from the follow-up');
  assertEqualLocal(created[0].patient_id, 'p1', 'follow-up booking must keep the patient');
  assertEqualLocal(created[0].appointment_type, 'Follow-up Visit', 'booked appointment type wrong');
  assert(
    patched.some((body) => body.status === 'booked'),
    'creating the appointment must mark the follow-up as booked',
  );
  assert(
    calls.filter((call) => call.url.endsWith('/dashboard/my-day')).length >= 2,
    'appointments follow-ups must refresh after booking',
  );
});

await check('appointments page lets a nurse select a doctor, schedule and book a follow-up', async () => {
  const calls = [];
  const created = [];
  const patched = [];
  const dashboard = {
    ...EMPTY_MY_DAY,
    follow_ups: {
      available: true,
      reason: null,
      active_count: 1,
      overdue_count: 0,
      items: [
        {
          id: 'fu-nurse-1',
          patient_id: 'p1',
          patient_display_name: 'Ann Test',
          patient_mrn: 'MRN-0001',
          reason: 'Review potassium in two weeks',
          due_date: CLINIC_TODAY,
          status: 'due',
          overdue: false,
        },
      ],
    },
  };
  const routes = [
    ...appointmentRoutes(calls, { createdAt: created }),
    {
      method: 'PATCH',
      match: '/api/v1/patients/p1/follow-ups/fu-nurse-1',
      response: ({ body }) => {
        patched.push(body);
        return {
          status: 200,
          ok: true,
          body: {
            id: 'fu-nurse-1',
            patient_id: 'p1',
            reason: 'Review potassium in two weeks',
            due_date: CLINIC_TODAY,
            status: body.status,
            overdue: false,
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: NURSE,
    calls,
    dashboard,
    routes,
  });
  const document = bootDom([
    ...CHROME_IDS,
    ...APPT_IDS,
    'appointments-followups',
    'appointments-followups-status',
    'appointments-followups-region',
  ]);
  await freshPage('appointments.js');
  await settle();

  assert(!document.getElementById('appointment-new').hidden, 'nurse with appointment:write must see New appointment');
  assert(!document.getElementById('voice-open').hidden, 'nurse with appointment:write must see voice scheduling');
  assert(document.getElementById('availability-open').hidden, 'nurse must not see availability management');
  assert(!document.getElementById('doctor-picker').hidden, 'nurse scheduler must see the doctor picker');
  assertEqualLocal(document.getElementById('doctor-select').value, 'u1', 'nurse doctor selection not applied');
  assertContains(textOf(document.getElementById('appointments-context')), 'Dr Ada Example', 'nurse context must show selected doctor');
  assert(
    calls.some((call) => call.url.includes('/appointments?') && call.url.includes('doctor_id=u1')),
    'nurse appointment reads must be scoped to the selected doctor',
  );

  const region = document.getElementById('appointments-followups-region');
  assertContains(textOf(region), 'Book appointment', 'nurse with followup:write must get Book appointment');
  await clickButton(region, 'Book appointment');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'nurse follow-up booking dialog must open');
  const slot = document.getElementById('app-dialog-body').querySelector('.slot-button');
  assert(slot, 'nurse booking slot missing');
  assert(
    calls.some((call) => call.url.includes('/appointments/slots') && call.url.includes('doctor_id=u1')),
    'nurse slot lookup must include the selected doctor',
  );
  await slot.dispatch('click');
  await clickButton(document.getElementById('app-dialog-actions'), 'Create appointment');
  await settle(30);
  assertEqualLocal(created.length, 1, 'nurse appointment create missing');
  assertEqualLocal(created[0].doctor_id, 'u1', 'nurse appointment must carry the selected doctor');
  assertEqualLocal(created[0].patient_id, 'p1', 'nurse appointment patient wrong');
  assert(patched.some((body) => body.status === 'booked'), 'nurse booking must mark the follow-up booked');
});

await check('appointments waiting room is clinic-wide and supports check-in and room transitions', async () => {
  const calls = [];
  let items = [
    {
      ...APPOINTMENT,
      id: 'a1',
      status: 'scheduled',
      doctor_display_name: 'Dr Ada Example',
      arrived_at: null,
      roomed_at: null,
    },
    {
      ...APPOINTMENT,
      id: 'a2',
      patient_display_name: 'Bob Test',
      patient_mrn: 'MRN-0002',
      status: 'arrived',
      arrived_at: new Date(Date.now() - 5 * 60000).toISOString(),
      doctor_display_name: 'Dr Other',
    },
  ];
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/appointments/waiting-room',
      response: () => ({
        date: '2026-10-01',
        timezone: 'Europe/Sofia',
        counts: {
          scheduled: items.filter((x) => x.status === 'scheduled').length,
          confirmed: 0,
          arrived: items.filter((x) => x.status === 'arrived').length,
          in_room: items.filter((x) => x.status === 'in_room').length,
          completed: 0,
          cancelled: 0,
          no_show: 0,
        },
        items: items.map((x) => ({ ...x })),
      }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/a1/check-in',
      response: () => {
        items = items.map((x) => (x.id === 'a1' ? { ...x, status: 'arrived', arrived_at: new Date().toISOString() } : x));
        return items.find((x) => x.id === 'a1');
      },
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/a1/room',
      response: () => {
        items = items.map((x) => (x.id === 'a1' ? { ...x, status: 'in_room', roomed_at: new Date().toISOString() } : x));
        return items.find((x) => x.id === 'a1');
      },
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: NURSE, calls, routes });
  const document = bootDom([
    ...CHROME_IDS,
    ...APPT_IDS,
    'appointments-waiting',
    'appointments-waiting-status',
    'appointments-waiting-counts',
    'appointments-waiting-region',
    'waiting-doctor-picker',
    'waiting-doctor-filter',
  ]);
  await freshPage('appointments.js');
  await settle();
  await clickButton(document.getElementById('appointments-mode-switcher'), 'Waiting room');
  await settle();
  assertEqualLocal(document.getElementById('appointments-waiting').hidden, false, 'waiting room section must show');
  const waitingCall = calls.find((call) => call.url.includes('/appointments/waiting-room'));
  assert(waitingCall, 'waiting-room endpoint not called');
  assert(!waitingCall.url.includes('doctor_id='), 'nurse waiting room must default to clinic-wide all doctors');
  const region = document.getElementById('appointments-waiting-region');
  let text = textOf(region);
  assertContains(text, 'To check in', 'check-in group missing');
  assertContains(text, 'Ann Test', 'scheduled waiting-room patient missing');
  assertContains(text, 'Bob Test', 'clinic-wide other-doctor patient missing');
  assertContains(text, 'Dr Other', 'doctor name missing in waiting room');
  assert(!document.getElementById('waiting-doctor-picker').hidden, 'clinic-wide nurse needs doctor filter');

  await clickButton(region, 'Check in');
  await settle();
  assert(calls.some((call) => call.url.endsWith('/appointments/a1/check-in') && call.init.method === 'POST'), 'check-in POST missing');
  text = textOf(region);
  assertContains(text, 'Waiting', 'arrived group missing after check-in');
  await clickButton(region, 'Move to room');
  await settle();
  assert(calls.some((call) => call.url.endsWith('/appointments/a1/room') && call.init.method === 'POST'), 'room POST missing');
  assertContains(textOf(region), 'In room', 'in-room group missing after move');
});

report();
