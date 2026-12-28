// lab reviews render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { JS, bootDom, buttonByText, clickButton, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { CLIN_ADMIN, DOCTOR, NURSE } from './helpers/fixtures/staff.mjs';

const i18n = await import(JS + 'i18n.js');

function labReviewItem(overrides = {}) {
  return {
    lab_result_id: 'lab-1',
    patient_id: 'p1',
    patient_display_name: 'Ann Test',
    patient_mrn: 'MRN-0001',
    test_code: 'K',
    test_name: 'Potassium',
    value_num: '5.800',
    value_text: null,
    unit: 'mmol/L',
    ref_low: '3.500',
    ref_high: '5.100',
    collected_at: '2026-10-10T08:00:00Z',
    flag: 'high',
    previous_value_num: '4.200',
    previous_collected_at: '2026-09-01T08:00:00Z',
    change_abs: '1.600',
    change_pct: '38.10',
    review_status: 'open',
    assigned_to: null,
    assigned_to_display_name: null,
    acknowledged_at: null,
    follow_up_id: null,
    follow_up_status: null,
    follow_up_due_date: null,
    follow_up_reason: null,
    reviewed_at: null,
    reviewed_by: null,
    reviewed_by_display_name: null,
    ...overrides,
  };
}

function labReviewCounts(items) {
  const counts = { open: 0, acknowledged: 0, followed_up: 0, reviewed: 0 };
  for (const item of items) {
    const status = item.review_status || 'open';
    if (status in counts) counts[status] += 1;
  }
  return counts;
}

const TAB_DEFS = [
  ['active', 'Active'],
  ['open', 'Open'],
  ['acknowledged', 'Acknowledged'],
  ['followed-up', 'Follow-up linked'],
  ['reviewed', 'Reviewed'],
  ['all', 'All'],
];

const LAB_REVIEW_FIXTURE_IDS = [
  'page-body',
  'lab-reviews-loading',
  'lab-reviews-status',
  {
    id: 'lab-review-status-tabs',
    children: TAB_DEFS.map(([id, label], index) => ({
      id: `lab-review-tab-${id}`,
      tag: 'button',
      class: `tab lab-review-tab${index === 0 ? ' is-active' : ''}`,
      attrs: {
        role: 'tab',
        'aria-selected': index === 0 ? 'true' : 'false',
        'aria-controls': 'lab-review-results-panel',
      },
      children: [
        { id: `lab-review-tab-label-${id}`, tag: 'span', text: label },
        { id: `lab-review-count-${id}`, tag: 'span' },
      ],
    })),
  },
  {
    id: 'lab-review-filter-form',
    tag: 'form',
    children: [
      { id: 'lab-review-q', tag: 'input' },
      { id: 'lab-review-flag', tag: 'select' },
      { id: 'lab-review-test', tag: 'input' },
      { id: 'lab-review-assigned', tag: 'select' },
      { id: 'lab-review-from', tag: 'input' },
      { id: 'lab-review-to', tag: 'input' },
      { tag: 'label', text: 'Sort' },
      {
        id: 'lab-review-sort',
        tag: 'select',
        children: [
          { tag: 'option', attrs: { value: 'newest' }, text: 'Newest first' },
          { tag: 'option', attrs: { value: 'oldest' }, text: 'Oldest first' },
        ],
      },
      { id: 'lab-review-clear', tag: 'button', text: 'Clear' },
    ],
  },
  { id: 'lab-review-bulk', tag: 'section' },
  { id: 'lab-review-bulk-count', tag: 'p' },
  { id: 'lab-review-bulk-ack', tag: 'button' },
  { id: 'lab-review-bulk-assign-group', tag: 'div' },
  { id: 'lab-review-bulk-doctor', tag: 'select' },
  { id: 'lab-review-bulk-assign', tag: 'button' },
  { id: 'lab-review-bulk-clear', tag: 'button' },
  'lab-reviews-region',
  'lab-reviews-pagination',
];

function labReviewDom() {
  return bootDom([...CHROME_IDS, ...LAB_REVIEW_FIXTURE_IDS]);
}

function labReviewListCall(calls) {
  return calls.filter((call) => (
    call.url.startsWith('/api/v1/lab-reviews?') || call.url.endsWith('/api/v1/lab-reviews')
  )).at(-1);
}

