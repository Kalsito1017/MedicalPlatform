// ---------------------------------------------------------------------------
// admin.html page module — staff administration.
// Endpoints (docs/API.md):
//   GET    /api/v1/staff                        -> Page {items,total,limit,offset}
//   POST   /api/v1/staff                        -> 201 {user, generated_password}
//   PATCH  /api/v1/staff/{user_id}              -> StaffUserOut (display_name, is_active)
//   POST   /api/v1/staff/{user_id}/roles        -> StaffUserOut {role}
//   DELETE /api/v1/staff/{user_id}/roles/{role} -> 204 (409 last-admin, 404 not held)
//   GET    /api/v1/staff/permission-policy      -> configurable Nurse permission overrides
//   PUT    /api/v1/staff/permission-policy/{role}/{permission} -> updated override (audited)
//   GET    /api/v1/audit                        -> Page of audit events (audit:read)
// StaffCreate forbids unknown fields, so creation sends {email, display_name,
// password?} only; the optional role is granted right afterwards through the
// dedicated role endpoint. Never rendered here: password hashes, session tokens,
// or secret configuration — the API never returns them. Admin session metadata
// (account, timestamps, IP/user-agent, current flag) is listed in its own
// read-only/mutation section; revoke actions are confirmed and audited.
// High-impact actions (role grant, role revoke, deactivate) always confirm via
// ui.confirmDialog() with an explicit consequence sentence, then apply
// OPTIMISTICALLY: the row updates immediately and the API call runs behind it.
// On failure the row rolls back to the last server truth and an explanatory
// error toast appears (api.describeApiError). Reversible actions additionally
// get an undo toast (revoke role, deactivate account); see DESIGN.md.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as auth from './auth.js';
import * as cache from './cache.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import * as prefetch from './prefetch.js';
import * as toast from './toast.js';
import * as ui from './ui.js';

const ADMIN_PERMISSIONS = ['staff:read', 'staff:manage', 'role:assign'];
const PAGE_SIZE = 20;
const AUDIT_PAGE_SIZE = 10;
const PASSWORD_MIN = 8;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLE_KEYS = ['doctor', 'nurse', 'clinical_admin'];

// Role consequences, stated in the confirmation dialog before every grant.
const ROLE_ABILITY = {
  doctor: 'view patient records and clinical data permitted by the access policy (labs and prescriptions)',
  nurse: 'view permitted patient information and clinical data (least privilege, with no staff or audit administration)',
  clinical_admin: 'do everything in this deployment: view clinical data, manage staff accounts and roles, read the audit log, and view analytics',
};

const state = {
  me: null,
  users: [],
  offset: 0,
  total: 0,
  auditOffset: 0,
  auditTotal: 0,
  sessions: [],
  sessionsOffset: 0,
  sessionsTotal: 0,
  permissionPolicy: [],
  permissionPolicyLoaded: false,
};

function canManage() {
  return auth.hasPermission(state.me, 'staff:manage');
}

function canAssign() {
  return auth.hasPermission(state.me, 'role:assign');
}

/* ------------------------------------------------------------- form fields */

function setFieldError(input, message) {
  const errorNode = document.getElementById(`${input.id}-error`);
  if (message) {
    input.setAttribute('aria-invalid', 'true');
    if (errorNode) {
      errorNode.textContent = message;
      errorNode.hidden = false;
    }
  } else {
    input.removeAttribute('aria-invalid');
    if (errorNode) {
      errorNode.textContent = '';
      errorNode.hidden = true;
    }
  }
}

/* --------------------------------------------------------------- outcomes */

// Mutation results from the staff table land in #staff-status (aria-live) and
// receive keyboard focus, so the outcome is announced and reachable.
function announceStatus(host, message) {
  const status = document.getElementById(host);
  if (!status) return;
  ui.clear(status);
  status.append(ui.el('p', { text: message }));
  if (host === 'staff-status' || host === 'permissions-status') status.focus();
}

function announceError(host, error) {
  const status = document.getElementById(host);
  if (!status) return;
  const info = api.describeApiError(error);
  ui.clear(status);
  status.append(
    ui.el('div', { class: 'alert alert--danger', role: 'alert' },
      ui.el('p', { text: `${info.title}. ${info.message}` }),
      error && error.requestId
        ? ui.el('p', { class: 'state-panel__meta', text: `Request ID: ${error.requestId}` })
        : null,
    ),
  );
  if (host === 'staff-status' || host === 'permissions-status') status.focus();
}

/* ------------------------------------------------------------ staff table */

function roleBadges(roles) {
  if (!Array.isArray(roles) || roles.length === 0) {
    return ui.el('span', { class: 'text-muted', text: 'No roles' });
  }
  return ui.el('div', { class: 'badge-list' }, roles.map(ui.roleBadge));
}

