/* Render-path smoke: executes the real frontend page modules in Node against a
 * minimal DOM shim (/tmp/opencode/domshim.mjs) and a stubbed backend that
 * speaks the frozen docs/API.md contract. This verifies that render flows run
 * without throwing and produce expected text. It is NOT a real browser:
 * layout, CSS, focus, and screen-reader behaviour are unverified here. */

/* ---------------------------------------------------------------------------
 * frontend/tests/render-smoke.mjs — render-path smoke for the buildless
 * frontend. Runs the real page modules in Node against a minimal DOM shim
 * (./domshim.mjs) and a stubbed backend that speaks the frozen docs/API.md
 * contract shapes.
 *
 * Run with:  node tests/render-smoke.mjs   (from the frontend/ directory)
 *
 * What this verifies: page render flows execute without throwing and produce
 * the expected text/structure (list + pagination, patient sections, per-section
 * 403 handling, empty/offline states, login validation + uniform 401 message,
 * role-aware nav, anonymous redirect, admin staff table + create/role/activate
 * flows with confirm dialogs and 403/409 rendering, one-time generated
 * password display, AI assistant panel states: answer labelling, 503
 * unavailable, 429 rate limit, 2000-char limit, loading/cancel, permission
 * gating), plus the wave UI patterns: heart loaders replaced atomically by
 * content, stale-while-revalidate (cache hit renders instantly, background
 * refetch updates the DOM only on change), the ⌘K command menu (open, filter,
 * run, Esc + focus restore, bounded patient entries, real shortcut list),
 * optimistic staff mutations with rollback and error toasts, and undo toasts
 * whose Undo action runs the inverse API call, plus the wave UI-B patterns:
 * hero placeholders (heart loader) settling on the ready class, the
 * view-transition helper (usage + instant fallback), swipe-to-dismiss sheets
 * (below-threshold keeps the sheet, above-threshold dismisses WITHOUT
 * confirming), interruptible-animation class re-targeting under rapid
 * toggling, predictive back (LIFO overlay unwinding via popstate/history
 * simulation), idle module warm-up with modulepreload hints, hover-intent
 * patient prefetch (permission-gated, in-memory), and idempotency keys on
 * mutating requests, and the wave UI-C responsive contract: the command
 * palette's arrow-follow scroll ({block:'nearest'} on the NEW active option),
 * wrap-safe long names in patient cards and the patient header,
 * and the narrow-width structure contract (card-stacked tables, labelled
 * keyboard-focusable scroll regions — the shim has no layout, real layout at
 * 320–430px is browser-verified).
 * What this does NOT verify: real browser DOM, layout/CSS, focus behaviour,
 * screen-reader output, and live backend integration.
 * ------------------------------------------------------------------------- */

import { installDom, fixture, textOf, settle, dispatchWindowEvent, scrollIntoViewCalls } from './domshim.mjs';

const JS = new URL('../assets/js/', import.meta.url).href;
// Shared module for date expectations: Intl output varies slightly across ICU
// versions (e.g. "Sept" vs "Sep"), so assertions compare against ui.formatDate.
const ui = await import(JS + 'ui.js');
const i18n = await import(JS + 'i18n.js');
// The in-memory response cache survives across module instances; every scenario
// boots a fresh document (= a fresh page load), so it starts cold exactly like
// a real navigation. The SWR scenario loads twice within one scenario.
const cache = await import(JS + 'cache.js');
// Wave UI-B pattern modules (shared instances with the page modules).
const prefetch = await import(JS + 'prefetch.js');
const toast = await import(JS + 'toast.js');
const notificationCenter = await import(JS + 'notification-center.js');
let scenarioId = 0;
const results = [];

async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error && error.message ? error.message : String(error) });
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertContains(text, needle, message) {
  assert(text.includes(needle), `${message} — expected to find ${JSON.stringify(needle)} in output`);
}

async function waitFor(condition, timeout = 1200) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    if (condition()) return true;
    await settle(20);
  }
  return false;
}

const DOCTOR = {
  id: 'u1',
  email: 'doctor@example.com',
  display_name: 'Dr Ada Example',
  roles: ['doctor'],
  permissions: ['patient:read', 'lab:read', 'prescription:read'],
  is_active: true,
};
const PATIENT_WRITER = {
  ...DOCTOR,
  permissions: [...DOCTOR.permissions, 'patient:write', 'followup:read', 'followup:write'],
};
const AI_VOICE_DOCTOR = {
  ...DOCTOR,
  permissions: [...DOCTOR.permissions, 'appointment:write'],
};
const PATIENT_NURSE = {
  ...DOCTOR,
  id: 'u-nurse',
  display_name: 'Nora Nurse',
  roles: ['nurse'],
  permissions: ['patient:read', 'lab:read', 'prescription:read'],
};
const MESSAGING_DOCTOR = {
  ...DOCTOR,
  permissions: [...DOCTOR.permissions, 'message:read', 'message:write'],
};
const SYSTEM_LOG_EVENT = {
  id: 'audit:11111111-1111-1111-1111-111111111111',
  timestamp: '2026-11-09T10:00:00.123456Z',
  severity: 'info',
  category: 'patients',
  event_type: 'patient.read',
  description: 'Patient record accessed',
  actor_id: 'u1',
  resource_type: 'patient',
  resource_reference: 'p1',
  request_id: 'req-log-1',
  outcome: 'success',
  metadata: {},
};
const SYSTEM_LOG_STAFF = {
  items: [DOCTOR],
  total: 1,
  limit: 100,
  offset: 0,
};
const SYSTEM_LOGS_PAGE = {
  items: [SYSTEM_LOG_EVENT],
  total: 1,
  limit: 50,
  offset: 0,
  counts: { total: 1, info: 1, success: 0, warning: 0, error: 0, security: 0 },
  start: '2026-11-09T09:45:00Z',
  end: '2026-11-09T10:00:00Z',
  timezone: 'UTC',
};
const SYSTEM_LOG_IDS = [
  'page-body',
  'logs-loading',
  'logs-status',
  'logs-connection',
  'logs-last-connected',
  'logs-last-event',
  'logs-stat-total',
  'logs-stat-info',
  'logs-stat-success',
  'logs-stat-warning',
  'logs-stat-error',
  'logs-stat-security',
  'logs-filter-form',
  'logs-severity',
  'logs-category',
  'logs-range',
  'logs-custom',
  'logs-start',
  'logs-end',
  'logs-actor',
  'logs-event-type',
  'logs-request-id',
  'logs-outcome',
  'logs-search',
  'logs-apply',
  'logs-reset',
  'logs-filter-error',
  'logs-timezone',
  'logs-terminal',
  'logs-empty',
  'logs-pause',
  'logs-autoscroll',
  'logs-copy-visible',
  'logs-export',
  'logs-clear',
  'logs-new-indicator',
];
const MESSAGE_ATTACHMENT = {
  id: 'att1',
  filename: 'rota.pdf',
  content_type: 'application/pdf',
  size_bytes: 2048,
  created_at: '2026-12-24T10:00:00Z',
};
const MESSAGE_FROM_DOC = {
  id: 'm1',
  sender_id: 'u9',
  sender_display_name: 'Doc Sender',
  recipient_id: 'u2',
  recipient_display_name: 'Cal Admin',
  subject: 'Rota review',
  body: 'Please review the rota for next week.',
  read_at: null,
  attachment: MESSAGE_ATTACHMENT,
  created_at: '2026-12-24T10:00:00Z',
  updated_at: '2026-12-24T10:00:00Z',
};
const MESSAGE_FROM_ME = {
  id: 'm2',
  sender_id: 'u2',
  sender_display_name: 'Cal Admin',
  recipient_id: 'u9',
  recipient_display_name: 'Doc Sender',
  subject: null,
  body: 'Thanks for the update.',
  read_at: '2026-12-24T10:05:00Z',
  attachment: null,
  created_at: '2026-12-24T10:05:00Z',
  updated_at: '2026-12-24T10:05:00Z',
};
const MESSAGE_CONVERSATION = {
  staff_id: 'u9',
  display_name: 'Doc Sender',
  roles: ['doctor'],
  is_active: true,
  can_message: true,
  unread_count: 1,
  last_message: MESSAGE_FROM_DOC,
};
const MESSAGE_CONVERSATION_ATTACHMENT = {
  staff_id: 'u10',
  display_name: 'Nurse Person',
  roles: ['nurse'],
  is_active: true,
  can_message: true,
  unread_count: 0,
  last_message: {
    id: 'm0',
    sender_id: 'u2',
    sender_display_name: 'Cal Admin',
    recipient_id: 'u10',
    recipient_display_name: 'Nurse Person',
    subject: null,
    body: '',
    read_at: null,
    attachment: {
      id: 'att2',
      filename: 'notes.txt',
      content_type: 'text/plain',
      size_bytes: 120,
      created_at: '2026-12-23T09:00:00Z',
    },
    created_at: '2026-12-23T09:00:00Z',
    updated_at: '2026-12-23T09:00:00Z',
  },
};
const MESSAGE_CONVERSATION_INACTIVE = {
  staff_id: 'u12',
  display_name: 'Former Nurse',
  roles: ['nurse'],
  is_active: false,
  can_message: false,
  unread_count: 0,
  last_message: {
    id: 'm-inactive',
    sender_id: 'u12',
    sender_display_name: 'Former Nurse',
    recipient_id: 'u2',
    recipient_display_name: 'Cal Admin',
    subject: 'Old subject',
    body: 'History stays readable.',
    read_at: '2026-12-20T09:00:00Z',
    attachment: null,
    created_at: '2026-12-20T09:00:00Z',
    updated_at: '2026-12-20T09:00:00Z',
  },
};
const MESSAGE_RECIPIENTS = {
  items: [
    { id: 'u9', display_name: 'Doc Sender', roles: ['doctor'] },
    { id: 'u10', display_name: 'Nurse Person', roles: ['nurse'] },
    { id: 'u11', display_name: 'Admin Person', roles: ['clinical_admin'] },
  ],
};
const MESSAGES_IDS = [
  'page-body',
  'messages-loading',
  'messages-status',
  'messages-heading',
  'messages-new',
  'messages-search-form',
  'messages-search',
  'messages-workspace',
  'messages-list-panel',
  'messages-region',
  'messages-list-pagination',
  'messages-detail',
];

const CLIN_ADMIN = {
  id: 'u2',
  email: 'admin@example.com',
  display_name: 'Cal Admin',
  roles: ['clinical_admin'],
  permissions: [
    'patient:read',
    'patient:write',
    'patient:delete',
    'lab:read',
    'prescription:read',
    'staff:read',
    'staff:manage',
    'role:assign',
    'audit:read',
    'analytics:read',
    'message:read',
    'message:write',
    'logs:read',
    'appointment:read',
    'appointment:write',
    'appointment:manage_availability',
    'appointment:export',
    'followup:read',
    'followup:write',
    'labreview:read',
    'labreview:triage',
    'labreview:signoff',
  ],
  is_active: true,
};
const PATIENT = {
  id: 'p1',
  mrn: 'MRN-0001',
  display_name: 'Ann Test',
  given_name: 'Ann',
  family_name: 'Test',
  date_of_birth: '1980-05-04',
  sex: 'F',
};
// Fixtures mirror backend/app/schemas/patient.py field names exactly.
const SUMMARY = {
  patient: PATIENT,
  encounters: [{ id: 'e1', encounter_type: 'office_visit', occurred_at: '2026-09-14', summary: 'Routine follow-up.' }],
  latest_labs: [{ test_name: 'Haemoglobin', value_num: '13.5', unit: 'g/dL', collected_at: '2026-09-14' }],
  active_prescriptions: [{ medication_name: 'Amoxicillin', dose_amount: '500', dose_unit: 'mg', route: 'Oral' }],
};
const LABS = {
  items: [
    {
      id: 'l1',
      test_code: 'HGB',
      test_name: 'Haemoglobin',
      value_num: '13.5',
      unit: 'g/dL',
      ref_low: '12.0',
      ref_high: '17.0',
      status: 'normal',
      collected_at: '2026-09-14',
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};
const LAB_TRENDS = {
  patient_id: 'p1',
  window_days: 365,
  series: [
    {
      test_code: 'HGB',
      test_name: 'Haemoglobin',
      unit: 'g/dL',
      ref_low: '12.0',
      ref_high: '17.0',
      points: [
        { collected_at: '2026-08-01', value_num: '11.8', flag: 'low' },
        { collected_at: '2026-09-14', value_num: '13.5', flag: 'normal' },
      ],
      abnormal_count: 1,
    },
    {
      test_code: 'GLU',
      test_name: 'Fasting glucose',
      unit: 'mg/dL',
      ref_low: '70.0',
      ref_high: '99.0',
      points: [
        { collected_at: '2026-07-01', value_num: '104.0', flag: 'high' },
        { collected_at: '2026-09-14', value_num: '92.0', flag: 'normal' },
      ],
      abnormal_count: 1,
    },
  ],
  truncated: false,
};
const PRESCRIPTIONS = {
  items: [
    {
      id: 'rx1',
      medication_name: 'Amoxicillin',
      dose_amount: '500',
      dose_unit: 'mg',
      route: 'Oral',
      frequency: 'Three times daily',
      status: 'active',
      start_date: '2026-09-14',
      end_date: null,
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};
const ENCOUNTERS = {
  items: [
    {
      id: 'e1',
      patient_id: 'p1',
      occurred_at: '2026-09-14T09:30:00Z',
      encounter_type: 'office_visit',
      summary: 'Routine follow-up.',
      weight_kg: '70.50',
      height_cm: '165.00',
    },
  ],
  total: 1,
  limit: 100,
  offset: 0,
};

/* -------------------------------------------- admin + AI panel fixtures */

const NURSE = {
  id: 'u7',
  email: 'nurse@example.com',
  display_name: 'Nan Nurse',
  roles: ['nurse'],
  permissions: [
    'patient:read',
    'message:read',
    'message:write',
    'lab:read',
    'prescription:read',
    'appointment:read',
    'appointment:write',
    'followup:read',
    'followup:write',
  ],
  is_active: true,
};

// Permission-driven UI gate fixture: no real role lacks patient:read in the
// three-role model (admin gained clinical reads), so the "no patient access"
// gates are exercised with an explicit permission set, not a role.
const NO_PATIENT_READ = {
  id: 'u8',
  email: 'ops@example.com',
  display_name: 'Oli Ops',
  roles: [],
  permissions: ['staff:read', 'staff:manage', 'role:assign', 'audit:read'],
  is_active: true,
};

function staffUser(overrides) {
  return {
    id: 'u-1',
    email: 'person@example.com',
    display_name: 'Pat Person',
    roles: [],
    is_active: true,
    created_at: '2026-10-26T13:00:00Z',
    updated_at: '2026-10-26T13:00:00Z',
    ...overrides,
  };
}

const AUDIT_EVENT = {
  id: 'ae1',
  actor_user_id: 'u2',
  actor_email: 'admin@example.com',
  actor_display_name: 'Cal Admin',
  action: 'role.grant',
  resource_type: 'user_role',
  resource_id: 'u-3:doctor',
  outcome: 'success',
  request_id: 'req-77',
  created_at: '2026-10-26T13:05:00Z',
};

const AI_ANSWER = {
  answer: 'The latest haemoglobin is 13.5 g/dL.\n\nIt is within the recorded reference range.',
  used_tools: ['get_patient_lab_results'],
  citations: [{ type: 'lab_result', id: 'LAB-0001' }],
  model: 'model-1',
  ai_generated: true,
};

const AI_GENERAL_ANSWER = {
  answer: 'One patient is on metformin.\n\nThe record consulted is listed below.',
  used_tools: ['search_authorized_patients', 'get_recent_prescriptions'],
  citations: [
    { type: 'patient', id: 'p1', label: 'Ann Test', detail: 'MRN-0001' },
    { type: 'prescription', id: 'rx1', label: 'Metformin', detail: 'Ann Test · MRN-0001 · active' },
  ],
  model: 'model-1',
  ai_generated: true,
};

// A doctor-scannable Markdown answer as the prompt steers it: bold summary,
// a pipe table with a header separator row, bolded numeric results/flags,
// and a trailing "### Records consulted" section (Bulgarian answer text —
// the backend steers answers to Bulgarian by default).
const AI_MARKDOWN_ANSWER = {
  answer: [
    '**Обобщение:** 2-ма пациенти с отклонения в калия (K) — и двамата с повишени стойности.',
    '',
    '| Пациент | Тест | Стойност | Флаг |',
    '|---|---|---|---|',
    '| 5340c8c2-… | K | **6.1 mmol/L** | **високо ↑** |',
    '| 9f2c11aa-… | K | **5.9 mmol/L** | **високо ↑** |',
    '',
    '### Records consulted',
    '',
    '- 5340c8c2-…',
    '- 9f2c11aa-…',
  ].join('\n'),
  used_tools: ['find_patients_by_lab'],
  citations: [{ type: 'patient', id: 'p1' }],
  model: 'model-1',
  ai_generated: true,
};

/* Conversation history fixtures (docs/API.md "AI assistant" history). */
const minutesAgo = (n) => new Date(Date.now() - n * 60 * 1000).toISOString();
const CONVERSATIONS = {
  items: [
    {
      id: 'c1',
      patient_id: 'p1',
      question: 'What is the latest haemoglobin?',
      answer: 'The latest haemoglobin is 13.5 g/dL.\n\nIt is within the recorded reference range.',
      used_tools: ['get_patient_lab_results'],
      citations: [{ type: 'patient', id: 'p1' }, { type: 'lab_result', id: 'LAB-0001' }],
      model: 'model-1',
      created_at: minutesAgo(5),
    },
    {
      id: 'c2',
      patient_id: null,
      question: 'Which patients are on metformin?',
      answer: 'One patient is on metformin.',
      used_tools: ['find_patients_by_medication'],
      citations: [],
      model: 'model-1',
      created_at: minutesAgo(90),
    },
  ],
  total: 2,
  limit: 20,
  offset: 0,
};
const EMPTY_CONVERSATIONS = { items: [], total: 0, limit: 20, offset: 0 };

const THREADS = {
  items: [
    {
      id: 'thread-1',
      patient_id: null,
      title: 'What is the latest haemoglobin?',
      pinned: false,
      message_count: 2,
      created_at: minutesAgo(5),
      updated_at: minutesAgo(5),
    },
    {
      id: 'thread-2',
      patient_id: null,
      title: 'Which patients are on metformin?',
      pinned: false,
      message_count: 2,
      created_at: minutesAgo(90),
      updated_at: minutesAgo(90),
    },
  ],
  total: 2,
  limit: 20,
  offset: 0,
};
const EMPTY_THREADS = { items: [], total: 0, limit: 20, offset: 0 };
const THREAD_MESSAGES = {
  'thread-1': {
    items: [
      {
        id: 'msg-1a',
        role: 'user',
        content: 'What is the latest haemoglobin?',
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: minutesAgo(6),
      },
      {
        id: 'msg-1b',
        role: 'assistant',
        content: 'The latest haemoglobin is 13.5 g/dL.\n\nIt is within the recorded reference range.',
        source: 'typed',
        used_tools: ['get_patient_lab_results'],
        citations: [{ type: 'patient', id: 'p1' }, { type: 'lab_result', id: 'LAB-0001' }],
        model: 'model-1',
        created_at: minutesAgo(5),
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  },
  'thread-2': {
    items: [
      {
        id: 'msg-2a',
        role: 'user',
        content: 'Which patients are on metformin?',
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: minutesAgo(91),
      },
      {
        id: 'msg-2b',
        role: 'assistant',
        content: 'One patient is on metformin.',
        source: 'typed',
        used_tools: ['find_patients_by_medication'],
        citations: [],
        model: 'model-1',
        created_at: minutesAgo(90),
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  },
};

/* -------------------------------------------- analytics fixtures (wave U) */

// Mirrors the documented GET /analytics/summary payload exactly
// (docs/API.md "Analytics"): ints everywhere, bounded lists.
const ANALYTICS_DAYS = Array.from(
  { length: 14 },
  (_, index) => `2026-10-${String(index + 1).padStart(2, '0')}`,
);

const ANALYTICS_SECURITY_TREND = ANALYTICS_DAYS.map((day, index) => ({
  day,
  successful_signins: index % 5 === 0 ? 4 : 2,
  failed_signins: index % 6 === 0 ? 1 : 0,
  permission_denials: index % 7 === 0 ? 1 : 0,
  patient_reads: 2 + (index % 3),
  lab_reads: index % 2 === 0 ? 2 : 1,
  prescription_reads: index % 3 === 0 ? 2 : 1,
  ai_requests: index % 4 === 0 ? 2 : 1,
}));

const ANALYTICS_SECURITY_TOTALS = ANALYTICS_SECURITY_TREND.reduce(
  (totals, day) => {
    for (const key of Object.keys(totals)) totals[key] += day[key];
    return totals;
  },
  {
    successful_signins: 0,
    failed_signins: 0,
    permission_denials: 0,
    patient_reads: 0,
    lab_reads: 0,
    prescription_reads: 0,
    ai_requests: 0,
  },
);

const ANALYTICS_APPOINTMENT_TREND = ANALYTICS_DAYS.map((day, index) => ({
  day,
  total: index < 12 ? 1 : 0,
  completed: index < 4 ? 1 : 0,
  cancelled: index === 4 ? 1 : 0,
  no_show: index === 5 ? 1 : 0,
}));

const ANALYTICS_WEEKDAYS = [
  ['Monday', 2],
  ['Tuesday', 3],
  ['Wednesday', 2],
  ['Thursday', 2],
  ['Friday', 2],
  ['Saturday', 1],
  ['Sunday', 0],
].map(([label, count], weekday) => ({ weekday, label, count }));

const ANALYTICS_HOURS = Array.from({ length: 24 }, (_, hour) => ({
  hour,
  count: hour >= 8 && hour <= 16 ? (hour % 3) + 1 : 0,
}));

// Mirrors the documented GET /analytics/summary payload exactly
// (docs/API.md "Analytics"): ints, bounded lists, zero-filled series.
const ANALYTICS_SUMMARY = {
  generated_at: '2026-10-14T18:15:00Z',
  range: {
    start: '2026-10-01',
    end: '2026-10-14',
    days: 14,
    previous_start: '2026-09-17',
    previous_end: '2026-09-30',
    timezone: 'UTC',
    appointment_timezone: 'Europe/Sofia',
  },
  counts: {
    patients: 45,
    encounters: 167,
    labs: 415,
    prescriptions: 104,
    active_prescriptions: 62,
    diagnoses_active: 90,
    staff_active: 3,
    staff_inactive: 1,
    ai_conversations: 12,
  },
  activity: {
    new_patients: 8,
    encounters: 24,
    lab_results: 58,
    prescriptions_written: 9,
    appointments: 12,
    ai_requests: 12,
    successful_signins: ANALYTICS_SECURITY_TOTALS.successful_signins,
    failed_signins: ANALYTICS_SECURITY_TOTALS.failed_signins,
    permission_denials: ANALYTICS_SECURITY_TOTALS.permission_denials,
  },
  previous_activity: {
    new_patients: 5,
    encounters: 20,
    lab_results: 50,
    prescriptions_written: 11,
    appointments: 10,
    ai_requests: 9,
    successful_signins: 26,
    failed_signins: 2,
    permission_denials: 2,
  },
  comparisons: {
    new_patients: { current: 8, previous: 5, change_pct: 60.0 },
    encounters: { current: 24, previous: 20, change_pct: 20.0 },
    lab_results: { current: 58, previous: 50, change_pct: 16.0 },
    prescriptions_written: { current: 9, previous: 11, change_pct: -18.2 },
    appointments: { current: 12, previous: 10, change_pct: 20.0 },
    ai_requests: { current: 12, previous: 9, change_pct: 33.3 },
  },
  patients: {
    new_patients: 8,
    returning_patients: 14,
    active_patients: 22,
    encounters: 24,
    avg_encounters_per_day: 1.7,
    by_encounter_type: [
      { encounter_type: 'office_visit', count: 14 },
      { encounter_type: 'follow_up', count: 6 },
      { encounter_type: 'telehealth', count: 4 },
    ],
    trend: ANALYTICS_DAYS.map((day, index) => ({ day, encounters: index % 4 })),
    timezone: 'UTC',
  },
  appointments: {
    total: 12,
    by_status: { scheduled: 3, confirmed: 2, arrived: 1, in_room: 1, completed: 3, cancelled: 1, no_show: 1 },
    by_visit_type: [
      { visit_type: 'Consultation', count: 5 },
      { visit_type: 'Follow-up', count: 3 },
      { visit_type: 'Analytics Probe', count: 2 },
    ],
    by_weekday: ANALYTICS_WEEKDAYS,
    by_hour: ANALYTICS_HOURS,
    trend: ANALYTICS_APPOINTMENT_TREND,
    utilization: {
      booked_minutes: 360,
      available_minutes: 720,
      utilization_pct: 50.0,
      doctors_with_schedule: 2,
    },
    timezone: 'Europe/Sofia',
  },
  labs: {
    total: 58,
    status_mix: { final: 50, preliminary: 6, pending: 2 },
    abnormal_rate: { abnormal: 17, total: 50, pct: 34.0 },
    classification: {
      normal: 33,
      high: 11,
      low: 6,
      unclassified: 8,
      missing_reference_ranges: 6,
      reference_coverage_pct: 86.2,
    },
    top_abnormal_tests: [
      { test_code: 'GLU', test_name: 'Glucose, fasting', abnormal_count: 5 },
      { test_code: 'HBA1C', test_name: 'HbA1c', abnormal_count: 4 },
      { test_code: 'K', test_name: 'Potassium', abnormal_count: 3 },
      { test_code: 'HGB', test_name: 'Hemoglobin', abnormal_count: 2 },
    ],
    trend: ANALYTICS_DAYS.map((day, index) => ({
      day,
      total: 4 + (index % 3),
      evaluable: 3 + (index % 3),
      abnormal: index % 4,
    })),
    timezone: 'UTC',
  },
  prescriptions: {
    total: 9,
    by_status: { active: 5, completed: 2, stopped: 1, cancelled: 1 },
    lifetime_by_status: { active: 62, completed: 22, stopped: 12, cancelled: 8 },
    trend: ANALYTICS_DAYS.map((day, index) => ({ day, prescriptions: index % 3 })),
    timezone: 'UTC',
    date_basis: 'start_date',
  },
  security: {
    totals: ANALYTICS_SECURITY_TOTALS,
    trend: ANALYTICS_SECURITY_TREND,
    timezone: 'UTC',
  },
  ai_usage: {
    total_requests: 12,
    successful: 10,
    failed: 1,
    denied: 1,
    success_rate: 90.9,
    top_tools: [
      { tool: 'get_patient_summary', calls: 9, failures: 1 },
      { tool: 'get_patient_lab_results', calls: 7, failures: 0 },
      { tool: 'find_patients_by_medication', calls: 4, failures: 0 },
    ],
    latency: {
      available: false,
      average_ms: null,
      reason: 'Per-request AI latency is not persisted.',
    },
    voice: {
      available: false,
      reason: 'Voice transcription requests are intentionally ephemeral.',
    },
    timezone: 'UTC',
  },
  data_quality: {
    checks: [
      {
        key: 'lab_missing_reference_ranges',
        label: 'Lab results missing reference ranges',
        count: 6,
        denominator: 58,
        scope: 'period',
        kind: 'classification',
        note: 'A missing range cannot be classified.',
      },
      {
        key: 'lab_unclassified',
        label: 'Unclassified lab results',
        count: 8,
        denominator: 58,
        scope: 'period',
        kind: 'classification',
        note: 'Text-only or missing usable bound.',
      },
      {
        key: 'patient_missing_date_of_birth',
        label: 'Patients without a recorded date of birth',
        count: 2,
        denominator: 45,
        scope: 'current',
        kind: 'optional_metadata',
        note: 'Optional demographic field; not a data error.',
      },
      {
        key: 'patient_missing_blood_type',
        label: 'Patients without a recorded blood type',
        count: 7,
        denominator: 45,
        scope: 'current',
        kind: 'optional_metadata',
        note: 'Optional clinical field.',
      },
      {
        key: 'encounter_missing_practitioner',
        label: 'Encounters without a practitioner',
        count: 1,
        denominator: 24,
        scope: 'period',
        kind: 'optional_metadata',
        note: 'Practitioner attribution is nullable.',
      },
      {
        key: 'appointment_missing_visit_type',
        label: 'Appointments without a visit type',
        count: 2,
        denominator: 12,
        scope: 'period',
        kind: 'optional_metadata',
        note: 'Visit type is optional scheduling metadata.',
      },
    ],
  },
  system_health: {
    backend: 'operational',
    database: 'connected',
    api_error_rate: {
      available: false,
      rate_pct: null,
      reason: 'API error rates are not persisted in the audit stream.',
    },
    llm: {
      configured: true,
      availability: 'not_monitored',
      note: 'No persisted provider-health probe; AI ask outcomes are reported above.',
    },
    voice: {
      configured: true,
      availability: 'not_monitored',
      note: 'Transcription requests are intentionally not audited or persisted.',
    },
  },
  staff: {
    active_total: 3,
    inactive_total: 1,
    by_role: [
      { role: 'doctor', count: 2 },
      { role: 'nurse', count: 2 },
      { role: 'clinical_admin', count: 1 },
    ],
  },
};

const ANALYTICS_IDS = [
  'page-body',
  'analytics-loading',
  'analytics-generated-at',
  'analytics-period-label',
  'analytics-refresh',
  'analytics-status',
  'analytics-error-region',
  'analytics-filter-form',
  'analytics-range-trigger',
  'analytics-range-label',
  'analytics-range-popover',
  'analytics-range-presets',
  'analytics-range-calendar',
  'analytics-range-apply',
  'analytics-range-cancel',
  'analytics-range-clear',
  'analytics-range-error',
  'analytics-filter-summary',
  'kpi-region',
  'patients-region',
  'appointments-region',
  'labs-region',
  'prescriptions-region',
  'security-region',
  'ai-region',
  'quality-region',
  'health-region',
  'staff-region',
];

const AI_PAGE_IDS = [
  'page-body',
  'ai-workspace',
  'ai-rail-backdrop',
  'ai-empty-state',
  { id: 'ai-empty-title', tag: 'h2', text: 'How can I help?' },
  { id: 'ai-empty-subtitle', tag: 'p', class: 'ai-empty-state__subtitle', text: 'Ask about patient records, laboratory results, or medical information.' },
  'ai-suggestions',
  'ai-response-region',
  'ai-question-form',
  'ai-question',
  'ai-question-error',
  'ai-submit',
  'ai-stop',
  'ai-composer-box',
  'ai-composer-actions',
  { id: 'ai-attach', tag: 'button', disabled: true },
  'ai-pinned-section',
  'ai-pinned-list',
  'ai-recent-heading',
  'ai-load-more',
  'ai-sidebar-collapse',
  'ai-new-chat-top',
  'ai-chat-scroll',
  'ai-voice-button',
  'ai-voice-surface-host',
  'ai-voice-preview',
  'ai-status',
  'ai-history',
  'ai-history-list',
  { id: 'ai-history-menu-button', tag: 'button', attrs: { 'aria-expanded': 'false' } },
  { id: 'ai-history-menu', hidden: true },
  { id: 'ai-history-clear', tag: 'button', attrs: { role: 'menuitem' } },
  'ai-history-search',
  'ai-history-status',
  'ai-history-toggle',
  { id: 'ai-rail-collapse', tag: 'button' },
  { id: 'ai-toolbar-menu-button', tag: 'button', attrs: { 'aria-expanded': 'false' } },
  { id: 'ai-toolbar-menu', hidden: true },
  { id: 'ai-reading-toggle', tag: 'button', attrs: { 'aria-pressed': 'false' }, children: [{ tag: 'span', class: 'ai-reading-toggle__label', text: 'Expand view' }] },
  { id: 'ai-disclaimer', tag: 'p', text: 'AI responses may be incomplete or inaccurate. Verify against source records before clinical use.' },
  'ai-history-close',
  'ai-new-conversation',
];

const ADMIN_IDS = [
  'admin-loading',
  'create-staff-section',
  'create-staff-form',
  'create-email',
  'create-email-error',
  'create-name',
  'create-name-error',
  'create-password',
  'create-password-error',
  'create-role',
  'create-submit',
  'create-status',
  'staff-section',
  'staff-status',
  'staff-region',
  {
    id: 'permissions-dropdown',
    tag: 'div',
    children: [
      {
        id: 'permissions-toggle',
        tag: 'button',
        attrs: { type: 'button', 'aria-expanded': 'false', 'aria-controls': 'permissions-panel' },
      },
      {
        id: 'permissions-panel',
        tag: 'div',
        attrs: { hidden: '' },
        children: ['permissions-status', 'permissions-region'],
      },
    ],
  },
  'sessions-section',
  'sessions-status',
  'sessions-region',
  'audit-section',
  'audit-status',
  'audit-region',
];
const AI_IDS = [
  'ai-panel',
  'ai-patient-context',
  'ai-chat-scroll',
  'ai-history-count',
  {
    id: 'ai-expand-view',
    tag: 'button',
    attrs: { type: 'button', 'aria-pressed': 'false', 'aria-label': 'Expand view' },
    children: [{ tag: 'span', class: 'ai-patient-expand__label', text: 'Expand view' }],
  },
  'ai-question-form',
  'ai-question',
  'ai-question-error',
  'ai-composer-box',
  'ai-composer-actions',
  'ai-submit',
  'ai-stop',
  'ai-voice-button',
  'ai-voice-surface-host',
  'ai-voice-help',
  'ai-status',
  'ai-response-region',
  'ai-quick-actions',
  'ai-quick-note',
  'ai-history',
  'ai-history-list',
];
const PATIENT_IDS = [
  'page-body',
  'patient-heading',
  'patient-avatar',
  'demographics-region',
  'summary-region',
  'lab-trends-region',
  'labs-region',
  'prescriptions-region',
  'encounters-region',
  'outcomes-region',
  'print-status',
  'print-record',
  'remove-patient',
  ...AI_IDS,
];

const PRINT_BUTTON_FIXTURE = {
  id: 'print-patient-record',
  tag: 'button',
  attrs: { type: 'button', 'aria-describedby': 'print-status' },
};

// Shared patient-tab DOM contract for tests that need to open a hidden tab.
// Hidden tabs load lazily (Labs/Prescriptions/AI history), so tests must
// activate the matching tab before asserting its rendered data.
const PATIENT_TAB_FIXTURE = [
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
        id: 'tab-timeline',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-timeline', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Timeline',
      },
      {
        id: 'tab-labs',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-labs', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Labs',
      },
      {
        id: 'tab-prescriptions',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-prescriptions', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Prescriptions',
      },
      {
        id: 'tab-encounters',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-encounters', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Encounters',
      },
      {
        id: 'tab-outcomes',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-outcomes', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Outcomes',
      },
      {
        id: 'tab-followups',
        tag: 'button',
        class: 'tab',
        attrs: { role: 'tab', 'aria-controls': 'panel-followups', 'aria-selected': 'false', tabindex: '-1' },
        text: 'Follow-ups',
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
  { id: 'panel-timeline', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-labs', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-prescriptions', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-encounters', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-outcomes', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-followups', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  { id: 'panel-ai-patient', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
];

function buttonByText(root, text) {
  return root.querySelectorAll('button').find((button) => button.textContent.trim() === text) || null;
}

async function clickButton(root, text) {
  const button = buttonByText(root, text);
  if (!button) throw new Error(`button not found: ${text}`);
  await button.dispatch('click');
}

function firstRow(root) {
  const body = root.querySelector('tbody');
  return body ? body.querySelector('tr') : null;
}

function badgeTexts(root) {
  return root.querySelectorAll('.badge').map((badge) => badge.textContent);
}

const json = (status, body, headers = {}) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: {
    get: (name) => {
      const key = Object.keys(headers).find((h) => h.toLowerCase() === name.toLowerCase());
      return key ? headers[key] : null;
    },
  },
  json: async () => body,
});

const PATIENT_DIAGNOSES = {
  items: [
    {
      id: 'dx1',
      code: 'I10',
      name: 'Hypertension',
      status: 'active',
      onset_date: null,
      code_description: 'ЕСЕНЦИАЛНА [ПЪРВИЧНА] ХИПЕРТОНИЯ',
      code_description_en: 'Essential (primary) hypertension',
      code_status: 'confirmed',
      code_version: 'NCPHA-2026-08-06 + 2025/2026 updates',
    },
  ],
  total: 1,
  limit: 20,
  offset: 0,
};

const EMPTY_MY_DAY = {
  current_user: { id: 'u1', display_name: 'Dr Ada Example', roles: ['doctor'] },
  date: '2026-12-09',
  timezone: 'Europe/Sofia',
  scope: 'personal',
  generated_at: new Date().toISOString(),
  appointments: {
    available: true,
    reason: null,
    counts: { total: 0, upcoming: 0, completed: 0, cancelled: 0, no_show: 0 },
    items: [],
  },
  upcoming_visits: [],
  recent_completed: [],
  messages: { available: true, reason: null, unread_total: 0 },
  ai_activity: {
    available: true,
    reason: null,
    active_count: 0,
    completed_unacknowledged: 0,
    failed_unacknowledged: 0,
    items: [],
  },
  follow_ups: {
    available: true,
    reason: null,
    active_count: 0,
    overdue_count: 0,
    items: [],
  },
};

function makeFetch({ me = DOCTOR, patients, patient, summary, diagnoses = PATIENT_DIAGNOSES, labs, trend = LAB_TRENDS, prescriptions, encounters = ENCOUNTERS, staff, audit, sessions = { items: [], total: 0, limit: 20, offset: 0 }, permissionPolicy = null, ai, conversations, threads, threadMessages = THREAD_MESSAGES, analytics, messages, messageRecipients, messageCounts, conversationMessages, conversationRead, dashboard = EMPTY_MY_DAY, routes = [], calls = [] }) {
  // A payload carrying a numeric `status` (and no `ok` flag) is an error
  // response: { status, code?, message?, retryAfter? }. A non-200 success
  // carries `ok: true` (e.g. { status: 204, ok: true }).
  const respond = (payload) => {
    if (payload instanceof Error) throw payload;
    if (payload && typeof payload === 'object' && typeof payload.status === 'number' && payload.ok !== true) {
      const code = payload.code || ({
        400: 'validation_error',
        401: 'unauthenticated',
        403: 'forbidden',
        404: 'not_found',
        409: 'conflict',
        429: 'rate_limited',
        500: 'internal_error',
        503: 'dependency_unavailable',
      }[payload.status] || 'forbidden');
      const headers = payload.retryAfter != null ? { 'Retry-After': String(payload.retryAfter) } : {};
      return json(
        payload.status,
        { error: { code, message: payload.message || '', request_id: payload.requestId || 'req-test' } },
        headers,
      );
    }
    if (payload && typeof payload === 'object' && payload.ok === true) {
      return json(payload.status, payload.body !== undefined ? payload.body : null);
    }
    return json(200, payload);
  };
  return async (url, init = {}) => {
    calls.push({ url, init });
    const [path] = url.split('?');
    const method = (init.method || 'GET').toUpperCase();

    for (const route of routes) {
      const routeMethod = (route.method || 'GET').toUpperCase();
      const matches = typeof route.match === 'string' ? path === route.match : route.match.test(path);
      if (routeMethod !== method || !matches) continue;
      const isJsonBody = typeof init.body === 'string';
      const payload = typeof route.response === 'function'
        ? route.response({
            path,
            method,
            init,
            body: isJsonBody && init.body ? JSON.parse(init.body) : null,
            formData: !isJsonBody && init.body ? init.body : null,
          })
        : route.response;
      return respond(payload);
    }

    if (path.endsWith('/auth/me')) {
      return respond(me);
    }
    if (path.endsWith('/dashboard/my-day') && method === 'GET') {
      return respond(dashboard);
    }
    if (path.endsWith('/auth/login')) return json(200, me);
    if (path.endsWith('/auth/logout')) return json(204, null);
    if (/\/patients\/[^/]+\/timeline$/.test(path)) {
      if (routes && routes.some((route) => String(route.match).includes('timeline'))) {
        // handled by route list above; this guard is only for clarity
      }
      throw new Error(`unstubbed timeline request: ${method} ${url}`);
    }
    if (/\/patients\/[^/]+\/notes\/[^/]+$/.test(path)) {
      throw new Error(`unstubbed note request: ${method} ${url}`);
    }
    if (/\/patients\/[^/]+\/labs\/trends$/.test(path)) return respond(trend);
    if (/\/patients\/[^/]+\/diagnoses$/.test(path)) return respond(diagnoses);
    if (/\/patients\/[^/]+\/labs$/.test(path)) return respond(labs);
    if (/\/patients\/[^/]+\/prescriptions$/.test(path)) return respond(prescriptions);
    if (/\/patients\/[^/]+\/encounters$/.test(path)) return respond(encounters);
    if (/\/patients\/[^/]+\/summary$/.test(path)) return respond(summary);
    if (/\/patients\/[^/]+$/.test(path)) return respond(patient);
    if (path.endsWith('/patients')) return respond(patients);
    if (path.endsWith('/staff/sessions') && method === 'GET') {
      return respond(sessions);
    }
    if (path.endsWith('/staff/permission-policy') && method === 'GET') {
      return respond(permissionPolicy || {
        items: [
          {
            role: 'nurse',
            permission: 'appointment:write',
            description: 'Create, reschedule and cancel appointments for any doctor, including voice scheduling.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
          {
            role: 'nurse',
            permission: 'followup:write',
            description: 'Create follow-up requirements for patients and update their status.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
          {
            role: 'nurse',
            permission: 'labreview:triage',
            description: 'Acknowledge abnormal lab results, assign them to a doctor and create linked follow-ups.',
            default_enabled: true,
            enabled: true,
            overridden: false,
          },
        ],
      });
    }
    if (path.endsWith('/staff') && method === 'GET') {
      if (staff === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(staff);
    }
    if (path.endsWith('/audit') && method === 'GET') {
      if (audit === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(audit);
    }
    if (path.endsWith('/ai/ask') && method === 'POST') {
      if (ai === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(ai);
    }
    if (path.endsWith('/ai/threads') && method === 'GET') {
      const page = threads || EMPTY_THREADS;
      const params = new URLSearchParams(url.split('?')[1] || '');
      let items = Array.isArray(page.items) ? page.items.slice() : [];
      if (params.get('pinned') === 'true') items = items.filter((item) => item.pinned);
      if (params.get('pinned') === 'false') items = items.filter((item) => !item.pinned);
      const query = (params.get('q') || '').toLowerCase();
      if (query) items = items.filter((item) => String(item.title || '').toLowerCase().includes(query));
      return respond({ ...page, items, total: items.length });
    }
    if (path.endsWith('/ai/threads') && method === 'POST') {
      const created = {
        id: 'thread-new',
        patient_id: null,
        title: 'New thread',
        pinned: false,
        message_count: 0,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      if (threads) {
        threads.items = [created, ...(threads.items || [])];
        threads.total = (threads.total || 0) + 1;
      }
      return json(201, created);
    }
    if (/\/ai\/threads\/[^/]+\/messages$/.test(path) && method === 'GET') {
      const id = path.match(/\/ai\/threads\/([^/]+)\/messages$/)[1];
      return respond(threadMessages[id] || { items: [], total: 0, limit: 100, offset: 0 });
    }
    if (/\/ai\/threads\/[^/]+$/.test(path) && method === 'GET') {
      const id = path.match(/\/ai\/threads\/([^/]+)$/)[1];
      const found = threads && threads.items.find((item) => item.id === id);
      return respond(found || { status: 404, message: 'Thread not found.' });
    }
    if (/\/ai\/threads\/[^/]+$/.test(path) && method === 'PATCH') {
      const id = path.match(/\/ai\/threads\/([^/]+)$/)[1];
      const found = threads && threads.items.find((item) => item.id === id);
      const patch = typeof init.body === 'string' ? JSON.parse(init.body) : {};
      if (found && typeof patch.pinned === 'boolean') found.pinned = patch.pinned;
      if (found && typeof patch.title === 'string' && patch.title.trim()) found.title = patch.title.trim();
      return respond(found ? { ...found } : { status: 404, message: 'Thread not found.' });
    }
    if (/\/ai\/threads\/[^/]+$/.test(path) && method === 'DELETE') {
      const id = path.match(/\/ai\/threads\/([^/]+)$/)[1];
      if (threads) {
        threads.items = (threads.items || []).filter((item) => item.id !== id);
        threads.total = Math.max(0, (threads.total || 0) - 1);
      }
      return json(204, null);
    }
    if (path.endsWith('/ai/threads') && method === 'DELETE') {
      if (threads) {
        threads.items = [];
        threads.total = 0;
      }
      return json(204, null);
    }
    if (path.endsWith('/ai/conversations') && method === 'GET') {
      return respond(conversations === undefined ? EMPTY_CONVERSATIONS : conversations);
    }
    if (path.endsWith('/ai/conversations') && method === 'DELETE') {
      return json(204, null);
    }
    if (/\/ai\/conversations\/[^/]+$/.test(path) && method === 'DELETE') {
      return json(204, null);
    }
    if (path.endsWith('/messages/counts') && method === 'GET') {
      const counts = messageCounts || {
        inbox_total: 0,
        unread_total: 0,
        sent_total: 0,
      };
      return respond(counts);
    }
    if (/\/messages\/conversations\/[^/]+\/read$/.test(path) && method === 'POST') {
      const staffId = decodeURIComponent(path.match(/\/messages\/conversations\/([^/]+)\/read$/)[1]);
      if (typeof conversationRead === 'function') return respond(conversationRead(staffId));
      if (conversationRead !== undefined) return respond(conversationRead);
      return json(200, { updated: 0 });
    }
    if (/\/messages\/conversations\/[^/]+$/.test(path) && method === 'GET') {
      const staffId = decodeURIComponent(path.match(/\/messages\/conversations\/([^/]+)$/)[1]);
      const page = conversationMessages && conversationMessages[staffId];
      if (page === undefined) {
        throw new Error(`unstubbed conversation messages request: ${method} ${url}`);
      }
      const params = new URLSearchParams(url.split('?')[1] || '');
      const limit = Number(params.get('limit')) || 50;
      const offset = Number(params.get('offset')) || 0;
      const items = Array.isArray(page.items) ? page.items.slice() : [];
      return respond({
        ...page,
        items: items.slice(offset, offset + limit),
        total: Number.isFinite(Number(page.total)) ? Number(page.total) : items.length,
        limit,
        offset,
      });
    }
    if (path.endsWith('/messages/conversations') && method === 'GET') {
      if (messages === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      const params = new URLSearchParams(url.split('?')[1] || '');
      let items = Array.isArray(messages.items) ? messages.items.slice() : [];
      const query = (params.get('q') || '').toLowerCase();
      if (query) {
        items = items.filter((item) => {
          const name = String(item.display_name || '').toLowerCase();
          const last = item.last_message || {};
          const subject = String(last.subject || '').toLowerCase();
          const body = String(last.body || '').toLowerCase();
          return name.includes(query) || subject.includes(query) || body.includes(query);
        });
      }
      const limit = Number(params.get('limit')) || 50;
      const offset = Number(params.get('offset')) || 0;
      const total = query
        ? items.length
        : (Number.isFinite(Number(messages.total)) ? Number(messages.total) : items.length);
      return respond({
        ...messages,
        items: items.slice(offset, offset + limit),
        total,
        limit,
        offset,
      });
    }
    if (path.endsWith('/messages/recipients') && method === 'GET') {
      if (messageRecipients === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(messageRecipients);
    }
    if (path.endsWith('/messages') && method === 'GET') {
      if (messages === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(messages);
    }
    if (path.endsWith('/analytics/summary') && method === 'GET') {
      if (analytics === undefined) throw new Error(`unstubbed request: ${method} ${url}`);
      return respond(analytics);
    }
    throw new Error(`unstubbed request: ${method} ${url}`);
  };
}

async function freshPage(moduleName) {
  scenarioId += 1;
  return import(`${JS}${moduleName}?scenario=${scenarioId}`);
}

function bootDom(ids) {
  cache.clearCache();
  const document = installDom();
  fixture(document, ids);
  globalThis.location.pathname = '/page.html';
  globalThis.location.redirectedTo = null;
  globalThis.location.replace = (url) => {
    globalThis.location.redirectedTo = url;
  };
  globalThis.location.assign = (url) => {
    globalThis.location.redirectedTo = url;
  };
  return document;
}

const CHROME_IDS = ['global-status', 'nav-toggle', 'site-nav', 'user-area', 'main'];

/* ---------------------------------------------------- patients list happy path */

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

await check('doctor creates a patient and nurse does not get the control', async () => {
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
  assertEqualLocal(newButton.hidden, false, 'doctor with patient:write must see Add patient');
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

  globalThis.fetch = makeFetch({
    me: NURSE,
    calls: [],
    patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 },
  });
  const nurseDocument = bootDom(pageIds);
  await freshPage('patients.js');
  await settle();
  assertEqualLocal(nurseDocument.getElementById('patient-new').hidden, true, 'nurse must not see Add patient');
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

/* ------------------------------------------------------- patient detail page */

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

/* --------------------------------------------------------- AI assistant panel */

await check('Prepare Patient Brief deep link opens AI Patient and submits the summary question', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    encounters: ENCOUNTERS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1&brief=1';
  await freshPage('patient.js');
  await settle(40);

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'brief must use the existing AI ask workflow');
  assertEqualLocal(JSON.parse(askCall.init.body).patient_id, 'p1', 'brief must stay on this patient');
  assertContains(JSON.parse(askCall.init.body).question, 'Summarize this patient', 'brief question missing');
});

await check('AI panel renders the answer with tools and citations', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'AI endpoint not called');
  const body = JSON.parse(askCall.init.body);
  assertEqualLocal(body.patient_id, 'p1', 'patient_id missing from the AI request');
  assertEqualLocal(body.question, 'What is the latest haemoglobin?', 'question missing from the AI request');
  assertEqualLocal(input.value, '', 'a sent typed question must clear the AI Patient composer');

  const region = textOf(document.getElementById('ai-response-region'));
  assertContains(region, 'The latest haemoglobin is 13.5 g/dL.', 'answer text missing');
  assertContains(region, 'It is within the recorded reference range.', 'second answer paragraph missing');
  assert(!region.includes('AI-generated'), 'AI-generated badge must not render');
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelectorAll('.badge').length,
    0,
    'the answer must not carry an AI-generated badge',
  );
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelectorAll('.alert').length,
    0,
    'no disclaimer note may render in the answer turn',
  );
  assertContains(region, 'Sources consulted', 'sources label missing');
  assertContains(region, 'get_patient_lab_results', 'tool chip missing');
  assertContains(region, 'Laboratory result', 'citation label missing');
  assert(!region.includes('LAB-0001'), 'raw citation id must not be visible');
  assert(!region.includes('Model:'), 'model name must not render');
  assert(!region.includes('model-1'), 'model identifier must not render');
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelector('.heart-loader__img'),
    null,
    'the rendered answer must replace the heart loader',
  );
});

await check('AI panel shows a calm unavailable state on 503, not a crash', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: { status: 503, code: 'dependency_unavailable', message: 'The LLM is not configured.' },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const text = textOf(region);
  assertContains(text, 'AI Patient unavailable', 'unavailable title missing');
  assertContains(text, 'runs without a language model', 'unavailable explanation missing');
  assertEqualLocal(region.querySelector('.state-panel--error'), null, '503 must not render as an error crash');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must stay usable after 503');
});

await check('AI panel rate limits with a retry countdown on 429', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: { status: 429, code: 'rate_limited', message: '', retryAfter: 45 },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const text = textOf(document.getElementById('ai-response-region'));
  assertContains(text, 'Too many questions', 'rate-limit title missing');
  assertContains(text, '45 seconds', 'retry countdown missing');
  assertEqualLocal(document.getElementById('ai-response-region').querySelector('.state-panel--error'), null, '429 must not render as a crash');
});

await check('AI panel enforces the 2000-character question limit', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  const submit = document.getElementById('ai-submit');
  input.value = 'x'.repeat(2001);
  await input.dispatch('input');
  assertContains(textOf(document.getElementById('ai-question-error')), '2000', 'over-limit error missing');
  assertEqualLocal(submit.disabled, true, 'submit must disable over the limit');
  assertEqualLocal(input.getAttribute('aria-invalid'), 'true', 'textarea must be marked invalid over the limit');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  assertEqualLocal(calls.filter((call) => call.url.includes('/ai/ask')).length, 0, 'no request may be sent over the limit');

  input.value = 'x'.repeat(2000);
  await input.dispatch('input');
  assertEqualLocal(submit.disabled, false, 'submit must enable at exactly 2000 characters');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'request missing at exactly 2000 characters');
  assertEqualLocal(JSON.parse(askCall.init.body).question.length, 2000, 'question length wrong');
});

await check('AI panel shows a loading state and supports stopping the generation', async () => {
  const baseFetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/ai/ask')) {
      // Pending request that rejects with AbortError when the signal aborts,
      // exactly like a real fetch() in the browser.
      return new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => {
            const error = new Error('The request was aborted.');
            error.name = 'AbortError';
            reject(error);
          });
        }
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const pendingAnswer = document.getElementById('ai-response-region');
  assertContains(textOf(pendingAnswer), 'Consulting the assistant', 'loading state missing');
  assert(pendingAnswer.querySelector('.heart-loader__img'), 'the pending answer must show the heart loader');
  assert(pendingAnswer.querySelector('.heart-loader--lg'), 'the answer region takes the lg heart');
  assertEqualLocal(pendingAnswer.querySelector('.ai-avatar'), null, 'loading state must not show the assistant plus avatar');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop button must show while loading');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send button must hide while loading');

  await document.getElementById('ai-stop').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('ai-response-region')), 'Request stopped', 'stop outcome missing');
  assertContains(textOf(document.getElementById('ai-status')), 'Request stopped', 'stop not announced');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must re-enable after cancel');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send button must return after cancel');
});

