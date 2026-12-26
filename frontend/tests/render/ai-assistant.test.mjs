// ai assistant render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, clickButton, dispatchWindowEvent, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { AI_GENERAL_ANSWER, AI_MARKDOWN_ANSWER, AI_PAGE_IDS } from './helpers/fixtures/ai.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { DOCTOR, NO_PATIENT_READ } from './helpers/fixtures/staff.mjs';

const i18n = await import(JS + 'i18n.js');

await check('AI page sends a general question and renders bubbles, chips, and linked citations', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  assertContains(textOf(document.getElementById('site-nav')), 'AI Assistant', 'nav item missing for patient:read');

  // Suggested questions are plain shortcuts that fill the composer.
  await clickButton(document.getElementById('ai-suggestions'), 'Which patients are on metformin?');
  const input = document.getElementById('ai-question');
  assertEqualLocal(input.value, 'Which patients are on metformin?', 'suggestion did not fill the composer');

  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'AI endpoint not called');
  const body = JSON.parse(askCall.init.body);
  assert(!('patient_id' in body), 'general lookup must not send patient_id');
  assertEqualLocal(body.question, 'Which patients are on metformin?', 'question missing from the request');

  const region = textOf(document.getElementById('ai-response-region'));
  assertContains(region, 'Which patients are on metformin?', 'user question bubble missing');
  assertContains(region, 'One patient is on metformin.', 'answer text missing');
  assert(!region.includes('AI-generated'), 'AI answer must not carry an AI-generated badge');
  assert(
    !region.includes('AI answers may be incomplete or wrong.'),
    'AI answer must not carry the removed caution text',
  );
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelectorAll('.badge--ai').length,
    0,
    'AI answer must not render an AI-generated badge',
  );
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelectorAll('.ai-turn__note').length,
    0,
    'AI answer must not render an AI answer caution',
  );
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelectorAll('.alert').length,
    0,
    'the AI answer surface must not add an alert panel',
  );
  assertContains(region, 'Sources consulted', 'sources label missing');
  assertContains(region, 'search_authorized_patients', 'tool chip missing');
  assertContains(region, 'Records consulted', 'citations label missing');
  assertContains(region, 'Patient record', 'patient citation label missing');
  assertContains(region, 'Ann Test', 'patient citation name missing');
  assertContains(region, 'MRN-0001', 'patient citation MRN missing');
  assertContains(region, 'Prescription', 'prescription citation label missing');
  assertContains(region, 'Metformin', 'prescription citation medication missing');
  assert(!region.includes('Model:'), 'model name must not render');
  assert(!region.includes('model-1'), 'model identifier must not render');

  const hrefs = document.getElementById('ai-response-region').querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('patient.html?id=p1'), 'patient citation link missing');
});

await check('AI Assistant submits a background job and keeps the composer usable', async () => {
  const calls = [];
  const jobs = [];
  const messages = {};
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-bg-1',
          kind: 'assistant',
          status: 'queued',
          patient_id: null,
          thread_id: body.thread_id,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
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
    threads: { items: [], total: 0 },
    threadMessages: messages,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Review the latest potassium result.';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assert(
    calls.some((call) => call.url.endsWith('/ai/jobs') && (call.init.method || 'GET') === 'POST'),
    'background job endpoint not called',
  );
  assert(!calls.some((call) => call.url.includes('/ai/ask')), 'job flow must not call the sync endpoint');
  const pendingRegion = document.getElementById('ai-response-region');
  assert(pendingRegion.querySelector('.ai-background-pending'), 'background pending panel missing');
  assertEqualLocal(pendingRegion.querySelector('.ai-background-pending').getAttribute('aria-label'), 'Consulting the assistant…', 'pending panel accessible label missing');
  assert(!textOf(pendingRegion).includes('working in the background'), 'removed background status copy must not render');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop button must show while the background job is pending');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send button must yield to stop while the background job is pending');
  assertEqualLocal(document.getElementById('ai-question').disabled, false, 'composer input must remain usable');

  const job = jobs[0];
  job.status = 'completed';
  job.answer = 'The latest potassium is 4.1 mmol/L.';
  job.completed_at = new Date().toISOString();
  job.answer_available = true;
  messages[job.thread_id] = {
    items: [
      {
        id: 'm-user',
        role: 'user',
        content: job.question,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: job.created_at,
      },
      {
        id: 'm-assistant',
        role: 'assistant',
        content: job.answer,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: 'stub-model',
        created_at: job.completed_at,
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  };
  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job } });
  await settle();
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'The latest potassium is 4.1 mmol/L.',
    'completed background answer did not render',
  );
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'stop button must hide after the answer');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send button must return after the answer');
});