function renderRowActions(user) {
  const wrap = ui.el('div', { class: 'row-actions' });
  const roles = Array.isArray(user.roles) ? user.roles : [];

  if (canAssign()) {
    const grantable = ROLE_KEYS.filter((role) => !roles.includes(role));
    const select = ui.el('select', { 'aria-label': `Role to grant to ${user.display_name}` },
      ui.el('option', { value: '' }, 'Choose a role'),
      grantable.map((role) => ui.el('option', { value: role }, ui.roleLabel(role))),
    );
    let grantButton = null;
    grantButton = ui.el('button', {
      class: 'btn btn-secondary btn-sm hit-slop',
      type: 'button',
      onClick: () => {
        grantRole(user, select.value, grantButton);
      },
    }, 'Grant role');
    grantButton.disabled = true;
    select.addEventListener('change', () => {
      grantButton.disabled = select.value === '';
    });
    wrap.append(ui.el('div', { class: 'row-actions__group' }, select, grantButton));

    for (const role of roles) {
      let revokeButton = null;
      revokeButton = ui.el('button', {
        class: 'btn btn-ghost btn-sm hit-slop',
        type: 'button',
        'aria-label': `Revoke ${ui.roleLabel(role)} from ${user.display_name}`,
        onClick: () => {
          revokeRole(user, role, revokeButton);
        },
      }, `Revoke ${ui.roleLabel(role)}`);
      wrap.append(revokeButton);
    }
    if (grantable.length === 0) {
      wrap.append(ui.el('p', { class: 'field-hint', text: 'This account already holds every role.' }));
    }
  }

  if (canManage()) {
    let toggleButton = null;
    toggleButton = ui.el('button', {
      class: user.is_active ? 'btn btn-danger btn-sm hit-slop' : 'btn btn-secondary btn-sm hit-slop',
      type: 'button',
      onClick: () => {
        toggleActive(user, toggleButton);
      },
    }, user.is_active ? 'Deactivate' : 'Activate');
    wrap.append(toggleButton);
    wrap.append(ui.el('button', {
      class: 'btn btn-secondary btn-sm hit-slop',
      type: 'button',
      onClick: () => {
        void revokeUserSessions(user);
      },
    }, 'Sign out sessions'));
  }

  return wrap;
}

/* ----------------------------------------------------- role permission policy */

const PERMISSION_POLICY_COPY = {
  'nurse:patient:create': {
    title: 'Nurses can register new patients',
    description: 'Allow nurses to register new patient records when a patient arrives for the first time. Diagnosis/clinical edits stay restricted.',
    enableQuestion: 'Allow nurses to register new patients? Nurses will be able to create a new patient record during first-visit intake.',
    disableQuestion: 'Disable patient registration for nurses? Nurses keep read-only access to existing patients and cannot create new patient records.',
    enabledMessage: 'Nurses can now register new patients.',
    disabledMessage: 'Nurses can no longer register new patients.',
  },
  'nurse:appointment:write': {
    title: 'Nurses can book and manage appointments',
    description: 'Allow nurses to create, reschedule and cancel appointments for any doctor, and use voice scheduling. Availability management and history export stay restricted.',
    enableQuestion: 'Allow nurses to book and manage appointments? Nurses will be able to create, reschedule and cancel appointments for any doctor, and use voice scheduling.',
    disableQuestion: 'Disable appointment scheduling for nurses? Nurses keep read-only access to the clinic calendar and cannot create, reschedule or cancel appointments or use voice scheduling.',
    enabledMessage: 'Nurses can now book and manage appointments.',
    disabledMessage: 'Nurses can no longer book or manage appointments.',
  },
  'nurse:followup:write': {
    title: 'Nurses can record and update follow-ups',
    description: 'Allow nurses to create follow-up requirements and update their status (due, booked, completed, cancelled). Diagnosis/clinical edits stay restricted.',
    enableQuestion: 'Allow nurses to record and update follow-ups? Nurses will be able to create follow-up requirements and move them between due, booked, completed and cancelled.',
    disableQuestion: 'Disable follow-up changes for nurses? Nurses keep read-only access to follow-ups and cannot create or update them.',
    enabledMessage: 'Nurses can now record and update follow-ups.',
    disabledMessage: 'Nurses can no longer record or update follow-ups.',
  },
  'nurse:labreview:triage': {
    title: 'Nurses can triage abnormal lab results',
    description: 'Allow nurses to acknowledge abnormal lab results and create linked follow-ups. Assigning a doctor and final sign-off stay restricted.',
    enableQuestion: 'Allow nurses to triage abnormal lab results? Nurses will be able to acknowledge results and create linked follow-ups.',
    disableQuestion: 'Disable nurse lab-result triage? Nurses keep read-only access to the lab review inbox and cannot acknowledge results or create linked follow-ups.',
    enabledMessage: 'Nurses can now triage abnormal lab results.',
    disabledMessage: 'Nurses can no longer triage abnormal lab results.',
  },
};

function permissionPolicyKey(item) {
  return `${item.role}:${item.permission}`;
}

function permissionPolicyCopy(item) {
  return PERMISSION_POLICY_COPY[permissionPolicyKey(item)] || {
    title: item.description || permissionPolicyKey(item),
    description: '',
    enableQuestion: `Enable ${item.permission} for ${ui.roleLabel(item.role)}?`,
    disableQuestion: `Disable ${item.permission} for ${ui.roleLabel(item.role)}?`,
    enabledMessage: `${item.permission} enabled for ${ui.roleLabel(item.role)}.`,
    disabledMessage: `${item.permission} disabled for ${ui.roleLabel(item.role)}.`,
  };
}

function renderPermissionPolicy() {
  const region = document.getElementById('permissions-region');
  if (!region) return;
  ui.clear(region);
  if (state.permissionPolicy.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No configurable permissions',
      message: 'This deployment has no clinic-configurable role permissions.',
      headingTag: 'h3',
    });
    return;
  }
  const list = ui.el('div', { class: 'permission-policy-list' });
  for (const item of state.permissionPolicy) {
    const copy = permissionPolicyCopy(item);
    const enabled = Boolean(item.enabled);
    let toggle = null;
    toggle = ui.el('button', {
      class: enabled ? 'btn btn-secondary btn-sm hit-slop' : 'btn btn-primary btn-sm hit-slop',
      type: 'button',
      'aria-pressed': enabled ? 'true' : 'false',
      disabled: !canManage(),
      onClick: () => { void togglePermissionPolicy(item, toggle); },
    }, enabled ? 'Disable' : 'Enable');
    list.append(
      ui.el('div', { class: 'permission-policy-row' },
        ui.el('div', { class: 'permission-policy-row__main' },
          ui.el('div', { class: 'permission-policy-row__title' },
            ui.el('strong', { text: copy.title }),
            ui.el('span', { class: `badge ${enabled ? 'badge--ok' : 'badge--neutral'}`, text: enabled ? 'Enabled' : 'Disabled' }),
            ui.roleBadge(item.role),
          ),
          copy.description ? ui.el('p', { class: 'field-hint', text: copy.description }) : null,
          ui.el('p', { class: 'permission-policy-row__key' },
            ui.el('code', { text: `${item.role}:${item.permission}` }),
            item.overridden ? ui.el('span', { class: 'text-muted', text: ' · clinic override' }) : null,
          ),
        ),
        toggle,
      ),
    );
  }
  region.append(list);
}

