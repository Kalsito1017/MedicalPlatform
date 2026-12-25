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

export { EMPTY_MY_DAY };
