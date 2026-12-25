import { DOCTOR, CLIN_ADMIN, NURSE } from './staff.mjs';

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

export { APPT_DOCTOR, APPT_PATIENT_WRITER, APPT_ADMIN, APPT_NURSE_READ_ONLY, APPT_IDS, CLINIC_TODAY, APPT_START, APPT_END, APPOINTMENT, HISTORY_START, HISTORY_END, APPT_HISTORY_UNMARKED, APPT_HISTORY_COMPLETED, APPT_HISTORY, APPT_LIFECYCLE, APPT_AVAILABILITY, APPT_SLOTS, APPT_PROPOSAL, appointmentRoutes };