await check('AI Assistant stop button cancels a pending background job', async () => {
  const calls = [];
  const jobs = [];
  const messages = {};
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-stop-1',
          kind: 'assistant',
          status: 'queued',
          patient_id: null,
          thread_id: body.thread_id,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
    },
    {
      method: 'POST',
      match: '/api/v1/ai/jobs/job-stop-1/cancel',
      response: () => {
        jobs[0].status = 'failed';
        jobs[0].error = { code: 'cancelled', message: 'The AI request was cancelled.' };
        return { status: 200, ok: true, body: jobs[0] };
      },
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
    threads: { items: [], total: 0, limit: 20, offset: 0 },
    threadMessages: messages,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  await clickButton(document.getElementById('ai-suggestions'), 'Which patients are on metformin?');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop must show for a pending job');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send must hide while pending');
  const job = jobs[0];
  await document.getElementById('ai-stop').dispatch('click');
  await settle();

  const cancelCall = calls.find(
    (call) => call.url.endsWith(`/ai/jobs/${job.id}/cancel`)
      && (call.init.method || 'GET') === 'POST',
  );
  assert(cancelCall, 'stop must call the job cancel endpoint');
  const text = textOf(region);
  assertContains(text, 'Which patients are on metformin?', 'stopped question must stay visible');
  assertContains(text, 'Request stopped.', 'stopped note missing');
  assert(!region.querySelector('.ai-background-pending'), 'pending panel must clear after stop');
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'stop must hide after cancellation');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send must return after cancellation');

  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job: jobs[0] } });
  await settle();
  assert(!textOf(region).includes('AI Assistant request failed'),
    'cancelled jobs must not render a failure panel');
});