async function loadPermissionPolicy() {
  const region = document.getElementById('permissions-region');
  if (!region) return false;
  ui.renderLoading(region, { label: 'Loading role permissions', rows: 2 });
  try {
    const data = await api.get('/staff/permission-policy');
    state.permissionPolicy = Array.isArray(data && data.items) ? data.items : [];
    state.permissionPolicyLoaded = true;
    renderPermissionPolicy();
    return true;
  } catch (error) {
    state.permissionPolicyLoaded = false;
    ui.renderErrorState(region, error, {
      describe: api.describeApiError,
      onRetry: loadPermissionPolicy,
      headingTag: 'h3',
    });
    return false;
  }
}

function elementInside(target, container) {
  let node = target || null;
  while (node) {
    if (node === container) return true;
    node = node.parentNode || null;
  }
  return false;
}

function openPermissionPolicy() {
  const toggle = document.getElementById('permissions-toggle');
  const panel = document.getElementById('permissions-panel');
  if (!toggle || !panel) return;
  panel.hidden = false;
  toggle.setAttribute('aria-expanded', 'true');
  if (!state.permissionPolicyLoaded) void loadPermissionPolicy();
}

function closePermissionPolicy({ restoreFocus = false } = {}) {
  const toggle = document.getElementById('permissions-toggle');
  const panel = document.getElementById('permissions-panel');
  if (!toggle || !panel || panel.hidden) return;
  panel.hidden = true;
  toggle.setAttribute('aria-expanded', 'false');
  if (restoreFocus && typeof toggle.focus === 'function') toggle.focus();
}

async function togglePermissionPolicy(item, button) {
  if (!item || !canManage()) return;
  const next = !item.enabled;
  const copy = permissionPolicyCopy(item);
  const confirmed = await ui.confirmDialog({
    title: next ? 'Enable role permission' : 'Disable role permission',
    message: next ? copy.enableQuestion : copy.disableQuestion,
    confirmLabel: next ? 'Enable permission' : 'Disable permission',
    cancelLabel: 'Cancel',
    danger: !next,
    details: [
      { label: 'Role', value: ui.roleLabel(item.role) },
      { label: 'Permission', value: `${item.role}:${item.permission}` },
    ],
  });
  if (!confirmed) return;
  if (button) ui.setBusy(button, true, next ? 'Enabling…' : 'Disabling…');
  try {
    const updated = await api.put(
      `/staff/permission-policy/${encodeURIComponent(item.role)}/${encodeURIComponent(item.permission)}`,
      { enabled: next },
    );
    const index = state.permissionPolicy.findIndex(
      (entry) => permissionPolicyKey(entry) === permissionPolicyKey(item),
    );
    if (index >= 0 && updated) state.permissionPolicy[index] = updated;
    renderPermissionPolicy();
    const message = next ? copy.enabledMessage : copy.disabledMessage;
    announceStatus('permissions-status', message);
    toast.showToast({ message, tone: 'success' });
  } catch (error) {
    if (button) ui.setBusy(button, false);
    announceError('permissions-status', error);
    toast.showErrorToast(error);
  }
}

/* ------------------------------------------------------------- sessions */

function formatSessionDevice(session) {
  const agent = typeof session.user_agent === 'string' ? session.user_agent.trim() : '';
  const ip = session.ip || '';
  if (agent && ip) return `${ip} · ${agent}`;
  return agent || ip || 'Not recorded';
}

function renderSessions(page) {
  const region = document.getElementById('sessions-region');
  if (!region) return;
  const items = Array.isArray(page.items) ? page.items : [];
  state.sessions = items;
  state.sessionsTotal = Number.isFinite(page.total) ? page.total : items.length;
  ui.clear(region);

  const status = document.getElementById('sessions-status');
  if (status) {
    status.textContent = state.sessionsTotal === 1
      ? '1 active session found.'
      : `${state.sessionsTotal} active sessions found.`;
  }

  if (items.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No active sessions',
      message: 'There are no active signed-in sessions for staff accounts.',
      headingTag: 'h3',
    });
    return;
  }

  const columns = ['Account', 'Session', 'Signed in', 'Last activity', 'Expires'];
  if (canManage()) columns.push('Actions');

  const table = ui.el('table', { class: 'table table-stack tabular-nums' },
    ui.el('thead', {},
      ui.el('tr', {}, columns.map((label) => ui.el('th', { scope: 'col', text: label }))),
    ),
    ui.el('tbody', {}, items.map((session) => {
      const cells = [
        ui.el('td', { 'data-label': 'Account' },
          ui.el('div', { class: 'cell-stack' },
            ui.el('div', { class: 'cell-stack__text' },
              ui.el('span', { class: 'cell-stack__primary', text: session.user_display_name || 'Not recorded' }),
              ui.el('span', { class: 'cell-stack__secondary', text: session.user_email || 'Not recorded' }),
            ),
          ),
        ),
        ui.el('td', { 'data-label': 'Session' },
          session.is_current ? ui.el('span', { class: 'badge badge--ok', text: 'This session' }) : null,
          ui.el('span', { class: 'field-hint', text: formatSessionDevice(session) }),
        ),
        ui.el('td', { 'data-label': 'Signed in', text: ui.formatDateTime(session.created_at) || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Last activity', text: ui.formatDateTime(session.last_seen_at) || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Expires', text: ui.formatDateTime(session.expires_at) || 'Not recorded' }),
      ];
      if (canManage()) {
        let revokeButton = null;
        revokeButton = ui.el('button', {
          class: 'btn btn-secondary btn-sm hit-slop',
          type: 'button',
          disabled: Boolean(session.is_current),
          title: session.is_current ? 'This is your current session' : 'Revoke session',
          onClick: () => {
            void revokeSession(session, revokeButton);
          },
        }, 'Revoke');
        cells.push(ui.el('td', { 'data-label': 'Actions' }, revokeButton));
      }
      return ui.el('tr', {}, cells);
    })),
  );

  region.append(
    ui.el('div', {
      class: 'table-scroll',
      role: 'region',
      'aria-label': 'Active sessions',
      tabindex: '0',
    }, table),
  );
  const paginationHost = ui.el('div', {});
  region.append(paginationHost);
  ui.renderPagination(paginationHost, {
    total: state.sessionsTotal,
    limit: PAGE_SIZE,
    offset: state.sessionsOffset,
    count: items.length,
    itemLabel: 'active sessions',
    onChange: (nextOffset) => {
      state.sessionsOffset = nextOffset;
      loadSessions();
    },
  });
}