await check('AI panel is not interactive without permission to view patients', async () => {
  globalThis.fetch = makeFetch({
    me: NO_PATIENT_READ,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  assertEqualLocal(document.getElementById('ai-question-form').hidden, true, 'question form must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-expand-view').hidden, true, 'expand control must hide without patient:read');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'only available to accounts that can view this patient',
    'permission note missing',
  );
});

await check('clinical display vocabulary localizes only in English', async () => {
  const clinical = await import(`${JS}clinical-i18n.js?clinical-test=${Date.now()}`);
  const previousLanguage = i18n.getLanguage();
  try {
    i18n.setLanguage('en');
    assertEqualLocal(clinical.localizeClinicalText('Калий (K)'), 'Potassium (K)', 'lab test translation missing');
    assertEqualLocal(clinical.localizeClinicalText('Амлодипин'), 'Amlodipine', 'medication translation missing');
    assertEqualLocal(clinical.localizeClinicalText('перорално'), 'oral', 'route translation missing');
    assertEqualLocal(clinical.localizeClinicalText('веднъж дневно'), 'once daily', 'frequency translation missing');
    assertEqualLocal(
      clinical.localizeClinicalText('Амбулаторен преглед — контрола на кръвното налягане.'),
      'Outpatient visit — blood pressure review.',
      'encounter summary translation missing',
    );
    assertEqualLocal(
      clinical.localizeClinicalText('Хронична бъбречна болест, стадий 3'),
      'Chronic kidney disease, stage 3',
      'diagnosis translation missing',
    );
    const note = clinical.localizeClinicalText(
      'Бележка за Иван. Оплаквания: умора, световъртеж при изправяне. Оценка: анемия: хемоглобинът е под референтните стойности, вероятно желязодефицитна. Предложен план: повторно изследване на хемоглобин и феритин след 6 седмици; обмисляне на изследвания на желязния статус.',
    );
    assertContains(note, 'Note for Иван.', 'note heading translation missing');
    assertContains(note, 'Symptoms: fatigue, dizziness on standing.', 'note symptoms translation missing');
    assertContains(note, 'Assessment: anemia:', 'note assessment translation missing');
    assertContains(note, 'Proposed plan: repeat hemoglobin and ferritin in 6 weeks', 'note plan translation missing');
    assertEqualLocal(clinical.localizeClinicalText('Free text not in the catalogue'), 'Free text not in the catalogue', 'unknown clinical text must pass through');
    assertContains(
      clinical.localizeClinicalAnswer('**Амлодипин** 10 mg once daily; potassium is high.'),
      '**Amlodipine** 10 mg once daily',
      'English answer copied a Bulgarian medication name',
    );
    assertEqualLocal(
      clinical.localizeClinicalAnswer('Това е български отговор с Амлодипин.'),
      'Това е български отговор с Амлодипин.',
      'Bulgarian answers must not be rewritten as English',
    );
    i18n.setLanguage('bg');
    assertEqualLocal(clinical.localizeClinicalText('Калий (K)'), 'Калий (K)', 'Bulgarian must keep stored clinical text');
  } finally {
    i18n.setLanguage(previousLanguage);
  }
});

/* ------------------------------------------------- AI Assistant page (general) */

await check('AI Assistant shows the calm welcome state, 2-column suggestions, and secondary menus', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const empty = document.getElementById('ai-empty-state');
  const suggestions = document.getElementById('ai-suggestions');
  assertEqualLocal(empty.hidden, false, 'welcome state must show for a new conversation');
  assertContains(textOf(document.getElementById('ai-empty-title')), 'How can I help?', 'welcome heading missing');
  assertContains(
    textOf(document.getElementById('ai-empty-subtitle')),
    'Ask about patient records, laboratory results, or medical information.',
    'welcome subtitle missing',
  );
  assertEqualLocal(suggestions.hidden, false, 'suggested questions must show in the welcome state');
  assertEqualLocal(suggestions.querySelectorAll('button').length, 4, 'four starter questions expected');
  assertContains(textOf(suggestions), 'Which patients have abnormal potassium results?', 'potassium suggestion missing');
  assertContains(textOf(suggestions), 'Which patients went through me in the last 7 days?', 'recent patient suggestion missing');
  assertEqualLocal(document.getElementById('ai-attach').disabled, true, 'unavailable attachment control must be disabled');
  assertContains(textOf(document.getElementById('ai-disclaimer')), 'Verify against source records', 'clinical AI disclaimer missing');

  // Secondary workspace controls live in a menu rather than cluttering the topbar.
  const toolbarTrigger = document.getElementById('ai-toolbar-menu-button');
  const toolbarMenu = document.getElementById('ai-toolbar-menu');
  const reading = document.getElementById('ai-reading-toggle');
  assertEqualLocal(toolbarMenu.hidden, true, 'workspace options menu must start closed');
  toolbarTrigger.focus();
  await toolbarTrigger.dispatch('click');
  assertEqualLocal(toolbarMenu.hidden, false, 'workspace options menu must open');
  assertEqualLocal(toolbarTrigger.getAttribute('aria-expanded'), 'true', 'toolbar menu must expose aria-expanded');
  assertEqualLocal(document.activeElement, reading, 'opening toolbar menu must focus its first action');
  await document.dispatch('keydown', { key: 'Escape', preventDefault() {} });
  assertEqualLocal(toolbarMenu.hidden, true, 'Escape must close the toolbar menu');
  assertEqualLocal(document.activeElement, toolbarTrigger, 'Escape must restore toolbar focus');

  // Clear history is in the conversation overflow menu, not a permanent footer button.
  const historyTrigger = document.getElementById('ai-history-menu-button');
  const historyMenu = document.getElementById('ai-history-menu');
  assertEqualLocal(historyMenu.hidden, true, 'conversation options menu must start closed');
  await historyTrigger.dispatch('click');
  assertEqualLocal(historyMenu.hidden, false, 'conversation options menu must open');
  assertEqualLocal(historyTrigger.getAttribute('aria-expanded'), 'true', 'history menu must expose aria-expanded');
  assertEqualLocal(document.activeElement, document.getElementById('ai-history-clear'), 'history menu must focus Clear history');
  await historyTrigger.dispatch('click');
  assertEqualLocal(historyMenu.hidden, true, 'history menu trigger must toggle closed');
});

await check('AI Assistant moves language and theme controls into the workspace menu on phones', async () => {
  const previousMatchMedia = globalThis.matchMedia;
  globalThis.fetch = makeFetch({ me: DOCTOR, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  globalThis.matchMedia = (query) => ({
    matches: query === '(max-width: 620px)',
    media: String(query),
    addEventListener() {},
    removeEventListener() {},
  });
  try {
    await freshPage('ai-assistant.js');
    await settle();
    const menu = document.getElementById('ai-toolbar-menu');
    assert(menu.querySelector('.language-switcher'), 'language selector must be reachable in the compact toolbar menu');
    assert(menu.querySelector('.theme-switcher'), 'theme selector must be reachable in the compact toolbar menu');
    assertEqualLocal(document.getElementById('user-area').querySelector('.user-chip') !== null, true, 'user profile must stay in the toolbar');
  } finally {
    if (previousMatchMedia === undefined) delete globalThis.matchMedia;
    else globalThis.matchMedia = previousMatchMedia;
  }
});

await check('AI page sends a general question and renders bubbles, chips, and linked citations', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  assertContains(textOf(document.getElementById('site-nav')), 'AI Assistant', 'nav item missing for patient:read');

  // Suggested questions are plain shortcuts that fill the composer.
  await clickButton(document.getElementById('ai-suggestions'), 'Which patients are on metformin?');
  const input = document.getElementById('ai-question');
  assertEqualLocal(input.value, 'Which patients are on metformin?', 'suggestion did not fill the composer');

  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'AI endpoint not called');
  const body = JSON.parse(askCall.init.body);
  assert(!('patient_id' in body), 'general lookup must not send patient_id');
  assertEqualLocal(body.question, 'Which patients are on metformin?', 'question missing from the request');

  assertEqualLocal(document.getElementById('ai-empty-state').hidden, true, 'welcome state must hide once the conversation starts');
  const region = textOf(document.getElementById('ai-response-region'));
  assertContains(region, 'Which patients are on metformin?', 'user question bubble missing');
  assertContains(region, 'One patient is on metformin.', 'answer text missing');
  assert(!region.includes('AI-generated'), 'AI-generated badge must not render');
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelectorAll('.alert').length,
    0,
    'no disclaimer note may render in the answer turn',
  );
  assertContains(region, 'Sources consulted', 'sources label missing');
  assertContains(region, 'search_authorized_patients', 'tool chip missing');
  assertContains(region, 'Records consulted', 'citations label missing');
  assertContains(region, 'Patient record', 'patient citation label missing');
  assertContains(region, 'Ann Test', 'patient citation name missing');
  assertContains(region, 'MRN-0001', 'patient citation MRN missing');
  assertContains(region, 'Prescription', 'prescription citation label missing');
  assertContains(region, 'Metformin', 'prescription citation medication missing');
  assert(!region.includes('Model:'), 'model name must not render');
  assert(!region.includes('model-1'), 'model identifier must not render');

  const hrefs = document.getElementById('ai-response-region').querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('patient.html?id=p1'), 'patient citation link missing');
});

await check('AI Assistant submits a background job and keeps the composer usable', async () => {
  const calls = [];
  const jobs = [];
  const messages = {};
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-bg-1',
          kind: 'assistant',
          status: 'queued',
          patient_id: null,
          thread_id: body.thread_id,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads: { items: [], total: 0 },
    threadMessages: messages,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Review the latest potassium result.';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assert(
    calls.some((call) => call.url.endsWith('/ai/jobs') && (call.init.method || 'GET') === 'POST'),
    'background job endpoint not called',
  );
  assert(!calls.some((call) => call.url.includes('/ai/ask')), 'job flow must not call the sync endpoint');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'working in the background',
    'background status missing',
  );
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop button must show while the background job is pending');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send button must yield to stop while the background job is pending');
  assertEqualLocal(document.getElementById('ai-question').disabled, false, 'composer input must remain usable');

  const job = jobs[0];
  job.status = 'completed';
  job.answer = 'The latest potassium is 4.1 mmol/L.';
  job.completed_at = new Date().toISOString();
  job.answer_available = true;
  messages[job.thread_id] = {
    items: [
      {
        id: 'm-user',
        role: 'user',
        content: job.question,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: job.created_at,
      },
      {
        id: 'm-assistant',
        role: 'assistant',
        content: job.answer,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: 'stub-model',
        created_at: job.completed_at,
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  };
  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job } });
  await settle();
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'The latest potassium is 4.1 mmol/L.',
    'completed background answer did not render',
  );
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'stop button must hide after the answer');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send button must return after the answer');
});

await check('AI Assistant stop button cancels a pending background job', async () => {
  const calls = [];
  const jobs = [];
  const messages = {};
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-stop-1',
          kind: 'assistant',
          status: 'queued',
          patient_id: null,
          thread_id: body.thread_id,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: '/api/v1/ai/jobs/job-stop-1/cancel',
      response: () => {
        jobs[0].status = 'failed';
        jobs[0].error = { code: 'cancelled', message: 'The AI request was cancelled.' };
        return { status: 200, ok: true, body: jobs[0] };
      },
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads: { items: [], total: 0, limit: 20, offset: 0 },
    threadMessages: messages,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  await clickButton(document.getElementById('ai-suggestions'), 'Which patients are on metformin?');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop must show for a pending job');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send must hide while pending');
  const job = jobs[0];
  await document.getElementById('ai-stop').dispatch('click');
  await settle();

  const cancelCall = calls.find(
    (call) => call.url.endsWith(`/ai/jobs/${job.id}/cancel`)
      && (call.init.method || 'GET') === 'POST',
  );
  assert(cancelCall, 'stop must call the job cancel endpoint');
  const text = textOf(region);
  assertContains(text, 'Which patients are on metformin?', 'stopped question must stay visible');
  assertContains(text, 'Request stopped.', 'stopped note missing');
  assert(!text.includes('working in the background'), 'pending panel must clear after stop');
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'stop must hide after cancellation');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send must return after cancellation');

  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job: jobs[0] } });
  await settle();
  assert(!textOf(region).includes('AI Assistant request failed'),
    'cancelled jobs must not render a failure panel');
});

await check('AI Assistant keeps a pending job when its session is selected and renamed', async () => {
  const calls = [];
  const jobs = [];
  const messages = {};
  const threads = { items: [], total: 0, limit: 20, offset: 0 };
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-rename-1',
          kind: 'assistant',
          status: 'queued',
          patient_id: null,
          thread_id: body.thread_id,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: messages,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  await clickButton(document.getElementById('ai-suggestions'), 'Which patients are on metformin?');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertContains(textOf(region), 'working in the background', 'pending background state missing');
  const job = jobs[0];
  assert(job && job.thread_id, 'background job thread missing');
  const messageFetches = () => calls.filter(
    (call) => call.url.includes(`/ai/threads/${job.thread_id}/messages`),
  ).length;
  assertEqualLocal(messageFetches(), 0, 'new thread must not fetch messages before selection');

  const list = document.getElementById('ai-history-list');
  const selectButton = list.querySelector('.ai-thread__select');
  assert(selectButton, 'new session row missing from the rail');
  await selectButton.dispatch('click');
  await settle();
  assert(!textOf(region).includes('Loading conversation'), 'selecting the active pending session must not reload it');
  assertContains(textOf(region), 'working in the background', 'pending state lost after selecting its session');
  assertEqualLocal(messageFetches(), 0, 'selecting the active pending session must not abort or reload the job');

  const renameButton = list.querySelector('.ai-thread__rename');
  assert(renameButton, 'rename control missing while pending');
  await renameButton.dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'rename dialog must open during a pending job');
  const titleInput = document.getElementById('ai-thread-title-input');
  titleInput.value = 'Renamed while pending';
  await clickButton(dialog, 'Save');
  await settle();
  assertContains(textOf(list), 'Renamed while pending', 'renamed title missing from the rail');
  assertContains(textOf(region), 'working in the background', 'renaming must keep the pending job visible');

  job.status = 'completed';
  job.answer = 'The patient on metformin is Ann Test.';
  job.completed_at = new Date().toISOString();
  job.answer_available = true;
  messages[job.thread_id] = {
    items: [
      {
        id: 'msg-pending-user',
        role: 'user',
        content: job.question,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: job.created_at,
      },
      {
        id: 'msg-pending-assistant',
        role: 'assistant',
        content: job.answer,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: 'stub-model',
        created_at: job.completed_at,
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  };
  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job } });
  await settle();
  assertContains(textOf(region), 'The patient on metformin is Ann Test.', 'answer missing after renaming during generation');
  assert(!textOf(region).includes('working in the background'), 'pending state must clear after the completed answer');
});

await check('AI notification manager shows one actionable completion toast', async () => {
  const completed = {
    id: 'job-toast-1',
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: 'thread-toast',
    question: 'Background question',
    source: 'typed',
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [completed], total: 1, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: { items: [], total: 0, limit: 8, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);

  const host = document.getElementById('ai-toast-region');
  assertContains(textOf(host), 'AI Assistant — Task completed', 'completion toast missing');
  assertContains(textOf(host), 'View response', 'toast action missing');
  dispatchWindowEvent('medicore:ai-job-created');
  await settle(80);
  assertEqualLocal(
    (textOf(host).match(/AI Assistant — Task completed/g) || []).length,
    1,
    'the same completed job must not produce a second toast',
  );
  const action = host.querySelector('.ai-toast__action');
  assert(action, 'completion toast action missing');
  await action.dispatch('click');
  await settle();
  assertEqualLocal(
    globalThis.location.redirectedTo,
    'ai.html?thread=thread-toast&job=job-toast-1',
    'toast must open the completed conversation',
  );
});

await check('AI notification manager shows a failed AI Patient job and links to the record', async () => {
  const failed = {
    id: 'job-patient-failed',
    kind: 'patient',
    status: 'failed',
    patient_id: 'p1',
    thread_id: null,
    question: 'Background patient question',
    source: 'typed',
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    acknowledged: false,
    answer_available: false,
    error: { code: 'timeout', message: 'The AI request timed out.' },
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [failed], total: 1, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: { items: [], total: 0, limit: 8, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);

  const host = document.getElementById('ai-toast-region');
  assertContains(textOf(host), 'AI Patient — Task failed', 'failure toast missing');
  assertContains(textOf(host), 'View details', 'patient toast action missing');
  const action = host.querySelector('.ai-toast__action');
  await action.dispatch('click');
  await settle();
  assertEqualLocal(
    globalThis.location.redirectedTo,
    'patient.html?id=p1&job=job-patient-failed#tab-ai-patient',
    'failure toast must open the patient AI tab',
  );
});

await check('AI Patient Brief completion uses the dedicated title, action and exact target', async () => {
  const calls = [];
  const now = new Date().toISOString();
  const brief = {
    id: 'job-brief-1',
    kind: 'patient',
    status: 'completed',
    patient_id: 'p1',
    thread_id: null,
    question: 'Summarize this patient: active problems, latest lab results, current medications, and the proposed plan.',
    source: 'typed',
    created_at: now,
    started_at: now,
    completed_at: now,
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [brief], total: 1, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [], total: 0, limit: 8, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);

  const host = document.getElementById('ai-toast-region');
  assertContains(textOf(host), 'Patient Brief is ready', 'Patient Brief title missing');
  assertContains(textOf(host), 'Your appointment preparation is complete.', 'Patient Brief message missing');
  assertContains(textOf(host), 'View Patient Brief', 'Patient Brief action missing');
  const action = host.querySelector('.ai-toast__action');
  assert(action, 'Patient Brief toast action missing');
  await action.dispatch('click');
  await settle();
  assertEqualLocal(
    globalThis.location.redirectedTo,
    'patient.html?id=p1&job=job-brief-1#tab-ai-patient',
    'Patient Brief must open the exact patient AI result',
  );
});

await check('AI notifications stack at most three visible toasts and keep all in the center', async () => {
  const calls = [];
  const now = new Date().toISOString();
  const jobs = Array.from({ length: 4 }, (_, index) => ({
    id: `job-stack-${index}`,
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: `thread-stack-${index}`,
    question: `Background question ${index}`,
    source: 'typed',
    created_at: now,
    started_at: now,
    completed_at: now,
    acknowledged: false,
    answer_available: true,
    error: null,
  }));
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: ({ path }) => {
        const id = decodeURIComponent(path.split('/').at(-2));
        const index = jobs.findIndex((job) => job.id === id);
        if (index >= 0) jobs.splice(index, 1);
        return { status: 204, ok: true };
      },
    },
  ];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, patients: { items: [], total: 0, limit: 8, offset: 0 }, routes });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(120);

  const region = document.getElementById('ai-toast-region');
  assertEqualLocal(region.getAttribute('role'), 'status', 'toast region must be an accessible status region');
  assertEqualLocal(region.getAttribute('aria-live'), 'polite', 'toast announcements must be polite');
  assertEqualLocal(region.querySelectorAll('.ai-toast').length, 3, 'only three toasts may be visible at once');
  const trigger = document.getElementById('ai-notification-trigger');
  assertEqualLocal(trigger.getAttribute('aria-haspopup'), 'true', 'notification trigger must expose the center');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'false', 'notification trigger must start collapsed');
  assert(trigger, 'persistent notification trigger missing');
  assertEqualLocal(trigger.querySelector('.ai-notification-badge').textContent, '4', 'center badge must count all unread jobs');
  const panel = document.getElementById('ai-notification-panel');
  assertEqualLocal(panel.querySelectorAll('.ai-notification-item').length, 4, 'center must retain all jobs');

  const firstClose = region.querySelector('.ai-toast__close');
  assert(firstClose, 'toast close button missing');
  await firstClose.dispatch('click');
  await settle(280);
  assertEqualLocal(region.querySelectorAll('.ai-toast').length, 3, 'queued toast must replace the dismissed one');
  assertEqualLocal(
    calls.filter((call) => /\/ai\/jobs\/[^/]+\/ack$/.test(call.url)).length,
    1,
    'manual dismissal must acknowledge exactly one job',
  );

  dispatchWindowEvent('medicore:ai-job-created');
  await settle(80);
  assertEqualLocal(
    (textOf(region).match(/AI Assistant — Task completed/g) || []).length,
    3,
    'a refresh must not duplicate visible completion toasts',
  );

  await trigger.dispatch('click');
  assertEqualLocal(panel.hidden, false, 'notification center must open');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'true', 'notification trigger must report the open center');
  assertEqualLocal(panel.querySelectorAll('.ai-notification-item').length, 3, 'center must keep the remaining jobs');
  assertEqualLocal(region.querySelectorAll('.ai-toast').length, 0, 'opening the center must hide transient toasts without acknowledging');
});

