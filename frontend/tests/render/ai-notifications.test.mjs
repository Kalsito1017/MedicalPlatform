// ai notifications render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, dispatchWindowEvent, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { DOCTOR } from './helpers/fixtures/staff.mjs';

const notificationCenter = await import(JS + 'notification-center.js');

await check('AI notification manager shows one actionable completion toast', async () => {
  const completed = {
    id: 'job-toast-1',
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: 'thread-toast',
    question: 'Background question',
    source: 'typed',
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [completed], total: 1, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: { items: [], total: 0, limit: 8, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);

  const host = document.getElementById('ai-toast-region');
  assertContains(textOf(host), 'AI Assistant — Task completed', 'completion toast missing');
  assertContains(textOf(host), 'View response', 'toast action missing');
  dispatchWindowEvent('medicore:ai-job-created');
  await settle(80);
  assertEqualLocal(
    (textOf(host).match(/AI Assistant — Task completed/g) || []).length,
    1,
    'the same completed job must not produce a second toast',
  );
  const action = host.querySelector('.ai-toast__action');
  assert(action, 'completion toast action missing');
  await action.dispatch('click');
  await settle();
  assertEqualLocal(
    globalThis.location.redirectedTo,
    'ai.html?thread=thread-toast&job=job-toast-1',
    'toast must open the completed conversation',
  );
});

await check('AI notification manager shows a failed AI Patient job and links to the record', async () => {
  const failed = {
    id: 'job-patient-failed',
    kind: 'patient',
    status: 'failed',
    patient_id: 'p1',
    thread_id: null,
    question: 'Background patient question',
    source: 'typed',
    created_at: new Date().toISOString(),
    started_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    acknowledged: false,
    answer_available: false,
    error: { code: 'timeout', message: 'The AI request timed out.' },
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [failed], total: 1, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    patients: { items: [], total: 0, limit: 8, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);

  const host = document.getElementById('ai-toast-region');
  assertContains(textOf(host), 'AI Patient — Task failed', 'failure toast missing');
  assertContains(textOf(host), 'View details', 'patient toast action missing');
  const action = host.querySelector('.ai-toast__action');
  await action.dispatch('click');
  await settle();
  assertEqualLocal(
    globalThis.location.redirectedTo,
    'patient.html?id=p1&job=job-patient-failed#tab-ai-patient',
    'failure toast must open the patient AI tab',
  );
});

await check('AI Patient Brief completion uses the dedicated title, action and exact target', async () => {
  const calls = [];
  const now = new Date().toISOString();
  const brief = {
    id: 'job-brief-1',
    kind: 'patient',
    status: 'completed',
    patient_id: 'p1',
    thread_id: null,
    question: 'Summarize this patient: active problems, latest lab results, current medications, and the proposed plan.',
    source: 'typed',
    created_at: now,
    started_at: now,
    completed_at: now,
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [brief], total: 1, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    patients: { items: [], total: 0, limit: 8, offset: 0 },
    routes,
  });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);

  const host = document.getElementById('ai-toast-region');
  assertContains(textOf(host), 'Patient Brief is ready', 'Patient Brief title missing');
  assertContains(textOf(host), 'Your appointment preparation is complete.', 'Patient Brief message missing');
  assertContains(textOf(host), 'View Patient Brief', 'Patient Brief action missing');
  const action = host.querySelector('.ai-toast__action');
  assert(action, 'Patient Brief toast action missing');
  await action.dispatch('click');
  await settle();
  assertEqualLocal(
    globalThis.location.redirectedTo,
    'patient.html?id=p1&job=job-brief-1#tab-ai-patient',
    'Patient Brief must open the exact patient AI result',
  );
});

await check('AI notifications stack at most three visible toasts and keep all in the center', async () => {
  const calls = [];
  const now = new Date().toISOString();
  const jobs = Array.from({ length: 4 }, (_, index) => ({
    id: `job-stack-${index}`,
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: `thread-stack-${index}`,
    question: `Background question ${index}`,
    source: 'typed',
    created_at: now,
    started_at: now,
    completed_at: now,
    acknowledged: false,
    answer_available: true,
    error: null,
  }));
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: ({ path }) => {
        const id = decodeURIComponent(path.split('/').at(-2));
        const index = jobs.findIndex((job) => job.id === id);
        if (index >= 0) jobs.splice(index, 1);
        return { status: 204, ok: true };
      },
    },
  ];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, patients: { items: [], total: 0, limit: 8, offset: 0 }, routes });
  const document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(120);

  const region = document.getElementById('ai-toast-region');
  assertEqualLocal(region.getAttribute('role'), 'status', 'toast region must be an accessible status region');
  assertEqualLocal(region.getAttribute('aria-live'), 'polite', 'toast announcements must be polite');
  assertEqualLocal(region.querySelectorAll('.ai-toast').length, 3, 'only three toasts may be visible at once');
  const trigger = document.getElementById('ai-notification-trigger');
  assertEqualLocal(trigger.getAttribute('aria-haspopup'), 'true', 'notification trigger must expose the center');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'false', 'notification trigger must start collapsed');
  assert(trigger, 'persistent notification trigger missing');
  assertEqualLocal(trigger.querySelector('.ai-notification-badge').textContent, '4', 'center badge must count all unread jobs');
  const panel = document.getElementById('ai-notification-panel');
  assertEqualLocal(panel.querySelectorAll('.ai-notification-item').length, 4, 'center must retain all jobs');

  const firstClose = region.querySelector('.ai-toast__close');
  assert(firstClose, 'toast close button missing');
  await firstClose.dispatch('click');
  await settle(280);
  assertEqualLocal(region.querySelectorAll('.ai-toast').length, 3, 'queued toast must replace the dismissed one');
  assertEqualLocal(
    calls.filter((call) => /\/ai\/jobs\/[^/]+\/ack$/.test(call.url)).length,
    1,
    'manual dismissal must acknowledge exactly one job',
  );

  dispatchWindowEvent('medicore:ai-job-created');
  await settle(80);
  assertEqualLocal(
    (textOf(region).match(/AI Assistant — Task completed/g) || []).length,
    3,
    'a refresh must not duplicate visible completion toasts',
  );

  await trigger.dispatch('click');
  assertEqualLocal(panel.hidden, false, 'notification center must open');
  assertEqualLocal(trigger.getAttribute('aria-expanded'), 'true', 'notification trigger must report the open center');
  assertEqualLocal(panel.querySelectorAll('.ai-notification-item').length, 3, 'center must keep the remaining jobs');
  assertEqualLocal(region.querySelectorAll('.ai-toast').length, 0, 'opening the center must hide transient toasts without acknowledging');
});