await check('AI Assistant keeps a pending job when its session is selected and renamed', async () => {
  const calls = [];
  const jobs = [];
  const messages = {};
  const threads = { items: [], total: 0, limit: 20, offset: 0 };
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-rename-1',
          kind: 'assistant',
          status: 'queued',
          patient_id: null,
          thread_id: body.thread_id,
          question: body.question,
          source: body.source,
          created_at: new Date().toISOString(),
          started_at: null,
          completed_at: null,
          acknowledged: false,
          answer_available: false,
          error: null,
        };
        jobs.push(job);
        return { status: 202, ok: true, body: job };
      },
    },
    {
      method: 'GET',
      match: '/api/v1/ai/jobs',
      response: () => ({ items: jobs.slice(), total: jobs.length, limit: 20, offset: 0 }),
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
    threads,
    threadMessages: messages,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  await clickButton(document.getElementById('ai-suggestions'), 'Which patients are on metformin?');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const region = document.getElementById('ai-response-region');
  assert(region.querySelector('.ai-background-pending'), 'pending background state missing');
  assert(!textOf(region).includes('working in the background'), 'removed background status copy must not render');
  const job = jobs[0];
  assert(job && job.thread_id, 'background job thread missing');
  const messageFetches = () => calls.filter(
    (call) => call.url.includes(`/ai/threads/${job.thread_id}/messages`),
  ).length;
  assertEqualLocal(messageFetches(), 0, 'new thread must not fetch messages before selection');

  const list = document.getElementById('ai-history-list');
  const selectButton = list.querySelector('.ai-thread__select');
  assert(selectButton, 'new session row missing from the rail');
  await selectButton.dispatch('click');
  await settle();
  assert(!textOf(region).includes('Loading conversation'), 'selecting the active pending session must not reload it');
  assert(region.querySelector('.ai-background-pending'), 'pending state lost after selecting its session');
  assertEqualLocal(messageFetches(), 0, 'selecting the active pending session must not abort or reload the job');

  const renameButton = list.querySelector('.ai-thread__rename');
  assert(renameButton, 'rename control missing while pending');
  await renameButton.dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'rename dialog must open during a pending job');
  const titleInput = document.getElementById('ai-thread-title-input');
  titleInput.value = 'Renamed while pending';
  await clickButton(dialog, 'Save');
  await settle();
  assertContains(textOf(list), 'Renamed while pending', 'renamed title missing from the rail');
  assert(region.querySelector('.ai-background-pending'), 'renaming must keep the pending job visible');

  job.status = 'completed';
  job.answer = 'The patient on metformin is Ann Test.';
  job.completed_at = new Date().toISOString();
  job.answer_available = true;
  messages[job.thread_id] = {
    items: [
      {
        id: 'msg-pending-user',
        role: 'user',
        content: job.question,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: null,
        created_at: job.created_at,
      },
      {
        id: 'msg-pending-assistant',
        role: 'assistant',
        content: job.answer,
        source: 'typed',
        used_tools: [],
        citations: [],
        model: 'stub-model',
        created_at: job.completed_at,
      },
    ],
    total: 2,
    limit: 100,
    offset: 0,
  };
  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job } });
  await settle();
  assertContains(textOf(region), 'The patient on metformin is Ann Test.', 'answer missing after renaming during generation');
  assert(!region.querySelector('.ai-background-pending'), 'pending state must clear after the completed answer');
});

await check('AI page fills suggestion chips in the active language', async () => {
  i18n.setLanguage('bg');
  try {
    globalThis.fetch = makeFetch({ me: DOCTOR, ai: AI_GENERAL_ANSWER });
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const firstChip = document.getElementById('ai-suggestions').querySelector('button');
    assert(firstChip, 'suggestion chip missing');
    await firstChip.dispatch('click');
    const expected = i18n.t('Which patients have abnormal potassium results?');
    assertEqualLocal(expected, 'Кои пациенти имат резултати за калий извън нормата?', 'Bulgarian suggestion missing');
    assertEqualLocal(document.getElementById('ai-question').value, expected, 'suggestion must fill the composer in Bulgarian');
  } finally {
    i18n.setLanguage('en');
  }
});

await check('AI page keeps record citations plain when the patient is ambiguous', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    ai: {
      ...AI_GENERAL_ANSWER,
      citations: [
        { type: 'patient', id: 'p1' },
        { type: 'patient', id: 'p2' },
        { type: 'lab_result', id: 'LAB-0001' },
      ],
    },
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients have abnormal potassium results?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const hrefs = region.querySelectorAll('a').map((a) => a.getAttribute('href'));
  assert(hrefs.includes('patient.html?id=p1'), 'patient citations must link');
  assert(hrefs.includes('patient.html?id=p2'), 'patient citations must link');
  assert(!hrefs.some((href) => href && href.startsWith('patient.html') && !href.includes('p1') && !href.includes('p2')),
    'record citations must not invent a patient link');
  assertContains(textOf(region), 'Laboratory result', 'record fallback label must still render');
  assert(!textOf(region).includes('LAB-0001'), 'raw citation id must not be visible');
});

await check('AI page shows a calm unavailable state on 503, not a crash', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    ai: { status: 503, code: 'dependency_unavailable', message: 'The LLM is not configured.' },
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Who is on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const text = textOf(region);
  assertContains(text, 'AI assistant unavailable', 'unavailable title missing');
  assertContains(text, 'runs without a language model', 'unavailable explanation missing');
  assertEqualLocal(region.querySelector('.state-panel--error'), null, '503 must not render as an error crash');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must stay usable after 503');
});