await check('AI notification auto-dismiss pauses on hover and keeps the persistent center entry', async () => {
  const acked = [];
  notificationCenter.unmount();
  const document = bootDom([...CHROME_IDS]);
  notificationCenter.mount({
    user: DOCTOR,
    describeJob: () => ({
      tone: 'success',
      titleKey: 'AI Assistant — Task completed',
      messageKey: 'Your response is ready. You can continue where you left off.',
      actionKey: 'View response',
    }),
    onOpen: () => {},
    onAck: (job) => acked.push(job.id),
  });
  const job = {
    id: 'job-auto-1',
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: 'thread-auto',
    question: 'Background question',
    source: 'typed',
    created_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  notificationCenter.publish(job, { duration: 40 });
  const region = document.getElementById('ai-toast-region');
  const toastNode = region.querySelector('.ai-toast');
  assert(toastNode, 'toast missing before auto-dismiss test');
  await toastNode.dispatch('mouseenter');
  await settle(100);
  assertContains(textOf(region), 'AI Assistant — Task completed', 'hover must pause auto-dismiss');
  await toastNode.dispatch('mouseleave');
  await settle(320);
  assert(!textOf(region).includes('AI Assistant — Task completed'), 'toast must auto-dismiss after hover ends');
  assertContains(
    textOf(document.getElementById('ai-notification-panel')),
    'AI Assistant — Task completed',
    'auto-dismiss must preserve the persistent center entry',
  );
  assertEqualLocal(acked.length, 0, 'auto-dismiss must not acknowledge the job');
  assertEqualLocal(notificationCenter.currentTopbarOffset(), 88, 'desktop fallback topbar offset must be 88px');
  assertEqualLocal(
    document.documentElement.style.getPropertyValue('--ai-notification-top'),
    '88px',
    'the measured offset must be published as one CSS custom property',
  );
  notificationCenter.unmount();
});

await check('AI notification center suppresses new toasts while the center is open', async () => {
  notificationCenter.unmount();
  const document = bootDom([...CHROME_IDS]);
  notificationCenter.mount({
    user: DOCTOR,
    describeJob: () => ({
      tone: 'success',
      titleKey: 'AI Assistant — Task completed',
      messageKey: 'Your response is ready. You can continue where you left off.',
      actionKey: 'View response',
    }),
    onOpen: () => {},
    onAck: () => {},
  });
  const base = {
    kind: 'assistant', status: 'completed', patient_id: null, question: 'Background question',
    source: 'typed', created_at: new Date().toISOString(),
    completed_at: new Date().toISOString(), acknowledged: false, answer_available: true, error: null,
  };
  notificationCenter.publish({ ...base, id: 'job-center-1' }, { duration: 0 });
  await document.getElementById('ai-notification-trigger').dispatch('click');
  notificationCenter.publish({ ...base, id: 'job-center-2' }, { duration: 0 });
  assertEqualLocal(document.getElementById('ai-toast-region').querySelectorAll('.ai-toast').length, 0, 'center must hide transient toasts');
  assertEqualLocal(document.getElementById('ai-notification-panel').querySelectorAll('.ai-notification-item').length, 2, 'new jobs must join the open center');
  notificationCenter.unmount();
});

await check('AI notification center restores an undismissed job after a reload', async () => {
  const now = new Date().toISOString();
  const job = {
    id: 'job-reload-1',
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: 'thread-reload',
    question: 'Background question',
    source: 'typed',
    created_at: now,
    completed_at: now,
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [job], total: 1, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({ me: DOCTOR, patients: { items: [], total: 0, limit: 8, offset: 0 }, routes });
  let document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);
  document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);
  assertEqualLocal(
    document.getElementById('ai-notification-trigger').querySelector('.ai-notification-badge').textContent,
    '1',
    'reload must restore the unacknowledged center count',
  );
  assertContains(
    textOf(document.getElementById('ai-toast-region')),
    'AI Assistant — Task completed',
    'reload must restore the completion notification',
  );
});

await check('AI Patient submits a background job and renders the completed answer', async () => {
  const calls = [];
  const jobs = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-patient-1',
          kind: 'patient',
          status: 'queued',
          patient_id: body.patient_id,
          thread_id: null,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs/job-patient-1',
      response: () => ({
        ...jobs[0],
        status: 'completed',
        completed_at: new Date().toISOString(),
        answer_available: true,
        answer: 'The latest haemoglobin is 13.5 g/dL.',
        used_tools: [],
        citations: [],
        model: 'stub-model',
      }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: EMPTY_CONVERSATIONS,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  assertEqualLocal(
    document.getElementById('ai-quick-suggestions').hidden,
    true,
    'suggestions must start collapsed',
  );
  assert(
    buttonByText(document.getElementById('ai-quick-actions'), 'View suggestions'),
    'View suggestions control missing',
  );

  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assert(
    calls.some((call) => call.url.endsWith('/ai/jobs') && (call.init.method || 'GET') === 'POST'),
    'AI Patient background job endpoint not called',
  );
  assert(!calls.some((call) => call.url.includes('/ai/ask')), 'AI Patient job flow must not call sync ask');
  assertEqualLocal(input.value, '', 'the AI Patient composer must clear as soon as the job is accepted');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'AI Patient is working in the background',
    'AI Patient background status missing',
  );
  assertEqualLocal(document.getElementById('ai-stop').hidden, false,
    'AI Patient stop button must show while the background job is pending');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true,
    'AI Patient send button must yield to stop while the background job is pending');

  jobs[0].status = 'completed';
  jobs[0].answer = 'The latest haemoglobin is 13.5 g/dL.';
  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job: jobs[0] } });
  await settle();
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'The latest haemoglobin is 13.5 g/dL.',
    'AI Patient completed answer missing',
  );
  assertEqualLocal(
    document.getElementById('ai-quick-suggestions').hidden,
    true,
    'completed first answer must keep the quick suggestions collapsed',
  );
  assertEqualLocal(input.value, '', 'the composer must stay empty after the completed answer');
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'AI Patient stop button must hide after the answer');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'AI Patient send button must return after the answer');
});

await check('AI Patient stop button cancels a pending background job', async () => {
  const calls = [];
  const jobs = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-patient-stop-1',
          kind: 'patient',
          status: 'queued',
          patient_id: body.patient_id,
          thread_id: null,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: '/api/v1/ai/jobs/job-patient-stop-1/cancel',
      response: () => {
        jobs[0].status = 'failed';
        jobs[0].error = { code: 'cancelled', message: 'The AI request was cancelled.' };
        return { status: 200, ok: true, body: jobs[0] };
      },
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: EMPTY_CONVERSATIONS,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop must show for the pending patient job');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send must hide while the patient job is pending');
  const job = jobs[0];
  await document.getElementById('ai-stop').dispatch('click');
  await settle();

  const cancelCall = calls.find(
    (call) => call.url.endsWith(`/ai/jobs/${job.id}/cancel`)
      && (call.init.method || 'GET') === 'POST',
  );
  assert(cancelCall, 'stop must call the patient job cancel endpoint');
  const text = textOf(region);
  assertContains(text, 'What is the latest haemoglobin?', 'stopped patient question must stay visible');
  assertContains(text, 'Request stopped.', 'stopped note missing');
  assert(!text.includes('working in the background'), 'patient pending panel must clear after stop');
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'stop must hide after patient cancellation');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send must return after patient cancellation');

  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job: jobs[0] } });
  await settle();
  assert(!textOf(region).includes('AI Patient request failed'),
    'cancelled patient jobs must not render a failure panel');
});

await check('AI page fills suggestion chips in the active language', async () => {
  i18n.setLanguage('bg');
  try {
    globalThis.fetch = makeFetch({ me: DOCTOR, ai: AI_GENERAL_ANSWER });
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const firstChip = document.getElementById('ai-suggestions').querySelector('button');
    assert(firstChip, 'suggestion chip missing');
    await firstChip.dispatch('click');
    const expected = i18n.t('Which patients have abnormal potassium results?');
    assertEqualLocal(expected, 'Кои пациенти имат резултати за калий извън нормата?', 'Bulgarian suggestion missing');
    assertEqualLocal(document.getElementById('ai-question').value, expected, 'suggestion must fill the composer in Bulgarian');
  } finally {
    i18n.setLanguage('en');
  }
});

function installAiVoiceMedia() {
  let stoppedTracks = 0;
  let permissionDenied = false;
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks += 1; } }];
    },
  };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() {
        if (permissionDenied) {
          const error = new Error('Permission denied');
          error.name = 'NotAllowedError';
          throw error;
        }
        return stream;
      },
    },
  };
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['ai-voice-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  Object.defineProperty(globalThis, 'navigator', {
    value: fakeNavigator,
    configurable: true,
    writable: true,
  });
  globalThis.MediaRecorder = FakeMediaRecorder;
  return {
    get stoppedTracks() { return stoppedTracks; },
    set permissionDenied(value) { permissionDenied = value; },
    restore() {
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
      if (originalRecorder === undefined) delete globalThis.MediaRecorder;
      else globalThis.MediaRecorder = originalRecorder;
    },
  };
}


function voiceJobRoutes({ voiceCalls = null, jobId = 'job-voice-1', status = null } = {}) {
  return [
    {
      method: 'POST',
      match: '/api/v1/voice/transcriptions/jobs',
      response: ({ formData }) => {
        if (voiceCalls) voiceCalls.push(formData);
        return {
          status: 202,
          ok: true,
          body: { job_id: jobId, status: 'queued', poll_after_ms: 100 },
        };
      },
    },
    {
      method: 'GET',
      match: `/api/v1/voice/transcriptions/jobs/${jobId}`,
      response: () => (typeof status === 'function' ? status() : status),
    },
    {
      method: 'DELETE',
      match: `/api/v1/voice/transcriptions/jobs/${jobId}`,
      response: { status: 204, ok: true },
    },
  ];
}

await check('AI Assistant records into the integrated composer and waits for explicit voice Send', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-main',
    status: () => ({
      job_id: 'job-main',
      status: 'completed',
      transcript: {
        text: 'Which patients are on metformin?',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 2.4,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, routes, ai: AI_GENERAL_ANSWER });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();

    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const previewHost = document.getElementById('ai-voice-preview');
    const box = document.getElementById('ai-composer-box');
    const actions = document.getElementById('ai-composer-actions');
    const input = document.getElementById('ai-question');
    assert(orb && surface && previewHost && box && actions, 'integrated voice composer hosts missing');
    assertEqualLocal(document.getElementById('ai-voice-language'), null, 'spoken-language selector must be removed');
    assertEqualLocal(document.getElementById('ai-voice-button').hidden, false, 'microphone must be visible for appointment:write');
    assertEqualLocal(previewHost.hidden, true, 'preview must start hidden');
    assertEqualLocal(box.classList.contains('is-voice-active'), false, 'composer must start in text mode');

    input.value = 'Existing draft.';
    await input.dispatch('input');
    await orb.dispatch('click');
    await settle(30);

    assertEqualLocal(box.classList.contains('is-voice-active'), true, 'composer must enter voice mode');
    assertEqualLocal(actions.hidden, true, 'ordinary send actions must be replaced');
    assertEqualLocal(input.hidden, true, 'ordinary textarea must be replaced during recording');
    assertEqualLocal(surface.hidden, false, 'voice surface must fill the composer');
    assertContains(textOf(surface), 'Recording', 'recording hierarchy missing');
    assertContains(textOf(surface), 'Stop recording', 'large stop control missing');
    assertContains(textOf(surface), 'Cancel recording', 'cancel control missing');
    assertEqualLocal(input.value, 'Existing draft.', 'recording must not touch the text draft');
    assert(buttonByText(surface, 'Stop recording'), 'stop control not found');

    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !previewHost.hidden);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'one transcription request expected');
    assertEqualLocal(voiceCalls[0].get('language'), 'en', 'AI voice must send the selected EN language without auto-detection');
    assert(voiceCalls[0].get('file') instanceof Blob, 'audio blob missing from transcription request');
    assertEqualLocal(surface.hidden, true, 'processing surface must hide after transcription');
    assertEqualLocal(previewHost.hidden, false, 'voice preview must appear');
    const preview = previewHost.querySelector('.ai-voice-preview');
    assert(preview, 'voice preview markup missing');
    assertContains(textOf(preview), 'Voice message ready', 'preview heading missing');
    assertContains(textOf(preview), 'Send voice message', 'send voice message action missing');
    assert(!textOf(preview).includes('Edit text'), 'the separate Edit text toggle must be removed');
    const transcript = document.getElementById('ai-voice-transcript');
    assert(transcript, 'editable transcript missing');
    assertEqualLocal(transcript.value, 'Which patients are on metformin?', 'transcript preview missing');
    assert(!transcript.readOnly, 'transcript must be directly editable');
    assertEqualLocal(transcript.hidden, false, 'editable transcript must be visible');
    assertEqualLocal(transcript.getAttribute('data-no-i18n'), '', 'transcript must opt out of UI translation');
    assertEqualLocal(transcript.getAttribute('lang'), 'en', 'transcript language metadata missing');
    assertContains(textOf(preview), 'Duration 00:02', 'recording duration missing');
    assertContains(textOf(preview), 'Language English', 'detected language missing');
    const markNames = performance.getEntriesByType('mark').map((entry) => entry.name);
    for (const name of [
      'voice:recording-start',
      'voice:recording-stop',
      'voice:upload-start',
      'voice:upload-complete',
      'voice:transcription-ready',
      'voice:preview-ready',
    ]) {
      assert(markNames.includes(name), `voice timing mark missing: ${name}`);
    }
    const measureNames = performance.getEntriesByType('measure').map((entry) => entry.name);
    for (const name of ['voice:upload', 'voice:transcription-wait', 'voice:stop-to-preview']) {
      assert(measureNames.includes(name), `voice timing measure missing: ${name}`);
    }
    const uploadMark = performance.getEntriesByName('voice:upload-start').at(-1);
    assert(uploadMark && uploadMark.detail, 'upload timing detail missing');
    assert(uploadMark.detail.bytes > 0, 'upload blob size missing from timing detail');
    assert(String(uploadMark.detail.mime).startsWith('audio/'), 'upload MIME missing from timing detail');
    assertEqualLocal(input.value, 'Existing draft.', 'voice transcript must not enter the ordinary composer');

    transcript.value = '';
    await transcript.dispatch('input');
    await document.getElementById('ai-voice-send').dispatch('click');
    await settle(20);
    assert(!calls.some((call) => call.url.includes('/ai/ask')), 'empty voice message must not submit');
    assertContains(textOf(preview), 'Enter or edit a voice message', 'empty preview validation missing');
    assertEqualLocal(previewHost.hidden, false, 'empty preview must stay open');

    transcript.value = 'Which patients are on metformin? Please.';
    await transcript.dispatch('input');
    assertContains(
      textOf(preview),
      `${transcript.value.length} / 2000 characters`,
      'live transcript counter missing',
    );
    assertContains(textOf(preview), 'Send as text', 'edited transcript must switch the send action to text');
    await clickButton(preview, 'Send as text');
    await settle(100);

    const askCall = calls.find((call) => call.url.includes('/ai/ask'));
    assert(askCall, 'AI ask request missing');
    const askBody = JSON.parse(askCall.init.body);
    assertEqualLocal(askBody.question, 'Which patients are on metformin? Please.', 'edited voice transcript was not submitted');
    assertEqualLocal(askBody.source, 'typed', 'edited transcript must be sent as a text message');
    const region = document.getElementById('ai-response-region');
    const userBubble = region.querySelector('.chat-bubble--user');
    const questionNode = userBubble && userBubble.querySelector('.chat-bubble__question');
    assert(questionNode, 'text user bubble missing');
    assert(!textOf(userBubble).includes('Voice message'), 'edited transcript must not carry a voice badge');
    assert(!textOf(userBubble).includes('00:02'), 'edited transcript must not carry voice duration');
    assertEqualLocal(questionNode.getAttribute('data-no-i18n'), '', 'sent transcript must not be translated');
    assertEqualLocal(questionNode.getAttribute('lang'), null, 'edited text message must not carry voice language metadata');
    assertContains(textOf(region), 'Which patients are on metformin? Please.', 'text user bubble missing');
    assertContains(textOf(region), 'One patient is on metformin.', 'answer missing');
    assertEqualLocal(previewHost.hidden, true, 'preview must clear after submission');
    assertEqualLocal(box.classList.contains('is-voice-active'), false, 'composer must return to text mode');
    assertEqualLocal(input.hidden, false, 'ordinary textarea must return');
    assertEqualLocal(input.value, 'Existing draft.', 'typed draft must remain independent');
  } finally {
    media.restore();
  }
});

await check('AI voice language follows the interface language automatically', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-language',
    status: () => ({
      job_id: 'job-language',
      status: 'completed',
      transcript: {
        text: 'Проверка на езика.',
        language: 'bg',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 1.1,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, routes, ai: AI_GENERAL_ANSWER });
  const media = installAiVoiceMedia();
  const previousLanguage = i18n.getLanguage();
  i18n.setLanguage('bg');
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    assertEqualLocal(document.getElementById('ai-voice-language'), null,
      'spoken-language selector must be removed from the composer');
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const previewHost = document.getElementById('ai-voice-preview');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Спри записа').dispatch('click');
    await waitFor(() => !previewHost.hidden);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'one transcription request expected');
    assertEqualLocal(voiceCalls[0].get('language'), 'bg',
      'voice transcription must follow the active BG interface language');
    assertContains(textOf(previewHost), 'Език', 'detected language label missing');
    assertContains(textOf(previewHost), 'Български', 'detected language value missing');
  } finally {
    i18n.setLanguage(previousLanguage);
    media.restore();
  }
});

await check('AI Assistant voice Send is explicit and duplicate-safe', async () => {
  const calls = [];
  const routes = voiceJobRoutes({
    jobId: 'job-duplicate',
    status: () => ({
      job_id: 'job-duplicate',
      status: 'completed',
      transcript: { text: 'Voice question.', language: 'en', model: 'large-v3-turbo-q8_0' },
      error: null,
    }),
  });
  const baseFetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, routes, ai: AI_GENERAL_ANSWER });
  let askCalls = 0;
  let askBody = null;
  let resolveAsk = null;
  globalThis.fetch = (url, init = {}) => {
    if (String(url).includes('/ai/ask')) {
      askCalls += 1;
      askBody = JSON.parse(init.body);
      return new Promise((resolve) => {
        resolveAsk = () => resolve(json(200, AI_GENERAL_ANSWER));
      });
    }
    return baseFetch(url, init);
  };
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const preview = document.getElementById('ai-voice-preview');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !preview.hidden);
    await settle(30);
    const send = buttonByText(preview, 'Send voice message');
    assert(send, 'send voice message button missing');
    const first = send.dispatch('click');
    try {
      await waitFor(() => askCalls === 1);
      await send.dispatch('click');
      await settle(20);
      assertEqualLocal(askCalls, 1, 'duplicate voice submission must call the AI endpoint once');
    } finally {
      if (resolveAsk) resolveAsk();
      await first.catch(() => {});
    }
    await settle(40);
    const region = document.getElementById('ai-response-region');
    assertEqualLocal(askBody.source, 'voice', 'unchanged transcript must be sent as a voice message');
    assertEqualLocal(region.querySelectorAll('.chat-bubble__voice').length, 1, 'one voice-origin message expected');
    assertEqualLocal(preview.hidden, true, 'preview must stay cleared after duplicate click');
  } finally {
    media.restore();
  }
});

await check('AI Assistant no-speech error can be dismissed and typed into again', async () => {
  const calls = [];
  const routes = voiceJobRoutes({
    jobId: 'job-no-speech',
    status: () => ({
      job_id: 'job-no-speech',
      status: 'completed',
      transcript: { text: '', language: 'en', model: 'large-v3-turbo-q8_0', duration_seconds: 1.1 },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    routes,
    ai: AI_GENERAL_ANSWER,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();

    const input = document.getElementById('ai-question');
    const surface = document.getElementById('ai-voice-surface');
    const orb = document.getElementById('ai-voice-orb');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('No speech detected'));
    await settle(50);

    assertContains(textOf(surface), 'No speech detected', 'no-speech error missing');
    assertEqualLocal(input.hidden, true, 'no-speech error must not leave the textarea visible');
    const recordAgain = buttonByText(surface, 'Record again');
    const retry = buttonByText(surface, 'Retry transcription');
    assert(recordAgain && !recordAgain.hidden, 'no-speech must offer Record again');
    assert(!retry || retry.hidden, 'no-speech must not offer Retry transcription');

    await clickButton(surface, 'Cancel');
    await settle();
    assertEqualLocal(surface.hidden, true, 'canceling the no-speech error must hide it');
    assertEqualLocal(input.hidden, false, 'canceling the no-speech error must restore the textarea');
    assertEqualLocal(document.getElementById('ai-composer-actions').hidden, false, 'canceling the no-speech error must restore actions');

    input.value = 'Typed after the error.';
    await input.dispatch('input');
    await document.getElementById('ai-question-form').dispatch('submit');
    await settle();
    assert(calls.some((call) => call.url.includes('/ai/ask')), 'typing and sending after the error must work');
  } finally {
    media.restore();
  }
});

await check('AI Assistant keeps a failed voice transcript in the preview and preserves the typed draft', async () => {
  const calls = [];
  const routes = voiceJobRoutes({
    jobId: 'job-failed',
    status: () => ({
      job_id: 'job-failed',
      status: 'completed',
      transcript: {
        text: 'Voice question that failed to send.',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 1.7,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    routes,
    ai: { status: 503, code: 'dependency_unavailable', message: 'The AI assistant is unavailable.' },
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();

    const input = document.getElementById('ai-question');
    input.value = 'Existing draft.';
    await input.dispatch('input');
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const previewHost = document.getElementById('ai-voice-preview');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !previewHost.hidden);
    await settle(30);
    const preview = previewHost.querySelector('.ai-voice-preview');
    await clickButton(preview, 'Send voice message');
    await settle(120);

    const region = document.getElementById('ai-response-region');
    assertContains(textOf(region), 'AI assistant unavailable', 'failed voice send must show the inline error');
    assertEqualLocal(region.querySelectorAll('.chat-bubble__voice').length, 0, 'failed send must not leave an optimistic voice bubble');
    assertEqualLocal(previewHost.hidden, false, 'failed send must reopen the voice preview');
    assertEqualLocal(document.getElementById('ai-voice-transcript').value, 'Voice question that failed to send.', 'failed transcript must remain available');
    assertContains(textOf(preview), 'Send voice message', 'failed preview must allow a retry');
    const retry = buttonByText(preview, 'Send voice message');
    assertEqualLocal(retry.disabled, false, 'retry must be enabled after the request settles');
    assertEqualLocal(input.value, 'Existing draft.', 'failed voice send must not overwrite the typed draft');
    assertEqualLocal(input.hidden, true, 'failed preview must own the composer instead of showing the textarea');
    assertEqualLocal(document.getElementById('ai-composer-actions').hidden, true, 'failed preview must hide the normal actions');

    await clickButton(preview, 'Cancel');
    await settle();
    assertEqualLocal(previewHost.hidden, true, 'canceling the failed preview must hide it');
    assertEqualLocal(input.hidden, false, 'canceling the failed preview must restore the textarea');
    assertEqualLocal(document.getElementById('ai-composer-actions').hidden, false, 'canceling the failed preview must restore the actions');
    assertEqualLocal(input.value, 'Existing draft.', 'canceling the failed preview must preserve the typed draft');
  } finally {
    media.restore();
  }
});

await check('AI Assistant discards a late transcription after the conversation changes', async () => {
  const calls = [];
  let resolveStatus;
  const statusResponse = new Promise((resolve) => {
    resolveStatus = () => resolve(json(200, {
      job_id: 'job-stale',
      status: 'completed',
      transcript: {
        text: 'Late transcript that must not appear.',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 1.2,
      },
      error: null,
    }));
  });
  let jobDeleted = false;
  const baseFetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, ai: AI_GENERAL_ANSWER });
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const path = String(url).split('?')[0];
    if (path.endsWith('/voice/transcriptions/jobs') && method === 'POST') {
      return json(202, { job_id: 'job-stale', status: 'queued', poll_after_ms: 100 });
    }
    if (path.endsWith('/voice/transcriptions/jobs/job-stale') && method === 'GET') {
      return statusResponse;
    }
    if (path.endsWith('/voice/transcriptions/jobs/job-stale') && method === 'DELETE') {
      jobDeleted = true;
      return json(204, null);
    }
    return baseFetch(url, init);
  };
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const preview = document.getElementById('ai-voice-preview');
    const input = document.getElementById('ai-question');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await settle(60);
    assertEqualLocal(surface.dataset.state, 'processing', 'processing state missing');
    assertContains(textOf(surface), 'Transcribing voice message', 'transcribing label missing');

    await document.getElementById('ai-new-conversation').dispatch('click');
    await settle(20);
    assertEqualLocal(input.value, '', 'new conversation must clear the composer');
    assertEqualLocal(preview.hidden, true, 'conversation change must clear the voice preview');
    assertEqualLocal(jobDeleted, true, 'conversation change must cancel the remote transcription job');
    resolveStatus();
    await settle(80);
    assertEqualLocal(preview.hidden, true, 'late transcript must not open a preview');
    assertEqualLocal(input.value, '', 'late transcript must not enter the new conversation');
    assertEqualLocal(orb.getAttribute('aria-pressed'), 'false', 'late response must leave the microphone idle');
  } finally {
    media.restore();
  }
});

await check('AI Assistant handles empty transcriptions with Record again and service failures with retry', async () => {
  let mode = 'empty';
  const routes = voiceJobRoutes({
    jobId: 'job-mode',
    status: () => {
      if (mode === 'empty') {
        return {
          job_id: 'job-mode',
          status: 'completed',
          transcript: { text: '', language: 'en', model: 'large-v3-turbo-q8_0', duration_seconds: 1.0 },
          error: null,
        };
      }
      if (mode === 'unavailable') {
        return {
          job_id: 'job-mode',
          status: 'failed',
          transcript: null,
          error: { code: 'dependency_unavailable', message: 'Speech service unavailable.' },
        };
      }
      if (mode === 'rate') {
        return {
          job_id: 'job-mode',
          status: 'failed',
          transcript: null,
          error: { code: 'rate_limited', message: 'Too many transcription requests.', retry_after: 7 },
        };
      }
      return {
        job_id: 'job-mode',
        status: 'completed',
        transcript: { text: 'Recovered transcript.', language: 'en', model: 'large-v3-turbo-q8_0', duration_seconds: 1.0 },
        error: null,
      };
    },
  });
  globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, routes, ai: AI_GENERAL_ANSWER });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const preview = document.getElementById('ai-voice-preview');
    const input = document.getElementById('ai-question');

    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('No speech detected'));
    assertContains(textOf(surface), 'No speech detected', 'empty transcription error missing');
    assertEqualLocal(input.value, '', 'empty transcription must not touch the composer');
    const recordAgain = buttonByText(surface, 'Record again');
    const retry = buttonByText(surface, 'Retry transcription');
    assert(recordAgain && !recordAgain.hidden, 'empty transcription must offer Record again');
    assert(!retry || retry.hidden, 'empty transcription must not retry the same silent clip');

    mode = 'success';
    await recordAgain.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !preview.hidden);
    assertEqualLocal(preview.hidden, false, 'record again must open the voice preview');
    assertEqualLocal(document.getElementById('ai-voice-transcript').value, 'Recovered transcript.', 'record again transcript missing');
    await clickButton(preview, 'Cancel');
    await settle(30);
    assertEqualLocal(preview.hidden, true, 'cancelled preview must hide');

    mode = 'unavailable';
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('Speech service unavailable'));
    assertContains(textOf(surface), 'Speech service unavailable', 'service error missing');
    const serviceRetry = buttonByText(surface, 'Retry transcription');
    assert(serviceRetry && !serviceRetry.hidden, 'service error must offer retry');

    mode = 'success';
    await serviceRetry.dispatch('click');
    await waitFor(() => !preview.hidden);
    assertEqualLocal(preview.hidden, false, 'service retry must open the preview');
    await clickButton(preview, 'Cancel');
    await settle(30);

    mode = 'rate';
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('Too many transcription requests'));
    assertContains(textOf(surface), 'Too many transcription requests', 'rate-limit message missing');
    assertContains(textOf(surface), 'Retry after 7s', 'rate-limit retry hint missing');
    const rateRetry = buttonByText(surface, 'Retry transcription');
    assert(rateRetry && !rateRetry.hidden, 'rate-limit error must offer retry');
    await buttonByText(surface, 'Cancel').dispatch('click');
    await settle(20);
    assertEqualLocal(preview.hidden, true, 'rate-limit cancel must close the voice composer');
  } finally {
    media.restore();
  }
});

await check('AI Assistant microphone is hidden without appointment:write', async () => {
  globalThis.fetch = makeFetch({ me: PATIENT_NURSE, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();
  assertEqualLocal(document.getElementById('ai-voice-button').hidden, true, 'microphone host must be hidden for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-surface-host').hidden, true, 'voice surface host must be hidden for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-preview').hidden, true, 'voice preview must be hidden for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-orb'), null, 'no microphone control must render for a nurse');
  await document.getElementById('ai-new-conversation').dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('ai-voice-button').hidden, true, 'new conversation must not reveal the microphone for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-orb'), null, 'new conversation must not render a microphone for a nurse');
});

await check('AI Assistant voice labels follow the active language', async () => {
  i18n.setLanguage('bg');
  try {
    const routes = voiceJobRoutes({
      jobId: 'job-bg',
      status: () => ({
        job_id: 'job-bg',
        status: 'completed',
        transcript: {
          text: 'Which patients are on metformin?',
          language: 'en',
          model: 'large-v3-turbo-q8_0',
          duration_seconds: 12.4,
        },
        error: null,
      }),
    });
    globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, routes, ai: AI_GENERAL_ANSWER });
    const media = installAiVoiceMedia();
    try {
      const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
      await freshPage('ai-assistant.js');
      await settle();
      const orb = document.getElementById('ai-voice-orb');
      const surface = document.getElementById('ai-voice-surface');
      const preview = document.getElementById('ai-voice-preview');
      assertEqualLocal(orb.getAttribute('aria-label'), 'Запиши гласово съобщение', 'Bulgarian microphone label missing');
      await orb.dispatch('click');
      await settle(30);
      assertContains(textOf(surface), 'Запис', 'Bulgarian recording label missing');
      await buttonByText(surface, 'Спри записа').dispatch('click');
      await waitFor(() => !preview.hidden);
      i18n.setLanguage('en');
      await settle();
      i18n.setLanguage('bg');
      await settle();
      assertContains(textOf(preview), 'Гласовото съобщение е готово', 'Bulgarian preview heading missing');
      assertContains(textOf(preview), 'Изпрати гласово съобщение', 'Bulgarian send action missing');
      assertContains(textOf(preview), 'Продължителност 00:12', 'Bulgarian duration label missing');
      assertContains(textOf(preview), 'Език Английски', 'Bulgarian language label missing');
      const transcript = document.getElementById('ai-voice-transcript');
      assertEqualLocal(
        transcript.value,
        'Which patients are on metformin?',
        'English speech must stay English under the Bulgarian interface',
      );
      assertEqualLocal(transcript.getAttribute('lang'), 'en', 'English transcript language missing');
      await clickButton(preview, 'Изпрати гласово съобщение');
      await settle(100);
      const region = document.getElementById('ai-response-region');
      const questionNode = region.querySelector('.chat-bubble__question');
      assert(questionNode, 'Bulgarian voice user bubble missing');
      assertEqualLocal(
        textOf(questionNode),
        'Which patients are on metformin?',
        'sent English transcript must not be translated',
      );
      assertEqualLocal(questionNode.getAttribute('lang'), 'en', 'sent English transcript language missing');
      assertContains(textOf(region), 'Гласово съобщение', 'Bulgarian voice-origin label missing');
      assertContains(textOf(region), 'One patient is on metformin.', 'voice answer missing');
    } finally {
      media.restore();
    }
  } finally {
    i18n.setLanguage('en');
  }
});

await check('AI page keeps record citations plain when the patient is ambiguous', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    ai: {
      ...AI_GENERAL_ANSWER,
      citations: [
        { type: 'patient', id: 'p1' },
        { type: 'patient', id: 'p2' },
        { type: 'lab_result', id: 'LAB-0001' },
      ],
    },
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients have abnormal potassium results?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const hrefs = region.querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('patient.html?id=p1'), 'patient citations must link');
  assert(hrefs.includes('patient.html?id=p2'), 'patient citations must link');
  assert(!hrefs.some((href) => href && href.startsWith('patient.html') && !href.includes('p1') && !href.includes('p2')),
    'record citations must not invent a patient link');
  assertContains(textOf(region), 'Laboratory result', 'record fallback label must still render');
  assert(!textOf(region).includes('LAB-0001'), 'raw citation id must not be visible');
});

await check('legacy payload keys (provenance, disclaimer) are ignored gracefully', async () => {
  // The de-marked contract drops `provenance` from clinical payloads and
  // `disclaimer` from the ask response. A stale backend may still send them
  // (or any other extra keys): rendering must neither crash nor surface them.
  globalThis.fetch = makeFetch({
    patient: { ...PATIENT, provenance: 'legacy-tag', extra_field: 'ignored' },
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: { ...AI_ANSWER, disclaimer: 'OBSOLETE-COPY-MARKER', unused_key: 1 },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const header = textOf(document.getElementById('demographics-region'));
  assert(!header.includes('legacy-tag'), 'a legacy provenance value must never render');
  assertContains(header, 'MRN-0001', 'the patient header must still render');

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = textOf(document.getElementById('ai-response-region'));
  assert(!region.includes('OBSOLETE-COPY-MARKER'), 'a legacy disclaimer key must never render');
  assertContains(region, 'The latest haemoglobin is 13.5 g/dL.', 'the answer must still render');
});

await check('AI page shows a calm unavailable state on 503, not a crash', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    ai: { status: 503, code: 'dependency_unavailable', message: 'The LLM is not configured.' },
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Who is on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const text = textOf(region);
  assertContains(text, 'AI assistant unavailable', 'unavailable title missing');
  assertContains(text, 'runs without a language model', 'unavailable explanation missing');
  assertEqualLocal(region.querySelector('.state-panel--error'), null, '503 must not render as an error crash');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must stay usable after 503');
});

await check('AI page rate limits with a retry countdown on 429', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    ai: { status: 429, code: 'rate_limited', message: '', retryAfter: 45 },
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Who is on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const text = textOf(region);
  assertContains(text, 'Too many questions', 'rate-limit title missing');
  assertContains(text, '45 seconds', 'retry countdown missing');
  assertEqualLocal(region.querySelector('.state-panel--error'), null, '429 must not render as a crash');
});

await check('AI page shows a loading state and supports stopping the generation', async () => {
  const baseFetch = makeFetch({ me: DOCTOR });
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/ai/ask')) {
      return new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => {
            const error = new Error('The request was aborted.');
            error.name = 'AbortError';
            reject(error);
          });
        }
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients have the most recent lab results?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const pendingAnswer = document.getElementById('ai-response-region');
  assertContains(textOf(pendingAnswer), 'Consulting the assistant', 'loading state missing');
  assert(pendingAnswer.querySelector('.heart-loader__img'), 'the pending answer must show the heart loader');
  assert(pendingAnswer.querySelector('.heart-loader--lg'), 'the answer region takes the lg heart');
  assertEqualLocal(pendingAnswer.querySelector('.ai-avatar'), null, 'loading state must not show the assistant plus avatar');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop button must show while loading');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send button must hide while loading');

  await document.getElementById('ai-stop').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('ai-response-region')), 'Request stopped', 'stop outcome missing');
  assertContains(textOf(document.getElementById('ai-status')), 'Request stopped', 'stop not announced');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must re-enable after cancel');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send button must return after cancel');
});

await check('AI page network failure renders the offline banner with retry', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR, ai: new TypeError('Failed to fetch') });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Who is on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assertContains(textOf(document.getElementById('ai-response-region')), 'Backend unreachable', 'error state copy missing');
  const banner = textOf(document.getElementById('global-status'));
  assertContains(banner, 'Backend unreachable', 'global banner missing');
  assertContains(banner, 'Retry', 'retry action missing');
});