async function loadSessions() {
  const region = document.getElementById('sessions-region');
  if (!region) return;
  ui.renderLoading(region, { label: 'Loading active sessions', rows: 4 });
  try {
    const page = await api.get('/staff/sessions', {
      limit: PAGE_SIZE,
      offset: state.sessionsOffset,
    });
    renderSessions(page);
  } catch (error) {
    ui.renderErrorState(region, error, {
      describe: api.describeApiError,
      onRetry: loadSessions,
      headingTag: 'h3',
    });
  }
}

async function revokeSession(session, button) {
  if (!session || !session.id) return;
  const confirmed = await ui.confirmDialog({
    title: 'Revoke session',
    message: `Sign out ${session.user_display_name || 'this staff member'} on this browser? The session ends immediately and that browser must sign in again.`,
    confirmLabel: 'Revoke session',
    cancelLabel: 'Keep session',
    danger: true,
    details: [
      { label: 'Account', value: session.user_email || 'Not recorded' },
      { label: 'Signed in', value: ui.formatDateTime(session.created_at) || 'Not recorded' },
      { label: 'Last activity', value: ui.formatDateTime(session.last_seen_at) || 'Not recorded' },
    ],
  });
  if (!confirmed) return;
  ui.setBusy(button, true, 'Revoking…');
  try {
    await api.post(`/staff/sessions/${encodeURIComponent(session.id)}/revoke`, {});
    await loadSessions();
    announceStatus('sessions-status', `Session for ${session.user_display_name || session.user_email || 'the account'} was revoked.`);
    toast.showToast({ message: 'Session revoked.', tone: 'success' });
  } catch (error) {
    ui.setBusy(button, false);
    announceError('sessions-status', error);
    toast.showErrorToast(error);
  }
}

async function revokeUserSessions(user) {
  if (!user || !user.id) return;
  const confirmed = await ui.confirmDialog({
    title: 'Sign out all sessions',
    message: `Sign out every active session for ${user.display_name}? They will need to sign in again on every device.`,
    confirmLabel: 'Sign out sessions',
    cancelLabel: 'Keep sessions',
    danger: true,
    details: [
      { label: 'Name', value: user.display_name || 'Not recorded' },
      { label: 'Email', value: user.email || 'Not recorded' },
    ],
  });
  if (!confirmed) return;
  try {
    const result = await api.post(`/staff/${encodeURIComponent(user.id)}/sessions/revoke`, {});
    const revoked = result && Number.isFinite(Number(result.revoked)) ? Number(result.revoked) : 0;
    announceStatus('staff-status', `Signed out ${revoked} session${revoked === 1 ? '' : 's'} for ${user.display_name}.`);
    toast.showToast({ message: 'Sessions signed out.', tone: 'success' });
    const sessionsSection = document.getElementById('sessions-section');
    if (sessionsSection && !sessionsSection.hidden) await loadSessions();
  } catch (error) {
    announceError('staff-status', error);
    toast.showErrorToast(error);
  }
}

function renderStaffRow(user) {
  const cells = [
    ui.el('td', { 'data-label': 'Staff member' },
      ui.el('div', { class: 'cell-stack' },
        ui.avatarForUser(user, { size: 'sm' }),
        ui.el('div', { class: 'cell-stack__text' },
          ui.el('span', { class: 'cell-stack__primary', text: user.display_name || 'Not recorded' }),
          ui.el('span', { class: 'cell-stack__secondary', text: user.email || 'Not recorded' }),
        ),
      ),
    ),
    ui.el('td', { 'data-label': 'Roles' }, roleBadges(user.roles)),
    ui.el('td', { 'data-label': 'Status' },
      user.is_active
        ? ui.el('span', { class: 'badge badge--ok', text: 'Active' })
        : ui.el('span', { class: 'badge badge--neutral', text: 'Inactive' }),
    ),
    ui.el('td', { 'data-label': 'Created', text: ui.displayDate(user.created_at) }),
  ];
  if (canManage() || canAssign()) {
    cells.push(ui.el('td', { 'data-label': 'Actions' }, renderRowActions(user)));
  }
  return ui.el('tr', {}, cells);
}

function renderStaffTable() {
  const region = document.getElementById('staff-region');
  ui.clear(region);

  if (state.users.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No staff accounts',
      message: 'There are no staff accounts yet. Create one above.',
      headingTag: 'h3',
    });
    return;
  }

  const columns = ['Staff member', 'Roles', 'Status', 'Created'];
  if (canManage() || canAssign()) columns.push('Actions');

  const table = ui.el('table', { class: 'table table-stack tabular-nums' },
    ui.el('thead', {},
      ui.el('tr', {}, columns.map((label) => ui.el('th', { scope: 'col', text: label }))),
    ),
    ui.el('tbody', {}, state.users.map(renderStaffRow)),
  );

  region.append(
    ui.el('div', {
      class: 'table-scroll',
      role: 'region',
      'aria-label': 'Staff accounts',
      tabindex: '0',
    }, table),
  );
  const paginationHost = ui.el('div', {});
  region.append(paginationHost);
  ui.renderPagination(paginationHost, {
    total: state.total,
    limit: PAGE_SIZE,
    offset: state.offset,
    count: state.users.length,
    itemLabel: 'staff accounts',
    onChange: (nextOffset) => {
      state.offset = nextOffset;
      loadStaff();
    },
  });
}