await check('lab review inbox lists abnormal results and completes the linked follow-up flow', async () => {
  const calls = [];
  let item = labReviewItem();
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/lab-reviews/doctors',
      response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
    },
    {
      method: 'GET',
      match: '/api/v1/lab-reviews',
      response: () => ({
        items: [{ ...item }],
        total: 1,
        limit: 20,
        offset: 0,
        counts: labReviewCounts([item]),
      }),
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/acknowledge',
      response: () => {
        item = { ...item, review_status: 'acknowledged', acknowledged_at: '2026-10-11T08:00:00Z' };
        return { ...item };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/assign',
      response: ({ body }) => {
        item = { ...item, assigned_to: body.doctor_id, assigned_to_display_name: 'Dr Ada Example' };
        return { ...item };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/follow-up',
      response: ({ body }) => {
        item = {
          ...item,
          review_status: 'followed_up',
          follow_up_id: 'fu-1',
          follow_up_status: 'due',
          follow_up_due_date: body.due_date,
        };
        return { ...item };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/review',
      response: () => {
        item = { ...item, review_status: 'reviewed', reviewed_at: '2026-10-11T09:00:00Z' };
        return { ...item };
      },
    },
  ];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, routes });
  const document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);

  const region = document.getElementById('lab-reviews-region');
  const table = region.querySelector('.lab-review-table');
  assert(table, 'triage table missing');
  assert(table.getAttribute('class').includes('table-stack'), 'triage table must reuse .table/.table-stack');
  const scroll = region.querySelector('.table-scroll');
  assert(scroll && scroll.getAttribute('role') === 'region', 'triage table must use a labelled table-scroll region');
  let text = textOf(region);
  for (const expected of [
    'Select', 'Patient', 'Test', 'Result', 'Reference range', 'Collected', 'Assignee', 'Status', 'Details',
    'Ann Test', 'MRN-0001', 'Potassium', 'K', '5.800', 'mmol/L', '↑', 'High', 'Open',
  ]) {
    assertContains(text, expected, `triage table missing ${expected}`);
  }

  const ledgerRow = region.querySelector('.lab-review-row');
  assert(ledgerRow && ledgerRow.getAttribute('data-lab-result-id') === 'lab-1', 'lab review row missing');
  const flagText = textOf(ledgerRow.querySelector('.lab-review-flag'));
  assertContains(flagText, '↑', 'high flag must include an up arrow');
  assertContains(flagText, 'High', 'high flag must include its word');
  assert(!text.includes('Critical') && !/severity/i.test(text),
    'lab review worklist must not invent severity labels');
  const statusClass = ledgerRow.querySelector('.lab-review-status').getAttribute('class');
  assertContains(statusClass, 'lab-review-status', 'workflow status badge class missing');
  assert(!statusClass.includes('badge--warn'), 'workflow status must not reuse the amber flag badge');

  assertEqualLocal(document.getElementById('lab-review-count-active').textContent, '1', 'Active count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-open').textContent, '1', 'Open count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-acknowledged').textContent, '0', 'Acknowledged count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-followed-up').textContent, '0', 'Follow-up linked count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-reviewed').textContent, '0', 'Reviewed count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-all').textContent, '1', 'All count wrong');
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'true',
    'Active tab must be selected');
  assertContains(labReviewListCall(calls).url, 'sort=newest', 'default sort must be newest');
  assertEqualLocal(document.getElementById('lab-review-tab-open').getAttribute('aria-selected'), 'false',
    'unselected tab must report false');

  let toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  assert(toggle, 'details toggle missing');
  let detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && detailsRow.hidden, 'details row must start collapsed');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'collapsed toggle aria-expanded wrong');
  await toggle.dispatch('click');
  toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'expanded toggle aria-expanded wrong');
  assertEqualLocal(detailsRow.hidden, false, 'details row must expand');

  let detailsText = textOf(detailsRow);
  for (const expected of [
    'Previous:', '4.200', '1.600', '38.10%', 'Collected', 'Assigned to', 'Unassigned',
    'Open patient', 'Acknowledge', 'Assign', 'Create linked follow-up', 'Mark reviewed',
  ]) {
    assertContains(detailsText, expected, `expanded details missing ${expected}`);
  }
  let review = buttonByText(detailsRow, 'Mark reviewed');
  assert(review && review.disabled, 'Mark reviewed must be disabled before a linked follow-up');
  assertContains(detailsText, 'Create a linked follow-up before marking reviewed.',
    'disabled signoff reason must be visible text');
  const openPatient = detailsRow.querySelectorAll('a').find((link) => link.textContent.trim() === 'Open patient');
  assert(openPatient && openPatient.getAttribute('href') === 'patient.html?id=p1#tab-labs', 'Open patient link missing');

  await clickButton(detailsRow, 'Acknowledge');
  await settle(40);
  assert(
    calls.some((call) => call.url.endsWith('/lab-reviews/lab-1/acknowledge') && call.init.method === 'POST'),
    'acknowledge POST missing',
  );
  assertContains(textOf(region), 'Acknowledged', 'acknowledged mark missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after acknowledge reload');
  assertEqualLocal(region.querySelectorAll('.lab-review-details-toggle')[0].getAttribute('aria-expanded'), 'true',
    'expanded row toggle must survive reload');
  assert(!buttonByText(detailsRow, 'Acknowledge'), 'already acknowledged row must not show Acknowledge');
  assertEqualLocal(document.getElementById('lab-review-count-open').textContent, '0', 'Open count must refresh');
  assertEqualLocal(document.getElementById('lab-review-count-acknowledged').textContent, '1',
    'Acknowledged count must refresh');
  assertEqualLocal(document.getElementById('lab-review-count-active').textContent, '1',
    'Active count must include acknowledged rows');

  const assignSelect = detailsRow.querySelector('.lab-review-assign-select');
  assert(assignSelect, 'row assign doctor select missing');
  assertContains(assignSelect.textContent, 'Dr Ada Example', 'row assign doctor option missing');
  assignSelect.value = 'u1';
  await clickButton(detailsRow, 'Assign');
  await settle(40);
  const assignCall = calls.find((call) => call.url.endsWith('/lab-reviews/lab-1/assign'));
  assert(assignCall && assignCall.init.method === 'POST', 'row assign POST missing');
  assertEqualLocal(JSON.parse(assignCall.init.body).doctor_id, 'u1', 'row assign doctor body wrong');
  assertContains(textOf(region), 'Dr Ada Example', 'assignee update missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after assign reload');

  await clickButton(detailsRow, 'Create linked follow-up');
  assert(document.getElementById('app-dialog').open, 'linked follow-up dialog did not open');
  assertContains(document.getElementById('lab-review-followup-reason').value, 'Potassium',
    'follow-up reason not prefilled');
  document.getElementById('lab-review-followup-due').value = '2026-10-20';
  await document.getElementById('lab-review-followup-create').dispatch('click');
  await settle(40);
  const followUpCall = calls.find((call) => call.url.endsWith('/lab-reviews/lab-1/follow-up'));
  assert(followUpCall && followUpCall.init.method === 'POST', 'linked follow-up POST missing');
  assertEqualLocal(JSON.parse(followUpCall.init.body).due_date, '2026-10-20', 'follow-up due date wrong');
  text = textOf(region);
  assertContains(text, 'Follow-up linked', 'follow-up linked mark missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after follow-up reload');
  detailsText = textOf(detailsRow);
  assertContains(detailsText, 'Due', 'follow-up status missing from details');
  assertContains(detailsText, '20 Oct 2026', 'follow-up due date missing from details');
  review = buttonByText(detailsRow, 'Mark reviewed');
  assert(review && !review.disabled, 'Mark reviewed must enable once follow-up is linked');
  assert(!detailsText.includes('Create a linked follow-up before marking reviewed.'),
    'disabled reason must clear when review enables');

  await review.dispatch('click');
  await settle(40);
  assert(
    calls.some((call) => call.url.endsWith('/lab-reviews/lab-1/review') && call.init.method === 'POST'),
    'review POST missing',
  );
  assertContains(textOf(region), 'Reviewed', 'reviewed mark missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after review reload');
  assertEqualLocal(document.getElementById('lab-review-count-reviewed').textContent, '1', 'Reviewed count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-active').textContent, '0',
    'Active count must exclude reviewed rows');

  // Tab selection sends status=, resets offset and clears the row selection.
  let checkbox = region.querySelectorAll('.lab-review-checkbox').find(
    (box) => box.getAttribute('data-lab-result-id') === 'lab-1',
  );
  assert(checkbox, 'triage user must see a row checkbox');
  checkbox.checked = true;
  await checkbox.dispatch('change');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false,
    'bulk bar must appear when a row is selected');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '1 selected', 'selected count missing');

  await document.getElementById('lab-review-tab-reviewed').dispatch('click');
  await settle(30);
  let lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'status=reviewed', 'selected tab must send its status');
  assertContains(lastList.url, 'offset=0', 'tab selection must reset offset');
  assertEqualLocal(document.getElementById('lab-review-tab-reviewed').getAttribute('aria-selected'), 'true',
    'Reviewed tab must be selected');
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'false',
    'Active tab must be deselected');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true, 'tab change must clear selection');
  checkbox = region.querySelectorAll('.lab-review-checkbox').find(
    (box) => box.getAttribute('data-lab-result-id') === 'lab-1',
  );
  assert(checkbox && !checkbox.checked, 'tab change must reset row checkbox');

  await document.getElementById('lab-review-tab-active').dispatch('click');
  await settle(30);
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'true',
    'Active tab must return selected');

  // Sort control refreshes with the chosen server order and resets pagination.
  const sortSelect = document.getElementById('lab-review-sort');
  sortSelect.value = 'oldest';
  await sortSelect.dispatch('change');
  await settle(30);
  lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'sort=oldest', 'sort control must send oldest');
  assertContains(lastList.url, 'offset=0', 'changing sort must reset offset');

  checkbox = region.querySelectorAll('.lab-review-checkbox').find(
    (box) => box.getAttribute('data-lab-result-id') === 'lab-1',
  );
  checkbox.checked = true;
  await checkbox.dispatch('change');
  assertEqualLocal(document.getElementById('lab-review-apply'), null, 'Apply button must be removed');

  const beforeFilter = calls.filter((call) => call.url.startsWith('/api/v1/lab-reviews?') || call.url.endsWith('/api/v1/lab-reviews')).length;
  document.getElementById('lab-review-q').value = 'Ann';
  await document.getElementById('lab-review-q').dispatch('input');
  await settle(100);
  assertEqualLocal(
    calls.filter((call) => call.url.startsWith('/api/v1/lab-reviews?') || call.url.endsWith('/api/v1/lab-reviews')).length,
    beforeFilter,
    'text filters must debounce before reloading',
  );
  document.getElementById('lab-review-test').value = 'K';
  await document.getElementById('lab-review-test').dispatch('input');
  document.getElementById('lab-review-flag').value = 'high';
  await document.getElementById('lab-review-flag').dispatch('change');
  document.getElementById('lab-review-assigned').value = 'me';
  await document.getElementById('lab-review-assigned').dispatch('change');
  document.getElementById('lab-review-from').value = '2026-10-01';
  await document.getElementById('lab-review-from').dispatch('change');
  document.getElementById('lab-review-to').value = '2026-10-31';
  await document.getElementById('lab-review-to').dispatch('change');
  sortSelect.value = 'oldest';
  await sortSelect.dispatch('change');
  await settle(300);
  lastList = labReviewListCall(calls);
  for (const expected of [
    'status=active', 'q=Ann', 'flag=high', 'test_code=K', 'assigned_to=u2',
    'from_date=2026-10-01', 'to_date=2026-10-31', 'sort=oldest', 'offset=0',
  ]) {
    assertContains(lastList.url, expected, `dynamic filters missing ${expected}`);
  }
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true, 'applying filters must clear selection');

  await document.getElementById('lab-review-clear').dispatch('click');
  await settle(30);
  lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'status=active', 'Clear must restore Active tab');
  assertContains(lastList.url, 'sort=newest', 'Clear must restore newest sort');
  assert(!lastList.url.includes('test_code=K'), 'Clear must drop test code');
  assertEqualLocal(document.getElementById('lab-review-test').value, '', 'Clear must reset test code field');
  assertEqualLocal(document.getElementById('lab-review-q').value, '', 'Clear must reset patient search');
  assertEqualLocal(document.getElementById('lab-review-sort').value, 'newest', 'Clear must reset sort control');
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'true',
    'Clear must select Active tab');
});