await check('AI notification auto-dismiss pauses on hover and keeps the persistent center entry', async () => {
  const acked = [];
  notificationCenter.unmount();
  const document = bootDom([...CHROME_IDS]);
  notificationCenter.mount({
    user: DOCTOR,
    describeJob: () => ({
      tone: 'success',
      titleKey: 'AI Assistant — Task completed',
      messageKey: 'Your response is ready. You can continue where you left off.',
      actionKey: 'View response',
    }),
    onOpen: () => {},
    onAck: (job) => acked.push(job.id),
  });
  const job = {
    id: 'job-auto-1',
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: 'thread-auto',
    question: 'Background question',
    source: 'typed',
    created_at: new Date().toISOString(),
    completed_at: new Date().toISOString(),
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  notificationCenter.publish(job, { duration: 40 });
  const region = document.getElementById('ai-toast-region');
  const toastNode = region.querySelector('.ai-toast');
  assert(toastNode, 'toast missing before auto-dismiss test');
  await toastNode.dispatch('mouseenter');
  await settle(100);
  assertContains(textOf(region), 'AI Assistant — Task completed', 'hover must pause auto-dismiss');
  await toastNode.dispatch('mouseleave');
  await settle(320);
  assert(!textOf(region).includes('AI Assistant — Task completed'), 'toast must auto-dismiss after hover ends');
  assertContains(
    textOf(document.getElementById('ai-notification-panel')),
    'AI Assistant — Task completed',
    'auto-dismiss must preserve the persistent center entry',
  );
  assertEqualLocal(acked.length, 0, 'auto-dismiss must not acknowledge the job');
  assertEqualLocal(notificationCenter.currentTopbarOffset(), 88, 'desktop fallback topbar offset must be 88px');
  assertEqualLocal(
    document.documentElement.style.getPropertyValue('--ai-notification-top'),
    '88px',
    'the measured offset must be published as one CSS custom property',
  );
  notificationCenter.unmount();
});

await check('AI notification center suppresses new toasts while the center is open', async () => {
  notificationCenter.unmount();
  const document = bootDom([...CHROME_IDS]);
  notificationCenter.mount({
    user: DOCTOR,
    describeJob: () => ({
      tone: 'success',
      titleKey: 'AI Assistant — Task completed',
      messageKey: 'Your response is ready. You can continue where you left off.',
      actionKey: 'View response',
    }),
    onOpen: () => {},
    onAck: () => {},
  });
  const base = {
    kind: 'assistant', status: 'completed', patient_id: null, question: 'Background question',
    source: 'typed', created_at: new Date().toISOString(),
    completed_at: new Date().toISOString(), acknowledged: false, answer_available: true, error: null,
  };
  notificationCenter.publish({ ...base, id: 'job-center-1' }, { duration: 0 });
  await document.getElementById('ai-notification-trigger').dispatch('click');
  notificationCenter.publish({ ...base, id: 'job-center-2' }, { duration: 0 });
  assertEqualLocal(document.getElementById('ai-toast-region').querySelectorAll('.ai-toast').length, 0, 'center must hide transient toasts');
  assertEqualLocal(document.getElementById('ai-notification-panel').querySelectorAll('.ai-notification-item').length, 2, 'new jobs must join the open center');
  notificationCenter.unmount();
});

await check('AI notification center restores an undismissed job after a reload', async () => {
  const now = new Date().toISOString();
  const job = {
    id: 'job-reload-1',
    kind: 'assistant',
    status: 'completed',
    patient_id: null,
    thread_id: 'thread-reload',
    question: 'Background question',
    source: 'typed',
    created_at: now,
    completed_at: now,
    acknowledged: false,
    answer_available: true,
    error: null,
  };
  const routes = [
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: [job], total: 1, limit: 100, offset: 0 }),
    },
    {
      method: 'POST',
      match: /\/api\/v1\/ai\/jobs\/[^/]+\/ack$/,
      response: { status: 204, ok: true },
    },
  ];
  globalThis.fetch = makeFetch({ me: DOCTOR, patients: { items: [], total: 0, limit: 8, offset: 0 }, routes });
  let document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);
  document = bootDom([...CHROME_IDS, 'page-body', 'welcome-heading']);
  await freshPage('dashboard.js');
  await settle(80);
  assertEqualLocal(
    document.getElementById('ai-notification-trigger').querySelector('.ai-notification-badge').textContent,
    '1',
    'reload must restore the unacknowledged center count',
  );
  assertContains(
    textOf(document.getElementById('ai-toast-region')),
    'AI Assistant — Task completed',
    'reload must restore the completion notification',
  );
});

report();