await check('AI page rate limits with a retry countdown on 429', async () => {
  globalThis.fetch = makeFetch({
    me: DOCTOR,
    ai: { status: 429, code: 'rate_limited', message: '', retryAfter: 45 },
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Who is on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const text = textOf(region);
  assertContains(text, 'Too many questions', 'rate-limit title missing');
  assertContains(text, '45 seconds', 'retry countdown missing');
  assertEqualLocal(region.querySelector('.state-panel--error'), null, '429 must not render as a crash');
});

await check('AI page shows a loading state and supports stopping the generation', async () => {
  const baseFetch = makeFetch({ me: DOCTOR });
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/ai/ask')) {
      return new Promise((resolve, reject) => {
        if (init.signal) {
          init.signal.addEventListener('abort', () => {
            const error = new Error('The request was aborted.');
            error.name = 'AbortError';
            reject(error);
          });
        }
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients have the most recent lab results?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const pendingAnswer = document.getElementById('ai-response-region');
  assertContains(textOf(pendingAnswer), 'Consulting the assistant', 'loading state missing');
  assert(pendingAnswer.querySelector('.heart-loader__img'), 'the pending answer must show the heart loader');
  assert(pendingAnswer.querySelector('.heart-loader--lg'), 'the answer region takes the lg heart');
  assertEqualLocal(pendingAnswer.querySelector('.ai-avatar'), null, 'loading state must not show the assistant plus avatar');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop button must show while loading');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send button must hide while loading');

  await document.getElementById('ai-stop').dispatch('click');
  await settle();
  assertContains(textOf(document.getElementById('ai-response-region')), 'Request stopped', 'stop outcome missing');
  assertContains(textOf(document.getElementById('ai-status')), 'Request stopped', 'stop not announced');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must re-enable after cancel');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send button must return after cancel');
});

await check('AI page network failure renders the offline banner with retry', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR, ai: new TypeError('Failed to fetch') });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Who is on metformin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assertContains(textOf(document.getElementById('ai-response-region')), 'Backend unreachable', 'error state copy missing');
  const banner = textOf(document.getElementById('global-status'));
  assertContains(banner, 'Backend unreachable', 'global banner missing');
  assertContains(banner, 'Retry', 'retry action missing');
});

await check('AI page is gated without patient:read: nav hidden and denial shown', async () => {
  globalThis.fetch = makeFetch({ me: NO_PATIENT_READ });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const nav = textOf(document.getElementById('site-nav'));
  assert(!nav.includes('AI Assistant'), 'nav item must not render without patient:read');
  assertEqualLocal(document.getElementById('ai-question-form').hidden, true, 'composer must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-suggestions').hidden, true, 'suggestions must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-history').hidden, true, 'conversation rail must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-icon-rail').hidden, true, 'left icon rail must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-history-toggle').hidden, true, 'rail toggle must hide without patient:read');
  assert(document.getElementById('ai-workspace').classList.contains('ai-workspace--no-rail'), 'denied page must use a single column');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'only available to accounts that can view patient data',
    'permission denial note missing',
  );

  // A language switch must preserve the denial, not resurrect the welcome
  // suggestions or the composer for an account without patient:read.
  try {
    i18n.setLanguage('bg');
    i18n.applyLanguage();
    await settle();
    const region = document.getElementById('ai-response-region');
    assertContains(textOf(region), 'AI асистентът е достъпен само', 'Bulgarian denial note missing after language switch');
    assert(!region.querySelector('.ai-suggestions'), 'denied page must not render suggestions after a language switch');
    assertEqualLocal(document.getElementById('ai-question-form').hidden, true, 'composer must stay hidden after a language switch');
  } finally {
    i18n.setLanguage('en');
  }
});