await check('lab review follow-up due date defaults to clinic-local date across midnight', async () => {
  const calls = [];
  const item = labReviewItem();
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes: [
      {
        method: 'GET',
        match: '/api/v1/lab-reviews/doctors',
        response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
      },
      {
        method: 'GET',
        match: '/api/v1/lab-reviews',
        response: {
          items: [item],
          total: 1,
          limit: 20,
          offset: 0,
          counts: labReviewCounts([item]),
        },
      },
    ],
  });
  const document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  const region = document.getElementById('lab-reviews-region');
  await region.querySelectorAll('.lab-review-details-toggle')[0].dispatch('click');
  const RealDate = globalThis.Date;
  const fixedNow = new RealDate('2026-11-03T22:30:00.000Z'); // 00:30 on 4 Nov in Europe/Sofia
  class FixedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(fixedNow.getTime());
      else super(...args);
    }
    static now() { return RealDate.now(); }
  }
  try {
    globalThis.Date = FixedDate;
    await clickButton(document.getElementById('lab-review-details-lab-1'), 'Create linked follow-up');
    assert(document.getElementById('app-dialog').open, 'linked follow-up dialog did not open');
    assertEqualLocal(
      document.getElementById('lab-review-followup-due').value,
      '2026-11-11',
      'default due date must be seven calendar days after the clinic-local today',
    );
  } finally {
    globalThis.Date = RealDate;
  }
});

