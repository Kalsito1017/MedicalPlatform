// lab reviews render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, buttonByText, clickButton, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { CLIN_ADMIN } from './helpers/fixtures/staff.mjs';

await check('lab review inbox lists abnormal results and completes the linked follow-up flow', async () => {
  const calls = [];
  let item = {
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
  };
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
        counts: {
          open: item.review_status === 'open' ? 1 : 0,
          acknowledged: item.review_status === 'acknowledged' ? 1 : 0,
          followed_up: item.review_status === 'followed_up' ? 1 : 0,
          reviewed: item.review_status === 'reviewed' ? 1 : 0,
        },
      }),
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/acknowledge',
      response: () => {
        item = { ...item, review_status: 'acknowledged', acknowledged_at: '2026-10-11T08:00:00Z' };
        return item;
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/follow-up',
      response: () => {
        item = {
          ...item,
          review_status: 'followed_up',
          follow_up_id: 'fu-1',
          follow_up_status: 'due',
          follow_up_due_date: '2026-10-20',
        };
        return item;
      },
    },
    {
      method: 'POST',
      match: '/api/v1/lab-reviews/lab-1/review',
      response: () => {
        item = { ...item, review_status: 'reviewed', reviewed_at: '2026-10-11T09:00:00Z' };
        return item;
      },
    },
  ];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, routes });
  const document = bootDom([
    ...CHROME_IDS,
    'page-body',
    'lab-reviews-loading',
    'lab-reviews-status',
    'lab-review-filter-form',
    'lab-review-status',
    'lab-review-assigned',
    'lab-review-flag',
    'lab-review-test',
    'lab-review-from',
    'lab-review-to',
    'lab-review-q',
    'lab-review-clear',
    'lab-review-apply',
    'lab-review-counts',
    'lab-reviews-region',
    'lab-reviews-pagination',
  ]);
  await freshPage('lab-reviews.js');
  await settle();
  const region = document.getElementById('lab-reviews-region');
  let text = textOf(region);
  assertContains(text, 'Ann Test', 'patient missing from lab inbox');
  assertContains(text, 'Potassium (K)', 'lab test missing from lab inbox');
  assertContains(text, '5.800', 'lab value missing');
  assertContains(text, 'High', 'flag mark missing');
  assertContains(text, 'Open', 'workflow status missing');
  assertContains(textOf(document.getElementById('lab-review-counts')), 'Open: 1', 'counts missing');

  await clickButton(region, 'Acknowledge');
  await settle();
  assert(
    calls.some((call) => call.url.endsWith('/lab-reviews/lab-1/acknowledge') && call.init.method === 'POST'),
    'acknowledge POST missing',
  );
  text = textOf(region);
  assertContains(text, 'Acknowledged', 'acknowledged mark missing');

  await clickButton(region, 'Create linked follow-up');
  assert(document.getElementById('app-dialog').open, 'linked follow-up dialog did not open');
  assertContains(document.getElementById('lab-review-followup-reason').value, 'Potassium', 'follow-up reason not prefilled');
  document.getElementById('lab-review-followup-due').value = '2026-10-20';
  await document.getElementById('lab-review-followup-create').dispatch('click');
  await settle();
  const followUpCall = calls.find((call) => call.url.endsWith('/lab-reviews/lab-1/follow-up') && call.init.method === 'POST');
  assert(followUpCall, 'linked follow-up POST missing');
  assertEqualLocal(JSON.parse(followUpCall.init.body).due_date, '2026-10-20', 'follow-up due date wrong');
  assertContains(textOf(region), 'Follow-up linked', 'follow-up linked mark missing');
  const reviewButton = buttonByText(region, 'Mark reviewed');
  assert(reviewButton && !reviewButton.disabled, 'Mark reviewed must enable once follow-up is linked');

  await reviewButton.dispatch('click');
  await settle();
  assert(
    calls.some((call) => call.url.endsWith('/lab-reviews/lab-1/review') && call.init.method === 'POST'),
    'review POST missing',
  );
  assertContains(textOf(region), 'Reviewed', 'reviewed mark missing');

  const filtered = document.getElementById('lab-review-status');
  filtered.value = 'reviewed';
  await document.getElementById('lab-review-filter-form').dispatch('submit');
  await settle();
  const lastList = calls.filter((call) => call.url.startsWith('/api/v1/lab-reviews?') || call.url === '/api/v1/lab-reviews').at(-1);
  assertContains(lastList.url, 'status=reviewed', 'status filter not sent');
});

await check('lab review follow-up due date defaults to clinic-local date across midnight', async () => {
  const calls = [];
  const item = {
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
    review_status: 'open',
    assigned_to: null,
    assigned_to_display_name: null,
    acknowledged_at: null,
    follow_up_id: null,
    follow_up_status: null,
    follow_up_due_date: null,
    reviewed_at: null,
  };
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
          counts: { open: 1, acknowledged: 0, followed_up: 0, reviewed: 0 },
        },
      },
    ],
  });
  const document = bootDom([
    ...CHROME_IDS,
    'page-body',
    'lab-reviews-loading',
    'lab-reviews-status',
    'lab-review-filter-form',
    'lab-review-status',
    'lab-review-assigned',
    'lab-review-flag',
    'lab-review-test',
    'lab-review-from',
    'lab-review-to',
    'lab-review-q',
    'lab-review-clear',
    'lab-review-apply',
    'lab-review-counts',
    'lab-reviews-region',
    'lab-reviews-pagination',
  ]);
  await freshPage('lab-reviews.js');
  await settle();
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
    await clickButton(document.getElementById('lab-reviews-region'), 'Create linked follow-up');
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

report();