await check('AI page is gated without patient:read: nav hidden and denial shown', async () => {
  globalThis.fetch = makeFetch({ me: NO_PATIENT_READ });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const nav = textOf(document.getElementById('site-nav'));
  assert(!nav.includes('AI Assistant'), 'nav item must not render without patient:read');
  assertEqualLocal(document.getElementById('ai-question-form').hidden, true, 'composer must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-suggestions').hidden, true, 'suggestions must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-history').hidden, true, 'conversation rail must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-history-toggle').hidden, true, 'mobile rail toggle must hide without patient:read');
  assert(document.getElementById('ai-workspace').classList.contains('ai-workspace--no-rail'), 'denied page must use a single column');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'only available to accounts that can view patient data',
    'permission denial note missing',
  );

  // A language switch must preserve the denial, not resurrect the welcome
  // suggestions or the composer for an account without patient:read.
  try {
    i18n.setLanguage('bg');
    i18n.applyLanguage();
    await settle();
    const region = document.getElementById('ai-response-region');
    assertContains(textOf(region), 'AI асистентът е достъпен само', 'Bulgarian denial note missing after language switch');
    assert(!region.querySelector('.ai-suggestions'), 'denied page must not render suggestions after a language switch');
    assertEqualLocal(document.getElementById('ai-question-form').hidden, true, 'composer must stay hidden after a language switch');
  } finally {
    i18n.setLanguage('en');
  }
});

await check('AI page prevents a rapid double submit from creating two threads', async () => {
  const calls = [];
  const threads = { items: [], total: 0, limit: 20, offset: 0 };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: {},
    ai: AI_GENERAL_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients are on metformin?';
  await input.dispatch('input');
  const form = document.getElementById('ai-question-form');
  await Promise.all([form.dispatch('submit'), form.dispatch('submit')]);
  await settle();

  const threadCreates = calls.filter(
    (call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'POST',
  );
  const asks = calls.filter(
    (call) => call.url.endsWith('/ai/ask') && (call.init.method || 'GET') === 'POST',
  );
  assertEqualLocal(threadCreates.length, 1, 'double submit must create exactly one thread');
  assertEqualLocal(asks.length, 1, 'double submit must send exactly one question');
  const region = document.getElementById('ai-response-region');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--user').length, 1, 'double submit must render one user bubble');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--assistant').length, 1, 'double submit must render one answer');
});

/* ------------------------------- AI composer keys + conversation history */

await check('AI page composer sends on Enter and inserts a new line on Shift+Enter', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients are on metformin?';
  await input.dispatch('input');

  // Shift+Enter: the default browser behaviour (a new line) must survive.
  const shiftEvent = {
    key: 'Enter',
    shiftKey: true,
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', shiftEvent);
  await settle();
  assertEqualLocal(shiftEvent.prevented, false, 'Shift+Enter must not be intercepted');
  assertEqualLocal(calls.filter((call) => call.url.includes('/ai/ask')).length, 0, 'Shift+Enter must not send');

  // Enter: intercepted and sends exactly once.
  const enterEvent = {
    key: 'Enter',
    shiftKey: false,
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', enterEvent);
  await settle();
  assertEqualLocal(enterEvent.prevented, true, 'Enter must be intercepted before a newline is typed');
  const askCalls = calls.filter((call) => call.url.includes('/ai/ask'));
  assertEqualLocal(askCalls.length, 1, 'Enter must send exactly one question');
  assertEqualLocal(JSON.parse(askCalls[0].init.body).question, 'Which patients are on metformin?', 'sent question');
  assertContains(textOf(document.getElementById('ai-response-region')), 'One patient is on metformin.', 'answer missing');
});

await check('AI panel send button sends and compose is disabled while in flight', async () => {
  const calls = [];
  const baseFetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  let resolveAsk = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/ai/ask')) {
      calls.push({ url, init });
      return new Promise((resolve) => {
        resolveAsk = resolve;
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  const send = document.getElementById('ai-submit');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await send.dispatch('click');
  await settle();

  assertEqualLocal(calls.filter((call) => call.url.includes('/ai/ask')).length, 1, 'the send button must ask once');
  assertEqualLocal(input.disabled, true, 'compose must be disabled while the request is in flight');
  assertEqualLocal(send.disabled, true, 'the send button must disable while the request is in flight');

  resolveAsk(json(200, AI_ANSWER));
  await settle();
  assertContains(textOf(document.getElementById('ai-response-region')), '13.5 g/dL', 'answer missing after the send button');
  assertEqualLocal(input.disabled, false, 'compose must re-enable when the request finishes');
  assertEqualLocal(input.value, '', 'a sent typed question must leave the composer empty');
  assertEqualLocal(send.disabled, true, 'the send button stays disabled while the cleared composer is empty');
});

await check('AI page loading title follows the Bulgarian interface', async () => {
  try {
    const baseFetch = makeFetch({ me: DOCTOR });
    globalThis.fetch = async (url, init = {}) => {
      if (url.includes('/ai/ask')) {
        return new Promise((resolve, reject) => {
          if (init.signal) {
            init.signal.addEventListener('abort', () => {
              const error = new Error('The request was aborted.');
              error.name = 'AbortError';
              reject(error);
            });
          }
        });
      }
      return baseFetch(url, init);
    };
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    i18n.setLanguage('bg');
    i18n.applyLanguage();
    await settle();

    const input = document.getElementById('ai-question');
    input.value = 'Which patients have the most recent lab results?';
    await input.dispatch('input');
    await document.getElementById('ai-question-form').dispatch('submit');
    await settle();
    i18n.applyLanguage();

    const pending = textOf(document.getElementById('ai-response-region'));
    assertContains(pending, 'Асистентът обмисля', 'Bulgarian loading title missing');
    assert(!pending.includes('Consulting the assistant'), 'English loading title leaked into BG');
    await document.getElementById('ai-stop').dispatch('click');
    await settle();
  } finally {
    i18n.setLanguage('en');
  }
});

await check('AI page thread rail selects saved answers, filters, and clears behind a confirm dialog', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads: { ...THREADS, items: THREADS.items.map((item) => ({ ...item })) },
    threadMessages: THREAD_MESSAGES,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  const railItems = list.querySelectorAll('.ai-thread');
  assertEqualLocal(railItems.length, 2, 'both recent threads must render in the rail');
  const railText = textOf(list);
  assertContains(railText, 'What is the latest haemoglobin?', 'newest thread missing');
  assertContains(railText, 'Which patients are on metformin?', 'older thread missing');
  assertContains(railText, 'minutes ago', 'relative timestamp missing');

  const firstButton = list.querySelectorAll('.ai-thread__select')[0];
  await firstButton.dispatch('click');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertContains(textOf(region), 'What is the latest haemoglobin?', 'selected question missing from the main pane');
  assertContains(textOf(region), 'The latest haemoglobin is 13.5 g/dL.', 'selected answer missing');
  assertContains(textOf(region), 'Records consulted', 'selected citations label missing');
  assertContains(textOf(region), 'Laboratory result', 'selected citation missing');
  assert(!textOf(region).includes('LAB-0001'), 'raw citation id must not be visible');
  assert(region.querySelectorAll('a').map((a) => a.getAttribute('href')).includes('patient.html?id=p1'),
    'patient citations must link to the record');
  const activeButton = list.querySelectorAll('.ai-thread__select')[0];
  assertEqualLocal(activeButton.getAttribute('aria-current'), 'true', 'selected thread must be marked current');
  assert(list.querySelector('.ai-thread.is-active'), 'selected thread must have an active style hook');

  const search = document.getElementById('ai-history-search');
  search.value = 'haemoglobin';
  await search.dispatch('input');
  await settle(320);
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 1, 'search must filter to the matching thread');
  assertContains(textOf(list), 'What is the latest haemoglobin?', 'matching thread missing after search');
  assert(!textOf(list).includes('Which patients are on metformin?'), 'non-matching thread must be filtered out');
  search.value = '';
  await search.dispatch('input');
  await settle(320);
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 2, 'clearing search must restore both threads');

  await document.getElementById('ai-new-conversation').dispatch('click');
  assertEqualLocal(textOf(region), '', 'new chat must leave the transcript empty');
  assertEqualLocal(document.getElementById('ai-suggestions').hidden, false, 'new chat must keep suggestions visible');
  assertEqualLocal(document.getElementById('ai-question').value, '', 'new chat must clear the draft');
  assertEqualLocal(list.querySelectorAll('.ai-thread.is-active').length, 0, 'new chat must clear the selected thread');

  await list.querySelectorAll('.ai-thread__select')[0].dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('ai-history-menu').hidden, true, 'clear history must live in a secondary menu');
  await document.getElementById('ai-history-menu-button').dispatch('click');
  assertEqualLocal(document.getElementById('ai-history-menu').hidden, false, 'conversation options menu must open');
  await document.getElementById('ai-history-clear').dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog, 'the confirm dialog must open');
  await clickButton(dialog, 'Clear history');
  await settle();
  assert(calls.some((call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'DELETE'),
    'clearing must DELETE the caller thread history');
  assertContains(textOf(list), 'No conversations yet.', 'empty history note missing after clearing');
  assertEqualLocal(textOf(region), '', 'clearing a viewed thread must reset the main pane');
  assertContains(textOf(document.getElementById('ai-history-status')), 'cleared', 'clearing must be announced');
  assertEqualLocal(search.value, '', 'clearing history must reset the search');
});

await check('AI page deletes one thread without clearing the rest', async () => {
  const calls = [];
  const threads = { ...THREADS, items: THREADS.items.map((item) => ({ ...item })) };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: THREAD_MESSAGES,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  assertEqualLocal(list.querySelectorAll('.ai-thread__delete').length, 2, 'each thread must have a delete control');

  await list.querySelectorAll('.ai-thread__select')[0].dispatch('click');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertContains(textOf(region), 'The latest haemoglobin is 13.5 g/dL.', 'selected thread missing before delete');

  await list.querySelectorAll('.ai-thread__delete')[0].dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog, 'single-thread delete must ask for confirmation');
  assertContains(textOf(document.getElementById('app-dialog-title')), 'Delete this conversation?', 'delete title missing');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Other conversations are kept', 'delete safety copy missing');
  await clickButton(dialog, 'Delete conversation');
  await settle();

  const singleDelete = calls.find(
    (call) => /\/ai\/threads\/thread-1$/.test(call.url)
      && (call.init.method || 'GET') === 'DELETE',
  );
  assert(singleDelete, 'deleting one thread must call the single-thread endpoint');
  assert(!calls.some(
    (call) => call.url.endsWith('/ai/threads')
      && (call.init.method || 'GET') === 'DELETE',
  ), 'deleting one thread must not clear all history');

  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 1, 'only the selected thread must be removed');
  assert(!textOf(list).includes('What is the latest haemoglobin?'), 'deleted thread still in rail');
  assertContains(textOf(list), 'Which patients are on metformin?', 'remaining thread must stay');
  assertEqualLocal(textOf(region), '', 'deleting the open thread must reset the main pane');
  assertContains(textOf(document.getElementById('ai-history-status')), 'deleted', 'single delete must be announced');
});

await check('AI page groups conversations by time and requests a server title hint', async () => {
  const calls = [];
  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);
  const stamp = (offset) => new Date(startToday.getTime() + offset).toISOString();
  const threads = {
    items: [
      { id: 'today-thread', patient_id: null, title: 'Today thread', pinned: false, message_count: 2, created_at: stamp(0), updated_at: stamp(0) },
      { id: 'yesterday-thread', patient_id: null, title: 'Yesterday thread', pinned: false, message_count: 2, created_at: stamp(-3600000), updated_at: stamp(-3600000) },
      { id: 'week-thread', patient_id: null, title: 'Week thread', pinned: false, message_count: 2, created_at: stamp(-3 * 86400000), updated_at: stamp(-3 * 86400000) },
      { id: 'older-thread', patient_id: null, title: 'Older thread', pinned: false, message_count: 2, created_at: stamp(-10 * 86400000), updated_at: stamp(-10 * 86400000) },
    ],
    total: 4,
    limit: 20,
    offset: 0,
  };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: {},
    ai: AI_GENERAL_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  const labels = list.querySelectorAll('.ai-thread-group-label').map((node) => node.textContent);
  assertEqualLocal(JSON.stringify(labels), JSON.stringify(['Today', 'Yesterday', 'Older']), 'time groups missing or out of order');
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 4, 'grouped list lost conversations');

  // A new chat sends the first question as title_hint; the server persists the concise title.
  const input = document.getElementById('ai-question');
  input.value = 'Which patients have abnormal potassium results?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const createCall = calls.find(
    (call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'POST',
  );
  assert(createCall, 'new conversation thread create missing');
  const createBody = JSON.parse(createCall.init.body);
  assertEqualLocal(createBody.title_hint, 'Which patients have abnormal potassium results?', 'title_hint missing from thread create');
  assert(!('title' in createBody), 'frontend must not send a long manual title');
});

await check('AI page manually renames a conversation and keeps it concise', async () => {
  const calls = [];
  const threads = { ...THREADS, items: THREADS.items.map((item) => ({ ...item })) };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: THREAD_MESSAGES,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  const rename = list.querySelector('.ai-thread__rename');
  assert(rename, 'conversation rename control missing');
  await rename.dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'rename dialog must open');
  assertContains(textOf(dialog), 'Rename conversation', 'rename title missing');
  const titleInput = document.getElementById('ai-thread-title-input');
  assert(titleInput, 'rename input missing');
  titleInput.value = 'Renal Review';
  await clickButton(dialog, 'Save');
  await settle();

  const patch = calls.find(
    (call) => call.url.endsWith('/ai/threads/thread-1')
      && (call.init.method || 'GET') === 'PATCH',
  );
  assert(patch, 'rename must PATCH the owned thread');
  assertContains(JSON.parse(patch.init.body).title, 'Renal Review', 'renamed title not sent');
  assertContains(textOf(list), 'Renal Review', 'renamed title not rendered');
});

await check('AI page pins and unpins a thread in the sidebar', async () => {
  const calls = [];
  const threads = {
    ...THREADS,
    items: THREADS.items.map((item) => ({ ...item })),
  };
  threads.items[0].pinned = false;
  threads.items[1].pinned = false;
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, threads });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const pinnedList = document.getElementById('ai-pinned-list');
  const recentList = document.getElementById('ai-history-list');
  assertEqualLocal(pinnedList.querySelectorAll('.ai-thread').length, 0, 'pinned section must start empty');
  assertEqualLocal(recentList.querySelectorAll('.ai-thread').length, 2, 'both threads must start in recent');

  await recentList.querySelectorAll('.ai-thread__pin')[0].dispatch('click');
  await settle();
  assertEqualLocal(pinnedList.querySelectorAll('.ai-thread').length, 1, 'pin must move the thread to Pinned');
  assertEqualLocal(recentList.querySelectorAll('.ai-thread').length, 1, 'pinned thread must leave Recent');

  await pinnedList.querySelectorAll('.ai-thread__pin')[0].dispatch('click');
  await settle();
  assertEqualLocal(pinnedList.querySelectorAll('.ai-thread').length, 0, 'unpin must clear Pinned');
  assertEqualLocal(recentList.querySelectorAll('.ai-thread').length, 2, 'unpinned thread must return to Recent');
});

await check('AI page creates a thread for a new chat and deletes it from the rail', async () => {
  const calls = [];
  const threads = { items: [], total: 0, limit: 20, offset: 0 };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: {},
    ai: AI_GENERAL_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients are on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assert(calls.some(
    (call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'POST',
  ), 'first message must create a server-side thread');
  const list = document.getElementById('ai-history-list');
  const deleteButton = list.querySelector('.ai-thread__delete');
  assert(deleteButton, 'new thread must expose a delete control');
  await deleteButton.dispatch('click');
  await clickButton(document.getElementById('app-dialog'), 'Delete conversation');
  await settle();

  assert(calls.some(
    (call) => call.url.endsWith('/ai/threads/thread-new')
      && (call.init.method || 'GET') === 'DELETE',
  ), 'new thread must delete only its own server row');
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 0, 'deleted thread must leave the rail');
  assertEqualLocal(textOf(document.getElementById('ai-response-region')), '', 'deleted thread must reset the pane');
});

await check('AI page conversation rail opens and closes as a mobile drawer', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  globalThis.matchMedia = (query) => ({
    matches: query === '(max-width: 1180px)',
    media: String(query),
    addEventListener() {},
    removeEventListener() {},
  });
  await freshPage('ai-assistant.js');
  await settle();

  const sidebar = document.getElementById('ai-history');
  const toggle = document.getElementById('ai-history-toggle');
  const backdrop = document.getElementById('ai-rail-backdrop');
  const close = document.getElementById('ai-history-close');
  assertEqualLocal(sidebar.classList.contains('is-open'), false, 'sidebar must start closed');
  assertEqualLocal(backdrop.hidden, true, 'backdrop must start hidden');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'toggle must start collapsed');

  await toggle.dispatch('click');
  assertEqualLocal(sidebar.classList.contains('is-open'), true, 'toggle must open the sidebar');
  assertEqualLocal(backdrop.hidden, false, 'opening the sidebar must show the backdrop');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'toggle must report expanded');

  await close.dispatch('click');
  assertEqualLocal(sidebar.classList.contains('is-open'), false, 'close button must close the sidebar');
  assertEqualLocal(backdrop.hidden, true, 'closing the sidebar must hide the backdrop');

  await toggle.dispatch('click');
  await backdrop.dispatch('click');
  assertEqualLocal(sidebar.classList.contains('is-open'), false, 'backdrop click must close the sidebar');
});

await check('AI page desktop rail collapses and expanded reading view restores it', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const workspace = document.getElementById('ai-workspace');
  const toggle = document.getElementById('ai-history-toggle');
  const collapse = document.getElementById('ai-rail-collapse');
  const reading = document.getElementById('ai-reading-toggle');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'desktop rail must start expanded');

  await toggle.dispatch('click');
  assert(workspace.classList.contains('is-rail-collapsed'), 'desktop Conversations toggle must collapse the rail');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'collapsed rail must report aria-expanded=false');
  await toggle.dispatch('click');
  assert(!workspace.classList.contains('is-rail-collapsed'), 'desktop Conversations toggle must reopen the rail');

  await collapse.dispatch('click');
  assert(workspace.classList.contains('is-rail-collapsed'), 'rail collapse control must collapse the rail');
  assertEqualLocal(document.activeElement, toggle, 'collapsing the rail must focus the reopen control');

  const menuTrigger = document.getElementById('ai-toolbar-menu-button');
  const toolbarMenu = document.getElementById('ai-toolbar-menu');
  assertEqualLocal(toolbarMenu.hidden, true, 'workspace options must start collapsed');
  await menuTrigger.dispatch('click');
  assertEqualLocal(toolbarMenu.hidden, false, 'workspace options menu must open');
  await reading.dispatch('click');
  assert(workspace.classList.contains('is-reading-expanded'), 'Expand view must enter reading mode');
  assertEqualLocal(reading.getAttribute('aria-pressed'), 'true', 'reading mode must expose aria-pressed');
  assertContains(textOf(reading), 'Collapse view', 'reading toggle label must switch');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'reading mode must keep the rail closed');
  assertEqualLocal(toolbarMenu.hidden, true, 'choosing a workspace menu item must close the menu');
  assertEqualLocal(document.activeElement, menuTrigger, 'closing the workspace menu must restore trigger focus');

  await menuTrigger.dispatch('click');
  await reading.dispatch('click');
  assert(!workspace.classList.contains('is-reading-expanded'), 'Collapse view must leave reading mode');
  assert(workspace.classList.contains('is-rail-collapsed'), 'leaving reading mode must restore the previous collapsed rail');
  assertContains(textOf(reading), 'Expand view', 'reading toggle label must restore');

  await toggle.dispatch('click');
  assert(!workspace.classList.contains('is-rail-collapsed'), 'Conversations must reopen the rail after reading mode');
});

await check('AI Patient voice fills the question box and waits for explicit Send', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-patient',
    status: () => ({
      job_id: 'job-patient',
      status: 'completed',
      transcript: {
        text: 'What is the latest haemoglobin?',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 2.2,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
    routes,
    ai: AI_ANSWER,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();
    await document.getElementById('tab-ai-patient').dispatch('click');
    await settle();

    assertEqualLocal(document.getElementById('ai-voice-language'), null,
      'AI Patient spoken-language selector must be removed');
    const input = document.getElementById('ai-question');
    input.value = 'Existing draft.';
    await input.dispatch('input');

    const orb = document.getElementById('patient-voice-orb');
    const surface = document.getElementById('patient-voice-surface');
    const help = document.getElementById('ai-voice-help');
    assert(orb && surface && help, 'AI Patient voice hosts missing');
    await orb.dispatch('click');
    await settle(30);
    assert(
      document.getElementById('ai-composer-box').classList.contains('is-voice-active'),
      'AI Patient composer must enter voice mode',
    );
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !help.hidden);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'one AI Patient transcription request expected');
    assertEqualLocal(voiceCalls[0].get('language'), 'en', 'AI Patient voice must send the selected language');
    assertEqualLocal(
      input.value,
      'Existing draft. What is the latest haemoglobin?',
      'voice transcript must append to the editable question box',
    );
    assertContains(textOf(help), 'Voice transcript ready', 'voice review note missing');
    assertEqualLocal(document.getElementById('patient-voice-orb').hidden, false,
      'microphone must return after a completed transcription');
    assertEqualLocal(document.getElementById('ai-submit').getAttribute('aria-label'), 'Send voice message',
      'unchanged voice transcript must offer Send voice message');
    assert(!calls.some((call) => call.url.includes('/ai/ask')), 'voice transcript must not auto-send');

    await document.getElementById('ai-submit').dispatch('click');
    await settle();
    const askCall = calls.find((call) => call.url.includes('/ai/ask'));
    assert(askCall, 'AI Patient ask request missing after explicit Send');
    const body = JSON.parse(askCall.init.body);
    assertEqualLocal(body.patient_id, 'p1', 'AI Patient voice send must keep the patient context');
    assertEqualLocal(body.source, 'voice', 'unchanged voice transcript must be sent as voice');
    assertContains(body.question, 'What is the latest haemoglobin?', 'voice transcript missing from the ask');
    const region = document.getElementById('ai-response-region');
    assertContains(textOf(region), 'The latest haemoglobin is 13.5 g/dL.', 'voice answer missing');
    assertEqualLocal(region.querySelectorAll('.chat-bubble__voice').length, 1,
      'the sent voice turn must retain its microphone indicator');
    assertEqualLocal(help.hidden, true, 'voice review note must clear after sending');
  } finally {
    media.restore();
  }
});

await check('AI Patient edited voice transcript is sent as typed text', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-patient-edit',
    status: () => ({
      job_id: 'job-patient-edit',
      status: 'completed',
      transcript: {
        text: 'What is the latest haemoglobin?',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 2.2,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
    routes,
    ai: AI_ANSWER,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();
    await document.getElementById('tab-ai-patient').dispatch('click');
    await settle();

    await document.getElementById('patient-voice-orb').dispatch('click');
    await settle(30);
    await buttonByText(document.getElementById('patient-voice-surface'), 'Stop recording').dispatch('click');
    await waitFor(() => !document.getElementById('ai-voice-help').hidden);
    await settle(30);

    const input = document.getElementById('ai-question');
    input.value = `${input.value} Please explain.`;
    await input.dispatch('input');
    assertEqualLocal(document.getElementById('ai-submit').getAttribute('aria-label'), 'Send as text',
      'edited voice transcript must switch to Send as text');

    await document.getElementById('ai-submit').dispatch('click');
    await settle();
    const askCall = calls.find((call) => call.url.includes('/ai/ask'));
    assert(askCall, 'edited voice question was not sent');
    const body = JSON.parse(askCall.init.body);
    assertEqualLocal(body.source, 'typed', 'edited voice transcript must be sent as typed text');
    assertEqualLocal(
      document.getElementById('ai-response-region').querySelectorAll('.chat-bubble__voice').length,
      0,
      'typed message must not retain a microphone indicator',
    );
  } finally {
    media.restore();
  }
});

await check('AI panel history is filtered to the patient and grows without a reload', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  // Opening the AI Patient tab starts the lazy patient-filtered history request.
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  const historyCall = calls.find((call) => call.url.includes('/ai/conversations'));
  assert(historyCall, 'history endpoint not called');
  assert(historyCall.url.includes('patient_id=p1'), `history must filter by patient: ${historyCall.url}`);

  const list = document.getElementById('ai-history-list');
  assertContains(textOf(list), 'What is the latest haemoglobin?', 'past patient question missing');

  const input = document.getElementById('ai-question');
  input.value = 'What changed since the last visit?';
  await input.dispatch('input');
  await document.getElementById('ai-submit').dispatch('click');
  await settle();

  // The new exchange joins the list without any reload or refetch.
  const firstEntry = list.querySelectorAll('.ai-history__item')[0];
  assertContains(textOf(firstEntry), 'What changed since the last visit?', 'new exchange missing from history');
  assertContains(textOf(firstEntry), '13.5 g/dL', 'new answer missing from history');
});

await check('AI panel quick action "Summarize this patient" sends without filling the composer', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const quick = document.getElementById('ai-quick-actions');
  assertContains(textOf(quick), 'Summarize this patient', 'quick action missing');
  assertContains(textOf(quick), 'What are the latest abnormal results?', 'lab suggestion chip missing');
  assertContains(textOf(quick), 'Current medications and proposed plan?', 'medication suggestion chip missing');
  assertContains(textOf(quick), 'What changed since the last visit?', 'change suggestion chip missing');
  assertContains(textOf(quick), 'What recent encounters are recorded?', 'encounter suggestion chip missing');
  assert(quick.querySelector('.ai-quick__suggestions'), 'compact suggestions group missing');
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, true,
    'suggestions must start collapsed');
  const initialToggle = buttonByText(quick, 'View suggestions');
  assert(initialToggle, 'View suggestions control missing before any answer');
  assertEqualLocal(initialToggle.getAttribute('aria-expanded'), 'false',
    'suggestions control must start collapsed');

  await clickButton(quick, 'Summarize this patient');
  await settle();

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'the quick action must ask the assistant');
  const body = JSON.parse(askCall.init.body);
  assertEqualLocal(body.patient_id, 'p1', 'quick action must stay patient-scoped');
  assertContains(body.question, 'Summarize this patient', 'quick action must send the canonical summary question');
  assertEqualLocal(
    document.getElementById('ai-question').value,
    '',
    'quick action must not put the internal prompt in the composer',
  );
  assertContains(textOf(document.getElementById('ai-response-region')), '13.5 g/dL', 'quick action answer missing');

  // The suggestion chips stay collapsed behind the disclosure after the first answer.
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, true,
    'suggestions must stay collapsed after the first answer');
  const suggestionsToggle = buttonByText(quick, 'View suggestions');
  assert(suggestionsToggle, 'View suggestions control missing after the first answer');
  await suggestionsToggle.dispatch('click');
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, false,
    'View suggestions must expand on demand');
  assertEqualLocal(suggestionsToggle.getAttribute('aria-expanded'), 'true',
    'expanded control must report aria-expanded=true');
  assertContains(textOf(suggestionsToggle), 'Hide suggestions',
    'expanded control must offer Hide suggestions');

  // Suggestion chips fill the composer without sending (review before send)
  // and fold the list away again to return space to the conversation.
  await clickButton(quick, 'What are the latest abnormal results?');
  assertEqualLocal(
    document.getElementById('ai-question').value,
    'What are the latest abnormal results?',
    'suggestion chip must fill the composer',
  );
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, true,
    'picking a suggestion must collapse the suggestions again');
});

/* ------------------------------------- Markdown answer rendering (renderer) */

await check('AI page renders a Markdown answer as real table/strong/details DOM', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, ai: AI_MARKDOWN_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Кои пациенти имат отклонения в калия?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const answerBody = document.getElementById('ai-response-region').querySelector('.ai-answer');
  assert(answerBody, 'the answer body must render');

  const table = answerBody.querySelector('table');
  assert(table, 'the pipe table must render as a real <table>');
  assertEqualLocal(table.querySelectorAll('thead').length, 1, 'the table needs one head section');
  assertEqualLocal(table.querySelectorAll('tbody').length, 1, 'the table needs one body section');
  assertEqualLocal(
    JSON.stringify(table.querySelectorAll('th').map((th) => th.textContent)),
    JSON.stringify(['Пациент', 'Тест', 'Стойност', 'Флаг']),
    'header cells must render',
  );
  const numericHeads = table.querySelectorAll('th').filter((th) => th.classList.contains('ai-md-num'));
  assertEqualLocal(
    JSON.stringify(numericHeads.map((th) => th.textContent)),
    JSON.stringify(['Стойност']),
    'only the numeric column right-aligns',
  );
  const rows = table.querySelector('tbody').querySelectorAll('tr');
  assertEqualLocal(rows.length, 2, 'both patient rows must render');
  assertEqualLocal(rows[0].querySelectorAll('td')[2].querySelector('strong').textContent, '6.1 mmol/L', 'the numeric result must render bold');

  const bolds = answerBody.querySelectorAll('strong').map((node) => node.textContent);
  assert(bolds.includes('високо ↑'), 'the abnormal flag must render bold');

  assertEqualLocal(answerBody.querySelectorAll('details').length, 0, 'the duplicate raw-ID tail must be omitted');
  const records = document.getElementById('ai-response-region').querySelector('.ai-records');
  assert(records, 'the structured records disclosure must render');
  assert(records.querySelector('summary'), 'the records disclosure needs a summary');
  assertContains(textOf(records), 'Patient record', 'structured citation type missing');
  assert(!textOf(records).includes('5340c8c2'), 'raw record id must not be visible in citations');
  assertContains(textOf(document.getElementById('ai-response-region')), '2-ма пациенти', 'the bold summary must render');
});

await check('AI Patient tab + history render Markdown answers through the safe renderer', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_MARKDOWN_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Има ли отклонения в калия?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const answerBody = document.getElementById('ai-response-region').querySelector('.ai-answer');
  assert(answerBody, 'the answer body must render');
  assert(answerBody.querySelector('table'), 'the patient answer must render a real table');
  assertEqualLocal(answerBody.querySelectorAll('details').length, 0, 'the duplicate raw-ID tail must be omitted');
  const answerRecords = document.getElementById('ai-response-region').querySelector('.ai-records');
  assert(answerRecords, 'the patient answer must render the structured records disclosure');
  assertContains(textOf(answerRecords), 'Patient record', 'patient citation label missing');
  assert(!textOf(answerRecords).includes('5340c8c2'), 'raw record id must not be visible in citations');

  // The same Markdown answer in the conversation history (ai-history.js).
  const historyList = document.getElementById('ai-history-list');
  const historyAnswer = historyList.querySelector('.ai-answer');
  assert(historyAnswer, 'the history entry must render the answer body');
  assert(historyAnswer.querySelector('table'), 'the history entry must render the table');
  const historyRecords = historyList.querySelector('.ai-records');
  assert(historyRecords, 'the history entry must render the structured records disclosure');
  assert(!textOf(historyRecords).includes('5340c8c2'), 'raw record id must not be visible in history citations');
});

await check('AI Patient appends consecutive turns and follows the conversation bottom', async () => {
  let askCount = 0;
  const baseFetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/ai/ask')) {
      askCount += 1;
      return json(200, {
        ...AI_ANSWER,
        answer: `Answer ${askCount}: the recorded haemoglobin is 13.5 g/dL.`,
        citations: [{ type: 'patient', id: 'p1' }],
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const scroller = document.getElementById('ai-chat-scroll');
  scroller.scrollHeight = 1000;
  scroller.clientHeight = 300;
  scroller.scrollTop = 700;
  const input = document.getElementById('ai-question');

  input.value = 'First patient question';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  input.value = 'Second patient question';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--user').length, 2, 'both user turns must remain');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--assistant').length, 2, 'both assistant turns must remain');
  assertContains(textOf(region), 'Answer 1', 'the first answer must not be replaced');
  assertContains(textOf(region), 'Answer 2', 'the second answer missing');
  assertEqualLocal(document.getElementById('ai-history-list').querySelectorAll('.ai-history__item').length, 2,
    'both exchanges must join the patient history');
  assertEqualLocal(document.getElementById('ai-history-count').textContent, '2', 'history count must stay in sync');
  assert(scroller.scrollToCalls.length >= 2, 'sending must follow the conversation bottom');
  assertEqualLocal(scroller.scrollToCalls[scroller.scrollToCalls.length - 1].top, 1000,
    'the conversation must scroll to its latest turn');
});

await check('AI Patient records are grouped, labelled from authorized data, and collapsible', async () => {
  const citations = [
    { type: 'patient', id: 'p1' },
    { type: 'encounter', id: 'e1' },
    { type: 'lab_result', id: 'l1' },
    { type: 'prescription', id: 'rx1' },
    { type: 'lab_result', id: 'unknown-lab' },
  ];
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: {
      ...AI_ANSWER,
      answer: 'The recorded haemoglobin is 13.5 g/dL. Amoxicillin is active.',
      used_tools: ['get_patient_summary', 'get_patient_lab_results', 'get_recent_prescriptions'],
      citations,
    },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  // Load the lab and prescription metadata the page is already authorized to read.
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  await document.getElementById('tab-prescriptions').dispatch('click');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Summarize the latest results and medications.';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const sources = region.querySelector('.ai-sources');
  const records = region.querySelector('.ai-records');
  assert(sources, 'tool sources block missing');
  assert(records, 'records disclosure missing');
  assertContains(textOf(sources), 'get_patient_lab_results', 'tool chip missing');
  assertEqualLocal(records.open, false, 'a long record list starts collapsed');
  assertContains(textOf(records), 'Records consulted', 'records summary missing');
  assertContains(textOf(records), '5 records', 'record count missing');

  const groups = records.querySelectorAll('.ai-records__group-title').map((node) => node.textContent);
  for (const expected of ['Patient records', 'Encounters', 'Laboratory results', 'Prescriptions']) {
    assert(groups.includes(expected), `missing record group: ${expected}`);
  }
  const recordsText = textOf(records);
  assertContains(recordsText, 'Ann Test', 'patient metadata missing');
  assertContains(recordsText, 'Haemoglobin', 'lab metadata missing');
  assertContains(recordsText, 'Amoxicillin', 'prescription metadata missing');
  for (const raw of ['p1', 'e1', 'l1', 'rx1', 'unknown-lab']) {
    assert(!recordsText.includes(raw), `raw record id leaked: ${raw}`);
  }

  const hrefs = records.querySelectorAll('a').map((node) => node.getAttribute('href'));
  for (const expected of ['#patient-heading', '#tab-encounters', '#tab-labs', '#tab-prescriptions']) {
    assert(hrefs.includes(expected), `missing authorized destination: ${expected}`);
  }
  const tabHrefs = records.querySelectorAll('a')
    .map((node) => node.getAttribute('data-patient-tab'))
    .filter(Boolean);
  for (const expected of ['tab-encounters', 'tab-labs', 'tab-prescriptions']) {
    assert(tabHrefs.includes(expected), `record link must activate ${expected}`);
  }

  i18n.setLanguage('bg');
  try {
    i18n.applyLanguage(records);
    const localized = textOf(records);
    assertContains(localized, 'Прегледани записи', 'records summary not translated');
    assertContains(localized, 'Пациентски записи', 'patient group not translated');
    assertContains(localized, 'Лабораторни резултати', 'lab group not translated');
    assertContains(localized, 'Ann Test', 'patient metadata must not be translated');
  } finally {
    i18n.setLanguage('en');
    i18n.applyLanguage(records);
  }
});

await check('AI Patient preserves conversation scroll across patient tabs', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Keep my place';
  await input.dispatch('input');
  document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const scroller = document.getElementById('ai-chat-scroll');
  scroller.scrollHeight = 1200;
  scroller.clientHeight = 300;
  scroller.scrollTop = 120;
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  assertEqualLocal(scroller.scrollTop, 120, 'tab switching must preserve the conversation scroll');
});

await check('AI Patient does not force the reader to the bottom after scrolling up', async () => {
  const baseFetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  let releaseAnswer = null;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/ai/ask')) {
      return new Promise((resolve) => {
        releaseAnswer = () => resolve(json(200, {
          ...AI_ANSWER,
          answer: `Long answer. ${'Clinical detail. '.repeat(80)}`,
          citations: [{ type: 'patient', id: 'p1' }],
        }));
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Read earlier content while waiting';
  await input.dispatch('input');
  document.getElementById('ai-question-form').dispatch('submit');
  await waitFor(() => typeof releaseAnswer === 'function');

  const scroller = document.getElementById('ai-chat-scroll');
  scroller.scrollHeight = 1600;
  scroller.clientHeight = 300;
  scroller.scrollTop = 0;
  scroller.dispatch('scroll');
  releaseAnswer();
  await settle(40);

  assertEqualLocal(scroller.scrollTop, 0, 'a long answer must not yank a reader who scrolled upward');
  assertContains(textOf(document.getElementById('ai-response-region')), 'Long answer.', 'answer missing after scroll test');
});

await check('AI Patient re-renders citation dates in the active locale', async () => {
  i18n.setLanguage('bg');
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: {
      ...AI_ANSWER,
      citations: [
        { type: 'patient', id: 'p1' },
        { type: 'encounter', id: 'e1' },
        { type: 'lab_result', id: 'l1' },
      ],
    },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Покажи датите';
  await input.dispatch('input');
  document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = () => textOf(document.getElementById('ai-response-region'));
  assertContains(region(), '2026 г.', 'Bulgarian citation date missing');
  i18n.setLanguage('en');
  await settle(40);
  assert(!region().includes('2026 г.'), 'Bulgarian date must not remain after switching to English');
  assertContains(region(), '2026', 'English citation date missing');
  assertContains(region(), 'Атанас'.repeat(0) + 'Ann Test', 'clinical patient name must survive re-render');
  i18n.setLanguage('bg');
  await settle(40);
  assertContains(region(), '2026 г.', 'Bulgarian date must return after switching back');
  i18n.setLanguage('en');
  await settle(40);
});

await check('AI Patient can dynamically expand and restore the reading view', async () => {
  i18n.setLanguage('en');
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const button = document.getElementById('ai-expand-view');
  assert(button, 'expand-view control missing');
  assertEqualLocal(button.getAttribute('aria-pressed'), 'false', 'view must start collapsed');
  assertEqualLocal(button.getAttribute('aria-label'), 'Expand view', 'expand label missing');

  await button.dispatch('click');
  await settle();
  assertEqualLocal(document.body.classList.contains('ai-patient-view-expanded'), true,
    'expand must add the focused-view class');
  assertEqualLocal(button.getAttribute('aria-pressed'), 'true', 'expand must update aria-pressed');
  assertEqualLocal(button.querySelector('.ai-patient-expand__label').textContent, 'Collapse view',
    'expanded label must switch to Collapse view');

  await button.dispatch('click');
  await settle();
  assertEqualLocal(document.body.classList.contains('ai-patient-view-expanded'), false,
    'collapse must remove the focused-view class');
  assertEqualLocal(button.getAttribute('aria-pressed'), 'false', 'collapse must reset aria-pressed');

  await button.dispatch('click');
  await settle();
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  assertEqualLocal(document.body.classList.contains('ai-patient-view-expanded'), false,
    'changing patient tabs must leave the focused AI view');
});

/* --------------------------------------------------------------- admin page */

await check('admin page denies a doctor honestly and shows no fake controls', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR });
  const document = bootDom([...CHROME_IDS, 'page-body']);
  await freshPage('admin.js');
  await settle();
  const body = textOf(document.getElementById('page-body'));
  assertContains(body, 'You do not have permission', 'denial copy missing');
});