await check('lab review row details respect permissions and show visible disabled reasons', async () => {
  const cancelled = labReviewItem({
    flag: 'low',
    review_status: 'followed_up',
    acknowledged_at: '2026-10-11T08:00:00Z',
    assigned_to: 'u1',
    assigned_to_display_name: 'Dr Ada Example',
    follow_up_id: 'fu-1',
    follow_up_status: 'cancelled',
    follow_up_due_date: '2026-10-20',
  });
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/lab-reviews/doctors',
      response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
    },
    {
      method: 'GET',
      match: '/api/v1/lab-reviews',
      response: () => ({
        items: [{ ...cancelled }],
        total: 1,
        limit: 20,
        offset: 0,
        counts: labReviewCounts([cancelled]),
      }),
    },
  ];

  const triageNurse = {
    ...NURSE,
    id: 'u-nurse-lab',
    display_name: 'Nora Nurse',
    roles: ['nurse'],
    permissions: [...NURSE.permissions, 'labreview:read', 'labreview:triage'],
  };
  const nurseCalls = [];
  globalThis.fetch = makeFetch({ me: triageNurse, calls: nurseCalls, routes });
  let document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  assert(!nurseCalls.some((call) => call.url.endsWith('/lab-reviews/doctors')),
    'triage nurse without labreview:assign must not fetch the doctor list');
  let region = document.getElementById('lab-reviews-region');
  const ledgerRow = region.querySelector('.lab-review-row');
  assert(ledgerRow, 'lab review row missing');
  const statusCell = ledgerRow.querySelector('.lab-review-cell--status');
  assertContains(textOf(statusCell), 'Follow-up cancelled — action needed',
    'collapsed row must mark cancelled follow-up');
  assertContains(textOf(ledgerRow.querySelector('.lab-review-flag')), '↓', 'low flag must include a down arrow');
  assertContains(textOf(ledgerRow.querySelector('.lab-review-flag')), 'Low', 'low flag must include its word');
  let toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  await toggle.dispatch('click');
  let detailsRow = document.getElementById('lab-review-details-lab-1');
  const nurseDetails = textOf(detailsRow);
  assertContains(nurseDetails, 'Follow-up cancelled — action needed', 'expanded details warning missing');
  assert(buttonByText(detailsRow, 'Link new follow-up'), 'cancelled follow-up must offer Link new follow-up');
  assert(!buttonByText(detailsRow, 'Assign'), 'triage nurse must not see Assign');
  assert(!buttonByText(detailsRow, 'Mark reviewed'), 'Nurse without signoff must not see Mark reviewed');
  const nurseCheckbox = region.querySelectorAll('.lab-review-checkbox')
    .find((box) => box.getAttribute('data-lab-result-id') === 'lab-1');
  assert(nurseCheckbox, 'triage nurse must see a row checkbox');
  nurseCheckbox.checked = true;
  await nurseCheckbox.dispatch('change');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false,
    'triage nurse bulk bar must appear when a row is selected');
  assertEqualLocal(document.getElementById('lab-review-bulk-ack').hidden, false,
    'triage nurse must see bulk Acknowledge');
  assertEqualLocal(document.getElementById('lab-review-bulk-assign-group').hidden, true,
    'triage nurse must not see bulk Assign controls');

  const readOnly = {
    ...DOCTOR,
    id: 'u-readonly',
    display_name: 'Rory Readonly',
    permissions: ['patient:read', 'labreview:read'],
  };
  globalThis.fetch = makeFetch({ me: readOnly, calls: [], routes });
  document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  region = document.getElementById('lab-reviews-region');
  assertEqualLocal(region.querySelectorAll('.lab-review-checkbox').length, 0,
    'read-only user must not see checkboxes');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true,
    'read-only user must not see bulk bar');
  await region.querySelectorAll('.lab-review-details-toggle')[0].dispatch('click');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(!buttonByText(detailsRow, 'Acknowledge'), 'read-only user must not see Acknowledge');
  assert(!buttonByText(detailsRow, 'Assign'), 'read-only user must not see Assign');
  assert(!buttonByText(detailsRow, 'Create linked follow-up'), 'read-only user must not see follow-up actions');
  assert(!buttonByText(detailsRow, 'Link new follow-up'), 'read-only user must not see follow-up actions');
  assert(!buttonByText(detailsRow, 'Mark reviewed'), 'read-only user must not see Mark reviewed');
  assert(
    detailsRow.querySelectorAll('a').some((link) => link.textContent.trim() === 'Open patient'),
    'read-only user must still be able to open the patient',
  );

  const labDoctor = {
    ...DOCTOR,
    id: 'u-doc-signoff',
    display_name: 'Dr Signoff',
    permissions: ['patient:read', 'labreview:read', 'labreview:triage', 'labreview:signoff'],
  };
  const doctorCalls = [];
  globalThis.fetch = makeFetch({ me: labDoctor, calls: doctorCalls, routes });
  document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  assert(!doctorCalls.some((call) => call.url.endsWith('/lab-reviews/doctors')),
    'doctor without labreview:assign must not fetch the doctor list');
  region = document.getElementById('lab-reviews-region');
  toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  await toggle.dispatch('click');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(!buttonByText(detailsRow, 'Assign'), 'doctor must not see Assign');
  assert(buttonByText(detailsRow, 'Acknowledge') === null, 'already acknowledged doctor row hides Acknowledge');
  const review = buttonByText(detailsRow, 'Mark reviewed');
  assert(review && review.disabled, 'signoff user must see disabled Mark reviewed for cancelled follow-up');
  const doctorDetails = textOf(detailsRow);
  assertContains(doctorDetails, 'The linked follow-up is cancelled; link a new follow-up first.',
    'visible cancelled disabled reason missing');
  assert(!doctorDetails.includes('Create a linked follow-up before marking reviewed.'),
    'wrong disabled reason for cancelled follow-up');
});