function loadStaff() {
  const region = document.getElementById('staff-region');
  const key = cache.keyFor('/staff', { limit: PAGE_SIZE, offset: state.offset });
  if (!cache.peek(key)) {
    ui.renderLoading(region, { label: 'Loading staff accounts', rows: 5 });
  }
  cache.swr(key, () => api.get('/staff', { limit: PAGE_SIZE, offset: state.offset }), {
    onData: (page) => {
      const items = Array.isArray(page.items) ? page.items : [];
      state.users = items;
      state.total = Number.isFinite(page.total) ? page.total : items.length;
      renderStaffTable();
      const status = document.getElementById('staff-status');
      if (status) {
        status.textContent = state.total === 1
          ? '1 staff account found.'
          : `${state.total} staff accounts found.`;
      }
    },
    onError: (error) => {
      ui.renderErrorState(region, error, {
        describe: api.describeApiError,
        onRetry: loadStaff,
      });
    },
    onRevalidating: (on) => ui.setSyncIndicator(region, on),
  });
}

// Re-renders the table from state.users after a successful mutation so the
// affected row reflects the fresh StaffUserOut returned by the API.
function replaceUser(updated) {
  const index = state.users.findIndex((user) => user.id === updated.id);
  if (index >= 0) state.users[index] = updated;
  renderStaffTable();
}

/** Current row state for a user id (used by optimistic rollback/undo). */
function userById(userId) {
  return state.users.find((user) => user.id === userId) || null;
}

// Optimistic apply: swap the row instantly, then reconcile with the server.
// On failure the row returns to the last server truth and the caller explains.
function applyOptimistic(updated) {
  replaceUser(updated);
  cache.invalidate('/staff');
}

function rollbackOptimistic(previous) {
  cache.invalidate('/staff');
  replaceUser(previous);
}

/* ---------------------------------------------------------- role changes */

async function grantRole(user, role, button) {
  if (!role) return;
  const isSelf = Boolean(state.me && user.id === state.me.id);
  const message =
    `Grant ${ui.roleLabel(role)} to ${user.display_name}? ` +
    `This grants ${user.display_name} the ability to ${ROLE_ABILITY[role]}.` +
    (isSelf
      ? ' This change targets your own account: the backend refuses self-escalation (403) whenever the role adds permissions you do not already hold.'
      : '');

  const confirmed = await ui.confirmDialog({
    title: 'Grant role',
    message,
    confirmLabel: 'Grant role',
    details: [
      { label: 'Name', value: user.display_name || 'Not recorded' },
      { label: 'Email', value: user.email || 'Not recorded' },
      { label: 'Role', value: ui.roleLabel(role) },
    ],
  });
  if (!confirmed) return;

  // Optimistic: the row shows the new role immediately.
  const previous = user;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  applyOptimistic({ ...user, roles: roles.includes(role) ? roles : [...roles, role] });

  ui.setBusy(button, true, 'Granting…');
  try {
    const updated = await api.post(
      `/staff/${encodeURIComponent(user.id)}/roles`,
      { role },
    );
    cache.invalidate('/staff');
    if (updated && updated.id) replaceUser(updated);
    else loadStaff();
    announceStatus('staff-status', `Role granted: ${ui.roleLabel(role)} is now held by ${user.display_name}.`);
  } catch (error) {
    rollbackOptimistic(previous);
    announceError('staff-status', error);
    toast.showErrorToast(error);
  }
}

async function revokeRole(user, role, button) {
  const confirmed = await ui.confirmDialog({
    title: 'Revoke role',
    message:
      `Revoke ${ui.roleLabel(role)} from ${user.display_name}? ` +
      `This removes their ability to ${ROLE_ABILITY[role]}.`,
    confirmLabel: 'Revoke role',
    details: [
      { label: 'Name', value: user.display_name || 'Not recorded' },
      { label: 'Email', value: user.email || 'Not recorded' },
      { label: 'Role', value: ui.roleLabel(role) },
    ],
  });
  if (!confirmed) return;

  // Optimistic: the role disappears from the row immediately.
  const previous = user;
  const roles = Array.isArray(user.roles) ? user.roles : [];
  applyOptimistic({ ...user, roles: roles.filter((held) => held !== role) });

  ui.setBusy(button, true, 'Revoking…');
  try {
    await api.del(
      `/staff/${encodeURIComponent(user.id)}/roles/${encodeURIComponent(role)}`,
    );
    cache.invalidate('/staff');
    announceStatus('staff-status', `Role revoked: ${ui.roleLabel(role)} was removed from ${user.display_name}.`);
    toast.showToast({
      message: `Role removed: ${ui.roleLabel(role)} was revoked from ${user.display_name}.`,
      actionLabel: 'Undo',
      onAction: () => restoreRole(user, role),
    });
  } catch (error) {
    rollbackOptimistic(previous);
    announceError('staff-status', error);
    toast.showErrorToast(error);
  }
}

/** Undo of a role revoke: re-grant optimistically and reflect the result. */
async function restoreRole(user, role) {
  const current = userById(user.id) || user;
  const previous = current;
  const roles = Array.isArray(current.roles) ? current.roles : [];
  if (!roles.includes(role)) {
    applyOptimistic({ ...current, roles: [...roles, role] });
  }
  try {
    const updated = await api.post(
      `/staff/${encodeURIComponent(user.id)}/roles`,
      { role },
    );
    cache.invalidate('/staff');
    if (updated && updated.id) replaceUser(updated);
    announceStatus('staff-status', `Restored: ${ui.roleLabel(role)} is held by ${user.display_name} again.`);
    toast.showToast({ message: 'Restored.', tone: 'success' });
  } catch (error) {
    rollbackOptimistic(previous);
    announceError('staff-status', error);
    toast.showErrorToast(error);
  }
}