await check('AI page prevents a rapid double submit from creating two threads', async () => {
  const calls = [];
  const threads = { items: [], total: 0, limit: 20, offset: 0 };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: {},
    ai: AI_GENERAL_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients are on metformin?';
  await input.dispatch('input');
  const form = document.getElementById('ai-question-form');
  await Promise.all([form.dispatch('submit'), form.dispatch('submit')]);
  await settle();

  const threadCreates = calls.filter(
    (call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'POST',
  );
  const asks = calls.filter(
    (call) => call.url.endsWith('/ai/ask') && (call.init.method || 'GET') === 'POST',
  );
  assertEqualLocal(threadCreates.length, 1, 'double submit must create exactly one thread');
  assertEqualLocal(asks.length, 1, 'double submit must send exactly one question');
  const region = document.getElementById('ai-response-region');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--user').length, 1, 'double submit must render one user bubble');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--assistant').length, 1, 'double submit must render one answer');
});

await check('AI page renders a Markdown answer as real table/strong/details DOM', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, ai: AI_MARKDOWN_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Кои пациенти имат отклонения в калия?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const answerBody = document.getElementById('ai-response-region').querySelector('.ai-answer');
  assert(answerBody, 'the answer body must render');

  const table = answerBody.querySelector('table');
  assert(table, 'the pipe table must render as a real <table>');
  assertEqualLocal(table.querySelectorAll('thead').length, 1, 'the table needs one head section');
  assertEqualLocal(table.querySelectorAll('tbody').length, 1, 'the table needs one body section');
  assertEqualLocal(
    JSON.stringify(table.querySelectorAll('th').map((th) => th.textContent)),
    JSON.stringify(['Пациент', 'Тест', 'Стойност', 'Флаг']),
    'header cells must render',
  );
  const numericHeads = table.querySelectorAll('th').filter((th) => th.classList.contains('ai-md-num'));
  assertEqualLocal(
    JSON.stringify(numericHeads.map((th) => th.textContent)),
    JSON.stringify(['Стойност']),
    'only the numeric column right-aligns',
  );
  const rows = table.querySelector('tbody').querySelectorAll('tr');
  assertEqualLocal(rows.length, 2, 'both patient rows must render');
  assertEqualLocal(rows[0].querySelectorAll('td')[2].querySelector('strong').textContent, '6.1 mmol/L', 'the numeric result must render bold');

  const bolds = answerBody.querySelectorAll('strong').map((node) => node.textContent);
  assert(bolds.includes('високо ↑'), 'the abnormal flag must render bold');

  assertEqualLocal(answerBody.querySelectorAll('details').length, 0, 'the duplicate raw-ID tail must be omitted');
  const records = document.getElementById('ai-response-region').querySelector('.ai-records');
  assert(records, 'the structured records disclosure must render');
  assert(records.querySelector('summary'), 'the records disclosure needs a summary');
  assertContains(textOf(records), 'Patient record', 'structured citation type missing');
  assert(!textOf(records).includes('5340c8c2'), 'raw record id must not be visible in citations');
  assertContains(textOf(document.getElementById('ai-response-region')), '2-ма пациенти', 'the bold summary must render');
});

await check('AI answer markdown tables get the same keyboard-focusable scroll-region parity', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR, ai: AI_MARKDOWN_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Кои пациенти имат отклонения в калия?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const answerScroller = document.getElementById('ai-response-region').querySelector('.ai-md-table-scroll');
  assert(answerScroller, 'the markdown answer table must render in its scroll container');
  assertEqualLocal(answerScroller.getAttribute('role'), 'region', 'the answer table scroller must be a labelled region');
  assertEqualLocal(answerScroller.getAttribute('tabindex'), '0', 'the answer table scroller must be keyboard/remote focusable');
  assertEqualLocal(answerScroller.getAttribute('aria-label'), 'Data table', 'the answer table scroller must carry a constant accessible name');
});

report();