await check('lab review bulk acknowledge posts once per eligible result and handles partial failure', async () => {
  const calls = [];
  let listCalls = 0;
  let items = [
    labReviewItem({ lab_result_id: 'bulk-1', patient_id: 'p1', patient_display_name: 'Ann Test' }),
    labReviewItem({
      lab_result_id: 'bulk-2', patient_id: 'p2', patient_display_name: 'Bob Test',
      test_name: 'Glucose', test_code: 'GLU',
    }),
    labReviewItem({
      lab_result_id: 'bulk-3', patient_id: 'p1', patient_display_name: 'Ann Test',
      test_name: 'Sodium', test_code: 'NA',
      review_status: 'acknowledged', acknowledged_at: '2026-10-11T08:00:00Z',
    }),
    labReviewItem({
      lab_result_id: 'bulk-4', patient_id: 'p3', patient_display_name: 'Cara Test',
      test_name: 'TSH', test_code: 'TSH',
      review_status: 'reviewed', reviewed_at: '2026-10-11T09:00:00Z',
    }),
  ];
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/lab-reviews/doctors',
      response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
    },
    {
      method: 'GET',
      match: '/api/v1/lab-reviews',
      response: () => {
        listCalls += 1;
        return {
          items: items.map((item) => ({ ...item })),
          total: 25,
          limit: 20,
          offset: 0,
          counts: labReviewCounts(items),
        };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/bulk-1/acknowledge',
      response: () => {
        items = items.map((item) => (item.lab_result_id === 'bulk-1'
          ? { ...item, review_status: 'acknowledged', acknowledged_at: '2026-10-12T08:00:00Z' }
          : item));
        return { ...items.find((item) => item.lab_result_id === 'bulk-1') };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/bulk-2/acknowledge',
      response: { status: 500, message: 'Temporary failure.' },
    },
  ];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, routes });
  const document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  assertEqualLocal(listCalls, 1, 'initial lab review list load count wrong');
  const region = document.getElementById('lab-reviews-region');
  const selectAll = document.getElementById('lab-review-select-all');
  assert(selectAll, 'select all checkbox missing');
  selectAll.checked = true;
  await selectAll.dispatch('change');
  await settle();
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false,
    'bulk bar must show after select all');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '4 selected',
    'select all must count the current page only');
  let rowBoxes = region.querySelectorAll('.lab-review-checkbox').filter(
    (box) => box.getAttribute('data-lab-result-id'),
  );
  assertEqualLocal(rowBoxes.length, 4, 'select column must include every current-page row');
  assert(rowBoxes.every((box) => box.checked), 'select all must check every current-page row');

  await document.getElementById('lab-review-bulk-ack').dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'bulk acknowledge confirmation missing');
  const dialogText = textOf(dialog);
  assertContains(dialogText, 'Acknowledge selected results?', 'bulk acknowledge title missing');
  assertContains(dialogText, 'Lab results to acknowledge: 2. Patients affected: 2.',
    'bulk acknowledgement must state results and patients');
  await clickButton(document.getElementById('app-dialog-actions'), 'Acknowledge');
  await settle(80);

  const posts = calls.filter((call) => call.init.method === 'POST' && call.url.includes('/api/v1/lab-reviews/'));
  assertEqualLocal(posts.length, 2, 'bulk acknowledge must POST once per eligible result and skip ack/reviewed rows');
  assert(posts.some((call) => call.url.endsWith('/lab-reviews/bulk-1/acknowledge')), 'bulk-1 acknowledge missing');
  assert(posts.some((call) => call.url.endsWith('/lab-reviews/bulk-2/acknowledge')), 'bulk-2 acknowledge missing');
  assert(!posts.some((call) => call.url.includes('bulk-3') || call.url.includes('bulk-4')),
    'acknowledged/reviewed rows must be skipped');
  assertEqualLocal(listCalls, 2, 'bulk acknowledge must reload the list once');
  assertContains(textOf(document.getElementById('lab-reviews-status')),
    'Bulk update finished: 1 succeeded, 1 failed.', 'bulk summary counts wrong');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '1 selected',
    'bulk bar must keep failed row selected');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false,
    'failed selection must keep bulk bar visible');
  rowBoxes = region.querySelectorAll('.lab-review-checkbox').filter(
    (box) => box.getAttribute('data-lab-result-id'),
  );
  const checkedIds = rowBoxes.filter((box) => box.checked).map((box) => box.getAttribute('data-lab-result-id'));
  assertEqualLocal(checkedIds.join(','), 'bulk-2', 'failed row must stay checked and succeeded/skipped rows cleared');
});

