// system logs render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, clickButton, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { CLIN_ADMIN, DOCTOR, NURSE } from './helpers/fixtures/staff.mjs';
import { SYSTEM_LOGS_PAGE, SYSTEM_LOG_IDS, SYSTEM_LOG_STAFF } from './helpers/fixtures/system-logs.mjs';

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
  assertEqualLocal(document.getElementById('logs-apply'), null, 'Apply filters button must be removed');

  const logListCalls = () => calls.filter((call) => /\/admin\/logs(\?|$)/.test(call.url));
  const beforeSeverity = logListCalls().length;
  document.getElementById('logs-severity').value = 'error';
  await document.getElementById('logs-severity').dispatch('change');
  await settle();
  assertEqualLocal(logListCalls().length, beforeSeverity + 1, 'select change must apply filters immediately');
  assertContains(logListCalls().at(-1).url, 'severity=error', 'severity filter was not sent');

  const beforeSearch = logListCalls().length;
  const search = document.getElementById('logs-search');
  search.value = 'patient';
  await search.dispatch('input');
  search.value = 'patient.read';
  await search.dispatch('input');
  await settle(100);
  assertEqualLocal(logListCalls().length, beforeSearch, 'text filters must debounce before reloading');
  await settle(250);
  assertEqualLocal(logListCalls().length, beforeSearch + 1, 'debounced text filter must trigger one request');
  assertContains(logListCalls().at(-1).url, 'q=patient.read', 'metadata search was not sent');

  const beforeInvalid = logListCalls().length;
  const actor = document.getElementById('logs-actor');
  actor.value = 'not-a-uuid';
  await actor.dispatch('input');
  await settle(300);
  assertContains(textOf(document.getElementById('logs-filter-error')), 'Actor must be a full user UUID.', 'invalid actor validation missing');
  assertEqualLocal(logListCalls().length, beforeInvalid, 'invalid actor must not send a request');
  actor.value = '';
  await actor.dispatch('input');
  await settle(300);
  assertEqualLocal(textOf(document.getElementById('logs-filter-error')), '', 'validation error must clear after fixing the actor');
  assertEqualLocal(logListCalls().length, beforeInvalid + 1, 'clearing the actor must reload dynamically');

  const beforeReset = logListCalls().length;
  search.value = 'pending reset';
  await search.dispatch('input');
  await document.getElementById('logs-reset').dispatch('click');
  await settle(300);
  assertEqualLocal(search.value, '', 'reset must clear the metadata search');
  assertEqualLocal(document.getElementById('logs-severity').value, '', 'reset must clear severity');
  assertEqualLocal(logListCalls().length, beforeReset + 1, 'reset must apply once and cancel the pending debounce');
  assert(!logListCalls().at(-1).url.includes('severity='), 'reset request must not keep stale severity');
  assert(!logListCalls().at(-1).url.includes('q='), 'reset request must not keep stale search');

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

report();