await check('admin staff table renders the Page shape with roles, status, and pagination', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: CLIN_ADMIN,
    staff: {
      items: [
        staffUser({ id: 'u-1', display_name: 'Ann Doctor', email: 'ann@example.com', roles: ['doctor'] }),
        staffUser({
          id: 'u-2b',
          display_name: 'Системен Администратор',
          email: 'admin@example.com',
          roles: ['clinical_admin'],
          is_active: false,
          created_at: '2026-10-20T09:00:00Z',
        }),
        staffUser({
          id: 'u-2c',
          display_name: 'Мария Николова',
          email: 'nurse@example.com',
          roles: ['nurse'],
        }),
        staffUser({
          id: 'u-2d',
          display_name: 'Д-р Петя Костадинова',
          email: 'doctor2@example.com',
          roles: ['doctor'],
        }),
        staffUser({
          id: 'u-2e',
          display_name: 'Д-р Владимир Радев',
          email: 'doctor3@example.com',
          roles: ['doctor'],
        }),
        staffUser({
          id: 'u-2f',
          display_name: 'Галина Терзиева',
          email: 'nurse2@example.com',
          roles: ['nurse'],
        }),
        staffUser({
          id: 'u-2g',
          display_name: 'Румяна Асенова',
          email: 'nurse3@example.com',
          roles: ['nurse'],
        }),
      ],
      total: 29,
      limit: 20,
      offset: 0,
    },
    audit: { items: [AUDIT_EVENT], total: 1, limit: 10, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const region = textOf(document.getElementById('staff-region'));
  assertContains(region, 'Ann Doctor', 'display name missing');
  assertContains(region, 'ann@example.com', 'email missing');
  assertContains(region, 'Admin', 'role label missing');
  assertContains(region, ui.displayDate('2026-10-20T09:00:00Z'), 'created date missing');
  assertContains(region, 'Showing 1\u20137 of 29 staff accounts', 'pagination summary wrong');
  const staffRows = document.getElementById('staff-region').querySelector('tbody').querySelectorAll('tr');
  const doctorAvatar = staffRows[0].querySelector('.avatar--photo');
  assert(doctorAvatar, 'doctor row must render a demo profile picture');
  const doctorPhoto = doctorAvatar.querySelector('img');
  assert(doctorPhoto, 'doctor avatar must contain a local image');
  assertContains(doctorPhoto.getAttribute('src'), 'assets/images/doctors/doctor-', 'doctor photo must be local');
  const adminAvatar = staffRows[1].querySelector('.avatar--photo');
  assert(adminAvatar, 'seeded admin row must render the dedicated demo portrait');
  assertContains(adminAvatar.querySelector('img').getAttribute('src'), 'assets/images/staff/admin-1.jpg', 'admin portrait must be the seeded staff image');
  const nurseAvatar = staffRows[2].querySelector('.avatar--photo');
  assert(nurseAvatar, 'seeded nurse row must render the dedicated demo portrait');
  assertContains(nurseAvatar.querySelector('img').getAttribute('src'), 'assets/images/staff/nurse-1.jpg', 'nurse portrait must be the seeded staff image');
  const newStaffPortraits = [
    'assets/images/staff/doctor-2.jpg',
    'assets/images/staff/doctor-3.jpg',
    'assets/images/staff/nurse-2.jpg',
    'assets/images/staff/nurse-3.jpg',
  ];
  newStaffPortraits.forEach((expected, index) => {
    const avatar = staffRows[index + 3].querySelector('.avatar--photo');
    assert(avatar, `new seeded staff row ${index + 1} must render a dedicated demo portrait`);
    assertContains(avatar.querySelector('img').getAttribute('src'), expected, 'new seeded staff portrait wrong');
  });
  const badges = badgeTexts(firstRow(document.getElementById('staff-region')));
  assert(badges.includes('Doctor') && badges.includes('Active'), `role/status badges wrong: ${badges}`);
  const secondBadges = badgeTexts(document.getElementById('staff-region').querySelector('tbody').querySelectorAll('tr')[1]);
  assert(secondBadges.includes('Inactive'), `inactive badge missing: ${secondBadges}`);

  const audit = textOf(document.getElementById('audit-region'));
  assertContains(audit, 'role.grant', 'audit action missing');
  assertContains(audit, 'Cal Admin', 'audit actor missing');
  assertContains(audit, 'user_role u-3:doctor', 'audit resource missing');
  assertContains(audit, 'req-77', 'audit request id missing');

  const next = buttonByText(document.getElementById('staff-region'), 'Next');
  assert(next, 'Next button missing');
  await next.dispatch('click');
  await settle();
  const staffCalls = calls.filter((call) => call.url.startsWith('/api/v1/staff'));
  assertContains(staffCalls[staffCalls.length - 1].url, 'offset=20', 'pagination offset missing');
  assertContains(textOf(document.getElementById('site-nav')), 'Staff Management', 'Staff Management nav missing for clinical_admin');
});