await check('lab review bulk acknowledge stops on 403 and keeps remaining rows selected', async () => {
  const calls = [];
  const items = [
    labReviewItem({ lab_result_id: 'stop-1', patient_id: 'p1' }),
    labReviewItem({ lab_result_id: 'stop-2', patient_id: 'p2', test_name: 'Glucose', test_code: 'GLU' }),
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes: [
      {
        method: 'GET',
        match: '/api/v1/lab-reviews/doctors',
        response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
      },
      {
        method: 'GET',
        match: '/api/v1/lab-reviews',
        response: () => ({
          items: items.map((item) => ({ ...item })),
          total: items.length,
          limit: 20,
          offset: 0,
          counts: labReviewCounts(items),
        }),
      },
      {
        method: 'POST',
        match: '/api/v1/lab-reviews/stop-1/acknowledge',
        response: { status: 403, message: 'Forbidden.' },
      },
    ],
  });
  const document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  const selectAll = document.getElementById('lab-review-select-all');
  selectAll.checked = true;
  await selectAll.dispatch('change');
  await document.getElementById('lab-review-bulk-ack').dispatch('click');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Acknowledge');
  await settle(60);
  const posts = calls.filter((call) => call.init.method === 'POST' && call.url.includes('/api/v1/lab-reviews/'));
  assertEqualLocal(posts.length, 1, 'bulk actions must stop after a 403');
  assertContains(textOf(document.getElementById('lab-reviews-status')),
    'Bulk update finished: 0 succeeded, 1 failed.', 'stopped bulk summary wrong');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false,
    'unsuccessful rows must remain selected after a 403');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '2 selected',
    'remaining selected count after a 403 wrong');
});

