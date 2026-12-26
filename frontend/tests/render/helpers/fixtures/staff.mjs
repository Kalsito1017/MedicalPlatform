const DOCTOR = {
  id: 'u1',
  email: 'doctor@example.com',
  display_name: 'Dr Ada Example',
  roles: ['doctor'],
  permissions: ['patient:read', 'patient:create', 'lab:read', 'prescription:read'],
  is_active: true,
};

const PATIENT_NURSE = {
  ...DOCTOR,
  id: 'u-nurse',
  display_name: 'Nora Nurse',
  roles: ['nurse'],
  permissions: ['patient:read', 'patient:create', 'lab:read', 'prescription:read'],
};

const CLIN_ADMIN = {
  id: 'u2',
  email: 'admin@example.com',
  display_name: 'Cal Admin',
  roles: ['clinical_admin'],
  permissions: [
    'patient:read',
    'patient:create',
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
    'labreview:assign',
    'labreview:signoff',
  ],
  is_active: true,
};

const NURSE = {
  id: 'u7',
  email: 'nurse@example.com',
  display_name: 'Nan Nurse',
  roles: ['nurse'],
  permissions: [
    'patient:read',
    'patient:create',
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

const NO_PATIENT_READ = {
  id: 'u8',
  email: 'ops@example.com',
  display_name: 'Oli Ops',
  roles: [],
  permissions: ['staff:read', 'staff:manage', 'role:assign', 'audit:read'],
  is_active: true,
};

export { DOCTOR, PATIENT_NURSE, CLIN_ADMIN, NURSE, NO_PATIENT_READ };