/* ------------------------------------------------------ activate/deactivate */

async function toggleActive(user, button) {
  const activating = !user.is_active;
  const confirmed = await ui.confirmDialog({
    title: activating ? 'Activate account' : 'Deactivate account',
    message: activating
      ? `Reactivate ${user.display_name}? They will be able to sign in again with their existing password.`
      : `Deactivate ${user.display_name}? Deactivating immediately ends this person's sessions. ` +
        'They will be signed out at once and cannot sign in again until this account is reactivated.',
    confirmLabel: activating ? 'Activate' : 'Deactivate',
    danger: !activating,
    details: [
      { label: 'Name', value: user.display_name || 'Not recorded' },
      { label: 'Email', value: user.email || 'Not recorded' },
      { label: 'Status now', value: user.is_active ? 'Active' : 'Inactive' },
    ],
  });
  if (!confirmed) return;

  // Optimistic: the status badge flips immediately.
  const previous = user;
  applyOptimistic({ ...user, is_active: activating });

  ui.setBusy(button, true, activating ? 'Activating…' : 'Deactivating…');
  try {
    const updated = await api.patch(
      `/staff/${encodeURIComponent(user.id)}`,
      { is_active: activating },
    );
    cache.invalidate('/staff');
    if (updated && updated.id) replaceUser(updated);
    else loadStaff();
    announceStatus(
      'staff-status',
      activating
        ? `${user.display_name} can sign in again.`
        : `${user.display_name} is deactivated and their sessions have ended.`,
    );
    if (!activating) {
      toast.showToast({
        message: `Account deactivated: ${user.display_name} cannot sign in until this account is reactivated.`,
        actionLabel: 'Undo',
        onAction: () => restoreActive(user),
      });
    }
  } catch (error) {
    rollbackOptimistic(previous);
    announceError('staff-status', error);
    toast.showErrorToast(error);
  }
}

/** Undo of a deactivation: reactivate optimistically and reflect the result. */
async function restoreActive(user) {
  const current = userById(user.id) || user;
  const previous = current;
  applyOptimistic({ ...current, is_active: true });
  try {
    const updated = await api.patch(
      `/staff/${encodeURIComponent(user.id)}`,
      { is_active: true },
    );
    cache.invalidate('/staff');
    if (updated && updated.id) replaceUser(updated);
    announceStatus('staff-status', `${user.display_name} can sign in again.`);
    toast.showToast({ message: 'Restored.', tone: 'success' });
  } catch (error) {
    rollbackOptimistic(previous);
    announceError('staff-status', error);
    toast.showErrorToast(error);
  }
}

/* ----------------------------------------------------------- create staff */

function showOneTimePassword(user, password) {
  const feedback = ui.el('p', {
    class: 'field-hint',
    role: 'status',
    'aria-live': 'polite',
    text: '',
  });

  const copyButton = ui.el('button', {
    class: 'btn btn-secondary btn-sm hit-slop',
    type: 'button',
    onClick: async () => {
      const nav = typeof navigator !== 'undefined' ? navigator : null;
      if (nav && nav.clipboard && typeof nav.clipboard.writeText === 'function') {
        try {
          await nav.clipboard.writeText(password);
          feedback.textContent = 'Password copied to the clipboard.';
          return;
        } catch {
          // Clipboard denied or unavailable: fall through to manual copy.
        }
      }
      feedback.textContent =
        'Automatic copy is unavailable here. Select the password text above and copy it manually.';
    },
  }, 'Copy password');

  const modal = { close: null };
  const closeButton = ui.el('button', {
    class: 'btn btn-primary hit-slop',
    type: 'button',
    onClick: () => {
      if (modal.close) modal.close();
    },
  }, 'Close');

  const handle = ui.openDialog({
    title: `One-time password for ${user.display_name}`,
    bodyNodes: [
      ui.el('div', { class: 'alert alert--info', role: 'alert' },
        ui.el('p', { text: 'This is shown once. Store it now.' }),
        ui.el('p', {
          text: 'The backend stores only a hash and will never show this password again.',
        }),
      ),
      ui.el('div', { class: 'field' },
        ui.el('p', {
          class: 'field-hint',
          id: 'generated-password-label',
          text: `Generated password for ${user.email}`,
        }),
        ui.el('p', {
          class: 'password-display',
          id: 'generated-password-value',
          text: password,
        }),
        feedback,
      ),
      copyButton,
    ],
    actionNodes: [closeButton],
  });
  modal.close = handle.close;
}