await check('lab review bulk assign confirms patients, skips reviewed rows and clears selection', async () => {
  const calls = [];
  let listCalls = 0;
  let items = [
    labReviewItem({ lab_result_id: 'assign-1', patient_id: 'p1', patient_display_name: 'Ann Test' }),
    labReviewItem({
      lab_result_id: 'assign-2', patient_id: 'p1', patient_display_name: 'Ann Test',
      test_name: 'Glucose', test_code: 'GLU',
    }),
    labReviewItem({
      lab_result_id: 'assign-3', patient_id: 'p2', patient_display_name: 'Bob Test',
      test_name: 'TSH', test_code: 'TSH',
      review_status: 'reviewed', reviewed_at: '2026-10-11T09:00:00Z',
    }),
  ];
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/lab-reviews/doctors',
      response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
    },
    {
      method: 'GET',
      match: '/api/v1/lab-reviews',
      response: () => {
        listCalls += 1;
        return {
          items: items.map((item) => ({ ...item })),
          total: items.length,
          limit: 20,
          offset: 0,
          counts: labReviewCounts(items),
        };
      },
    },
    {
      method: 'POST',
      match: /\/api\/v1\/lab-reviews\/assign-[12]\/assign$/,
      response: ({ path, body }) => {
        const id = path.match(/assign-[12]/)[0];
        items = items.map((item) => (item.lab_result_id === id
          ? { ...item, assigned_to: body.doctor_id, assigned_to_display_name: 'Dr Ada Example' }
          : item));
        return { ...items.find((item) => item.lab_result_id === id) };
      },
    },
  ];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, routes });
  const document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  const region = document.getElementById('lab-reviews-region');
  const selectAll = document.getElementById('lab-review-select-all');
  selectAll.checked = true;
  await selectAll.dispatch('change');
  await settle();
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false,
    'bulk bar must show for selection');
  await document.getElementById('lab-review-bulk-clear').dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true,
    'clear selection must hide the bulk bar');
  assertEqualLocal(selectAll.checked, false, 'clear selection must uncheck select all');

  const rowBoxes = region.querySelectorAll('.lab-review-checkbox').filter(
    (box) => box.getAttribute('data-lab-result-id'),
  );
  for (const box of rowBoxes) {
    if (['assign-1', 'assign-2'].includes(box.getAttribute('data-lab-result-id'))) {
      box.checked = true;
      await box.dispatch('change');
    }
  }
  const doctorSelect = document.getElementById('lab-review-bulk-doctor');
  assertContains(textOf(doctorSelect), 'Dr Ada Example', 'bulk doctor options missing');
  doctorSelect.value = 'u1';
  await document.getElementById('lab-review-bulk-assign').dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'bulk assign confirmation missing');
  assertContains(textOf(dialog), 'Assign selected results?', 'bulk assign title missing');
  assertContains(textOf(dialog), 'Lab results to assign: 2. Patients affected: 1.',
    'bulk assign must count results and patients');
  await clickButton(document.getElementById('app-dialog-actions'), 'Assign');
  await settle(80);

  const posts = calls.filter((call) => call.init.method === 'POST' && call.url.includes('/api/v1/lab-reviews/'));
  assertEqualLocal(posts.length, 2, 'bulk assign must POST per non-reviewed selected row');
  assert(posts.every((call) => JSON.parse(call.init.body).doctor_id === 'u1'),
    'bulk assign must send chosen doctor');
  assert(!posts.some((call) => call.url.includes('assign-3')), 'reviewed row must be skipped by bulk assign');
  assertEqualLocal(listCalls, 2, 'bulk assign must reload the list once');
  assertContains(textOf(document.getElementById('lab-reviews-status')),
    'Bulk update finished: 2 succeeded, 0 failed.', 'bulk assign summary wrong');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true,
    'bulk assign success must clear selection bar');
  assertContains(textOf(region), 'Dr Ada Example', 'bulk assign assignee update missing');
});