await check('admin role grant confirms the consequence and refreshes the row', async () => {
  const calls = [];
  const base = staffUser({ id: 'u-3', display_name: 'Nina Nurse', email: 'nina@example.com', roles: ['nurse'] });
  globalThis.fetch = makeFetch({
    calls,
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    routes: [{
      method: 'POST',
      match: /\/staff\/u-3\/roles$/,
      response: { ...base, roles: ['nurse', 'doctor'] },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const region = document.getElementById('staff-region');
  const row = firstRow(region);
  const select = row.querySelector('select');
  assert(select, 'role select missing');
  const grantButton = buttonByText(row, 'Grant role');
  assert(grantButton, 'grant button missing');
  assertEqualLocal(grantButton.disabled, true, 'grant button must start disabled');

  select.value = 'doctor';
  await select.dispatch('change');
  assertEqualLocal(grantButton.disabled, false, 'grant button must enable after a selection');

  await grantButton.dispatch('click');
  await settle();
  const dialog = textOf(document.getElementById('app-dialog-body'));
  assertContains(dialog, 'This grants Nina Nurse the ability to view patient records', 'consequence sentence missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Grant role');
  await settle();

  const roleCall = calls.find((call) => call.url.includes('/roles'));
  assert(roleCall, 'role endpoint not called');
  assertEqualLocal(roleCall.init.body, '{"role":"doctor"}', 'role request body');

  const updatedRow = firstRow(document.getElementById('staff-region'));
  const badges = badgeTexts(updatedRow);
  assert(badges.includes('Nurse') && badges.includes('Doctor'), `row not refreshed: ${badges}`);
  assertContains(textOf(document.getElementById('staff-status')), 'Role granted', 'success not announced');
  assertEqualLocal(document.activeElement && document.activeElement.id, 'staff-status', 'focus must move to the status region');
});

await check('admin role revoke renders the 409 last-admin conflict cleanly', async () => {
  const base = staffUser({ id: 'u-9', display_name: 'Cal Admin', email: 'admin@example.com', roles: ['clinical_admin'] });
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    routes: [{
      method: 'DELETE',
      match: /\/staff\/u-9\/roles\/[^/]+$/,
      response: { status: 409, code: 'conflict', message: 'At least one active account with the Admin role must remain. Assign the Admin role to another active account before removing this one.' },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const row = firstRow(document.getElementById('staff-region'));
  await clickButton(row, 'Revoke Admin');
  await settle();
  const dialog = textOf(document.getElementById('app-dialog-body'));
  assertContains(dialog, 'This removes their ability to', 'revoke consequence missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Revoke role');
  await settle();

  const status = textOf(document.getElementById('staff-status'));
  assertContains(status, 'Action not allowed right now', '409 title missing');
  assertContains(status, 'At least one active account with the Admin role must remain.', '409 server message missing');
  assert(badgeTexts(row).includes('Admin'), 'role badge must remain after a refused revoke');
});

await check('admin self-escalation 403 from the backend is rendered cleanly', async () => {
  const base = staffUser({ id: CLIN_ADMIN.id, display_name: CLIN_ADMIN.display_name, email: CLIN_ADMIN.email, roles: ['clinical_admin'] });
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    routes: [{
      method: 'POST',
      match: /\/staff\/u2\/roles$/,
      response: { status: 403, code: 'forbidden', message: 'Self role assignment is not permitted' },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const row = firstRow(document.getElementById('staff-region'));
  const select = row.querySelector('select');
  select.value = 'doctor';
  await select.dispatch('change');
  await buttonByText(row, 'Grant role').dispatch('click');
  await settle();
  const dialog = textOf(document.getElementById('app-dialog-body'));
  assertContains(dialog, 'targets your own account', 'self-escalation warning missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Grant role');
  await settle();

  const status = textOf(document.getElementById('staff-status'));
  assertContains(status, 'You do not have permission', '403 title missing');
  assertContains(status, 'Self role assignment is not permitted', '403 server message missing');
});

await check('admin deactivate confirms session revocation and is reversible', async () => {
  const patches = [];
  const base = staffUser({ id: 'u-5', display_name: 'Eva Example', email: 'eva@example.com', roles: ['nurse'] });
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    routes: [{
      method: 'PATCH',
      match: /\/staff\/u-5$/,
      response: ({ body }) => {
        patches.push(body);
        return { ...base, is_active: body.is_active };
      },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const rowNow = () => firstRow(document.getElementById('staff-region'));
  await clickButton(rowNow(), 'Deactivate');
  await settle();
  const dialog = textOf(document.getElementById('app-dialog-body'));
  assertContains(dialog, 'Deactivating immediately ends this person\u0027s sessions.', 'session-revocation warning missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Deactivate');
  await settle();

  assertEqualLocal(patches.length, 1, 'PATCH not sent');
  assertEqualLocal(patches[0].is_active, false, 'deactivate body wrong');
  assert(badgeTexts(rowNow()).includes('Inactive'), 'inactive badge missing after deactivation');

  await clickButton(rowNow(), 'Activate');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Activate');
  await settle();

  assertEqualLocal(patches.length, 2, 'second PATCH not sent');
  assertEqualLocal(patches[1].is_active, true, 'activate body wrong');
  assert(badgeTexts(rowNow()).includes('Active'), 'active badge missing after reactivation');
  assertContains(textOf(document.getElementById('staff-status')), 'can sign in again', 'activation not announced');
});

await check('admin create staff shows the generated password once with a warning', async () => {
  const calls = [];
  const created = [];
  const interpretBodies = [];
  globalThis.fetch = makeFetch({
    calls,
    me: CLIN_ADMIN,
    staff: { items: [], total: 0, limit: 20, offset: 0 },
    routes: [{
      method: 'POST',
      match: /\/staff$/,
      response: ({ body }) => {
        created.push(body);
        return {
          user: staffUser({ id: 'u-new', email: body.email, display_name: body.display_name, roles: [] }),
          generated_password: 'Gen-9x-Pass-1',
        };
      },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  document.getElementById('create-email').value = 'new@example.com';
  document.getElementById('create-name').value = 'New Person';
  await document.getElementById('create-staff-form').dispatch('submit');
  await settle();

  assertEqualLocal(created.length, 1, 'create request missing');
  assertEqualLocal(created[0].email, 'new@example.com', 'email body wrong');
  assertEqualLocal(created[0].display_name, 'New Person', 'display name body wrong');
  assert(!('password' in created[0]), 'password key must be omitted when the field is blank');
  assert(!('roles' in created[0]), 'roles must never be sent to POST /staff (schema forbids it)');

  const modalBody = document.getElementById('app-dialog-body');
  const modalText = textOf(modalBody);
  assertContains(modalText, 'Gen-9x-Pass-1', 'generated password not displayed');
  assertContains(modalText, 'This is shown once. Store it now.', 'one-time warning missing');
  const copyButton = buttonByText(modalBody, 'Copy password');
  assert(copyButton, 'copy button missing');
  assertContains(textOf(document.getElementById('create-status')), 'Account created', 'creation not announced');

  const copied = [];
  Object.defineProperty(globalThis, 'navigator', {
    value: { clipboard: { writeText: async (text) => { copied.push(text); } } },
    configurable: true,
  });
  await copyButton.dispatch('click');
  await settle();
  assertEqualLocal(copied[0], 'Gen-9x-Pass-1', 'copy button did not copy the password');
  assertContains(textOf(modalBody), 'copied to the clipboard', 'copy feedback missing');

  await clickButton(document.getElementById('app-dialog-actions'), 'Close');
  await settle();
  assert(!textOf(document.body).includes('Gen-9x-Pass-1'), 'password must not linger in the DOM after close');
  const reloads = calls.filter((call) => call.url.startsWith('/api/v1/staff') && (call.init.method || 'GET') === 'GET');
  assert(reloads.length >= 2, 'staff list must reload after creation');
});

await check('admin create staff with a role confirms the grant and assigns it after creation', async () => {
  const created = [];
  const roleCalls = [];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [], total: 0, limit: 20, offset: 0 },
    routes: [
      {
        method: 'POST',
        match: /\/staff$/,
        response: ({ body }) => {
          created.push(body);
          return {
            user: staffUser({ id: 'u-new', email: body.email, display_name: body.display_name }),
            generated_password: null,
          };
        },
      },
      {
        method: 'POST',
        match: /\/staff\/u-new\/roles$/,
        response: ({ body }) => {
          roleCalls.push(body);
          return staffUser({ id: 'u-new', display_name: 'New Person', roles: [body.role] });
        },
      },
    ],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  document.getElementById('create-email').value = 'new@example.com';
  document.getElementById('create-name').value = 'New Person';
  document.getElementById('create-password').value = 'short';
  document.getElementById('create-role').value = 'nurse';
  await document.getElementById('create-staff-form').dispatch('submit');
  await settle();
  assertContains(textOf(document.getElementById('create-password-error')), 'at least 8 characters', 'password length validation missing');
  assertEqualLocal(created.length, 0, 'no request may be sent while the form is invalid');

  document.getElementById('create-password').value = 'long-enough-password';
  await document.getElementById('create-staff-form').dispatch('submit');
  await settle();
  const dialog = textOf(document.getElementById('app-dialog-body'));
  assertContains(dialog, 'This grants New Person the ability to view permitted patient information', 'create+grant consequence missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Create and grant role');
  await settle();

  assertEqualLocal(created.length, 1, 'create request missing');
  assertEqualLocal(created[0].password, 'long-enough-password', 'password body wrong');
  assertEqualLocal(roleCalls.length, 1, 'role grant request missing');
  assertEqualLocal(roleCalls[0].role, 'nurse', 'role body wrong');
  assertContains(textOf(document.getElementById('create-status')), 'Nurse granted', 'role outcome not announced');
  assert(!textOf(document.getElementById('app-dialog-body')).includes('Generated password'), 'no one-time dialog expected for a supplied password');
});

await check('admin page denies a nurse honestly and shows no fake controls', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: NURSE });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS, 'page-body']);
  await freshPage('admin.js');
  await settle();

  const body = textOf(document.getElementById('page-body'));
  assertContains(body, 'You do not have permission', 'denial copy missing');
  assertContains(textOf(document.getElementById('site-nav')), 'Dashboard', 'nav must still render');
  assert(!textOf(document.getElementById('site-nav')).includes('Staff Management'), 'Staff Management nav item must not render for a nurse');
  const nurseTopAvatar = document.getElementById('user-area').querySelector('.avatar--photo');
  assert(nurseTopAvatar, 'seeded nurse top-bar avatar must use the dedicated demo portrait');
  assertContains(nurseTopAvatar.querySelector('img').getAttribute('src'), 'assets/images/staff/nurse-1.jpg', 'nurse top-bar photo must be the seeded staff image');
  assert(!textOf(document.body).includes('Grant role'), 'no staff controls may render for a nurse');
  assertEqualLocal(
    calls.filter((call) => call.url.startsWith('/api/v1/staff') || call.url.startsWith('/api/v1/audit')).length,
    0,
    'no staff/audit fetch may happen without the permissions',
  );
});

/* ------------------------------------------- dashboard + patient detail UI */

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

/* ------------------------------------------------------------- login + session */

await check('login maps 401 to the uniform message and preserves input', async () => {
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/me')) return json(401, { error: { code: 'unauthenticated', message: '' } });
    return json(401, { error: { code: 'unauthenticated', message: 'no' } });
  };
  const document = bootDom(['global-status', 'login-form', 'email', 'password', 'login-submit', 'login-status', 'email-error', 'password-error', 'login-card', 'signed-in-card']);
  const email = document.getElementById('email');
  const password = document.getElementById('password');
  email.value = 'doctor@example.com';
  password.value = 'wrong-password';
  await freshPage('login.js');
  await settle();
  await document.getElementById('login-form').dispatch('submit');
  await settle();

  assertContains(textOf(document.getElementById('login-status')), 'Invalid email or password.', 'uniform 401 copy missing');
  assertEqualLocal(email.value, 'doctor@example.com', 'email input was not preserved');
  assertEqualLocal(password.value, 'wrong-password', 'password input was not preserved');
});

await check('login session-check failure shows no connectivity banner and keeps sign-in usable', async () => {
  const calls = [];
  globalThis.fetch = async (url) => {
    calls.push(url);
    if (url.endsWith('/auth/me')) throw new TypeError('Failed to fetch');
    if (url.endsWith('/auth/login')) return json(200, DOCTOR);
    return json(401, { error: { code: 'unauthenticated', message: '' } });
  };
  const document = bootDom([
    'global-status', 'login-form', 'email', 'password', 'login-submit',
    'login-status', 'email-error', 'password-error', 'login-card', 'signed-in-card',
  ]);
  document.getElementById('email').value = 'doctor@example.com';
  document.getElementById('password').value = 'correct-password';
  globalThis.location.redirectedTo = null;
  await freshPage('login.js');
  await settle();
  assertEqualLocal(textOf(document.getElementById('global-status')), '', 'session-check failure must not show a banner');
  assertEqualLocal(document.getElementById('login-card').hidden, false, 'sign-in form must remain available');
  await document.getElementById('login-form').dispatch('submit');
  await settle();
  assertEqualLocal(globalThis.location.redirectedTo, 'dashboard.html', 'sign-in must still work after a failed session check');
});

await check('landing header receives the three-mode theme switcher', async () => {
  globalThis.fetch = async (url) =>
    (url.endsWith('/auth/me')
      ? json(401, { error: { code: 'unauthenticated', message: '' } })
      : json(401, { error: { code: 'unauthenticated', message: 'no' } }));
  const document = bootDom([
    'global-status',
    'login-form',
    'email',
    'password',
    'login-submit',
    'login-status',
    'email-error',
    'password-error',
    'login-card',
    'signed-in-card',
    { id: 'landing-header', tag: 'header', class: 'landing-header' },
  ]);
  await freshPage('login.js');
  await settle();
  const header = document.getElementById('landing-header');
  const actions = header.querySelector('.landing-header__actions');
  assert(actions, 'landing actions container was not created');
  const language = actions.querySelector('.language-switcher');
  assert(language, 'landing language switcher must sit in the actions group');
  assertEqualLocal(language.querySelectorAll('.language-switcher__btn').length, 2, 'landing language switcher must expose EN and BG');
  const switcher = actions.querySelector('.theme-switcher');
  assert(switcher, 'landing theme switcher must sit in the actions group');
  assertEqualLocal(switcher.querySelectorAll('.theme-switcher__btn').length, 3, 'landing switcher must expose three modes');
  for (const button of switcher.querySelectorAll('.theme-switcher__btn')) {
    assert(button.getAttribute('aria-label'), 'landing theme button needs an accessible label');
    assert(button.getAttribute('title'), 'landing theme button needs a tooltip');
  }
});

await check('404 header groups the language and theme switchers', async () => {
  const document = bootDom([
    { id: 'error-header', tag: 'header', class: 'error-header' },
  ]);
  await freshPage('error-page.js');
  await settle();
  const header = document.getElementById('error-header');
  const actions = header.querySelector('.error-header__actions');
  assert(actions, '404 actions container was not created');
  assert(actions.querySelector('.language-switcher'), '404 language switcher must sit in the actions group');
  assert(actions.querySelector('.theme-switcher'), '404 theme switcher must sit in the actions group');
});

await check('login validates fields inline before calling the API', async () => {
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init });
    return json(401, { error: { code: 'unauthenticated', message: '' } });
  };
  const document = bootDom(['global-status', 'login-form', 'email', 'password', 'login-submit', 'login-status', 'email-error', 'password-error', 'login-card', 'signed-in-card']);
  await freshPage('login.js');
  await settle();
  await document.getElementById('login-form').dispatch('submit');
  await settle();

  assertContains(textOf(document.getElementById('email-error')), 'Enter your email address.', 'email validation copy');
  assertContains(textOf(document.getElementById('password-error')), 'Enter your password.', 'password validation copy');
  assertEqualLocal(document.getElementById('email').getAttribute('aria-invalid'), 'true', 'aria-invalid not set');
  const loginCalls = calls.filter((call) => call.url.endsWith('/auth/login'));
  assertEqualLocal(loginCalls.length, 0, 'login API must not be called when validation fails');
});

await check('successful login redirects to the dashboard', async () => {
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/me')) return json(401, { error: { code: 'unauthenticated', message: '' } });
    return json(200, DOCTOR);
  };
  const document = bootDom(['global-status', 'login-form', 'email', 'password', 'login-submit', 'login-status', 'email-error', 'password-error', 'login-card', 'signed-in-card']);
  document.getElementById('email').value = 'doctor@example.com';
  document.getElementById('password').value = 'correct-password';
  globalThis.location.redirectedTo = null;
  await freshPage('login.js');
  await settle();
  await document.getElementById('login-form').dispatch('submit');
  await settle();
  assertEqualLocal(globalThis.location.redirectedTo, 'dashboard.html', 'no redirect after login');
});

await check('login password toggle switches visibility accessibly', async () => {
  globalThis.fetch = async (url) =>
    (url.endsWith('/auth/me')
      ? json(401, { error: { code: 'unauthenticated', message: '' } })
      : json(401, { error: { code: 'unauthenticated', message: 'no' } }));
  const document = bootDom([
    'global-status', 'login-form', 'email', 'password', 'login-submit',
    'login-status', 'email-error', 'password-error', 'login-card',
    'signed-in-card', 'password-toggle',
  ]);
  const password = document.getElementById('password');
  const toggle = document.getElementById('password-toggle');
  password.type = 'password';
  await freshPage('login.js');
  await settle();

  await toggle.dispatch('click');
  assertEqualLocal(password.type, 'text', 'toggle must reveal the password');
  assertEqualLocal(toggle.getAttribute('aria-pressed'), 'true', 'toggle must expose its pressed state');
  assertEqualLocal(toggle.getAttribute('aria-label'), 'Hide password', 'toggle label must describe hiding');

  await toggle.dispatch('click');
  assertEqualLocal(password.type, 'password', 'toggle must hide the password again');
  assertEqualLocal(toggle.getAttribute('aria-pressed'), 'false', 'toggle must clear its pressed state');
  assertEqualLocal(toggle.getAttribute('aria-label'), 'Show password', 'toggle label must describe showing');
});

await check('anonymous access to an authenticated page redirects to sign-in', async () => {
  globalThis.fetch = async () => json(401, { error: { code: 'unauthenticated', message: '' } });
  bootDom([...CHROME_IDS, 'page-body']);
  globalThis.location.redirectedTo = null;
  await freshPage('dashboard.js');
  await settle();
  assertEqualLocal(globalThis.location.redirectedTo, 'index.html?expired=1', 'no redirect on anonymous');
});

await check('a mid-session 401 redirects to the expired sign-in route', async () => {
  bootDom(['page-body']);
  globalThis.location.pathname = '/dashboard.html';
  globalThis.location.redirectedTo = null;
  globalThis.fetch = async () => json(401, { error: { code: 'unauthenticated', message: '' } });
  const api = await import(`${JS}api.js?session=${scenarioId + 1}`);
  let caught = null;
  try {
    await api.get('/patients');
  } catch (error) {
    caught = error;
  }
  assert(caught && caught.status === 401, 'the original 401 must still reject the request');
  assertEqualLocal(globalThis.location.redirectedTo, 'index.html?expired=1',
    'a mid-session 401 must leave the stale clinical page');
});

await check('the sign-in page explains an ended or restarted session', async () => {
  globalThis.fetch = async (url) => (
    url.endsWith('/auth/me')
      ? json(401, { error: { code: 'unauthenticated', message: '' } })
      : json(401, { error: { code: 'unauthenticated', message: 'no' } })
  );
  const document = bootDom([
    'global-status', 'login-form', 'email', 'password', 'login-submit',
    'login-status', 'email-error', 'password-error', 'login-card', 'signed-in-card',
  ]);
  globalThis.location.search = '?expired=1';
  await freshPage('login.js');
  await settle();
  assertContains(
    textOf(document.getElementById('login-status')),
    'Your session ended or the application restarted. Please sign in again.',
    'expired-session notice missing',
  );
});

/* ============================================ wave UI patterns (render) ==== */

/* ------------------------------------------------------- heart loaders */

await check('heart loaders show on first load and are replaced by real content', async () => {
  let releasePatients = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/auth/me')) return json(200, DOCTOR);
    if (url.includes('/patients')) {
      return new Promise((resolve) => {
        releasePatients = () => resolve(json(200, { items: [PATIENT], total: 1, limit: 20, offset: 0 }));
      });
    }
    throw new Error(`unstubbed request: ${url}`);
  };
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const region = document.getElementById('patients-region');
  assert(region.querySelector('.loading-block'), 'first load must show the loading placeholder');
  assert(region.querySelector('.heart-loader__img'), 'the placeholder must show the heart loader');
  assertContains(textOf(region), 'Loading patients', 'the placeholder must announce its label');

  releasePatients();
  await settle();
  assertContains(textOf(region), 'Ann Test', 'content must replace the placeholder');
  assertEqualLocal(region.querySelector('.loading-block'), null, 'the placeholder must be gone once data arrives');
  assertEqualLocal(region.querySelector('.heart-loader__img'), null, 'the heart must be gone once data arrives');
});

/* --------------------------------------------- stale-while-revalidate (SWR) */

await check('stale-while-revalidate renders cached data instantly then refreshes in the background', async () => {
  let patientCallCount = 0;
  let releaseSecond = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/auth/me')) return json(200, DOCTOR);
    if (url.includes('/patients')) {
      patientCallCount += 1;
      if (patientCallCount === 1) {
        return json(200, { items: [PATIENT], total: 1, limit: 20, offset: 0 });
      }
      return new Promise((resolve) => {
        releaseSecond = () => resolve(json(200, {
          items: [
            PATIENT,
            { id: 'p2', display_name: 'Bob Test', mrn: 'MRN-0002' },
          ],
          total: 2,
          limit: 20,
          offset: 0,
        }));
      });
    }
    throw new Error(`unstubbed request: ${url}`);
  };
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const region = document.getElementById('patients-region');
  assertContains(textOf(region), 'Ann Test', 'first load must render the data');

  // A second load of the same URL must serve the cache immediately and
  // revalidate in the background (no loader, no flicker).
  const input = document.getElementById('patient-search');
  input.value = '';
  await input.dispatch('input');
  await settle(400); // search debounce

  assertEqualLocal(patientCallCount, 2, 'the second load must still revalidate against the API');
  assertContains(textOf(region), 'Ann Test', 'cached data must render instantly on the second load');
  assert(!textOf(region).includes('Bob Test'), 'nothing may change until the revalidation lands');
  assertEqualLocal(region.querySelector('.loading-block'), null, 'a cache hit must not show the heart loader');
  assertContains(textOf(document.getElementById('patients-status')), '1 patient found', 'cached status must render instantly');
  assert(region.querySelector('.sync-chip'), 'a tiny updating indicator must mark the background refresh');

  releaseSecond();
  await settle();
  assertContains(textOf(region), 'Bob Test', 'the revalidated payload must update the DOM');
  assertEqualLocal(region.querySelector('.sync-chip'), null, 'the updating indicator must clear');
  assertContains(textOf(document.getElementById('patients-status')), '2 patients found', 'status must follow the refresh');
});

/* ---------------------------------------------------------- system logs */

await check('system logs render history, stats, filters, clear, and deny non-admins', async () => {
  const calls = [];
  const routes = [{
    method: 'GET',
    match: /\/admin\/logs$/,
    response: SYSTEM_LOGS_PAGE,
  }];
  globalThis.fetch = makeFetch({ me: CLIN_ADMIN, calls, routes, staff: SYSTEM_LOG_STAFF });
  const document = bootDom([...CHROME_IDS, ...SYSTEM_LOG_IDS]);
  await freshPage('system-logs.js');
  await settle();

  const nav = textOf(document.getElementById('site-nav'));
  assertContains(nav, 'System Logs', 'admin System Logs nav missing');
  assert(nav.indexOf('Analytics') < nav.indexOf('System Logs'), 'System Logs must follow Analytics');
  const terminal = document.getElementById('logs-terminal');
  assertContains(textOf(terminal), 'patient.read', 'historical event missing');
  assertContains(textOf(terminal), 'Patient record accessed', 'event description missing');
  assertContains(textOf(terminal), 'Dr Ada Example', 'event sender missing');
  const senderImages = terminal.querySelectorAll('img');
  assert(senderImages.length > 0, 'doctor profile portrait missing');
  assert(senderImages[0].getAttribute('src').includes('staff/doctor-'), 'portrait must use the seeded doctor demo image');
  assertEqualLocal(textOf(document.getElementById('logs-stat-total')), '1', 'total counter wrong');
  assertEqualLocal(textOf(document.getElementById('logs-connection')), 'Disconnected', 'status must not claim live');
  assertContains(textOf(document.getElementById('logs-last-event')), '10:00:00.123', 'last-event timestamp missing');

  document.getElementById('logs-severity').value = 'error';
  await document.getElementById('logs-filter-form').dispatch('submit');
  await settle();
  assert(
    calls.some((call) => call.url.includes('/admin/logs') && call.url.includes('severity=error')),
    'severity filter was not sent',
  );

  const beforeClear = calls.length;
  const terminalBeforeCancel = textOf(document.getElementById('logs-terminal'));
  await document.getElementById('logs-clear').dispatch('click');
  assertContains(textOf(document.getElementById('app-dialog-title')), 'Are you sure?', 'clear view confirmation title missing');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Persisted audit and operational events will not be deleted', 'clear view safety copy missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Cancel');
  await settle();
  assertEqualLocal(textOf(document.getElementById('logs-terminal')), terminalBeforeCancel, 'cancelling clear view must leave the events visible');
  assertEqualLocal(calls.length, beforeClear, 'cancelling clear view must not call the backend');

  await document.getElementById('logs-clear').dispatch('click');
  await clickButton(document.getElementById('app-dialog-actions'), 'Clear view');
  await settle();
  assertContains(textOf(document.getElementById('logs-terminal')), 'Waiting for incoming events', 'clear view must empty the terminal after confirmation');
  assert(document.getElementById('logs-empty'), 'clear view must leave a replaceable empty marker');
  assertContains(textOf(document.getElementById('logs-status')), 'Persisted backend events were not deleted', 'clear view must announce that backend events remain');
  assertEqualLocal(calls.length, beforeClear, 'clear view must not call the backend or delete events');

  for (const user of [DOCTOR, NURSE]) {
    const deniedCalls = [];
    globalThis.fetch = makeFetch({ me: user, calls: deniedCalls });
    const denied = bootDom([...CHROME_IDS, ...SYSTEM_LOG_IDS]);
    await freshPage('system-logs.js');
    await settle();
    assertContains(textOf(denied.getElementById('page-body')), 'You do not have permission', `${user.roles[0]} denial missing`);
    assert(!textOf(denied.getElementById('site-nav')).includes('System Logs'), `${user.roles[0]} must not see System Logs`);
    assert(!deniedCalls.some((call) => call.url.includes('/admin/logs')), `${user.roles[0]} must not fetch logs`);
  }
});

/* ------------------------------------------------------------- messages */

await check('messages page renders two-column chat, marks read, and sends inline with attachments', async () => {
  const calls = [];
  const readCalls = [];
  const sentMessages = [];
  const sentAttachments = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/messages/conversations/u9/read',
      response: () => {
        readCalls.push('u9');
        return { status: 200, ok: true, body: { updated: 1 } };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/messages/attachments',
      response: ({ formData }) => {
        sentAttachments.push(formData);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-attachment',
            subject: null,
            body: String(formData.get('body') || ''),
            attachment: {
              ...MESSAGE_ATTACHMENT,
              filename: formData.get('file').name,
              content_type: 'text/plain',
              size_bytes: 15,
            },
            created_at: '2026-12-24T10:15:00Z',
            updated_at: '2026-12-24T10:15:00Z',
          },
        };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/messages',
      response: ({ body }) => {
        sentMessages.push(body);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-sent',
            sender_id: 'u2',
            sender_display_name: 'Cal Admin',
            recipient_id: body.recipient_id,
            recipient_display_name: 'Doc Sender',
            subject: body.subject ?? null,
            body: body.body,
            attachment: null,
            created_at: '2026-12-24T10:12:00Z',
            updated_at: '2026-12-24T10:12:00Z',
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes,
    messages: {
      items: [MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_ATTACHMENT],
      total: 3,
      limit: 50,
      offset: 0,
    },
    conversationMessages: {
      u9: {
        items: [MESSAGE_FROM_ME, MESSAGE_FROM_DOC],
        total: 2,
        limit: 50,
        offset: 0,
      },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle(30);

  const nav = textOf(document.getElementById('site-nav'));
  assertContains(nav, 'Messages', 'admin nav item missing');
  assert(nav.indexOf('Messages') < nav.indexOf('Staff Management'), 'Messages must sit before Staff Management');

  // Removed legacy inbox/sent/count header/profile surfaces.
  assert(!document.getElementById('messages-count'), 'message count header must be removed');
  assert(!document.getElementById('messages-unread'), 'unread header text must be removed');
  assert(!document.getElementById('messages-inbox-tab'), 'Inbox tab must be removed');
  assert(!document.getElementById('messages-sent-tab'), 'Sent tab must be removed');
  assert(!document.getElementById('messages-profile'), 'permanent profile column must be removed');
  assert(document.getElementById('messages-heading'), 'Chats heading missing');
  assertContains(textOf(document.getElementById('messages-detail')), 'Select a chat', 'empty detail state missing');

  const region = document.getElementById('messages-region');
  const rows = region.querySelectorAll('.conversation-row');
  assertEqualLocal(rows.length, 2, 'one row per conversation missing');
  assertContains(textOf(rows[0]), 'Doc Sender', 'conversation name missing');
  assertContains(textOf(rows[0]), 'Please review the rota for next week.', 'latest incoming preview missing');
  assertContains(textOf(rows[0]), '1', 'unread count indicator missing');
  const listAvatar = rows[0].querySelector('.avatar');
  assert(listAvatar && listAvatar.classList.contains('avatar--photo'), 'conversation list must render staff portraits');
  assertContains(textOf(rows[1]), 'You:', 'outgoing preview must use You prefix');
  assertContains(textOf(rows[1]), 'Attachment', 'attachment-only preview label missing');
  assertContains(textOf(rows[1]), 'notes.txt', 'attachment-only preview filename missing');
  assert(document.getElementById('messages-load-more'), 'conversation pagination control missing');
  await document.getElementById('messages-load-more').dispatch('click');
  await settle();
  assert(
    calls.some((call) => call.url.includes('/messages/conversations') && call.url.includes('offset=2')),
    'conversation pagination request missing',
  );

  await region.querySelector('.conversation-row').dispatch('click');
  await settle(30);
  assertEqualLocal(readCalls.length, 1, 'opening a conversation must clear incoming unread messages');
  const detail = document.getElementById('messages-detail');
  assertContains(textOf(detail), 'Doc Sender', 'conversation header name missing');
  assertContains(textOf(detail), 'Doctor', 'conversation header role missing');
  assert(document.getElementById('message-contact-info'), 'contact info button missing');
  assertContains(textOf(detail), 'Rota review', 'old subject must stay inside its bubble');
  assertContains(textOf(detail), 'Please review the rota for next week.', 'incoming body missing');
  assertContains(textOf(detail), 'Thanks for the update.', 'outgoing body missing');
  assert(!document.getElementById('message-subject'), 'subject field must be removed');
  assert(!textOf(detail).includes('Reply'), 'duplicate Reply button must be removed');
  assert(!textOf(detail).includes('New message'), 'duplicate New message button must be removed');

  const bubbleRows = detail.querySelectorAll('.message-bubble-row');
  assertEqualLocal(bubbleRows.length, 2, 'bubble count mismatch');
  assert(bubbleRows[0].classList.contains('is-incoming'), 'older incoming bubble must render left/first');
  assert(bubbleRows[1].classList.contains('is-outgoing'), 'newer outgoing bubble must render right/last');
  assert(detail.querySelectorAll('.message-day').length >= 1, 'date separator missing');
  const download = detail.querySelector('.message-attachment__download');
  assert(download, 'attachment download action missing');
  assertContains(download.getAttribute('href'), '/messages/m1/attachment', 'attachment download URL missing');
  assert(!bubbleRows[0].innerHTML.includes('<img'), 'user content must never be rendered as HTML');

  // Contact details open from the i button, not a composer modal.
  await document.getElementById('message-contact-info').dispatch('click');
  await settle();
  const contactDialog = document.getElementById('app-dialog');
  assert(contactDialog && contactDialog.open, 'contact details dialog missing');
  assertContains(textOf(contactDialog), 'Contact details', 'contact details title missing');
  assertContains(textOf(contactDialog), 'Doc Sender', 'contact details name missing');
  assertContains(textOf(contactDialog), 'Doctor', 'contact details role missing');
  assertContains(textOf(contactDialog), 'Active', 'contact details status missing');
  assertContains(textOf(contactDialog), 'Available for messages', 'contact details messaging state missing');
  const closeButton = document.getElementById('app-dialog-actions').querySelector('button');
  assert(closeButton, 'contact details close action missing');
  await closeButton.dispatch('click');
  await settle();
  assert(!contactDialog.open, 'contact details dialog must close');

  // Composer: Enter sends, Shift+Enter and IME confirmation stay in the field.
  const composer = document.getElementById('message-composer');
  assert(composer, 'inline composer missing');
  const bodyInput = document.getElementById('message-body');
  bodyInput.value = 'Thanks for the update.';
  await bodyInput.dispatch('input');
  await bodyInput.dispatch('keydown', { key: 'Enter', shiftKey: true });
  await settle();
  await bodyInput.dispatch('keydown', { key: 'Enter', isComposing: true });
  await settle();
  assertEqualLocal(sentMessages.length, 0, 'Shift+Enter/IME must not send');
  await bodyInput.dispatch('keydown', { key: 'Enter' });
  await settle(30);
  assertEqualLocal(sentMessages.length, 1, 'Enter must send the message');
  assertEqualLocal(sentMessages[0].recipient_id, 'u9', 'conversation recipient missing');
  assertEqualLocal(sentMessages[0].subject, null, 'new messages must send an empty subject');
  assertEqualLocal(sentMessages[0].body, 'Thanks for the update.', 'message body missing');
  assertContains(textOf(document.getElementById('messages-detail')), 'Thanks for the update.', 'sent bubble missing');
  assert(
    !document.getElementById('toast-region')
      || !textOf(document.getElementById('toast-region')).includes('Message sent.'),
    'sending a message must not show a success toast',
  );

  // Attachments stay multipart, bounded and subject-free.
  const fileInput = document.getElementById('message-file');
  assert(fileInput, 'attachment file input missing after re-render');
  const file = new File(['hello attachment'], 'notes.txt', { type: 'text/plain' });
  fileInput.files = [file];
  await fileInput.dispatch('change');
  assertContains(textOf(document.getElementById('message-attachment-preview')), 'notes.txt', 'selected attachment chip missing');
  document.getElementById('message-body').value = 'Attached notes.';
  await document.getElementById('message-body').dispatch('input');
  await document.getElementById('message-composer').dispatch('submit');
  await settle(30);
  assertEqualLocal(sentAttachments.length, 1, 'attachment send request missing');
  assertEqualLocal(sentAttachments[0].get('recipient_id'), 'u9', 'attachment recipient missing');
  assertEqualLocal(sentAttachments[0].get('subject'), null, 'attachment must not send a subject');
  assertEqualLocal(sentAttachments[0].get('file').name, 'notes.txt', 'attachment file missing');
  assertEqualLocal(sentAttachments[0].get('body'), 'Attached notes.', 'attachment body missing');

  // Bounded conversation search uses the conversations endpoint, no count header.
  document.getElementById('messages-search').value = 'rota';
  await document.getElementById('messages-search-form').dispatch('submit');
  await settle(30);
  assert(
    calls.some((call) => call.url.includes('/messages/conversations') && call.url.includes('q=rota')),
    'conversation search request missing',
  );
  assert(!textOf(document.getElementById('messages-workspace')).includes('message found'), 'legacy count text must stay removed');
  assert(!textOf(document.getElementById('messages-workspace')).includes('0 unread'), 'legacy unread text must stay removed');
});

await check('messages conversation paginates older bubbles and disables sending for inactive history', async () => {
  const calls = [];
  const pageCalls = [];
  const olderItems = [];
  for (let index = 0; index < 50; index += 1) {
    olderItems.push({
      ...MESSAGE_FROM_ME,
      id: `filler-${index}`,
      body: `Filler message ${index}`,
      created_at: `2026-12-24T09:${String(index % 60).padStart(2, '0')}:00Z`,
      updated_at: `2026-12-24T09:${String(index % 60).padStart(2, '0')}:00Z`,
    });
  }
  const oldest = {
    ...MESSAGE_FROM_DOC,
    id: 'm-oldest',
    body: 'Oldest history message.',
    read_at: '2026-12-20T09:00:00Z',
    subject: 'Older subject',
    attachment: null,
    created_at: '2026-12-20T09:00:00Z',
    updated_at: '2026-12-20T09:00:00Z',
  };
  const newestFirst = [...olderItems, oldest];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    messages: {
      items: [MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_INACTIVE],
      total: 2,
      limit: 50,
      offset: 0,
    },
    conversationMessages: {
      u9: {
        items: newestFirst,
        total: 51,
        limit: 50,
        offset: 0,
      },
      u12: {
        items: [MESSAGE_CONVERSATION_INACTIVE.last_message],
        total: 1,
        limit: 50,
        offset: 0,
      },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  const baseFetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    messages: {
      items: [MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_INACTIVE],
      total: 2,
      limit: 50,
      offset: 0,
    },
    conversationMessages: {
      u9: {
        items: newestFirst,
        total: 51,
        limit: 50,
        offset: 0,
      },
      u12: {
        items: [MESSAGE_CONVERSATION_INACTIVE.last_message],
        total: 1,
        limit: 50,
        offset: 0,
      },
    },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  globalThis.fetch = (url, init) => {
    if (String(url).includes('/messages/conversations/u9')) pageCalls.push(String(url));
    return baseFetch(url, init);
  };
  await freshPage('messages.js');
  await settle(30);
  const region = document.getElementById('messages-region');
  await region.querySelectorAll('.conversation-row')[0].dispatch('click');
  await settle(30);
  const olderButton = document.getElementById('message-load-older');
  assert(olderButton, 'older-message pagination button missing');
  assert(pageCalls.some((url) => url.includes('offset=0')), 'newest page was not requested');
  await olderButton.dispatch('click');
  await settle(30);
  assert(pageCalls.some((url) => url.includes('offset=50')), 'older page request missing');
  const detailText = textOf(document.getElementById('messages-detail'));
  assertContains(detailText, 'Oldest history message.', 'older page content missing');
  assert(detailText.indexOf('Oldest history message.') < detailText.indexOf('Filler message 0'), 'older messages must prepend in chronological order');

  // Inactive colleague: history readable, composer disabled.
  await document.querySelector('.messages-workspace')?.classList.remove('is-reading');
  await document.getElementById('messages-region').querySelectorAll('.conversation-row')[1].dispatch('click');
  await settle(30);
  const inactiveDetail = document.getElementById('messages-detail');
  assertContains(textOf(inactiveDetail), 'Old subject', 'inactive history subject missing');
  assertContains(textOf(inactiveDetail), 'History stays readable.', 'inactive history body missing');
  assert(!document.getElementById('message-send'), 'inactive conversation must not expose a send button');
  assertContains(textOf(inactiveDetail), 'sending is disabled', 'inactive history notice missing');
});

await check('messages new chat sends to a chosen recipient and all staff roles can use chats', async () => {
  const calls = [];
  const sentMessages = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/messages',
      response: ({ body }) => {
        sentMessages.push(body);
        return {
          status: 201,
          ok: true,
          body: {
            ...MESSAGE_FROM_ME,
            id: 'm-new-chat',
            sender_id: 'u2',
            sender_display_name: 'Cal Admin',
            recipient_id: body.recipient_id,
            recipient_display_name: 'Admin Person',
            subject: body.subject ?? null,
            body: body.body,
            attachment: null,
          },
        };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    routes,
    messages: { items: [], total: 0, limit: 50, offset: 0 },
    conversationMessages: { u11: { items: [], total: 0, limit: 50, offset: 0 } },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const document = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle();
  assertContains(textOf(document.getElementById('messages-region')), 'No conversations yet.', 'empty chat list missing');
  await document.getElementById('messages-new').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('messages-detail')), 'New chat', 'new chat header missing');
  const recipientSelect = document.getElementById('message-recipient');
  assert(recipientSelect, 'new chat recipient selector missing');
  const labels = recipientSelect.querySelectorAll('option').map((option) => option.textContent);
  assert(labels.some((label) => label.includes('Admin Person')), 'recipient options missing');
  recipientSelect.value = 'u11';
  await recipientSelect.dispatch('change');
  document.getElementById('message-body').value = 'Hello Admin.';
  await document.getElementById('message-body').dispatch('input');
  await document.getElementById('message-composer').dispatch('submit');
  await settle(40);
  assertEqualLocal(sentMessages.length, 1, 'new chat send request missing');
  assertEqualLocal(sentMessages[0].recipient_id, 'u11', 'new chat recipient missing');
  assertEqualLocal(sentMessages[0].subject, null, 'new chat must not send a subject');
  assertEqualLocal(sentMessages[0].body, 'Hello Admin.', 'new chat body missing');
  assert(
    calls.some((call) => call.url.includes('/messages/recipients')),
    'new chat must load the recipient directory',
  );

  // Doctors share the same chat surface but no Staff Management nav.
  globalThis.fetch = makeFetch({
    me: MESSAGING_DOCTOR,
    messages: { items: [], total: 0, limit: 50, offset: 0 },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const doctorDocument = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle();
  const doctorNav = textOf(doctorDocument.getElementById('site-nav'));
  assertContains(doctorNav, 'Messages', 'doctor nav item missing');
  assert(!doctorNav.includes('Staff Management'), 'doctor must not see Staff Management nav');
  assertContains(textOf(doctorDocument.getElementById('messages-region')), 'No conversations yet.', 'doctor empty chats missing');

  // Nurses share the chats surface and recipient directory.
  const nurseCalls = [];
  globalThis.fetch = makeFetch({
    me: NURSE,
    calls: nurseCalls,
    messages: { items: [], total: 0, limit: 50, offset: 0 },
    messageRecipients: MESSAGE_RECIPIENTS,
  });
  const nurseDocument = bootDom([...CHROME_IDS, ...MESSAGES_IDS]);
  await freshPage('messages.js');
  await settle();
  const nurseNav = textOf(nurseDocument.getElementById('site-nav'));
  assertContains(nurseNav, 'Messages', 'nurse nav item missing');
  assert(!nurseNav.includes('Staff Management'), 'nurse must not see Staff Management nav');
  assertContains(textOf(nurseDocument.getElementById('messages-region')), 'No conversations yet.', 'nurse empty chats missing');
  await nurseDocument.getElementById('messages-new').dispatch('click');
  await settle();
  const nurseSelect = nurseDocument.getElementById('message-recipient');
  const recipientLabels = nurseSelect.querySelectorAll('option').map((option) => option.textContent);
  assert(recipientLabels.includes('Doc Sender · Doctor'), 'nurse must be able to choose a Doctor');
  assert(recipientLabels.includes('Nurse Person · Nurse'), 'nurse must be able to choose a Nurse');
  assert(recipientLabels.includes('Admin Person · Admin'), 'nurse must be able to choose an Admin');
});

/* -------------------------------------------------------- command menu (⌘K) */

await check('command menu opens with the keyboard shortcut, filters, and runs a command', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [PATIENT], total: 1, limit: 50, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const opener = document.getElementById('patient-search');
  opener.focus();

  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  const dialog = document.getElementById('command-menu');
  assert(dialog && dialog.open, 'Cmd+K must open the command palette');
  assertEqualLocal(document.activeElement, document.getElementById('command-menu-input'), 'the palette input must take focus');

  const input = document.getElementById('command-menu-input');
  input.value = 'pat';
  await input.dispatch('input');
  const filtered = textOf(document.getElementById('command-menu-list'));
  assertContains(filtered, 'Go to Patients', 'the navigation command must match');
  assertContains(filtered, 'Go to patient Ann Test', 'the patient command must match');

  // Navigation rows are actions, not page-filename listings. Patient rows may
  // still carry their MRN hint, but no option hint may be a .html path.
  const hints = document.getElementById('command-menu-list').querySelectorAll('.command-menu__option-hint');
  for (const hint of hints) {
    assert(!/\.html$/.test(textOf(hint)), `navigation hint must not expose a page path: ${textOf(hint)}`);
  }

  input.value = 'zzzzz';
  await input.dispatch('input');
  assertContains(textOf(document.getElementById('command-menu-list')), 'No matches', 'the empty state is missing');

  input.value = 'go to patients';
  await input.dispatch('input');
  const enter = {
    key: 'Enter',
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', enter);
  assert(enter.prevented, 'Enter must be intercepted by the palette');
  assertEqualLocal(globalThis.location.redirectedTo, 'patients.html', 'running the command must navigate');
  assertEqualLocal(dialog.open, false, 'the palette must close after running a command');
});

await check('command menu lists bounded patient entries, closes on Esc, and shows real shortcuts', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [PATIENT], total: 130, limit: 50, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const opener = document.getElementById('patient-search');
  opener.focus();
  await document.dispatch('keydown', { key: 'k', ctrlKey: true, preventDefault() {} });
  await settle(); // the bounded patient fetch lands lazily on open

  const listText = textOf(document.getElementById('command-menu-list'));
  assertContains(listText, 'Go to patient Ann Test', 'patient entries are missing');
  assertContains(listText, 'of 130 patients', 'the bounded patient note is missing');
  const paletteFetch = calls.find((call) => call.url.includes('/api/v1/patients') && call.url.includes('limit=50'));
  assert(paletteFetch, 'the palette must fetch a bounded patient list');

  // Esc closes the palette and restores focus to the opener.
  const input = document.getElementById('command-menu-input');
  const esc = {
    key: 'Escape',
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', esc);
  assert(esc.prevented, 'Esc must be intercepted by the palette');
  assertEqualLocal(document.getElementById('command-menu').open, false, 'Esc must close the palette');
  assertEqualLocal(document.activeElement, opener, 'focus must return to the opener');

  // The "Keyboard shortcuts" command lists only real keybindings.
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  const inputAgain = document.getElementById('command-menu-input');
  inputAgain.value = 'keyboard';
  await inputAgain.dispatch('input');
  await inputAgain.dispatch('keydown', { key: 'Enter', preventDefault() {} });
  await settle();
  const shortcuts = textOf(document.getElementById('app-dialog-body'));
  assertContains(shortcuts, 'Command menu', 'shortcut list must cover the palette');
  assertContains(shortcuts, 'Shift', 'shortcut list must cover Shift+Enter');
  assertContains(shortcuts, 'Enter', 'shortcut list must cover Enter');
  assertContains(shortcuts, 'Esc', 'shortcut list must cover Esc');
});

/* -------------------------------------------- optimistic updates + undo toast */

await check('optimistic grant shows the new role before the server answers', async () => {
  const calls = [];
  const base = staffUser({ id: 'u-3', display_name: 'Nina Nurse', email: 'nina@example.com', roles: ['nurse'] });
  const baseFetch = makeFetch({
    calls,
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    audit: { items: [AUDIT_EVENT], total: 1, limit: 10, offset: 0 },
  });
  let releaseRole = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/roles') && (init.method || 'GET') === 'POST') {
      calls.push({ url, init });
      return new Promise((resolve) => {
        releaseRole = () => resolve(json(200, { ...base, roles: ['nurse', 'doctor'] }));
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const row = firstRow(document.getElementById('staff-region'));
  const select = row.querySelector('select');
  select.value = 'doctor';
  await select.dispatch('change');
  await buttonByText(row, 'Grant role').dispatch('click');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Grant role');
  await settle();

  assert(releaseRole, 'the role request must be in flight');
  assert(
    badgeTexts(firstRow(document.getElementById('staff-region'))).includes('Doctor'),
    'the row must show the new role while the request is still pending',
  );

  releaseRole();
  await settle();
  assertContains(textOf(document.getElementById('staff-status')), 'Role granted', 'the outcome must be announced');
});

await check('failed optimistic revoke rolls the row back and explains it in a toast', async () => {
  const base = staffUser({ id: 'u-9', display_name: 'Cal Admin', email: 'admin@example.com', roles: ['clinical_admin'] });
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    audit: { items: [AUDIT_EVENT], total: 1, limit: 10, offset: 0 },
    routes: [{
      method: 'DELETE',
      match: /\/staff\/u-9\/roles\/[^/]+$/,
      response: { status: 409, code: 'conflict', message: 'At least one active account with the Admin role must remain.' },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  await clickButton(firstRow(document.getElementById('staff-region')), 'Revoke Admin');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Revoke role');
  await settle();

  assert(
    badgeTexts(firstRow(document.getElementById('staff-region'))).includes('Admin'),
    'the refused revoke must roll the row back to the server truth',
  );
  const toasts = textOf(document.getElementById('toast-region'));
  assertContains(toasts, 'Action not allowed right now', 'the error toast must explain the failure');
  assertContains(textOf(document.getElementById('staff-status')), 'Action not allowed right now', 'the status region must announce it too');
});

await check('deactivation shows an undo toast and Undo re-activates the account', async () => {
  const patches = [];
  const base = staffUser({ id: 'u-5', display_name: 'Eva Example', email: 'eva@example.com', roles: ['nurse'] });
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    audit: { items: [AUDIT_EVENT], total: 1, limit: 10, offset: 0 },
    routes: [{
      method: 'PATCH',
      match: /\/staff\/u-5$/,
      response: ({ body }) => {
        patches.push(body);
        return { ...base, is_active: body.is_active };
      },
    }],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  await clickButton(firstRow(document.getElementById('staff-region')), 'Deactivate');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Deactivate');
  await settle();

  assertEqualLocal(patches.length, 1, 'the deactivation PATCH is missing');
  const toastHost = document.getElementById('toast-region');
  assertContains(textOf(toastHost), 'Account deactivated', 'the undo toast is missing');
  const undo = buttonByText(toastHost, 'Undo');
  assert(undo, 'the toast must carry a working Undo action');
  await undo.dispatch('click');
  await settle();

  assertEqualLocal(patches.length, 2, 'Undo must send the inverse PATCH');
  assertEqualLocal(patches[1].is_active, true, 'Undo must reactivate the account');
  assertContains(textOf(document.getElementById('toast-region')), 'Restored', 'restoration must be confirmed');
  assert(
    badgeTexts(firstRow(document.getElementById('staff-region'))).includes('Active'),
    'the row must show the restored state',
  );
});

await check('role revoke shows an undo toast and Undo re-grants the role', async () => {
  const roleCalls = [];
  const base = staffUser({ id: 'u-4', display_name: 'Ned Nurse', email: 'ned@example.com', roles: ['nurse', 'doctor'] });
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    staff: { items: [base], total: 1, limit: 20, offset: 0 },
    audit: { items: [AUDIT_EVENT], total: 1, limit: 10, offset: 0 },
    routes: [
      {
        method: 'DELETE',
        match: /\/staff\/u-4\/roles\/[^/]+$/,
        response: () => ({ ...base, roles: ['nurse'] }),
      },
      {
        method: 'POST',
        match: /\/staff\/u-4\/roles$/,
        response: ({ body }) => {
          roleCalls.push(body);
          return { ...base, roles: ['nurse', 'doctor'] };
        },
      },
    ],
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  await clickButton(firstRow(document.getElementById('staff-region')), 'Revoke Doctor');
  await settle();
  await clickButton(document.getElementById('app-dialog-actions'), 'Revoke role');
  await settle();

  const toastHost = document.getElementById('toast-region');
  assertContains(textOf(toastHost), 'Role removed', 'the undo toast is missing');
  const undo = buttonByText(toastHost, 'Undo');
  assert(undo, 'the toast must carry a working Undo action');
  await undo.dispatch('click');
  await settle();

  assertEqualLocal(roleCalls.length, 1, 'Undo must re-grant through the API');
  assertEqualLocal(roleCalls[0].role, 'doctor', 'the re-grant must carry the revoked role');
  assertContains(textOf(document.getElementById('toast-region')), 'Restored', 'restoration must be confirmed');
  assert(
    badgeTexts(firstRow(document.getElementById('staff-region'))).includes('Doctor'),
    'the row must show the restored role',
  );
});

function assertEqualLocal(actual, expected, message) {
  if (actual !== expected) {
    throw new Error(`${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
  }
}

/* ============================================ wave UI-B patterns (render) === */

/* ---------------------------------------------------- hero placeholders */

await check('hero placeholders (heart loader) swap to content via the ready class', async () => {
  const document = bootDom([]);
  const region = document.createElement('div');
  document.body.append(region);

  ui.renderBlurPlaceholder(region, { label: 'Loading patient demographics', variant: 'hero' });
  assert(region.classList.contains('blur-region'), 'the region must carry the blur-region class');
  assert(region.classList.contains('is-loading'), 'the region must be marked loading');
  assert(region.querySelector('.blur-placeholder'), 'the hero placeholder must render');
  assertContains(textOf(region), 'Loading patient demographics', 'the placeholder must announce its label');
  assert(region.querySelector('.heart-loader__img'), 'the placeholder must show the heart loader');
  assert(region.querySelector('.heart-loader--md'), 'the hero placeholder takes the md heart');

  ui.clear(region);
  region.append(ui.el('p', { text: 'Real demographics' }));
  ui.markBlurReady(region);
  assertEqualLocal(region.querySelector('.blur-placeholder'), null, 'the placeholder must be gone');
  assertEqualLocal(region.querySelector('.heart-loader__img'), null, 'the heart must be gone');
  assert(region.classList.contains('is-ready'), 'the ready class must be toggled on');
  assert(!region.classList.contains('is-loading'), 'the loading class must clear');

  // Re-targeting: further swaps stay consistent (class toggling is idempotent),
  // and the answer variant takes the lg heart of the AI answer region.
  ui.renderBlurPlaceholder(region, { variant: 'answer' });
  assert(region.querySelector('.heart-loader--lg'), 'the answer placeholder takes the lg heart');
  ui.markBlurReady(region);
  assert(region.classList.contains('is-ready'), 'repeated swaps settle on the ready state');
});

await check('patient header card shows a blur placeholder that sharpens in on arrival', async () => {
  let releaseDemographics = null;
  const baseFetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  globalThis.fetch = async (url, init = {}) => {
    const path = url.split('?')[0];
    if (path.endsWith('/patients/p1')) {
      // Pending demographics request (exactly like a real slow fetch).
      return new Promise((resolve) => {
        releaseDemographics = () => resolve(json(200, PATIENT));
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const region = document.getElementById('demographics-region');
  assert(region.querySelector('.blur-placeholder'), 'the hero header must show the placeholder');
  assert(region.querySelector('.heart-loader__img'), 'the hero placeholder must show the heart loader');
  assertEqualLocal(region.querySelector('.loading-block'), null, 'hero regions use the hero placeholder, not the list loader');

  releaseDemographics();
  await settle();
  assertContains(textOf(region), 'MRN-0001', 'the real demographics must replace the placeholder');
  assertEqualLocal(region.querySelector('.blur-placeholder'), null, 'the placeholder must be gone on arrival');
  assert(region.classList.contains('is-ready'), 'the ready class must trigger the blur-in');
});

/* ---------------------------------------------------- view transitions */

await check('panel swaps run through the view-transition helper with an instant fallback', async () => {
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
      ],
    },
    { id: 'panel-summary', class: 'tab-panel', attrs: { role: 'tabpanel' } },
    { id: 'panel-labs', class: 'tab-panel', attrs: { role: 'tabpanel', hidden: '' } },
  ]);
  globalThis.location.search = '?id=p1';

  let transitions = 0;
  const original = document.startViewTransition;
  document.startViewTransition = (update) => {
    transitions += 1;
    return original.call(document, update);
  };

  await freshPage('patient.js');
  await settle();

  await document.getElementById('tab-labs').dispatch('click');
  assertEqualLocal(document.getElementById('panel-labs').hidden, false, 'the labs panel must show');
  assertEqualLocal(document.getElementById('panel-summary').hidden, true, 'the summary panel must hide');
  assert(transitions >= 1, 'tab swaps must run through the view-transition helper');

  // Feature-detected fallback: without startViewTransition the swap is instant.
  document.startViewTransition = undefined;
  transitions = 0;
  await document.getElementById('tab-summary').dispatch('click');
  assertEqualLocal(document.getElementById('panel-summary').hidden, false, 'the fallback must still switch panels');
  assertEqualLocal(document.getElementById('panel-labs').hidden, true, 'the fallback must hide the other panel');
  assertEqualLocal(transitions, 0, 'no transition may run without the API');
});

/* ------------------------------------------------- swipe-to-dismiss sheets */

await check('swipe-to-dismiss keeps the sheet below the threshold and dismisses above it without confirming', async () => {
  bootDom([]);

  // First gesture: below the threshold — the sheet stays open and springs back.
  let resolved;
  const promise = ui.confirmDialog({
    title: 'Sign out',
    message: 'Sign out?',
    confirmLabel: 'Sign out',
  });
  promise.then((value) => {
    resolved = value;
  });
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'the confirm dialog must open as a sheet');
  const grabber = dialog.querySelector('.sheet-grabber');
  assert(grabber, 'the sheet must expose a grab handle');

  await grabber.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 100, clientY: 140, pointerType: 'touch' });
  assertEqualLocal(dialog.style.getPropertyValue('--sheet-dy'), '40px', 'the sheet must follow the finger');
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolved, undefined, 'a small drag must not resolve the dialog');
  assertEqualLocal(dialog.open, true, 'a small drag must keep the sheet open');
  assertEqualLocal(dialog.style.getPropertyValue('--sheet-dy'), '0px', 'the sheet must spring back');

  // Upward drag past the resting position: rubber-band resistance, then snap back.
  await grabber.dispatch('pointerdown', { clientX: 100, clientY: 220, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 100, clientY: 160, pointerType: 'touch' });
  const upwardOffset = Number.parseFloat(dialog.style.getPropertyValue('--sheet-dy'));
  assert(upwardOffset < 0 && upwardOffset > -60, `upward drag must rubber-band, got ${upwardOffset}`);
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolved, undefined, 'an upward drag must never dismiss the dialog');
  assertEqualLocal(dialog.style.getPropertyValue('--sheet-dy'), '0px', 'rubber-banded sheet must snap back');

  // Second gesture: past the threshold — dismissed like cancel, NEVER confirmed.
  await grabber.dispatch('pointerdown', { clientX: 100, clientY: 100, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 100, clientY: 260, pointerType: 'touch' });
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolved, false, 'swipe-dismiss must resolve like cancel, never confirm');
  assertEqualLocal(dialog.open, false, 'the sheet must close past the threshold');
});

/* ------------------------------------------------- interruptible animations */

await check('state-coupled animation classes re-target cleanly under rapid toggling', async () => {
  const document = bootDom([]);

  // Sync chip: on -> off -> on settles on exactly one chip.
  const host = document.createElement('div');
  document.body.append(host);
  ui.setSyncIndicator(host, true);
  ui.setSyncIndicator(host, false);
  ui.setSyncIndicator(host, true);
  assertEqualLocal(host.querySelectorAll('.sync-chip').length, 1, 'the sync chip must re-target to a single instance');

  // Blur region: repeated placeholder/ready swaps settle on the ready state.
  const region = document.createElement('div');
  document.body.append(region);
  for (let i = 0; i < 3; i += 1) {
    ui.renderBlurPlaceholder(region, { variant: 'hero' });
    ui.markBlurReady(region);
  }
  assert(region.classList.contains('is-ready'), 'blur swaps must settle on the ready state');
  assert(!region.classList.contains('is-loading'), 'blur swaps must clear the loading state');

  // Sheet: an interrupted drag followed by a dismiss settles exactly once.
  let resolvedCount = 0;
  ui.confirmDialog({ title: 'Interrupt me', message: 'Rapid gestures.', confirmLabel: 'Confirm' })
    .then(() => {
      resolvedCount += 1;
    });
  const dialog = document.getElementById('app-dialog');
  const grabber = dialog.querySelector('.sheet-grabber');
  await grabber.dispatch('pointerdown', { clientX: 0, clientY: 0, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 0, clientY: 60, pointerType: 'touch' });
  await grabber.dispatch('pointercancel', {});
  await grabber.dispatch('pointerdown', { clientX: 0, clientY: 0, pointerType: 'touch' });
  await grabber.dispatch('pointermove', { clientX: 0, clientY: 200, pointerType: 'touch' });
  await grabber.dispatch('pointerup', {});
  await settle();
  assertEqualLocal(resolvedCount, 1, 'interrupted gestures must settle exactly once');
  assertEqualLocal(dialog.open, false, 'the interrupted-then-dismissed sheet must close');

  // Toast: dismissed mid-entrance, then re-shown — the fresh toast survives.
  const shown = toast.showToast({ message: 'First notification' });
  shown.dismiss();
  toast.showToast({ message: 'Second notification' });
  await settle(300);
  const toasts = textOf(document.getElementById('toast-region'));
  assertContains(toasts, 'Second notification', 'the fresh toast must stay visible');
  assert(!toasts.includes('First notification'), 'the interrupted toast must leave after its exit transition');
});

/* ------------------------------------------------------- predictive back */

await check('predictive back dismisses the topmost overlay first and unwinds LIFO', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: { items: [PATIENT], total: 1, limit: 50, offset: 0 },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const opener = document.getElementById('patient-search');
  opener.focus();
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  const menu = document.getElementById('command-menu');
  assert(menu.open, 'the palette must open');
  assertEqualLocal(globalThis.history.length, 2, 'opening an overlay must push one history entry');

  // Second overlay on top: the About dialog (footer control, real UI path).
  const aboutButton = document.querySelectorAll('[data-open-about]')[0];
  await aboutButton.dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog.open, 'the About dialog must stack on top');
  assertEqualLocal(globalThis.history.length, 3, 'each overlay owns one history entry');

  // Back #1: only the TOPMOST overlay closes (LIFO).
  globalThis.history.back();
  await settle();
  assertEqualLocal(dialog.open, false, 'Back must dismiss the topmost overlay first');
  assertEqualLocal(menu.open, true, 'the palette must stay open beneath it');

  // Back #2: the palette closes.
  globalThis.history.back();
  await settle();
  assertEqualLocal(menu.open, false, 'the second Back must dismiss the palette');
  assertEqualLocal(globalThis.history.length, 1, 'overlay history entries must unwind cleanly');
  assertEqualLocal(globalThis.location.href, 'http://localhost/page.html', 'URL state must be untouched');

  // UI close (Esc) consumes its own entry: no history leak.
  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  assertEqualLocal(globalThis.history.length, 2, 'reopening must push one entry');
  await document.getElementById('command-menu-input').dispatch('keydown', {
    key: 'Escape',
    prevented: false,
    preventDefault() {
      this.prevented = true;
    },
  });
  await settle();
  assertEqualLocal(document.getElementById('command-menu').open, false, 'Esc must close the palette');
  assertEqualLocal(globalThis.history.length, 1, 'a UI close must consume its history entry');

  // The mobile nav drawer participates too.
  await document.getElementById('nav-toggle').dispatch('click');
  assertEqualLocal(globalThis.history.length, 2, 'the drawer must push one entry');
  globalThis.history.back();
  await settle();
  assertEqualLocal(document.getElementById('nav-toggle').getAttribute('aria-expanded'), 'false', 'Back must close the drawer');
});

await check('overlay history defers a replacement push until the pending self-back settles', async () => {
  bootDom([]);
  const overlayHistory = await import(JS + 'overlay-history.js');
  overlayHistory.resetOverlayStack();
  const originalBack = globalThis.history.back.bind(globalThis.history);
  let pendingBack = false;
  globalThis.history.back = () => {
    pendingBack = true;
  };

  const baseline = globalThis.history.length;
  const first = overlayHistory.pushOverlay(() => {});
  assertEqualLocal(globalThis.history.length, baseline + 1, 'the first overlay must push one entry');

  overlayHistory.releaseOverlay(first);
  assert(pendingBack, 'a UI close must request history.back()');

  const replacement = overlayHistory.pushOverlay(() => {});
  assertEqualLocal(
    globalThis.history.length,
    baseline + 1,
    'the replacement push must wait while the self-back is in flight',
  );

  dispatchWindowEvent('popstate', { state: null });
  assertEqualLocal(
    globalThis.history.length,
    baseline + 2,
    'the replacement push must run after the self-back popstate',
  );

  globalThis.history.back = originalBack;
  overlayHistory.resetOverlayStack();
});

await check('expanded history entries unwind through Back in LIFO order', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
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
    PRINT_BUTTON_FIXTURE,
  ]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const list = document.getElementById('ai-history-list');
  const summaries = list.querySelectorAll('.ai-history__summary');
  await summaries[0].dispatch('click');
  await summaries[1].dispatch('click');
  assertEqualLocal(summaries[0].getAttribute('aria-expanded'), 'true', 'first entry must expand');
  assertEqualLocal(summaries[1].getAttribute('aria-expanded'), 'true', 'second entry must expand');
  assertEqualLocal(globalThis.history.length, 3, 'each expanded entry owns one history entry');

  // Back collapses the most recently expanded entry first.
  globalThis.history.back();
  await settle();
  assertEqualLocal(summaries[1].getAttribute('aria-expanded'), 'false', 'Back must collapse the newest expansion first');
  assertEqualLocal(summaries[0].getAttribute('aria-expanded'), 'true', 'the older expansion must stay');

  globalThis.history.back();
  await settle();
  assertEqualLocal(summaries[0].getAttribute('aria-expanded'), 'false', 'the second Back must collapse the older one');
  assertEqualLocal(globalThis.history.length, 1, 'history entries must unwind cleanly');

  // A UI collapse consumes its own entry.
  await summaries[0].dispatch('click');
  assertEqualLocal(globalThis.history.length, 2, 'expanding must push one entry');
  await summaries[0].dispatch('click');
  assertEqualLocal(globalThis.history.length, 1, 'collapsing must consume its entry');
});

/* -------------------------------------- pre-rendering + intent prefetch */

await check('module warm-up registers modulepreload hints on idle', async () => {
  bootDom([]);
  const href = `assets/js/warm-${Date.now()}.js`;
  prefetch.warmModules([href], { schedule: (fn) => fn() });
  const links = document.querySelectorAll('link');
  const match = links.filter(
    (link) => link.getAttribute('rel') === 'modulepreload' && link.getAttribute('href') === href,
  );
  assertEqualLocal(match.length, 1, 'the idle warm-up must add a modulepreload hint');
  // Idempotent: warming the same href twice adds one hint.
  prefetch.warmModules([href], { schedule: (fn) => fn() });
  assertEqualLocal(
    document.querySelectorAll('link').filter((link) => link.getAttribute('href') === href).length,
    1,
    'module hints must be added once per href',
  );
});

await check('hover intent prefetch warms patient-detail data and stays permission-gated', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [PATIENT], total: 1, limit: 20, offset: 0 },
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const card = document.getElementById('patients-region').querySelector('a');
  assert(card, 'the patient card must render');
  assertEqualLocal(card.getAttribute('data-prefetch-patient'), 'p1', 'cards must carry the prefetch hook');

  await card.dispatch('pointerenter', {});
  await settle(400); // past the ~150ms intent debounce
  const detailCalls = calls.filter((call) => call.url.includes('/api/v1/patients/p1'));
  assert(detailCalls.length >= 1, 'hover intent must warm the patient-detail data');
  assert(cache.peek(cache.keyFor('/patients/p1')) !== null, 'the warm-up must land in the in-memory cache');

  // Permission gate: without patient:read nothing may be prefetched.
  const before = calls.length;
  prefetch.warmPatientRecord('p2', NO_PATIENT_READ);
  await settle(300);
  assertEqualLocal(calls.length, before, 'no prefetch may run beyond the user permissions');
});

/* ------------------------------------------- idempotency key (frontend) */

await check('AI asks carry an Idempotency-Key with a fresh value per request', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-submit').dispatch('click');
  await settle();

  input.value = 'And the potassium?';
  await input.dispatch('input');
  await document.getElementById('ai-submit').dispatch('click');
  await settle();

  const askCalls = calls.filter((call) => call.url.includes('/ai/ask'));
  assertEqualLocal(askCalls.length, 2, 'two asks expected');
  const keys = askCalls.map((call) => call.init.headers['Idempotency-Key']);
  for (const key of keys) {
    assert(typeof key === 'string' && key.length > 0, 'every mutating call must carry an Idempotency-Key');
  }
  assert(keys[0] !== keys[1], 'each NEW request must get a fresh key');
  assert(!JSON.stringify(keys).includes('haemoglobin'), 'the key must never encode clinical data');
});

/* ================================================ wave U — admin analytics ===
   The analytics page renders real aggregates from GET /analytics/summary as
   pure CSS/inline-SVG charts: one request supplies every section, the shared
   date filter requests the selected UTC range, SVG/donut counts match the data,
   every chart carries role="img" + an aria-label and a visually-hidden data
   table, empty states are honest, the first load shows skeletons, Refresh rides
   the SWR cache, and the page/nav/palette all gate on analytics:read. */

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
  const apply = document.getElementById('analytics-range-apply');
  const cancel = document.getElementById('analytics-range-cancel');
  const label = document.getElementById('analytics-range-label');
  const analyticsCalls = () => calls.filter((call) => call.url.includes('/analytics/summary'));

  assertEqualLocal(popover.hidden, true, 'range picker must start closed');
  assertContains(textOf(label), '2026', 'initial range label missing');
  await trigger.dispatch('click');
  assertEqualLocal(popover.hidden, false, 'range picker did not open');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'true', 'trigger must expose expanded state');
  assertEqualLocal(document.getElementById('analytics-range-presets').querySelectorAll('button').length, 6, 'preset list incomplete');
  assertEqualLocal(document.getElementById('analytics-range-calendar').querySelectorAll('.date-range__month').length, 2, 'two month grids required');

  await clickButton(document.getElementById('analytics-range-presets'), 'Last 7 Days');
  await apply.dispatch('click');
  await settle();
  assertEqualLocal(popover.hidden, true, 'apply must close the picker');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'false', 'apply must collapse the trigger');
  let last = new URL(analyticsCalls().at(-1).url, 'http://testserver');
  const sevenStart = Date.parse(`${last.searchParams.get('start')}T00:00:00Z`);
  const sevenEnd = Date.parse(`${last.searchParams.get('end')}T00:00:00Z`);
  assertEqualLocal((sevenEnd - sevenStart) / 86400000 + 1, 7, 'seven-day preset range mismatch');

  const beforeCancel = analyticsCalls().length;
  await trigger.dispatch('click');
  await clickButton(document.getElementById('analytics-range-presets'), 'Yesterday');
  await cancel.dispatch('click');
  await settle();
  assertEqualLocal(analyticsCalls().length, beforeCancel, 'cancel must not apply or fetch');
  assertEqualLocal(popover.hidden, true, 'cancel must close the picker');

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
  const endDay = [...calendar.querySelectorAll('[data-date]')]
    .find((node) => node.dataset.date === endIso);
  assert(endDay, 'custom range end day missing');
  await endDay.dispatch('click');
  await apply.dispatch('click');
  await settle();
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

/* ============================================ wave UI-C: responsive === */

/* ------------------------------------- command palette arrow-follow scroll */

await check('command menu arrows scroll the NEW active option into view with block:nearest', async () => {
  // Long filtered list: the active option must follow the arrows via
  // scrollIntoView({block:'nearest'}) (the fix in command-menu.js renderList).
  const names = [
    'Елена Георгиева',
    'Иван Петров',
    'Александър-Константин Димитров-Стоянов',
    'Мария Иванова',
    'Антоанета Иванова-Петрова',
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: {
      items: names.map((display_name, index) => ({
        id: `pg${index + 1}`,
        mrn: `REC-00${index + 1}`,
        display_name,
            })),
      total: names.length,
      limit: 50,
      offset: 0,
    },
  });
  const document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  await document.dispatch('keydown', { key: 'k', metaKey: true, preventDefault() {} });
  await settle(); // the bounded patient list lands lazily on open

  const input = document.getElementById('command-menu-input');
  input.value = 'go to patient';
  await input.dispatch('input'); // a long filtered list (nav + all patients)

  const options = document.getElementById('command-menu-list').querySelectorAll('.command-menu__option');
  assert(options.length >= 5, `the filtered list must be long enough to need following (got ${options.length})`);

  const scrollCalls = scrollIntoViewCalls();
  scrollCalls.length = 0; // record from the arrow moves only

  await input.dispatch('keydown', { key: 'ArrowDown', preventDefault() {} });
  assertEqualLocal(scrollCalls.length, 1, 'ArrowDown must scroll the active option exactly once');
  assertEqualLocal(scrollCalls[0].node.getAttribute('id'), 'command-menu-option-1', 'first ArrowDown must follow the NEW active option');
  assertEqualLocal(scrollCalls[0].options && scrollCalls[0].options.block, 'nearest', 'the follow scroll must use block: nearest (no jump when already in view)');

  await input.dispatch('keydown', { key: 'ArrowDown', preventDefault() {} });
  assertEqualLocal(scrollCalls.length, 2, 'the second ArrowDown must scroll exactly once more');
  assertEqualLocal(scrollCalls[1].node.getAttribute('id'), 'command-menu-option-2', 'second ArrowDown must follow the NEW active option');
  assertEqualLocal(scrollCalls[1].options && scrollCalls[1].options.block, 'nearest', 'the follow scroll must stay {block: nearest}');

  assertEqualLocal(input.getAttribute('aria-activedescendant'), 'command-menu-option-2', 'aria-activedescendant must follow the arrows');

  // Mouse path: running an option by click closes the palette and must not
  // trigger any selection scrolling (the follow is an arrow-key affordance).
  scrollCalls.length = 0;
  const active = document.getElementById('command-menu-list').querySelector('#command-menu-option-2');
  await active.dispatch('click');
  assertEqualLocal(scrollCalls.length, 0, 'a mouse click must not trigger selection scrolling');
  assertEqualLocal(document.getElementById('command-menu').open, false, 'the palette must close after running the command');
});

/* ------------------------------------------- long names + narrow-width structure */

await check('long compound names render wrap-safe in cards/header; pagination keeps thumb targets', async () => {
  // The real seed's longest compound name (long MRN variant included).
  const LONG_NAME = 'Александър-Константин Димитров-Стоянов';
  const LONG_PATIENT = {
    id: 'p13',
    mrn: 'REC-0013-EXTRA-LONG-RECORD-NUMBER-000013',
    display_name: LONG_NAME,
    given_name: 'Александър-Константин',
    family_name: 'Димитров-Стоянов',
    date_of_birth: '1949-04-22',
    sex: 'M',
    };

  // Patient card (patients list): full name, wrap class applied.
  globalThis.fetch = makeFetch({ patients: { items: [LONG_PATIENT], total: 42, limit: 20, offset: 0 } });
  let document = bootDom([...CHROME_IDS, 'patient-search-form', 'patient-search', 'patient-search-clear', 'patients-status', 'patients-region']);
  await freshPage('patients.js');
  await settle();

  const nameNode = document.getElementById('patients-region').querySelector('.patient-card__name');
  assert(nameNode, 'the patient card name node must render');
  assertContains(nameNode.textContent, LONG_NAME, 'the full long name must render, untruncated');
  assert(nameNode.classList.contains('patient-card__name'), 'the card name must keep its wrap class');
  const mrnNode = document.getElementById('patients-region').querySelector('.patient-card__mrn');
  assertContains(mrnNode.textContent, 'REC-0013-EXTRA-LONG-RECORD-NUMBER-000013', 'the full MRN must render');

  // Pagination page buttons carry hit-slop: >=44px effective thumb targets
  // (the numbered buttons are visually ~38x34px).
  const pageButtons = document.getElementById('patients-region').querySelectorAll('.btn-page');
  assert(pageButtons.length > 0, 'pagination page buttons must render');
  for (const button of pageButtons) {
    assert(button.classList.contains('hit-slop'), 'every pagination page button must carry hit-slop');
  }

  // Patient header: full name in the heading, wrap utility applied.
  globalThis.fetch = makeFetch({
    patient: LONG_PATIENT,
    summary: { ...SUMMARY, patient: LONG_PATIENT },
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'labs-region', 'prescriptions-region', 'encounters-region']);
  globalThis.location.search = '?id=p13';
  await freshPage('patient.js');
  await settle();

  const heading = document.getElementById('patient-heading');
  assertContains(heading.textContent, LONG_NAME, 'the full long name must render in the patient header');
  assert(heading.classList.contains('text-break'), 'the patient heading must carry the wrap utility');
  assertContains(textOf(document.getElementById('demographics-region')), 'REC-0013-EXTRA-LONG-RECORD-NUMBER-000013', 'the full MRN must render in the header');
});

await check('narrow-width structure: card-stacked tables and labelled keyboard-focusable scroll regions', async () => {
  // The shim has no layout: this asserts the responsive class/attribute
  // CONTRACT that the phone CSS keys off (table-stack at ≤620px, scroll
  // regions focusable for keyboards/TV remotes). Real 320–430px layout is
  // browser-verified (see the checklist in DESIGN.md).
  globalThis.fetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  const document = bootDom([...CHROME_IDS, 'page-body', 'patient-heading', 'patient-avatar', 'demographics-region', 'summary-region', 'labs-region', 'prescriptions-region', 'encounters-region', ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  const scroller = document.getElementById('labs-region').querySelector('.table-scroll');
  assert(scroller, 'the labs table must live in a horizontal scroll container');
  assertEqualLocal(scroller.getAttribute('role'), 'region', 'the scroll container must be a labelled region');
  assertEqualLocal(scroller.getAttribute('tabindex'), '0', 'the scroll container must be keyboard/remote focusable');
  assertEqualLocal(scroller.getAttribute('aria-label'), 'Lab results', 'the scroll container must carry an accessible name');
  const table = scroller.querySelector('table');
  assert(table.classList.contains('table-stack'), 'data tables must carry the ≤620px card-stacking class');
});

await check('AI answer markdown tables get the same keyboard-focusable scroll-region parity', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR, ai: AI_MARKDOWN_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Кои пациенти имат отклонения в калия?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const answerScroller = document.getElementById('ai-response-region').querySelector('.ai-md-table-scroll');
  assert(answerScroller, 'the markdown answer table must render in its scroll container');
  assertEqualLocal(answerScroller.getAttribute('role'), 'region', 'the answer table scroller must be a labelled region');
  assertEqualLocal(answerScroller.getAttribute('tabindex'), '0', 'the answer table scroller must be keyboard/remote focusable');
  assertEqualLocal(answerScroller.getAttribute('aria-label'), 'Data table', 'the answer table scroller must carry a constant accessible name');
});

/* ============================================================ themes ==== */

await check('error states use the themed 404 and connection illustrations', async () => {
  const document = bootDom([...CHROME_IDS, 'error-host']);
  const host = document.getElementById('error-host');
  const describe = () => ({ title: 'Error', message: 'Something went wrong.', retryable: false });

  ui.renderErrorState(host, { status: 404 }, { describe });
  let art = host.querySelector('.state-panel__art');
  assert(art, '404 error state missing illustration');
  assertContains(art.getAttribute('src'), 'error-404.svg', 'wrong 404 illustration');

  ui.renderErrorState(host, { status: 0 }, { describe });
  art = host.querySelector('.state-panel__art');
  assert(art, 'connection error state missing illustration');
  assertContains(art.getAttribute('src'), 'error-connection.svg', 'wrong connection illustration');

  ui.renderErrorState(host, { status: 403 }, { describe });
  assert(!host.querySelector('.state-panel__art'), '403 state should not use the outage illustration');
});

await check('theme switcher persists Light/Dark/System and follows live OS changes', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
  let prefersDark = false;
  const listeners = [];
  const document = bootDom([...CHROME_IDS]);
  globalThis.matchMedia = (query) => ({
    get matches() {
      return query === '(prefers-color-scheme: dark)' ? prefersDark : false;
    },
    media: String(query),
    addEventListener: (type, listener) => {
      if (type === 'change') listeners.push(listener);
    },
    removeEventListener: () => {},
  });
  const theme = await import(`${JS}theme.js?theme-test=${Date.now()}`);
  const root = document.documentElement;
  assertEqualLocal(listeners.length, 1, 'system theme listener was not registered');

  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'system default should resolve to light');
  assertEqualLocal(root.getAttribute('data-theme-mode'), 'system', 'system mode should be the default');

  theme.setTheme('light');
  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'Light choice not applied');
  assertEqualLocal(store.get('medicore-theme'), 'light', 'Light choice not persisted');

  theme.setTheme('dark');
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'Dark choice not applied');
  assertEqualLocal(store.get('medicore-theme'), 'dark', 'Dark choice not persisted');

  theme.setTheme('system');
  assertEqualLocal(root.getAttribute('data-theme-mode'), 'system', 'System choice not applied');
  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'System should reflect the current light OS');
  assertEqualLocal(store.get('medicore-theme'), 'system', 'System choice not persisted');

  prefersDark = true;
  for (const listener of listeners) listener({ matches: true });
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'System mode did not follow a live OS change');
  prefersDark = false;
  for (const listener of listeners) listener({ matches: false });
  assertEqualLocal(root.getAttribute('data-theme'), 'light', 'System mode did not follow the OS back to light');

  const switcher = theme.mountSwitcher();
  document.body.append(switcher);
  const buttons = switcher.querySelectorAll('.theme-switcher__btn');
  assertEqualLocal(buttons.length, 3, 'theme switcher must expose three modes');
  assertEqualLocal(buttons.map((button) => button.dataset.themeMode).join(','), 'light,dark,system', 'theme modes/order wrong');
  assert(buttons.every((button) => button.getAttribute('aria-label')), 'each theme button needs an accessible label');
  assert(buttons.every((button) => button.getAttribute('title')), 'each theme button needs a tooltip');
  const darkButton = buttons.find((button) => button.dataset.themeMode === 'dark');
  await darkButton.dispatch('click');
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'switcher click did not apply Dark');
  assertEqualLocal(darkButton.getAttribute('aria-pressed'), 'true', 'active theme must be pressed');

  // A fresh module instance reads the persisted preference on a reload.
  store.set('medicore-theme', 'dark');
  const reloaded = await import(`${JS}theme.js?theme-reload=${Date.now()}`);
  assertEqualLocal(root.getAttribute('data-theme'), 'dark', 'persisted dark preference not restored on reload');
  assertEqualLocal(reloaded.getTheme().mode, 'dark', 'reloaded theme mode mismatch');
});

/* ============================================ appointments (calendar + voice) */

const APPT_DOCTOR = {
  ...DOCTOR,
  permissions: [
    ...DOCTOR.permissions,
    'appointment:read',
    'appointment:write',
    'appointment:manage_availability',
    'appointment:export',
  ],
};
const APPT_PATIENT_WRITER = {
  ...APPT_DOCTOR,
  permissions: [...APPT_DOCTOR.permissions, 'patient:write', 'followup:read', 'followup:write'],
};
const APPT_ADMIN = {
  ...CLIN_ADMIN,
  permissions: [
    ...CLIN_ADMIN.permissions,
    'appointment:read',
    'appointment:write',
    'appointment:manage_availability',
  ],
};
const APPT_NURSE_READ_ONLY = {
  ...NURSE,
  permissions: NURSE.permissions.filter((permission) => permission !== 'appointment:write'),
};
const APPT_IDS = [
  'appointments-context',
  {
    id: 'appointments-mode-switcher',
    children: [
      { tag: 'button', attrs: { 'data-mode': 'calendar' }, text: 'Calendar' },
      { tag: 'button', attrs: { 'data-mode': 'waiting' }, text: 'Waiting room' },
      { tag: 'button', attrs: { 'data-mode': 'history' }, text: 'History' },
    ],
  },
  'doctor-picker',
  'doctor-select',
  'availability-open',
  'appointment-new',
  'voice-open',
  {
    id: 'voice-scheduling-dialog',
    tag: 'dialog',
  },
  { id: 'voice-modal-close', tag: 'button' },
  'voice-close-confirm',
  'voice-close-keep',
  'voice-close-discard',
  'voice-region',
  'voice-help',
  'voice-language',
  'voice-example',
  'voice-example-text',
  { id: 'voice-example-use', tag: 'button', text: 'Insert example request' },
  'voice-listener',
  'voice-record',
  'voice-waveform',
  'voice-cancel',
  'voice-clear',
  'voice-timer',
  'voice-transcript',
  'voice-suggestions',
  'voice-hint',
  'voice-interpret',
  'voice-status',
  'voice-proposal',
  {
    id: 'view-switcher',
    children: [
      { tag: 'button', attrs: { 'data-view': 'month' }, text: 'Month' },
      { tag: 'button', attrs: { 'data-view': 'week' }, text: 'Week' },
      { tag: 'button', attrs: { 'data-view': 'day' }, text: 'Day' },
      { tag: 'button', attrs: { 'data-view': 'year' }, text: 'Year' },
      { tag: 'button', attrs: { 'data-view': 'upcoming' }, text: 'Upcoming' },
    ],
  },
  'calendar-prev',
  'calendar-today',
  'calendar-next',
  'appointments-refresh',
  'appointments-range',
  'appointments-status',
  'appointments-loading',
  'appointments-calendar',
  'appointments-upcoming',
  'appointments-calendar-card',
  'appointments-history',
  'appointments-history-heading',
  'appointments-history-copy',
  'appointments-history-export',
  'appointments-history-filters',
  'appointments-history-search',
  'appointments-history-suggestions',
  'appointments-history-search-status',
  'appointments-history-start',
  'appointments-history-end',
  'appointments-history-status',
  'appointments-history-status-filter',
  'appointments-history-type',
  'appointments-history-apply',
  'appointments-history-reset',
  'appointments-history-error',
  'appointments-history-loading',
  'appointments-history-region',
  'appointments-history-pagination',
];
const CLINIC_TODAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Sofia',
}).format(new Date());
const APPT_START = new Date();
const APPT_END = new Date(APPT_START.getTime() + 30 * 60 * 1000);
const APPOINTMENT = {
  id: 'a1',
  patient_id: 'p1',
  doctor_id: 'u1',
  start_at: APPT_START.toISOString(),
  end_at: APPT_END.toISOString(),
  duration_minutes: 30,
  appointment_type: 'Consultation',
  status: 'scheduled',
  notes: null,
  patient_display_name: 'Ann Test',
  patient_mrn: 'MRN-0001',
  doctor_display_name: 'Dr Ada Example',
  created_at: APPT_START.toISOString(),
  updated_at: APPT_START.toISOString(),
};
const HISTORY_START = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
const HISTORY_END = new Date(HISTORY_START.getTime() + 30 * 60 * 1000);
const APPT_HISTORY_UNMARKED = {
  ...APPOINTMENT,
  id: 'h1',
  start_at: HISTORY_START.toISOString(),
  end_at: HISTORY_END.toISOString(),
  status: 'confirmed',
  updated_at: HISTORY_START.toISOString(),
};
const APPT_HISTORY_COMPLETED = {
  ...APPOINTMENT,
  id: 'h2',
  start_at: new Date(HISTORY_START.getTime() - 24 * 60 * 60 * 1000).toISOString(),
  end_at: new Date(HISTORY_END.getTime() - 24 * 60 * 60 * 1000).toISOString(),
  status: 'completed',
  updated_at: HISTORY_START.toISOString(),
};
const APPT_HISTORY = {
  items: [APPT_HISTORY_UNMARKED, APPT_HISTORY_COMPLETED],
  total: 2,
  limit: 25,
  offset: 0,
};
const APPT_LIFECYCLE = [
  {
    id: 'ev1',
    appointment_id: 'a1',
    event_type: 'created',
    actor_user_id: 'u1',
    actor_display_name: 'Dr Ada Example',
    old_start_at: null,
    old_end_at: null,
    new_start_at: APPT_START.toISOString(),
    new_end_at: APPT_END.toISOString(),
    old_status: null,
    new_status: 'scheduled',
    request_id: 'req-appt-1',
    created_at: APPT_START.toISOString(),
  },
];
const APPT_AVAILABILITY = {
  doctor_id: 'u1',
  timezone: 'Europe/Sofia',
  default_duration_minutes: 30,
  slot_increment_minutes: 30,
  working_hours: [0, 1, 2, 3, 4].map((weekday) => ({
    weekday,
    start_time: '09:00:00',
    end_time: '12:00:00',
  })),
  time_off: [],
};
const APPT_SLOTS = {
  doctor_id: 'u1',
  date: CLINIC_TODAY,
  timezone: 'Europe/Sofia',
  slots: [
    { start_at: APPT_START.toISOString(), end_at: APPT_END.toISOString(), local_start: '09:00', local_end: '09:30', available: true, reason: 'available' },
  ],
};
const APPT_PROPOSAL = {
  patient: { id: 'p1', display_name: 'Ann Test', mrn: 'MRN-0001' },
  patient_candidates: [{ id: 'p1', display_name: 'Ann Test', mrn: 'MRN-0001' }],
  patient_query: 'Ann Test',
  date: CLINIC_TODAY,
  start_time: '09:00',
  start_at: APPT_START.toISOString(),
  end_at: APPT_END.toISOString(),
  duration_minutes: 30,
  appointment_type: 'Consultation',
  notes: 'Follow-up',
  timezone: 'Europe/Sofia',
  missing_fields: [],
  warnings: [],
  can_confirm: true,
  model: 'fake-appointment-model',
  ai_generated: true,
};

function appointmentRoutes(calls, { createdAt = null, interpretBodies = null } = {}) {
  return [
    {
      method: 'GET',
      match: '/api/v1/appointments/config',
      response: {
        timezone: 'Europe/Sofia',
        max_duration_minutes: 480,
        max_range_days: 62,
        history_max_range_days: 366,
        doctors: [{ id: 'u1', display_name: 'Dr Ada Example' }],
      },
    },
    {
      method: 'GET',
      match: '/api/v1/appointments/availability',
      response: APPT_AVAILABILITY,
    },
    {
      method: 'GET',
      match: '/api/v1/appointments/slots',
      response: APPT_SLOTS,
    },
    {
      method: 'GET',
      match: '/api/v1/appointments/history',
      response: APPT_HISTORY,
    },
    {
      method: 'GET',
      match: /\/api\/v1\/appointments\/[^/]+\/history$/,
      response: APPT_LIFECYCLE,
    },
    {
      method: 'GET',
      match: '/api/v1/appointments',
      response: { items: [APPOINTMENT], total: 1, limit: 100, offset: 0 },
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/interpret',
      response: ({ body }) => {
        if (interpretBodies) interpretBodies.push(body);
        return APPT_PROPOSAL;
      },
    },
    {
      method: 'POST',
      match: '/api/v1/appointments',
      response: ({ body }) => {
        if (createdAt) createdAt.push(body);
        return { status: 201, ok: true, body: APPOINTMENT };
      },
    },
  ];
}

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

  const startInput = document.getElementById('appointments-history-start');
  const endInput = document.getElementById('appointments-history-end');
  const startDate = new Date(Date.now() - 20 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const endDate = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  startInput.value = startDate;
  endInput.value = endDate;
  document.getElementById('appointments-history-search').value = 'Ann';
  document.getElementById('appointments-history-status-filter').value = 'past_unmarked';
  document.getElementById('appointments-history-type').value = 'General Consultation';
  await document.getElementById('appointments-history-filters').dispatch('submit');
  await settle();
  const filtered = calls.filter((call) => call.url.includes('/appointments/history') && !call.url.includes('/export')).at(-1);
  assertContains(filtered.url, 'q=Ann', 'history patient search not sent');
  assertContains(filtered.url, 'status=past_unmarked', 'history status filter not sent');
  assertContains(filtered.url, 'visit_type=General+Consultation', 'history visit type filter not sent');
  assertContains(filtered.url, 'start=', 'history start date not sent');
  assertContains(filtered.url, 'end=', 'history end date not sent');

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

await check('voice listener runs idle, listening, processing, success, error, cancel and permission states', async () => {
  const calls = [];
  const voiceCalls = [];
  const suggestionCalls = [];
  const correctionCalls = [];
  const stoppedTracks = { count: 0 };
  let permissionDenied = false;
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks.count += 1; } }];
    },
  };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() {
        if (permissionDenied) {
          const error = new Error('Permission denied');
          error.name = 'NotAllowedError';
          throw error;
        }
        return stream;
      },
    },
  };

  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['voice-listener-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }

  class FakeAudioContext {
    constructor() { this.closed = false; }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0,
        connect() {},
        getByteTimeDomainData(data) { data.fill(170); },
      };
    }
  }

  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  const originalAudioContext = globalThis.AudioContext;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  let rafCount = 0;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.MediaRecorder = FakeMediaRecorder;
    globalThis.AudioContext = FakeAudioContext;
    globalThis.requestAnimationFrame = (handler) => {
      const id = ++rafCount;
      if (rafCount <= 4) setTimeout(handler, 0);
      return id;
    };
    globalThis.cancelAnimationFrame = () => {};

    const routes = [
      ...voiceJobRoutes({
        voiceCalls,
        jobId: 'job-scheduler-listener',
        status: () => ({
          job_id: 'job-scheduler-listener',
          status: 'completed',
          transcript: {
            text: 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.',
            language: 'en',
            model: 'large-v3-turbo-q8_0',
            duration_seconds: 2.4,
          },
          error: null,
        }),
      }),
      {
        method: 'POST',
        match: '/api/v1/appointments/patient-suggestions',
        response: ({ body }) => {
          suggestionCalls.push(body);
          return {
            items: [
              {
                display_name: 'Елена Георгиева',
                mrn: 'MRN-0001',
                matched_name_text: 'Elena Georgievah',
                matched_mrn_text: 'M-R-N-0-0-0-1',
              },
            ],
          };
        },
      },
      {
        method: 'POST',
        match: '/api/v1/appointments/transcription-corrections',
        response: ({ body }) => {
          correctionCalls.push(body);
          return {
            language: body.language,
            has_suggestions: false,
            suggestions: [],
            analysis_available: true,
            model: 'fake-correction-model',
          };
        },
      },
      {
        method: 'POST',
        match: '/api/v1/appointments/interpret',
        response: () => ({
          ...APPT_PROPOSAL,
          patient: null,
          patient_candidates: [],
          patient_query: 'Elena Georgievah',
        }),
      },
      {
        method: 'GET',
        match: '/api/v1/patients',
        response: {
          items: [{ id: 'p2', display_name: 'Елена Георгиева', mrn: 'MRN-0001' }],
          total: 1,
          limit: 20,
          offset: 0,
        },
      },
      ...appointmentRoutes([]),
    ];
    globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
    const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
    await freshPage('appointments.js');
    await settle();

    await document.getElementById('voice-open').dispatch('click');
    assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, true, 'voice scheduling modal must open');
    assert(document.body.classList.contains('voice-modal-open'), 'voice modal must lock background scrolling');

    const listener = document.getElementById('voice-listener');
    const orb = document.getElementById('voice-record');
    const status = document.getElementById('voice-status');
    const waveform = document.getElementById('voice-waveform');
    assertEqualLocal(listener.dataset.state, 'idle', 'voice listener must start idle');
    assertContains(textOf(status), 'Tap to speak', 'idle instruction missing');
    assertEqualLocal(orb.disabled, false, 'idle orb must be enabled');
    assertEqualLocal(orb.getAttribute('aria-label'), 'Start voice recording', 'idle accessible label missing');

    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'listening', 'listening state not entered');
    assertContains(textOf(status), 'Listening', 'listening label missing');
    assertEqualLocal(document.getElementById('voice-cancel').hidden, false, 'cancel action must be available while listening');
    assertContains(textOf(document.getElementById('voice-timer')), '0:0', 'recording timer missing');
    assertEqualLocal(waveform.dataset.level, '4', 'waveform must respond to microphone input');
    await document.getElementById('voice-modal-close').dispatch('click');
    await settle(20);
    assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, true, 'close must be guarded while recording');
    assertEqualLocal(document.getElementById('voice-close-confirm').hidden, false, 'recording close confirmation missing');
    await document.getElementById('voice-close-keep').dispatch('click');
    assertEqualLocal(document.getElementById('voice-close-confirm').hidden, true, 'Keep working must preserve recording');

    await orb.dispatch('click');
    await waitFor(() => document.getElementById('voice-transcript').value.includes('follow-up'));
    await settle(40);
    assertEqualLocal(voiceCalls.length, 1, 'stopping must submit exactly one transcription request');
    assertEqualLocal(voiceCalls[0].get('file').type.startsWith('audio/'), true, 'audio upload type missing');
    assertEqualLocal(voiceCalls[0].get('language'), 'auto', 'auto-detect language not sent');
    assertEqualLocal(document.getElementById('voice-transcript').value, 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.', 'transcript not returned to workflow');
    assertEqualLocal(listener.dataset.state, 'success', 'success state missing');
    assertContains(textOf(status), 'Proposal ready for review', `auto proposal label missing: ${textOf(status)}`);
    assertEqualLocal(stoppedTracks.count >= 1, true, 'microphone tracks must be released after recording');
    const matchingSuggestionCalls = suggestionCalls.filter(
      (call) => call.text === 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.',
    );
    assertEqualLocal(matchingSuggestionCalls.length, 1, 'patient suggestion request missing');
    assertEqualLocal(correctionCalls.length, 1, 'transcription correction request missing');
    assertEqualLocal(correctionCalls[0].language, 'en', 'correction language not sent');
    assertEqualLocal(correctionCalls[0].text, 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.', 'correction text not sent');
    const proposal = document.getElementById('voice-proposal');
    assertContains(textOf(proposal), 'AI-generated', 'proposal is not shown inside the voice modal');
    assertContains(textOf(proposal), 'Review & create', 'proposal review action missing');
    assert(!(document.getElementById('app-dialog') && document.getElementById('app-dialog').open), 'proposal must not auto-open the appointment form');
    await clickButton(proposal, 'Review & create');
    await settle();
    const autoDialog = document.getElementById('app-dialog');
    assert(autoDialog && autoDialog.open, 'Review & create must open the appointment modal');
    assertContains(textOf(autoDialog.querySelector('#app-dialog-body')), 'Original request', 'original request missing from appointment modal');
    assertContains(textOf(autoDialog.querySelector('#app-dialog-body')), 'Did you mean:', 'patient Did-you-mean field missing from modal');
    const didYouMean = buttonByText(autoDialog.querySelector('#app-dialog-body'), 'Елена Георгиева · MRN-0001');
    assert(didYouMean, 'patient Did-you-mean suggestion missing');
    await didYouMean.dispatch('click');
    await settle();
    assertContains(textOf(autoDialog.querySelector('#app-dialog-body')), 'Елена Георгиева', 'Did-you-mean patient was not selected');
    await clickButton(autoDialog.querySelector('#app-dialog-actions'), 'Cancel');
    await settle();
    const suggestionsHost = document.getElementById('voice-suggestions');
    assertEqualLocal(suggestionsHost.hidden, false, 'Did-you-mean suggestions must be visible');
    assertContains(textOf(suggestionsHost), 'Did you mean', 'suggestion heading missing');
    assertContains(textOf(suggestionsHost), 'Елена Георгиева', 'correct patient name missing');
    assertContains(textOf(suggestionsHost), 'MRN-0001', 'correct MRN missing');
    await suggestionsHost.querySelector('.voice-suggestion').dispatch('click');
    assertEqualLocal(document.getElementById('voice-transcript').value, 'Book a follow-up for Елена Георгиева. MRN-0001.', 'suggestion did not correct the transcript');
    assertEqualLocal(suggestionsHost.querySelector('.voice-suggestion'), null, 'applied patient suggestion must be removed');
    assert(suggestionsHost.querySelector('.voice-corrections__applied'), 'applied correction undo row missing');

    permissionDenied = true;
    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'error', 'permission error state missing');
    assertContains(textOf(status), 'permission was denied', 'permission error message missing');
    assertEqualLocal(orb.disabled, false, 'orb must allow retry after permission error');
    permissionDenied = false;

    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'listening', 'retry did not start listening');
    await document.getElementById('voice-cancel').dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'idle', 'cancel must return to idle');
    assertContains(textOf(status), 'Recording cancelled', 'cancel message missing');
    assertEqualLocal(document.getElementById('voice-cancel').hidden, true, 'cancel action must hide after cancel');

    delete fakeNavigator.mediaDevices.getUserMedia;
    await orb.dispatch('click');
    await settle(20);
    assertEqualLocal(listener.dataset.state, 'error', 'unsupported microphone state missing');
    assertContains(textOf(status), 'not supported', 'unsupported microphone message missing');
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originalRecorder;
    if (originalAudioContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = originalAudioContext;
    if (originalRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRaf;
    if (originalCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancelRaf;
  }
});

await check('voice recording stops after 3 seconds without input and asks Were you talking', async () => {
  const calls = [];
  const voiceCalls = [];
  const stoppedTracks = { count: 0 };
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks.count += 1; } }];
    },
  };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() { return stream; },
    },
  };
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['silent-appointment-recording'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }
  class SilentAudioContext {
    constructor() { this.closed = false; }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0,
        connect() {},
        getByteTimeDomainData(data) { data.fill(128); },
      };
    }
  }
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  const originalAudioContext = globalThis.AudioContext;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalNow = Date.now;
  let now = originalNow();
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.MediaRecorder = FakeMediaRecorder;
    globalThis.AudioContext = SilentAudioContext;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    Date.now = () => now;

    globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes: appointmentRoutes(calls) });
    const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
    await freshPage('appointments.js');
    await settle();
    await document.getElementById('voice-open').dispatch('click');
    const orb = document.getElementById('voice-record');
    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(document.getElementById('voice-listener').dataset.state, 'listening', 'silence test did not start listening');

    now += 3500;
    await settle(360);
    await settle(80);

    const status = document.getElementById('voice-status');
    assertContains(textOf(status), 'Were you talking?', 'silence auto-stop message missing');
    assertEqualLocal(document.getElementById('voice-listener').dataset.state, 'error', 'silence auto-stop must end the recording');
    assertEqualLocal(document.getElementById('voice-transcript').value, '', 'silence auto-stop must not fill a transcript');
    assertEqualLocal(voiceCalls.length, 0, 'silence auto-stop must not upload a silent recording');
    assert(stoppedTracks.count > 0, 'silence auto-stop must release the microphone stream');
    assertEqualLocal(document.getElementById('voice-timer').textContent, '', 'silence auto-stop must clear the timer');
  } finally {
    Date.now = originalNow;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originalRecorder;
    if (originalAudioContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = originalAudioContext;
    if (originalRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRaf;
    if (originalCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancelRaf;
  }
});

await check('voice flow waits for corrections, then opens the appointment modal', async () => {
  const calls = [];
  const voiceCalls = [];
  const correctionCalls = [];
  const stream = { getTracks() { return [{ stop() {} }]; } };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() { return stream; },
    },
  };
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['voice-correction-flow-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }

  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.MediaRecorder = FakeMediaRecorder;

    const routes = [
      ...voiceJobRoutes({
        voiceCalls,
        jobId: 'job-scheduler-correction',
        status: () => ({
          job_id: 'job-scheduler-correction',
          status: 'completed',
          transcript: {
            text: 'Book a follow-up for Elena Georgievah tomorrow at 10:00.',
            language: 'en',
            model: 'large-v3-turbo-q8_0',
            duration_seconds: 2.4,
          },
          error: null,
        }),
      }),
      {
        method: 'POST',
        match: '/api/v1/appointments/patient-suggestions',
        response: () => ({ items: [] }),
      },
      {
        method: 'POST',
        match: '/api/v1/appointments/transcription-corrections',
        response: ({ body }) => {
          correctionCalls.push(body);
          return {
            language: body.language,
            has_suggestions: true,
            analysis_available: true,
            model: 'fake-correction-model',
            suggestions: [
              {
                original_text: 'follow-up',
                suggested_text: 'Follow-up Visit',
                reason: 'Possible appointment-type mismatch',
                confidence: 'medium',
                category: 'appointment_type',
              },
            ],
          };
        },
      },
      ...appointmentRoutes([]),
    ];
    globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
    const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
    await freshPage('appointments.js');
    await settle();
    await document.getElementById('voice-open').dispatch('click');

    const orb = document.getElementById('voice-record');
    await orb.dispatch('click');
    await settle(40);
    await orb.dispatch('click');
    await waitFor(() => textOf(document.getElementById('voice-suggestions')).includes('Did you mean'));

    assertEqualLocal(voiceCalls.length, 1, 'voice transcription not requested');
    assertEqualLocal(correctionCalls.length, 1, 'correction request missing');
    const dialog = document.getElementById('app-dialog');
    assert(!(dialog && dialog.open), 'appointment modal must wait until corrections are resolved');
    const host = document.getElementById('voice-suggestions');
    assertContains(textOf(host), 'Follow-up Visit', 'correction suggestion missing');

    await clickButton(host, 'Keep original');
    await waitFor(() => textOf(document.getElementById('voice-proposal')).includes('AI-generated'));
    assertContains(textOf(document.getElementById('voice-proposal')), 'Review & create', 'proposal review action missing after corrections');
    assert(!(document.getElementById('app-dialog') && document.getElementById('app-dialog').open), 'corrections must resolve into the proposal without auto-opening the form');
    await clickButton(document.getElementById('voice-proposal'), 'Review & create');
    await settle();
    const openedDialog = document.getElementById('app-dialog');
    assert(openedDialog && openedDialog.open, 'appointment modal did not open after Review & create');
    assertContains(textOf(openedDialog.querySelector('#app-dialog-body')), 'Original request', 'original request missing after Review & create');
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originalRecorder;
  }
});

await check('transcription corrections can be checked, accepted, rejected, undone, and invalidated', async () => {
  const calls = [];
  const correctionCalls = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/transcription-corrections',
      response: ({ body }) => {
        correctionCalls.push(body);
        return {
          language: body.language,
          has_suggestions: true,
          analysis_available: true,
          model: 'fake-correction-model',
          suggestions: [
            {
              original_text: 'follow-up',
              suggested_text: 'Follow-up Visit',
              reason: 'Possible appointment-type mismatch',
              confidence: 'medium',
              category: 'appointment_type',
            },
            {
              original_text: 'tomorrow',
              suggested_text: 'next Monday',
              reason: 'Possible weekday mismatch',
              confidence: 'low',
              category: 'weekday',
            },
          ],
        };
      },
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const transcript = document.getElementById('voice-transcript');
  const host = document.getElementById('voice-suggestions');
  transcript.value = 'Book a follow-up for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  assertContains(textOf(host), 'Check transcription', 'manual transcription check action missing');

  await clickButton(host, 'Check transcription');
  await waitFor(() => textOf(host).includes('Did you mean'));
  assertEqualLocal(correctionCalls.length, 1, 'correction endpoint not called');
  assertEqualLocal(correctionCalls[0].language, 'en', 'correction language not sent');
  assertContains(textOf(host), 'Did you mean', `correction heading missing: ${textOf(host)}`);
  assertContains(textOf(host), 'follow-up', 'original correction phrase missing');
  assertContains(textOf(host), 'Follow-up Visit', 'suggested correction phrase missing');
  assertContains(textOf(host), 'Keep original', 'keep-original action missing');

  const cards = host.querySelectorAll('.voice-correction');
  assertEqualLocal(cards.length, 2, 'two correction cards expected');
  const weekdayCard = cards.find((card) => textOf(card).includes('next Monday'));
  assert(weekdayCard, 'weekday correction card missing');
  await clickButton(weekdayCard, 'Keep original');
  await settle();
  assert(!textOf(host).includes('next Monday'), 'dismissed correction must disappear');
  assertContains(textOf(host), 'Follow-up Visit', 'remaining correction must stay visible');

  const typeCard = host.querySelectorAll('.voice-correction').find((card) => textOf(card).includes('Follow-up Visit'));
  assert(typeCard, 'appointment-type correction card missing');
  await clickButton(typeCard, 'Use suggestion');
  await settle();
  assertContains(transcript.value, 'Follow-up Visit', 'accepted correction not applied to transcript');
  assertContains(textOf(host), 'Applied', 'applied-correction row missing');
  assertContains(textOf(host), 'Applied · Appointment type', 'applied-correction category missing');
  assertContains(textOf(host), 'Transcript changed. Check transcription again.', 'post-apply recheck state missing');
  assert(buttonByText(host, 'Check transcription'), 'post-apply recheck action missing');
  assert(
    !textOf(host).includes('No obvious transcription issues detected.'),
    'an applied correction must not report that no issues were detected',
  );
  const undo = buttonByText(host, 'Undo');
  assert(undo, 'undo action missing');
  await undo.dispatch('click');
  await settle();
  assertEqualLocal(
    transcript.value,
    'Book a follow-up for Elena Georgievah tomorrow at 10:00.',
    'undo did not restore the transcript',
  );

  transcript.value = 'Book a Follow-up Visit for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  assert(!textOf(host).includes('Use suggestion'), 'stale correction cards must be removed after manual edit');
  assertContains(textOf(host), 'Check transcription', 'recheck action missing after manual edit');
});

await check('transcription correction failure is non-blocking and retryable', async () => {
  const calls = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/transcription-corrections',
      response: () => ({ status: 503, message: 'Correction analysis unavailable.' }),
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const transcript = document.getElementById('voice-transcript');
  const host = document.getElementById('voice-suggestions');
  transcript.value = 'Book a follow-up for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  await clickButton(host, 'Check transcription');
  await waitFor(() => textOf(host).includes('Unable to check transcription'));

  assertContains(textOf(host), 'Unable to check transcription. You can still edit it manually.', 'correction failure state missing');
  assertContains(textOf(host), 'Retry check', 'retry action missing');
  assertEqualLocal(document.getElementById('voice-interpret').disabled, false, 'correction failure must not disable appointment proposal');
});

await check('transcription correction empty state is honest', async () => {
  const calls = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/transcription-corrections',
      response: ({ body }) => ({
        language: body.language,
        has_suggestions: false,
        suggestions: [],
        analysis_available: true,
        model: 'fake-correction-model',
      }),
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const transcript = document.getElementById('voice-transcript');
  const host = document.getElementById('voice-suggestions');
  transcript.value = 'Book a follow-up for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  await clickButton(host, 'Check transcription');
  await waitFor(() => textOf(host).includes('No obvious transcription issues detected'));

  assertContains(textOf(host), 'No obvious transcription issues detected.', 'empty correction state missing');
  assertEqualLocal(document.getElementById('voice-interpret').disabled, false, 'empty correction state must not block proposal');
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

await check('Admin active sessions render and can revoke one or all sessions', async () => {
  const calls = [];
  const current = {
    id: 's-current',
    user_id: 'u2',
    user_email: 'admin@example.com',
    user_display_name: 'Cal Admin',
    is_current: true,
    created_at: '2026-12-24T08:00:00Z',
    last_seen_at: '2026-12-24T09:00:00Z',
    expires_at: '2026-12-24T16:00:00Z',
    ip: '127.0.0.1',
    user_agent: 'Test Browser',
  };
  const target = {
    id: 's-target',
    user_id: 'u-1',
    user_email: 'target@example.com',
    user_display_name: 'Dr Target',
    is_current: false,
    created_at: '2026-12-24T07:00:00Z',
    last_seen_at: '2026-12-24T08:30:00Z',
    expires_at: '2026-12-24T15:00:00Z',
    ip: '10.0.0.5',
    user_agent: 'Other Browser',
  };
  let sessionPage = { items: [current, target], total: 2, limit: 20, offset: 0 };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/staff/sessions',
      response: () => sessionPage,
    },
    {
      method: 'POST',
      match: '/api/v1/staff/sessions/s-target/revoke',
      response: () => {
        sessionPage = { ...sessionPage, items: [current], total: 1 };
        return { status: 204, ok: true };
      },
    },
    {
      method: 'POST',
      match: '/api/v1/staff/u-1/sessions/revoke',
      response: { status: 200, ok: true, body: { revoked: 2 } },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: CLIN_ADMIN,
    staff: {
      items: [staffUser({ id: 'u-1', display_name: 'Dr Target', email: 'target@example.com', roles: ['doctor'] })],
      total: 1,
      limit: 20,
      offset: 0,
    },
    audit: { items: [], total: 0, limit: 10, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const sessionsRegion = document.getElementById('sessions-region');
  const sessionText = textOf(sessionsRegion);
  assertContains(sessionText, 'Dr Target', 'target session account missing');
  assertContains(sessionText, 'This session', 'current-session badge missing');
  assertContains(sessionText, 'Revoke', 'session revoke action missing');
  const revokeButtons = sessionsRegion.querySelectorAll('button').filter((button) => button.textContent.trim() === 'Revoke');
  assertEqualLocal(revokeButtons.length, 2, 'expected one revoke button per visible session');
  assertEqualLocal(revokeButtons[0].disabled, true, 'current session revoke must be disabled');

  await revokeButtons[1].dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'revoke session confirmation missing');
  assertContains(textOf(dialog), 'Revoke session', 'revoke confirmation title missing');
  await clickButton(dialog, 'Revoke session');
  await settle();
  assert(
    calls.some((call) => call.url.endsWith('/staff/sessions/s-target/revoke')
      && (call.init.method || 'GET') === 'POST'),
    'session revoke endpoint not called',
  );
  assert(!textOf(sessionsRegion).includes('Dr Target'), 'revoked session must leave the list');
  assertContains(textOf(document.getElementById('sessions-status')), 'revoked', 'session revoke outcome missing');

  await clickButton(document.getElementById('staff-region'), 'Sign out sessions');
  const userDialog = document.getElementById('app-dialog');
  assert(userDialog && userDialog.open, 'sign-out-all confirmation missing');
  assertContains(textOf(userDialog), 'Sign out all sessions', 'sign-out-all title missing');
  await clickButton(userDialog, 'Sign out sessions');
  await settle();
  assert(
    calls.some((call) => call.url.endsWith('/staff/u-1/sessions/revoke')
      && (call.init.method || 'GET') === 'POST'),
    'revoke-all user sessions endpoint not called',
  );
  assertContains(textOf(document.getElementById('staff-status')), 'Signed out 2 sessions', 'revoke-all outcome missing');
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

await check('Admin permission policy renders and toggles nurse permissions with confirmation', async () => {
  const calls = [];
  const updates = [];
  let policyItems = [
    {
      role: 'nurse',
      permission: 'appointment:write',
      description: 'Create, reschedule and cancel appointments for any doctor, including voice scheduling.',
      default_enabled: true,
      enabled: true,
      overridden: false,
    },
    {
      role: 'nurse',
      permission: 'followup:write',
      description: 'Create follow-up requirements for patients and update their status.',
      default_enabled: true,
      enabled: true,
      overridden: false,
    },
    {
      role: 'nurse',
      permission: 'labreview:triage',
      description: 'Acknowledge abnormal lab results, assign them to a doctor and create linked follow-ups.',
      default_enabled: true,
      enabled: true,
      overridden: false,
    },
  ];
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/staff/permission-policy',
      response: () => ({ items: policyItems.map((item) => ({ ...item })) }),
    },
    {
      method: 'PUT',
      match: /\/api\/v1\/staff\/permission-policy\/nurse\/[^/]+$/,
      response: ({ path, body }) => {
        const permission = decodeURIComponent(path.split('/').pop());
        updates.push({ permission, body });
        policyItems = policyItems.map((item) => (
          item.permission === permission
            ? { ...item, enabled: body.enabled, overridden: true }
            : item
        ));
        return { status: 200, ok: true, body: policyItems.find((item) => item.permission === permission) };
      },
    },
  ];
  globalThis.fetch = makeFetch({
    me: CLIN_ADMIN,
    calls,
    staff: {
      items: [staffUser({ id: 'u-1', display_name: 'Nina Nurse', email: 'nurse@example.com', roles: ['nurse'] })],
      total: 1,
      limit: 20,
      offset: 0,
    },
    audit: { items: [], total: 0, limit: 10, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...ADMIN_IDS]);
  await freshPage('admin.js');
  await settle();

  const toggle = document.getElementById('permissions-toggle');
  const panel = document.getElementById('permissions-panel');
  assert(!toggle.hidden, 'Role permissions trigger must show for Admin');
  assertEqualLocal(panel.hidden, true, 'Role permissions must start collapsed as a dropdown');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'collapsed trigger must report aria-expanded=false');
  assertEqualLocal(
    calls.filter((call) => call.url.includes('/staff/permission-policy')).length,
    0,
    'permission policy must load lazily when the dropdown opens',
  );

  await toggle.dispatch('click');
  await settle();
  assertEqualLocal(panel.hidden, false, 'Role permissions dropdown must open');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'open trigger must report aria-expanded=true');
  assert(
    calls.some((call) => call.url.endsWith('/staff/permission-policy')),
    'opening the dropdown must fetch the permission policy',
  );
  const region = document.getElementById('permissions-region');
  const initial = textOf(region);
  assertContains(initial, 'Nurses can book and manage appointments', 'appointment policy label missing');
  assertContains(initial, 'Nurses can record and update follow-ups', 'follow-up policy label missing');
  assertContains(initial, 'Nurses can triage abnormal lab results', 'lab review policy label missing');
  assertContains(initial, 'Enabled', 'enabled badge missing');

  await clickButton(region, 'Disable');
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'permission toggle confirmation missing');
  assertContains(textOf(dialog), 'Disable role permission', 'permission confirm title missing');
  assertContains(textOf(dialog), 'Disable appointment scheduling for nurses?', 'permission consequence missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Disable permission');
  await settle();

  assertEqualLocal(updates.length, 1, 'permission update not sent');
  assertEqualLocal(updates[0].permission, 'appointment:write', 'wrong permission updated');
  assertEqualLocal(updates[0].body.enabled, false, 'permission body must disable');
  assertContains(textOf(document.getElementById('permissions-region')), 'Disabled', 'disabled state not rendered');
  assertContains(textOf(document.getElementById('permissions-status')), 'Nurses can no longer book or manage appointments.', 'disable announcement missing');
  assertEqualLocal(document.activeElement && document.activeElement.id, 'permissions-status', 'status must receive focus');

  await clickButton(document.getElementById('permissions-region'), 'Enable');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Allow nurses to book and manage appointments?', 'enable confirmation missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Enable permission');
  await settle();
  assertEqualLocal(updates.length, 2, 'permission re-enable not sent');
  assertEqualLocal(updates[1].body.enabled, true, 'permission body must enable');
  assertContains(textOf(document.getElementById('permissions-status')), 'Nurses can now book and manage appointments.', 'enable announcement missing');
  assertEqualLocal(panel.hidden, false, 'policy dropdown must remain open while reviewing changes');

  await document.dispatch('keydown', { key: 'Escape', preventDefault() {} });
  await settle();
  assertEqualLocal(panel.hidden, true, 'Escape must close the permission dropdown');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'closed trigger must report aria-expanded=false');
  assertEqualLocal(document.activeElement && document.activeElement.id, 'permissions-toggle', 'Escape must restore focus to the trigger');

  await toggle.dispatch('click');
  await settle();
  assertEqualLocal(panel.hidden, false, 'trigger must reopen the dropdown');
  const loadedCalls = calls.filter((call) => call.url.endsWith('/staff/permission-policy')).length;
  await toggle.dispatch('click');
  await settle();
  assertEqualLocal(panel.hidden, true, 'second trigger click must close the dropdown');
  await toggle.dispatch('click');
  await settle();
  assertEqualLocal(panel.hidden, false, 'trigger must reopen again');
  assertEqualLocal(
    calls.filter((call) => call.url.endsWith('/staff/permission-policy')).length,
    loadedCalls,
    'reopening must reuse the loaded policy without refetching',
  );
  await document.dispatch('click', { target: document.getElementById('staff-section') });
  await settle();
  assertEqualLocal(panel.hidden, true, 'clicking outside must close the permission dropdown');
});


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

const LAB_REVIEW_FIXTURE_IDS = [
  'page-body',
  'lab-reviews-loading',
  'lab-reviews-status',
  'lab-review-status-tabs',
  { id: 'lab-review-tab-active', tag: 'button', class: 'tab lab-review-tab is-active', attrs: { role: 'tab', 'aria-selected': 'true' } },
  { id: 'lab-review-tab-open', tag: 'button', class: 'tab lab-review-tab', attrs: { role: 'tab', 'aria-selected': 'false' } },
  { id: 'lab-review-tab-acknowledged', tag: 'button', class: 'tab lab-review-tab', attrs: { role: 'tab', 'aria-selected': 'false' } },
  { id: 'lab-review-tab-followed-up', tag: 'button', class: 'tab lab-review-tab', attrs: { role: 'tab', 'aria-selected': 'false' } },
  { id: 'lab-review-tab-reviewed', tag: 'button', class: 'tab lab-review-tab', attrs: { role: 'tab', 'aria-selected': 'false' } },
  { id: 'lab-review-tab-all', tag: 'button', class: 'tab lab-review-tab', attrs: { role: 'tab', 'aria-selected': 'false' } },
  { id: 'lab-review-count-active', tag: 'span' },
  { id: 'lab-review-count-open', tag: 'span' },
  { id: 'lab-review-count-acknowledged', tag: 'span' },
  { id: 'lab-review-count-followed-up', tag: 'span' },
  { id: 'lab-review-count-reviewed', tag: 'span' },
  { id: 'lab-review-count-all', tag: 'span' },
  { id: 'lab-review-filter-form', tag: 'form' },
  { id: 'lab-review-q', tag: 'input' },
  { id: 'lab-review-flag', tag: 'select' },
  { id: 'lab-review-test', tag: 'input' },
  { id: 'lab-review-assigned', tag: 'select' },
  { id: 'lab-review-from', tag: 'input' },
  { id: 'lab-review-to', tag: 'input' },
  { id: 'lab-review-apply', tag: 'button' },
  { id: 'lab-review-clear', tag: 'button' },
  { id: 'lab-review-bulk', tag: 'section', hidden: true },
  { id: 'lab-review-bulk-count', tag: 'p' },
  { id: 'lab-review-bulk-ack', tag: 'button' },
  { id: 'lab-review-bulk-doctor', tag: 'select' },
  { id: 'lab-review-bulk-assign', tag: 'button' },
  { id: 'lab-review-bulk-clear', tag: 'button' },
  'lab-reviews-region',
  'lab-reviews-pagination',
];

function labReviewDom(extra = []) {
  return bootDom([...CHROME_IDS, ...LAB_REVIEW_FIXTURE_IDS, ...extra]);
}

function labReviewListCall(calls) {
  return calls.filter((call) => call.url.startsWith('/api/v1/lab-reviews?') || call.url.endsWith('/api/v1/lab-reviews')).at(-1);
}

await check('lab review triage table expands row details and completes linked actions', async () => {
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
  const labReviews = await freshPage('lab-reviews.js');
  await settle(30);

  assertEqualLocal(
    labReviews.defaultFollowUpDueDate(new Date('2026-12-24T22:30:00Z')),
    '2027-01-01',
    'default follow-up due date must use the Sofia calendar day just after midnight',
  );
  assertEqualLocal(
    labReviews.defaultFollowUpDueDate(new Date('2026-12-24T21:59:00Z')),
    '2026-12-31',
    'default follow-up due date before midnight in Sofia must stay on the previous clinic day',
  );
  assertEqualLocal(
    labReviews.defaultFollowUpDueDate(new Date('2026-07-05T21:30:00Z')),
    '2026-07-13',
    'default follow-up due date must respect Sofia summer time',
  );

  const region = document.getElementById('lab-reviews-region');
  let text = textOf(region);
  for (const expected of [
    'Ann Test', 'MRN-0001', 'Potassium', 'K', '5.800', 'mmol/L', '↑', 'High', 'Open',
    'Reference range', 'Collected', 'Assignee', 'Status', 'Details',
  ]) {
    assertContains(text, expected, `triage table missing ${expected}`);
  }
  const table = region.querySelector('.lab-review-table');
  assert(table && table.getAttribute('class').includes('table-stack'), 'triage table must reuse .table/.table-stack');
  assert(region.querySelector('.table-scroll'), 'triage table must use .table-scroll');

  assertEqualLocal(document.getElementById('lab-review-count-active').textContent, '1', 'Active count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-open').textContent, '1', 'Open count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-acknowledged').textContent, '0', 'Acknowledged count wrong');
  assertEqualLocal(document.getElementById('lab-review-count-all').textContent, '1', 'All count wrong');
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'true', 'Active tab must be selected');
  assertEqualLocal(document.getElementById('lab-review-tab-open').getAttribute('aria-selected'), 'false', 'unselected tab must report false');

  const rowCheck = region.querySelectorAll('.lab-review-checkbox').find(
    (box) => box.getAttribute('data-lab-result-id') === 'lab-1',
  );
  assert(rowCheck, 'triage user must see a row checkbox');
  rowCheck.checked = true;
  await rowCheck.dispatch('change');
  await settle();
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false, 'bulk bar must appear when a row is selected');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '1 selected', 'selected count missing');

  await document.getElementById('lab-review-tab-open').dispatch('click');
  await settle();
  let lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'status=open', 'selected tab must send its status');
  assertContains(lastList.url, 'offset=0', 'tab selection must reset offset');
  assertEqualLocal(document.getElementById('lab-review-tab-open').getAttribute('aria-selected'), 'true', 'Open tab must be selected');
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'false', 'Active tab must be deselected');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true, 'tab change must clear selection');
  const resetCheck = region.querySelectorAll('.lab-review-checkbox').find(
    (box) => box.getAttribute('data-lab-result-id') === 'lab-1',
  );
  assert(resetCheck && !resetCheck.checked, 'tab change must reset row checkbox');

  await document.getElementById('lab-review-tab-active').dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'true', 'Active tab must return selected');

  let toggle = region.querySelectorAll('button').find((button) => button.textContent.trim() === 'Details');
  assert(toggle, 'details toggle missing');
  let detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && detailsRow.hidden, 'details row must start collapsed');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'collapsed toggle aria-expanded wrong');
  await toggle.dispatch('click');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'expanded toggle aria-expanded wrong');
  assertEqualLocal(detailsRow.hidden, false, 'details row must expand');

  let detailsText = textOf(detailsRow);
  for (const expected of ['Previous:', '4.200', '1.600', '38.10%', 'Collected', 'Assigned to', 'Unassigned']) {
    assertContains(detailsText, expected, `expanded details missing ${expected}`);
  }
  let review = buttonByText(detailsRow, 'Mark reviewed');
  assert(review && review.disabled, 'Mark reviewed must be disabled before a linked follow-up');
  assertContains(detailsText, 'Create a linked follow-up before marking reviewed.', 'disabled reason must be visible text');
  assert(buttonByText(detailsRow, 'Acknowledge'), 'row Ack must be visible');
  assert(buttonByText(detailsRow, 'Create linked follow-up'), 'row follow-up action missing');
  const assignSelect = detailsRow.querySelector('.lab-review-assign-select');
  assert(assignSelect, 'row assign doctor select missing');
  const openPatient = detailsRow.querySelectorAll('a').find((link) => link.textContent.trim() === 'Open patient');
  assert(openPatient && openPatient.getAttribute('href') === 'patient.html?id=p1#tab-labs', 'Open patient link missing');

  await clickButton(detailsRow, 'Acknowledge');
  await settle(30);
  assert(calls.some((call) => call.url.endsWith('/lab-reviews/lab-1/acknowledge') && call.init.method === 'POST'), 'acknowledge POST missing');
  assertContains(textOf(region), 'Acknowledged', 'acknowledged mark missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after acknowledge reload');
  toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'expanded row toggle must survive reload');
  assert(!buttonByText(detailsRow, 'Acknowledge'), 'already acknowledged row must not show Acknowledge');

  const rowSelect = detailsRow.querySelector('.lab-review-assign-select');
  rowSelect.value = 'u1';
  await clickButton(detailsRow, 'Assign');
  await settle(30);
  const assignCall = calls.find((call) => call.url.endsWith('/lab-reviews/lab-1/assign') && call.init.method === 'POST');
  assert(assignCall, 'row assign POST missing');
  assertEqualLocal(JSON.parse(assignCall.init.body).doctor_id, 'u1', 'row assign doctor body wrong');
  assertContains(textOf(region), 'Dr Ada Example', 'assignee update missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after assign reload');

  await clickButton(detailsRow, 'Create linked follow-up');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'linked follow-up dialog did not open');
  assertContains(document.getElementById('lab-review-followup-reason').value, 'Potassium', 'follow-up reason not prefilled');
  const followUpDueInput = document.getElementById('lab-review-followup-due');
  assertEqualLocal(
    followUpDueInput.value,
    labReviews.defaultFollowUpDueDate(),
    'follow-up due date must default to the clinic calendar date plus 7 days',
  );
  followUpDueInput.value = '2026-10-20';
  await document.getElementById('lab-review-followup-create').dispatch('click');
  await settle(30);
  const followUpCall = calls.find((call) => call.url.endsWith('/lab-reviews/lab-1/follow-up') && call.init.method === 'POST');
  assert(followUpCall, 'linked follow-up POST missing');
  assertEqualLocal(JSON.parse(followUpCall.init.body).due_date, '2026-10-20', 'follow-up due date wrong');
  assertContains(textOf(region), 'Follow-up linked', 'follow-up linked mark missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after follow-up reload');
  detailsText = textOf(detailsRow);
  assertContains(detailsText, 'Due', 'follow-up status missing from details');
  assertContains(detailsText, ui.formatDate('2026-10-20'), 'follow-up due date missing from details');
  review = buttonByText(detailsRow, 'Mark reviewed');
  assert(review && !review.disabled, 'Mark reviewed must enable once follow-up is linked');
  assert(!detailsText.includes('Create a linked follow-up before marking reviewed.'), 'disabled reason must clear when review enables');

  await review.dispatch('click');
  await settle(30);
  assert(calls.some((call) => call.url.endsWith('/lab-reviews/lab-1/review') && call.init.method === 'POST'), 'review POST missing');
  assertContains(textOf(region), 'Reviewed', 'reviewed mark missing');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  assert(detailsRow && !detailsRow.hidden, 'row must stay expanded after review reload');

  const testCode = document.getElementById('lab-review-test');
  testCode.value = 'K';
  await testCode.dispatch('input');
  await settle(300);
  lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'test_code=K', 'typing test code must refresh with filter');
  assertContains(lastList.url, 'status=active', 'dynamic filter must keep active status');

  document.getElementById('lab-review-q').value = 'Ann';
  document.getElementById('lab-review-flag').value = 'high';
  document.getElementById('lab-review-assigned').value = 'me';
  document.getElementById('lab-review-from').value = '2026-10-01';
  document.getElementById('lab-review-to').value = '2026-10-31';
  await document.getElementById('lab-review-apply').dispatch('click');
  await settle();
  lastList = labReviewListCall(calls);
  for (const expected of [
    'q=Ann', 'flag=high', 'assigned_to=u2', 'from_date=2026-10-01',
    'to_date=2026-10-31', 'test_code=K', 'offset=0',
  ]) {
    assertContains(lastList.url, expected, `Apply filters missing ${expected}`);
  }

  await document.getElementById('lab-review-tab-reviewed').dispatch('click');
  await settle();
  lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'status=reviewed', 'Reviewed tab must send status=reviewed');
  assertContains(lastList.url, 'offset=0', 'Reviewed tab must reset offset');
  assertEqualLocal(document.getElementById('lab-review-tab-reviewed').getAttribute('aria-selected'), 'true', 'Reviewed tab must be selected');

  await document.getElementById('lab-review-clear').dispatch('click');
  await settle();
  lastList = labReviewListCall(calls);
  assertContains(lastList.url, 'status=active', 'Clear must restore Active tab');
  assert(!lastList.url.includes('test_code=K'), 'Clear must drop test code');
  assertEqualLocal(testCode.value, '', 'Clear must reset test code field');
  assertEqualLocal(document.getElementById('lab-review-q').value, '', 'Clear must reset patient search');
  assertEqualLocal(document.getElementById('lab-review-tab-active').getAttribute('aria-selected'), 'true', 'Clear must select Active tab');
});

await check('lab review row details respect permissions and show visible disabled reasons', async () => {
  const cancelled = labReviewItem({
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
  const labNurse = {
    ...NURSE,
    id: 'u-nurse-lab',
    display_name: 'Nora Nurse',
    roles: ['nurse'],
    permissions: [...NURSE.permissions, 'labreview:read', 'labreview:triage'],
  };
  globalThis.fetch = makeFetch({ me: labNurse, calls: [], routes });
  let document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  let region = document.getElementById('lab-reviews-region');
  const ledgerRow = region.querySelectorAll('.lab-review-row').find((row) => row.getAttribute('data-lab-result-id') === 'lab-1');
  assert(ledgerRow, 'lab review row missing');
  const statusCell = ledgerRow.querySelector('.lab-review-cell--status');
  assertContains(textOf(statusCell), 'Follow-up cancelled — action needed', 'collapsed row must mark cancelled follow-up');
  let toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  await toggle.dispatch('click');
  let detailsRow = document.getElementById('lab-review-details-lab-1');
  const nurseDetails = textOf(detailsRow);
  assertContains(nurseDetails, 'Follow-up cancelled — action needed', 'expanded details warning missing');
  assert(buttonByText(detailsRow, 'Link new follow-up'), 'cancelled follow-up must offer Link new follow-up');
  assert(buttonByText(detailsRow, 'Assign'), 'triage nurse must see Assign');
  assert(!buttonByText(detailsRow, 'Mark reviewed'), 'Nurse without signoff must not see Mark reviewed');

  const labReadOnly = {
    ...DOCTOR,
    id: 'u-readonly',
    display_name: 'Rory Readonly',
    permissions: ['patient:read', 'labreview:read'],
  };
  globalThis.fetch = makeFetch({ me: labReadOnly, calls: [], routes });
  document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  region = document.getElementById('lab-reviews-region');
  assertEqualLocal(region.querySelectorAll('.lab-review-checkbox').length, 0, 'read-only user must not see checkboxes');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true, 'read-only user must not see bulk bar');

  const labDoctor = {
    ...DOCTOR,
    id: 'u-doc-signoff',
    display_name: 'Dr Signoff',
    permissions: ['patient:read', 'labreview:read', 'labreview:triage', 'labreview:signoff'],
  };
  globalThis.fetch = makeFetch({ me: labDoctor, calls: [], routes });
  document = labReviewDom();
  await freshPage('lab-reviews.js');
  await settle(30);
  region = document.getElementById('lab-reviews-region');
  toggle = region.querySelectorAll('.lab-review-details-toggle')[0];
  await toggle.dispatch('click');
  detailsRow = document.getElementById('lab-review-details-lab-1');
  const review = buttonByText(detailsRow, 'Mark reviewed');
  assert(review && review.disabled, 'signoff user must see disabled Mark reviewed for cancelled follow-up');
  const doctorDetails = textOf(detailsRow);
  assertContains(doctorDetails, 'The linked follow-up is cancelled; link a new follow-up first.', 'visible cancelled disabled reason missing');
  assert(!doctorDetails.includes('Create a linked follow-up before marking reviewed.'), 'wrong disabled reason for cancelled follow-up');
});

await check('lab review bulk acknowledge posts once per eligible result and keeps failed rows selected', async () => {
  const calls = [];
  let listCalls = 0;
  let items = [
    labReviewItem({ lab_result_id: 'bulk-1', patient_id: 'p1', patient_display_name: 'Ann Test', test_name: 'Potassium', test_code: 'K' }),
    labReviewItem({ lab_result_id: 'bulk-2', patient_id: 'p2', patient_display_name: 'Bob Test', test_name: 'Glucose', test_code: 'GLU' }),
    labReviewItem({
      lab_result_id: 'bulk-3', patient_id: 'p1', patient_display_name: 'Ann Test', test_name: 'Sodium', test_code: 'NA',
      review_status: 'acknowledged', acknowledged_at: '2026-10-11T08:00:00Z',
    }),
    labReviewItem({
      lab_result_id: 'bulk-4', patient_id: 'p3', patient_display_name: 'Cara Test', test_name: 'TSH', test_code: 'TSH',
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
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false, 'bulk bar must show after select all');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '4 selected', 'select all must count the current page');
  let rowBoxes = region.querySelectorAll('.lab-review-checkbox').filter((box) => box.getAttribute('data-lab-result-id'));
  assertEqualLocal(rowBoxes.length, 4, 'select column must include every current-page row');
  assert(rowBoxes.every((box) => box.checked), 'select all must check every current-page row');

  await document.getElementById('lab-review-bulk-ack').dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'bulk acknowledge confirmation missing');
  const dialogText = textOf(dialog);
  assertContains(dialogText, 'Acknowledge selected results?', 'bulk acknowledge title missing');
  assertContains(dialogText, 'Lab results to acknowledge: 2. Patients affected: 2.', 'bulk acknowledgement must state results and patients');
  await clickButton(document.getElementById('app-dialog-actions'), 'Acknowledge');
  await settle(80);

  const posts = calls.filter((call) => call.init.method === 'POST' && call.url.includes('/api/v1/lab-reviews/'));
  assertEqualLocal(posts.length, 2, 'bulk acknowledge must POST once per eligible result and skip ack/reviewed rows');
  assert(posts.some((call) => call.url.endsWith('/lab-reviews/bulk-1/acknowledge')), 'bulk-1 acknowledge missing');
  assert(posts.some((call) => call.url.endsWith('/lab-reviews/bulk-2/acknowledge')), 'bulk-2 acknowledge missing');
  assert(!posts.some((call) => call.url.includes('bulk-3') || call.url.includes('bulk-4')), 'acknowledged/reviewed rows must be skipped');
  assertEqualLocal(listCalls, 2, 'bulk acknowledge must reload the list once');
  assertContains(textOf(document.getElementById('lab-reviews-status')), 'Bulk update finished: 1 succeeded, 1 failed.', 'bulk summary counts wrong');
  assertContains(textOf(document.getElementById('lab-review-bulk-count')), '1 selected', 'bulk bar must keep failed row selected');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false, 'failed selection must keep bulk bar visible');
  rowBoxes = region.querySelectorAll('.lab-review-checkbox').filter((box) => box.getAttribute('data-lab-result-id'));
  const checkedIds = rowBoxes.filter((box) => box.checked).map((box) => box.getAttribute('data-lab-result-id'));
  assertEqualLocal(checkedIds.join(','), 'bulk-2', 'failed row must stay checked and succeeded/skipped rows cleared');
});

await check('lab review bulk assign confirms patients, skips reviewed rows and clears selection', async () => {
  const calls = [];
  let listCalls = 0;
  let items = [
    labReviewItem({ lab_result_id: 'assign-1', patient_id: 'p1', patient_display_name: 'Ann Test' }),
    labReviewItem({ lab_result_id: 'assign-2', patient_id: 'p1', patient_display_name: 'Ann Test', test_name: 'Glucose', test_code: 'GLU' }),
    labReviewItem({
      lab_result_id: 'assign-3', patient_id: 'p2', patient_display_name: 'Bob Test', test_name: 'TSH', test_code: 'TSH',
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
        const id = path.match(/assign-([12])/)[0];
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
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, false, 'bulk bar must show for selection');
  await document.getElementById('lab-review-bulk-clear').dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true, 'clear selection must hide the bulk bar');
  assertEqualLocal(selectAll.checked, false, 'clear selection must uncheck select all');

  const rowBoxes = region.querySelectorAll('.lab-review-checkbox').filter((box) => box.getAttribute('data-lab-result-id'));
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
  assertContains(textOf(dialog), 'Lab results to assign: 2. Patients affected: 1.', 'bulk assign must count results and patients');
  await clickButton(document.getElementById('app-dialog-actions'), 'Assign');
  await settle(80);

  const posts = calls.filter((call) => call.init.method === 'POST' && call.url.includes('/api/v1/lab-reviews/'));
  assertEqualLocal(posts.length, 2, 'bulk assign must POST per non-reviewed selected row');
  assert(posts.every((call) => JSON.parse(call.init.body).doctor_id === 'u1'), 'bulk assign must send chosen doctor');
  assert(!posts.some((call) => call.url.includes('assign-3')), 'reviewed row must be skipped by bulk assign');
  assertEqualLocal(listCalls, 2, 'bulk assign must reload the list once');
  assertContains(textOf(document.getElementById('lab-reviews-status')), 'Bulk update finished: 2 succeeded, 0 failed.', 'bulk assign summary wrong');
  assertEqualLocal(document.getElementById('lab-review-bulk').hidden, true, 'bulk assign success must clear selection bar');
  assertContains(textOf(region), 'Dr Ada Example', 'bulk assign assignee update missing');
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
    { id: 'timeline-apply', tag: 'button' },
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

  document.getElementById('timeline-type').value = 'lab';
  await document.getElementById('timeline-filters').dispatch('submit');
  await settle();
  const timelineCall = calls.filter((call) => call.url.includes('/patients/p1/timeline')).at(-1);
  assertContains(timelineCall.url, 'types=lab', 'timeline type filter not sent');

  await clickButton(region, 'Open note');
  await settle();
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Synthetic symptom text', 'note detail missing');
  assert(calls.some((call) => call.url.endsWith('/patients/p1/notes/note-1')), 'note detail endpoint not called');
  await clickButton(document.getElementById('app-dialog-actions'), 'Close');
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

/* ------------------------------------------------------------------ report */

const failed = results.filter((r) => !r.ok);
for (const result of results) {
  process.stdout.write(`${result.ok ? 'PASS' : 'FAIL'} ${result.name}${result.ok ? '' : `: ${result.detail}`}\n`);
}
process.stdout.write(`\n${results.length - failed.length}/${results.length} render-path scenarios passed\n`);
if (failed.length > 0) process.exitCode = 1;
