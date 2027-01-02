// auth render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { JS, bootDom, freshPage, settle, textOf, scenarioId } from './helpers/dom.mjs';
import { json } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { DOCTOR } from './helpers/fixtures/staff.mjs';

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
  assertEqualLocal(globalThis.location.replacedTo, 'dashboard.html', 'login must replace the landing entry so mobile back-swipe cannot return to it');
  assertEqualLocal(globalThis.location.assignedTo, null, 'login must not push the landing page behind the dashboard');
});

await check('a signed-in visit to the sign-in page goes straight to the dashboard', async () => {
  globalThis.fetch = async (url) => {
    if (url.endsWith('/auth/me')) return json(200, DOCTOR);
    throw new Error(`unexpected request: ${url}`);
  };
  bootDom(['global-status', 'login-form', 'email', 'password', 'login-submit', 'login-status', 'email-error', 'password-error', 'login-card', 'signed-in-card']);
  await freshPage('login.js');
  await settle();
  assertEqualLocal(globalThis.location.replacedTo, 'dashboard.html', 'signed-in index must replace itself with the dashboard');
  assertEqualLocal(globalThis.location.assignedTo, null, 'signed-in index redirect must not leave a history entry');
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

report();