await check('lab review triage table renders Bulgarian labels and counts', async () => {
  const item = labReviewItem();
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls: [],
    routes: [
      {
        method: 'GET',
        match: '/api/v1/lab-reviews/doctors',
        response: { items: [{ id: 'u1', display_name: 'Dr Ada Example' }] },
      },
      {
        method: 'GET',
        match: '/api/v1/lab-reviews',
        response: {
          items: [item],
          total: 1,
          limit: 20,
          offset: 0,
          counts: labReviewCounts([item]),
        },
      },
    ],
  });
  const previous = i18n.getLanguage();
  i18n.setLanguage('bg');
  try {
    const document = labReviewDom();
    await freshPage('lab-reviews.js');
    await settle(40);
    const tabs = textOf(document.getElementById('lab-review-status-tabs'));
    for (const expected of ['Активни', 'Отворени', 'Потвърдени', 'Свързан контролен преглед', 'Прегледани', 'Всички']) {
      assertContains(tabs, expected, `Bulgarian tab missing ${expected}`);
    }
    assertEqualLocal(document.getElementById('lab-review-tab-label-active').textContent, 'Активни',
      'Active tab label must use the status translation');
    assertEqualLocal(document.getElementById('lab-review-tab-label-open').textContent, 'Отворени',
      'Open tab label must use the status translation');
    const region = textOf(document.getElementById('lab-reviews-region'));
    const filterText = textOf(document.getElementById('lab-review-filter-form'));
    for (const expected of ['Подредба', 'Първо най-новите', 'Първо най-старите']) {
      assertContains(filterText, expected, `Bulgarian filter label missing ${expected}`);
    }
    for (const expected of [
      'Пациент', 'Тест', 'Резултат', 'Референтен диапазон', 'Събрано', 'Възложено на', 'Статус', 'Подробности',
      'Над нормата',
    ]) {
      assertContains(region, expected, `Bulgarian table label missing ${expected}`);
    }
    assertContains(textOf(document.getElementById('lab-review-tab-active')), '1',
      'Active tab count missing in Bulgarian');
  } finally {
    i18n.setLanguage(previous);
  }
});

await check('lab review inbox keeps empty, error and permission-denied states', async () => {
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    routes: [
      {
        method: 'GET',
        match: '/api/v1/lab-reviews/doctors',
        response: { items: [] },
      },
      {
        method: 'GET',
        match: '/api/v1/lab-reviews',
        response: {
          items: [],
          total: 0,
          limit: 20,
          offset: 0,
          counts: { open: 0, acknowledged: 0, followed_up: 0, reviewed: 0 },
        },
      },
    ],
  });
  let document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  let region = document.getElementById('lab-reviews-region');
  assertContains(textOf(region), 'No lab results to review', 'empty lab inbox title missing');
  assertContains(textOf(region), 'No abnormal lab results match these filters.', 'empty lab inbox message missing');

  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    routes: [
      {
        method: 'GET',
        match: '/api/v1/lab-reviews/doctors',
        response: { items: [] },
      },
      {
        method: 'GET',
        match: '/api/v1/lab-reviews',
        response: { status: 500, message: 'Temporary failure.' },
      },
    ],
  });
  document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  region = document.getElementById('lab-reviews-region');
  assert(region.querySelector('.state-panel--error'), 'lab review error state missing');
  assertContains(textOf(region), 'Something went wrong', 'lab review error message missing');

  const deniedCalls = [];
  const deniedUser = { ...DOCTOR, id: 'u-denied', permissions: ['patient:read'] };
  globalThis.fetch = makeFetch({ me: deniedUser, calls: deniedCalls });
  document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  const deniedBody = textOf(document.getElementById('page-body'));
  assertContains(deniedBody, 'You do not have permission', 'permission denial missing');
  assertContains(deniedBody, 'labreview:read', 'permission denial must name labreview:read');
  assert(!deniedCalls.some((call) => call.url.includes('/lab-reviews') && !call.url.includes('/auth/')),
    'denied user must not fetch lab reviews');
});

report();
