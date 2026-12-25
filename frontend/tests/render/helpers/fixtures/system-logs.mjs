import { DOCTOR } from './staff.mjs';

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

export { SYSTEM_LOG_EVENT, SYSTEM_LOG_STAFF, SYSTEM_LOGS_PAGE, SYSTEM_LOG_IDS };
