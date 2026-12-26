// admin render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { badgeTexts, bootDom, buttonByText, clickButton, firstRow, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { json, makeFetch } from './helpers/fetch.mjs';
import { ADMIN_IDS, AUDIT_EVENT, staffUser } from './helpers/fixtures/admin.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { CLIN_ADMIN, DOCTOR, NURSE } from './helpers/fixtures/staff.mjs';

const ui = await import(JS + 'ui.js');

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
      ],
      total: 25,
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
  assertContains(region, 'Showing 1\u20133 of 25 staff accounts', 'pagination summary wrong');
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

await check('Admin permission policy renders and toggles nurse permissions with confirmation', async () => {
  const calls = [];
  const updates = [];
  let policyItems = [
    {
      role: 'nurse',
      permission: 'patient:create',
      description: 'Register new patient records when a patient arrives for the first time.',
      default_enabled: true,
      enabled: true,
      overridden: false,
    },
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
      description: 'Acknowledge abnormal lab results and create linked follow-ups.',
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
  assertContains(initial, 'Nurses can register new patients', 'patient registration policy label missing');
  assertContains(initial, 'Nurses can book and manage appointments', 'appointment policy label missing');
  assertContains(initial, 'Nurses can record and update follow-ups', 'follow-up policy label missing');
  assertContains(initial, 'Nurses can triage abnormal lab results', 'lab review policy label missing');
  assertContains(initial, 'Enabled', 'enabled badge missing');

  const policyRow = (title) => region
    .querySelectorAll('.permission-policy-row')
    .find((row) => textOf(row).includes(title));
  await clickButton(policyRow('Nurses can book and manage appointments'), 'Disable');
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

  await clickButton(policyRow('Nurses can book and manage appointments'), 'Enable');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Allow nurses to book and manage appointments?', 'enable confirmation missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Enable permission');
  await settle();
  assertEqualLocal(updates.length, 2, 'permission re-enable not sent');
  assertEqualLocal(updates[1].body.enabled, true, 'permission body must enable');
  assertContains(textOf(document.getElementById('permissions-status')), 'Nurses can now book and manage appointments.', 'enable announcement missing');
  assertEqualLocal(panel.hidden, false, 'policy dropdown must remain open while reviewing changes');

  await clickButton(policyRow('Nurses can register new patients'), 'Disable');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Disable patient registration for nurses?', 'patient registration consequence missing');
  await clickButton(document.getElementById('app-dialog-actions'), 'Disable permission');
  await settle();
  assertEqualLocal(updates.length, 3, 'patient registration disable not sent');
  assertEqualLocal(updates[2].permission, 'patient:create', 'wrong patient registration permission');
  assertEqualLocal(updates[2].body.enabled, false, 'patient registration body must disable');
  assertContains(textOf(document.getElementById('permissions-status')), 'Nurses can no longer register new patients.', 'patient registration announcement missing');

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

await check('seeded admin display name resolves to the Admin portrait without an email', () => {
  // Messages recipients expose display_name/roles only (no email), so the
  // seeded Admin must still resolve to the dedicated demo portrait.
  const conversationAvatar = ui.avatarForUser({
    id: 'admin-row',
    display_name: 'Системен Администратор',
    roles: ['clinical_admin'],
  });
  assert(conversationAvatar.classList.contains('avatar--photo'), 'seeded admin conversation avatar must be a photo');
  const img = conversationAvatar.querySelector('img');
  assert(img, 'seeded admin avatar must contain an image');
  assertContains(img.getAttribute('src'), 'assets/images/staff/admin-1.jpg', 'seeded admin portrait path wrong');
});

report();