function initCreateForm() {
  const form = document.getElementById('create-staff-form');
  const emailInput = document.getElementById('create-email');
  const nameInput = document.getElementById('create-name');
  const passwordInput = document.getElementById('create-password');
  const roleSelect = document.getElementById('create-role');
  const submitButton = document.getElementById('create-submit');
  if (!form || !emailInput || !nameInput || !passwordInput || !roleSelect || !submitButton) return;

  for (const input of [emailInput, nameInput, passwordInput]) {
    input.addEventListener('input', () => setFieldError(input, null));
  }

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    handleSubmit();
  });

  const handleSubmit = async () => {
    const email = emailInput.value.trim();
    const displayName = nameInput.value.trim();
    const password = passwordInput.value;
    const role = roleSelect.value || null;
    let firstInvalid = null;

    if (email === '') {
      setFieldError(emailInput, 'Enter an email address.');
      firstInvalid = emailInput;
    } else if (!EMAIL_PATTERN.test(email)) {
      setFieldError(emailInput, 'Enter a valid email address.');
      firstInvalid = emailInput;
    } else {
      setFieldError(emailInput, null);
    }

    if (displayName === '') {
      setFieldError(nameInput, 'Enter a display name.');
      firstInvalid = firstInvalid || nameInput;
    } else {
      setFieldError(nameInput, null);
    }

    if (password !== '' && password.length < PASSWORD_MIN) {
      setFieldError(passwordInput, `Use at least ${PASSWORD_MIN} characters, or leave the field blank to generate a password.`);
      firstInvalid = firstInvalid || passwordInput;
    } else {
      setFieldError(passwordInput, null);
    }

    if (firstInvalid) {
      firstInvalid.focus();
      return;
    }

    if (role) {
      const confirmed = await ui.confirmDialog({
        title: 'Create account and grant role',
        message:
          `Create ${displayName} and grant ${ui.roleLabel(role)}? ` +
          `This grants ${displayName} the ability to ${ROLE_ABILITY[role]}.`,
        confirmLabel: 'Create and grant role',
        details: [
          { label: 'Name', value: displayName },
          { label: 'Email', value: email },
          { label: 'Role', value: ui.roleLabel(role) },
        ],
      });
      if (!confirmed) return;
    }

    ui.setBusy(submitButton, true, 'Creating…');
    try {
      const body = { email, display_name: displayName };
      if (password !== '') body.password = password;
      const created = await api.post('/staff', body);
      const user = created && created.user ? created.user : null;

      let roleFailure = null;
      if (role && user && user.id) {
        try {
          await api.post(`/staff/${encodeURIComponent(user.id)}/roles`, { role });
        } catch (error) {
          roleFailure = error;
        }
      }

      emailInput.value = '';
      nameInput.value = '';
      passwordInput.value = '';
      roleSelect.value = '';
      cache.invalidate('/staff');
      loadStaff();

      const name = user ? user.display_name : displayName;
      if (roleFailure) {
        const info = api.describeApiError(roleFailure);
        announceError(
          'create-status',
          roleFailure,
        );
        const status = document.getElementById('create-status');
        if (status) {
          status.append(ui.el('p', {
            text: `The account for ${name} was created, but ${ui.roleLabel(role)} could not be granted (${info.title}). Grant it from the table below.`,
          }));
        }
      } else {
        announceStatus(
          'create-status',
          `Account created for ${name}.${role ? ` ${ui.roleLabel(role)} granted.` : ''}`,
        );
      }

      if (created && typeof created.generated_password === 'string' && created.generated_password !== '') {
        showOneTimePassword(
          user || { display_name: displayName, email },
          created.generated_password,
        );
      }
    } catch (error) {
      if (error instanceof api.ApiError && error.status === 400 && error.details) {
        const details = error.details;
        const messageFor = (field) => {
          const value = details[field];
          if (typeof value === 'string' && value.trim() !== '') return value.trim();
          if (Array.isArray(value) && typeof value[0] === 'string') return value[0];
          return null;
        };
        const emailError = messageFor('email');
        const nameError = messageFor('display_name') || messageFor('name');
        const passwordError = messageFor('password');
        if (emailError) setFieldError(emailInput, emailError);
        if (nameError) setFieldError(nameInput, nameError);
        if (passwordError) setFieldError(passwordInput, passwordError);
        if (emailError || nameError || passwordError) {
          (emailError ? emailInput : nameError ? nameInput : passwordInput).focus();
          return;
        }
      }
      announceError('create-status', error);
    } finally {
      ui.setBusy(submitButton, false);
    }
  };
}

/* --------------------------------------------------------------- audit */

function renderAudit(page) {
  const region = document.getElementById('audit-region');
  const items = Array.isArray(page.items) ? page.items : [];
  state.auditTotal = Number.isFinite(page.total) ? page.total : items.length;

  const status = document.getElementById('audit-status');
  if (status) {
    status.textContent = state.auditTotal === 1
      ? '1 audit event found.'
      : `${state.auditTotal} audit events found.`;
  }

  if (items.length === 0) {
    ui.renderEmptyState(region, {
      title: 'No audit events',
      message: 'No audit events have been recorded yet.',
      headingTag: 'h3',
    });
    return;
  }

  ui.clear(region);
  const table = ui.el('table', { class: 'table table-stack tabular-nums' },
    ui.el('thead', {},
      ui.el('tr', {},
        ui.el('th', { scope: 'col', text: 'When' }),
        ui.el('th', { scope: 'col', text: 'Actor' }),
        ui.el('th', { scope: 'col', text: 'Action' }),
        ui.el('th', { scope: 'col', text: 'Resource' }),
        ui.el('th', { scope: 'col', text: 'Outcome' }),
        ui.el('th', { scope: 'col', text: 'Request ID' }),
      ),
    ),
    ui.el('tbody', {}, items.map((entry) => {
      const actor =
        entry.actor_display_name ||
        entry.actor_email ||
        (entry.actor_user_id ? 'Deleted account' : 'Anonymous / system');
      const resource = entry.resource_type
        ? `${entry.resource_type}${entry.resource_id ? ` ${entry.resource_id}` : ''}`
        : 'Not recorded';
      const outcome = typeof entry.outcome === 'string' ? entry.outcome : '';
      const outcomeVariant = outcome === 'success' ? 'ok' : outcome === 'denied' ? 'alert' : 'warn';
      return ui.el('tr', {},
        ui.el('td', { 'data-label': 'When', text: ui.formatDateTime(entry.created_at) || 'Not recorded' }),
        ui.el('td', { 'data-label': 'Actor', text: actor }),
        ui.el('td', { 'data-label': 'Action' }, ui.el('span', { class: 'mono', text: entry.action || 'unknown' })),
        ui.el('td', { 'data-label': 'Resource', text: resource }),
        ui.el('td', { 'data-label': 'Outcome' },
          ui.el('span', {
            class: `badge badge--${outcomeVariant}`,
            text: outcome || 'Not recorded',
          }),
        ),
        ui.el('td', { 'data-label': 'Request ID' },
          ui.el('span', { class: 'mono', text: entry.request_id || 'Not recorded' }),
        ),
      );
    })),
  );

  region.append(
    ui.el('div', {
      class: 'table-scroll',
      role: 'region',
      'aria-label': 'Audit events',
      tabindex: '0',
    }, table),
  );
  const paginationHost = ui.el('div', {});
  region.append(paginationHost);
  ui.renderPagination(paginationHost, {
    total: state.auditTotal,
    limit: AUDIT_PAGE_SIZE,
    offset: state.auditOffset,
    count: items.length,
    itemLabel: 'audit events',
    onChange: (nextOffset) => {
      state.auditOffset = nextOffset;
      loadAudit();
    },
  });
}

