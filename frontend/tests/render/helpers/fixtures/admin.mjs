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

export { staffUser, AUDIT_EVENT, ADMIN_IDS };
