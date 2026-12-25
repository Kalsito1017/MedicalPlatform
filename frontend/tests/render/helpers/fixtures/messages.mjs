import { DOCTOR } from './staff.mjs';

const MESSAGING_DOCTOR = {
  ...DOCTOR,
  permissions: [...DOCTOR.permissions, 'message:read', 'message:write'],
};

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

export { MESSAGING_DOCTOR, MESSAGE_ATTACHMENT, MESSAGE_FROM_DOC, MESSAGE_FROM_ME, MESSAGE_CONVERSATION, MESSAGE_CONVERSATION_ATTACHMENT, MESSAGE_CONVERSATION_INACTIVE, MESSAGE_RECIPIENTS, MESSAGES_IDS };