function loadAudit() {
  const region = document.getElementById('audit-region');
  const key = cache.keyFor('/audit', { limit: AUDIT_PAGE_SIZE, offset: state.auditOffset });
  if (!cache.peek(key)) {
    ui.renderLoading(region, { label: 'Loading audit events', rows: 4 });
  }
  cache.swr(key, () => api.get('/audit', { limit: AUDIT_PAGE_SIZE, offset: state.auditOffset }), {
    onData: (page) => renderAudit(page),
    onError: (error) => {
      ui.renderErrorState(region, error, {
        describe: api.describeApiError,
        onRetry: loadAudit,
        headingTag: 'h3',
      });
    },
    onRevalidating: (on) => ui.setSyncIndicator(region, on),
  });
}

/* ---------------------------------------------------------------- page */

function renderPermissionDenied() {
  const body = ui.clear(document.getElementById('page-body'));
  body.append(
    ui.el('div', { class: 'state-panel state-panel--error', role: 'alert' },
      ui.el('h2', { class: 'state-panel__title', text: 'You do not have permission' }),
      ui.el('p', {
        class: 'state-panel__text',
        text: 'Staff administration is limited to accounts with staff or role administration permissions. If you open the admin API directly it returns 403 for this account, because access is enforced server-side.',
      }),
      ui.el('div', { class: 'state-panel__actions' },
        ui.el('a', { class: 'btn btn-primary', href: 'dashboard.html' }, 'Back to dashboard'),
      ),
    ),
  );
}

ui.onReady(async () => {
  ui.setRetryHandler(() => window.location.reload());
  // Pre-rendering (prefetch.js): on idle, warm the modules a navigation from
  // this page will likely need (link hints only — nothing is executed early).
  prefetch.warmModules(['assets/js/patients.js']);
  try {
    const user = await auth.initAuthChrome({ active: 'admin' });
    if (!user) return;
    commandMenu.initCommandMenu({ user });

    if (!auth.hasAnyPermission(user, ADMIN_PERMISSIONS)) {
      renderPermissionDenied();
      return;
    }
    state.me = user;

    const loading = document.getElementById('admin-loading');
    if (loading) loading.hidden = true;

    const createSection = document.getElementById('create-staff-section');
    const addStaffToggle = document.getElementById('add-staff-toggle');
    if (createSection) createSection.hidden = true;
    if (addStaffToggle) {
      addStaffToggle.hidden = !canManage();
      addStaffToggle.addEventListener('click', () => {
        if (!createSection) return;
        const expanded = addStaffToggle.getAttribute('aria-expanded') === 'true';
        addStaffToggle.setAttribute('aria-expanded', expanded ? 'false' : 'true');
        createSection.hidden = expanded;
        if (!expanded) {
          const firstField = document.getElementById('create-email');
          if (firstField && typeof firstField.focus === 'function') firstField.focus();
        }
      });
    }
    if (canManage()) initCreateForm();

    const permissionsToggle = document.getElementById('permissions-toggle');
    const permissionsPanel = document.getElementById('permissions-panel');
    if (permissionsToggle && permissionsPanel) {
      const canReadPolicy = auth.hasPermission(user, 'staff:read');
      permissionsToggle.hidden = !canReadPolicy;
      permissionsPanel.hidden = true;
      permissionsToggle.setAttribute('aria-expanded', 'false');
      if (canReadPolicy) {
        permissionsToggle.addEventListener('click', (event) => {
          if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
          if (permissionsPanel.hidden) openPermissionPolicy();
          else closePermissionPolicy();
        });
        document.addEventListener('click', (event) => {
          if (permissionsPanel.hidden) return;
          const dialog = document.getElementById('app-dialog');
          if (dialog && dialog.open) return;
          const root = document.getElementById('permissions-dropdown');
          if (elementInside(event.target, root)) return;
          closePermissionPolicy();
        });
        document.addEventListener('keydown', (event) => {
          if (event.key === 'Escape' && !permissionsPanel.hidden) {
            if (typeof event.preventDefault === 'function') event.preventDefault();
            closePermissionPolicy({ restoreFocus: true });
          }
        });
      }
    }

    const sessionsSection = document.getElementById('sessions-section');
    if (sessionsSection) {
      sessionsSection.hidden = !auth.hasPermission(user, 'staff:read');
      if (!sessionsSection.hidden) await loadSessions();
    }

    const auditSection = document.getElementById('audit-section');
    if (auditSection) auditSection.hidden = !auth.hasPermission(user, 'audit:read');

    if (auth.hasPermission(user, 'staff:read')) {
      loadStaff();
    } else {
      ui.renderEmptyState(document.getElementById('staff-region'), {
        title: 'Staff list unavailable',
        message: 'Your account cannot read the staff list (the API returns 403). Staff administration permissions are enforced server-side.',
        headingTag: 'h3',
      });
    }

    if (auth.hasPermission(user, 'audit:read')) loadAudit();
  } catch (error) {
    ui.renderErrorState(document.getElementById('page-body'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
  }
});
