// ai conversation render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, report } from './helpers/harness.mjs';
import { bootDom, clickButton, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { AI_GENERAL_ANSWER, AI_PAGE_IDS, THREADS, THREAD_MESSAGES } from './helpers/fixtures/ai.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { DOCTOR } from './helpers/fixtures/staff.mjs';

const i18n = await import(JS + 'i18n.js');

await check('AI page composer sends on Enter and inserts a new line on Shift+Enter', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Which patients are on metformin?';
  await input.dispatch('input');

  // Shift+Enter: the default browser behaviour (a new line) must survive.
  const shiftEvent = {
    key: 'Enter',
    shiftKey: true,
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', shiftEvent);
  await settle();
  assertEqualLocal(shiftEvent.prevented, false, 'Shift+Enter must not be intercepted');
  assertEqualLocal(calls.filter((call) => call.url.includes('/ai/ask')).length, 0, 'Shift+Enter must not send');

  // Enter: intercepted and sends exactly once.
  const enterEvent = {
    key: 'Enter',
    shiftKey: false,
    prevented: false,
    preventDefault() { this.prevented = true; },
  };
  await input.dispatch('keydown', enterEvent);
  await settle();
  assertEqualLocal(enterEvent.prevented, true, 'Enter must be intercepted before a newline is typed');
  const askCalls = calls.filter((call) => call.url.includes('/ai/ask'));
  assertEqualLocal(askCalls.length, 1, 'Enter must send exactly one question');
  assertEqualLocal(JSON.parse(askCalls[0].init.body).question, 'Which patients are on metformin?', 'sent question');
  assertContains(textOf(document.getElementById('ai-response-region')), 'One patient is on metformin.', 'answer missing');
});

await check('AI page loading title follows the Bulgarian interface', async () => {
  try {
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
    i18n.setLanguage('bg');
    i18n.applyLanguage();
    await settle();

    const input = document.getElementById('ai-question');
    input.value = 'Which patients have the most recent lab results?';
    await input.dispatch('input');
    await document.getElementById('ai-question-form').dispatch('submit');
    await settle();
    i18n.applyLanguage();

    const pending = textOf(document.getElementById('ai-response-region'));
    assertContains(pending, 'Асистентът обмисля', 'Bulgarian loading title missing');
    assert(!pending.includes('Consulting the assistant'), 'English loading title leaked into BG');
    await document.getElementById('ai-stop').dispatch('click');
    await settle();
  } finally {
    i18n.setLanguage('en');
  }
});

await check('AI page thread rail selects saved answers, filters, and clears behind a confirm dialog', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads: { ...THREADS, items: THREADS.items.map((item) => ({ ...item })) },
    threadMessages: THREAD_MESSAGES,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  const railItems = list.querySelectorAll('.ai-thread');
  assertEqualLocal(railItems.length, 2, 'both recent threads must render in the rail');
  const railText = textOf(list);
  assertContains(railText, 'What is the latest haemoglobin?', 'newest thread missing');
  assertContains(railText, 'Which patients are on metformin?', 'older thread missing');
  assertContains(railText, 'minutes ago', 'relative timestamp missing');

  const firstButton = list.querySelectorAll('.ai-thread__select')[0];
  await firstButton.dispatch('click');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertContains(textOf(region), 'What is the latest haemoglobin?', 'selected question missing from the main pane');
  assertContains(textOf(region), 'The latest haemoglobin is 13.5 g/dL.', 'selected answer missing');
  assert(!textOf(region).includes('AI-generated'), 'selected thread answer must not carry an AI-generated badge');
  assert(
    !textOf(region).includes('AI answers may be incomplete or wrong.'),
    'selected thread answer must not carry the removed caution text',
  );
  assertEqualLocal(
    region.querySelectorAll('.badge--ai').length,
    0,
    'selected thread answer must not carry an AI-generated badge',
  );
  assertEqualLocal(
    region.querySelectorAll('.ai-turn__note').length,
    0,
    'selected thread answer must not carry an AI answer caution',
  );
  assertContains(textOf(region), 'Records consulted', 'selected citations label missing');
  assertContains(textOf(region), 'Laboratory result', 'selected citation missing');
  assert(!textOf(region).includes('LAB-0001'), 'raw citation id must not be visible');
  assert(region.querySelectorAll('a').map((a) => a.getAttribute('href')).includes('patient.html?id=p1'),
    'patient citations must link to the record');
  const activeButton = list.querySelectorAll('.ai-thread__select')[0];
  assertEqualLocal(activeButton.getAttribute('aria-current'), 'true', 'selected thread must be marked current');
  assert(list.querySelector('.ai-thread.is-active'), 'selected thread must have an active style hook');

  const search = document.getElementById('ai-history-search');
  search.value = 'haemoglobin';
  await search.dispatch('input');
  await settle(320);
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 1, 'search must filter to the matching thread');
  assertContains(textOf(list), 'What is the latest haemoglobin?', 'matching thread missing after search');
  assert(!textOf(list).includes('Which patients are on metformin?'), 'non-matching thread must be filtered out');
  search.value = '';
  await search.dispatch('input');
  await settle(320);
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 2, 'clearing search must restore both threads');

  await document.getElementById('ai-new-conversation').dispatch('click');
  assertEqualLocal(textOf(region), '', 'new chat must leave the transcript empty');
  assertEqualLocal(document.getElementById('ai-suggestions').hidden, false, 'new chat must keep suggestions visible');
  assertEqualLocal(document.getElementById('ai-question').value, '', 'new chat must clear the draft');
  assertEqualLocal(list.querySelectorAll('.ai-thread.is-active').length, 0, 'new chat must clear the selected thread');

  await list.querySelectorAll('.ai-thread__select')[0].dispatch('click');
  await settle();
  await document.getElementById('ai-history-clear').dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog, 'the confirm dialog must open');
  await clickButton(dialog, 'Clear history');
  await settle();
  assert(calls.some((call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'DELETE'),
    'clearing must DELETE the caller thread history');
  assertContains(textOf(list), 'No conversations yet.', 'empty history note missing after clearing');
  assertEqualLocal(textOf(region), '', 'clearing a viewed thread must reset the main pane');
  assertContains(textOf(document.getElementById('ai-history-status')), 'cleared', 'clearing must be announced');
  assertEqualLocal(search.value, '', 'clearing history must reset the search');
});

await check('AI page deletes one thread without clearing the rest', async () => {
  const calls = [];
  const threads = { ...THREADS, items: THREADS.items.map((item) => ({ ...item })) };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: THREAD_MESSAGES,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  assertEqualLocal(list.querySelectorAll('.ai-thread__delete').length, 2, 'each thread must have a delete control');

  await list.querySelectorAll('.ai-thread__select')[0].dispatch('click');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertContains(textOf(region), 'The latest haemoglobin is 13.5 g/dL.', 'selected thread missing before delete');

  await list.querySelectorAll('.ai-thread__delete')[0].dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assert(dialog, 'single-thread delete must ask for confirmation');
  assertContains(textOf(document.getElementById('app-dialog-title')), 'Delete this conversation?', 'delete title missing');
  assertContains(textOf(document.getElementById('app-dialog-body')), 'Other conversations are kept', 'delete safety copy missing');
  await clickButton(dialog, 'Delete conversation');
  await settle();

  const singleDelete = calls.find(
    (call) => /\/ai\/threads\/thread-1$/.test(call.url)
      && (call.init.method || 'GET') === 'DELETE',
  );
  assert(singleDelete, 'deleting one thread must call the single-thread endpoint');
  assert(!calls.some(
    (call) => call.url.endsWith('/ai/threads')
      && (call.init.method || 'GET') === 'DELETE',
  ), 'deleting one thread must not clear all history');

  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 1, 'only the selected thread must be removed');
  assert(!textOf(list).includes('What is the latest haemoglobin?'), 'deleted thread still in rail');
  assertContains(textOf(list), 'Which patients are on metformin?', 'remaining thread must stay');
  assertEqualLocal(textOf(region), '', 'deleting the open thread must reset the main pane');
  assertContains(textOf(document.getElementById('ai-history-status')), 'deleted', 'single delete must be announced');
});

await check('AI page groups conversations by time and requests a server title hint', async () => {
  const calls = [];
  const startToday = new Date();
  startToday.setHours(0, 0, 0, 0);
  const stamp = (offset) => new Date(startToday.getTime() + offset).toISOString();
  const threads = {
    items: [
      { id: 'today-thread', patient_id: null, title: 'Today thread', pinned: false, message_count: 2, created_at: stamp(0), updated_at: stamp(0) },
      { id: 'yesterday-thread', patient_id: null, title: 'Yesterday thread', pinned: false, message_count: 2, created_at: stamp(-3600000), updated_at: stamp(-3600000) },
      { id: 'week-thread', patient_id: null, title: 'Week thread', pinned: false, message_count: 2, created_at: stamp(-3 * 86400000), updated_at: stamp(-3 * 86400000) },
      { id: 'older-thread', patient_id: null, title: 'Older thread', pinned: false, message_count: 2, created_at: stamp(-10 * 86400000), updated_at: stamp(-10 * 86400000) },
    ],
    total: 4,
    limit: 20,
    offset: 0,
  };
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

  const list = document.getElementById('ai-history-list');
  const labels = list.querySelectorAll('.ai-thread-group-label').map((node) => node.textContent);
  assertEqualLocal(JSON.stringify(labels), JSON.stringify(['Today', 'Yesterday', 'Previous 7 days', 'Older']), 'time groups missing or out of order');
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 4, 'grouped list lost conversations');

  // A new chat sends the first question as title_hint; the server persists the concise title.
  const input = document.getElementById('ai-question');
  input.value = 'Which patients have abnormal potassium results?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const createCall = calls.find(
    (call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'POST',
  );
  assert(createCall, 'new conversation thread create missing');
  const createBody = JSON.parse(createCall.init.body);
  assertEqualLocal(createBody.title_hint, 'Which patients have abnormal potassium results?', 'title_hint missing from thread create');
  assert(!('title' in createBody), 'frontend must not send a long manual title');
});

await check('AI page manually renames a conversation and keeps it concise', async () => {
  const calls = [];
  const threads = { ...THREADS, items: THREADS.items.map((item) => ({ ...item })) };
  globalThis.fetch = makeFetch({
    calls,
    me: DOCTOR,
    threads,
    threadMessages: THREAD_MESSAGES,
  });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const list = document.getElementById('ai-history-list');
  const rename = list.querySelector('.ai-thread__rename');
  assert(rename, 'conversation rename control missing');
  await rename.dispatch('click');
  await settle();
  const dialog = document.getElementById('app-dialog');
  assert(dialog && dialog.open, 'rename dialog must open');
  assertContains(textOf(dialog), 'Rename conversation', 'rename title missing');
  const titleInput = document.getElementById('ai-thread-title-input');
  assert(titleInput, 'rename input missing');
  titleInput.value = 'Renal Review';
  await clickButton(dialog, 'Save');
  await settle();

  const patch = calls.find(
    (call) => call.url.endsWith('/ai/threads/thread-1')
      && (call.init.method || 'GET') === 'PATCH',
  );
  assert(patch, 'rename must PATCH the owned thread');
  assertContains(JSON.parse(patch.init.body).title, 'Renal Review', 'renamed title not sent');
  assertContains(textOf(list), 'Renal Review', 'renamed title not rendered');
});

await check('AI page pins and unpins a thread in the sidebar', async () => {
  const calls = [];
  const threads = {
    ...THREADS,
    items: THREADS.items.map((item) => ({ ...item })),
  };
  threads.items[0].pinned = false;
  threads.items[1].pinned = false;
  globalThis.fetch = makeFetch({ calls, me: DOCTOR, threads });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const pinnedList = document.getElementById('ai-pinned-list');
  const recentList = document.getElementById('ai-history-list');
  assertEqualLocal(pinnedList.querySelectorAll('.ai-thread').length, 0, 'pinned section must start empty');
  assertEqualLocal(recentList.querySelectorAll('.ai-thread').length, 2, 'both threads must start in recent');

  await recentList.querySelectorAll('.ai-thread__pin')[0].dispatch('click');
  await settle();
  assertEqualLocal(pinnedList.querySelectorAll('.ai-thread').length, 1, 'pin must move the thread to Pinned');
  assertEqualLocal(recentList.querySelectorAll('.ai-thread').length, 1, 'pinned thread must leave Recent');

  await pinnedList.querySelectorAll('.ai-thread__pin')[0].dispatch('click');
  await settle();
  assertEqualLocal(pinnedList.querySelectorAll('.ai-thread').length, 0, 'unpin must clear Pinned');
  assertEqualLocal(recentList.querySelectorAll('.ai-thread').length, 2, 'unpinned thread must return to Recent');
});

await check('AI page creates a thread for a new chat and deletes it from the rail', async () => {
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
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assert(calls.some(
    (call) => call.url.endsWith('/ai/threads') && (call.init.method || 'GET') === 'POST',
  ), 'first message must create a server-side thread');
  const list = document.getElementById('ai-history-list');
  const deleteButton = list.querySelector('.ai-thread__delete');
  assert(deleteButton, 'new thread must expose a delete control');
  await deleteButton.dispatch('click');
  await clickButton(document.getElementById('app-dialog'), 'Delete conversation');
  await settle();

  assert(calls.some(
    (call) => call.url.endsWith('/ai/threads/thread-new')
      && (call.init.method || 'GET') === 'DELETE',
  ), 'new thread must delete only its own server row');
  assertEqualLocal(list.querySelectorAll('.ai-thread').length, 0, 'deleted thread must leave the rail');
  assertEqualLocal(textOf(document.getElementById('ai-response-region')), '', 'deleted thread must reset the pane');
});

await check('AI page conversation rail opens and closes as a mobile drawer', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  globalThis.matchMedia = (query) => ({
    matches: query === '(max-width: 1180px)',
    media: String(query),
    addEventListener() {},
    removeEventListener() {},
  });
  await freshPage('ai-assistant.js');
  await settle();

  const sidebar = document.getElementById('ai-history');
  const toggle = document.getElementById('ai-history-toggle');
  const backdrop = document.getElementById('ai-rail-backdrop');
  const close = document.getElementById('ai-history-close');
  assertEqualLocal(sidebar.classList.contains('is-open'), false, 'sidebar must start closed');
  assertEqualLocal(backdrop.hidden, true, 'backdrop must start hidden');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'toggle must start collapsed');

  await toggle.dispatch('click');
  assertEqualLocal(sidebar.classList.contains('is-open'), true, 'toggle must open the sidebar');
  assertEqualLocal(backdrop.hidden, false, 'opening the sidebar must show the backdrop');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'toggle must report expanded');

  await close.dispatch('click');
  assertEqualLocal(sidebar.classList.contains('is-open'), false, 'close button must close the sidebar');
  assertEqualLocal(backdrop.hidden, true, 'closing the sidebar must hide the backdrop');

  await toggle.dispatch('click');
  await backdrop.dispatch('click');
  assertEqualLocal(sidebar.classList.contains('is-open'), false, 'backdrop click must close the sidebar');
});

await check('AI page desktop history starts collapsed in a left icon rail and opens from its conversations button', async () => {
  globalThis.fetch = makeFetch({ me: DOCTOR });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const workspace = document.getElementById('ai-workspace');
  const toggle = document.getElementById('ai-history-toggle');
  assert(!document.getElementById('ai-rail-collapse'), 'in-rail Collapse button must be removed');
  assert(!document.getElementById('ai-reading-toggle'), 'extra reading-view control must be removed');
  for (const id of [
    'ai-icon-rail',
    'ai-new-conversation-rail',
    'ai-rail-search',
    'ai-rail-pinned',
    'ai-rail-library',
  ]) {
    assert(document.getElementById(id), `left icon rail control missing: ${id}`);
  }
  assert(workspace.classList.contains('is-rail-collapsed'), 'desktop history must start minimized');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'icon rail conversations button must start collapsed');
  assertContains(toggle.getAttribute('aria-label'), 'Open conversations', 'icon rail toggle label must invite opening');

  await toggle.dispatch('click');
  assert(!workspace.classList.contains('is-rail-collapsed'), 'icon rail conversations button must unfold the history rail');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'true', 'expanded history toggle must report aria-expanded=true');
  assertContains(toggle.getAttribute('aria-label'), 'Close conversations', 'expanded toggle label must invite closing');

  await toggle.dispatch('click');
  assert(workspace.classList.contains('is-rail-collapsed'), 'icon rail conversations button must fold the history rail again');
  assertEqualLocal(toggle.getAttribute('aria-expanded'), 'false', 'folded history toggle must report aria-expanded=false');
});

await check('AI page left icon rail opens search, filters pinned chats, starts a prompt, and resets to a new chat', async () => {
  const threads = {
    ...THREADS,
    items: THREADS.items.map((item) => ({ ...item })),
  };
  threads.items[0].pinned = true;
  threads.items[1].pinned = false;
  globalThis.fetch = makeFetch({ me: DOCTOR, threads });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();

  const workspace = document.getElementById('ai-workspace');
  const search = document.getElementById('ai-history-search');
  await document.getElementById('ai-rail-search').dispatch('click');
  assert(!workspace.classList.contains('is-rail-collapsed'), 'rail search must unfold the history panel');
  assertEqualLocal(document.activeElement, search, 'rail search must focus the conversation search field');

  const pin = document.getElementById('ai-rail-pinned');
  const list = document.getElementById('ai-history-list');
  await pin.dispatch('click');
  assertEqualLocal(pin.getAttribute('aria-pressed'), 'true', 'rail pin button must report the pinned view');
  assertContains(textOf(list), 'What is the latest haemoglobin?', 'pinned conversation missing from pinned view');
  assert(!textOf(list).includes('Which patients are on metformin?'), 'pinned view must hide unpinned conversations');
  assertEqualLocal(document.getElementById('ai-pinned-section').hidden, true, 'pinned view must not duplicate the pinned section');

  await pin.dispatch('click');
  assertEqualLocal(pin.getAttribute('aria-pressed'), 'false', 'rail pin button must return to all conversations');
  assertContains(textOf(list), 'Which patients are on metformin?', 'unpinned conversations must return');

  await document.getElementById('ai-rail-library').dispatch('click');
  const dialog = document.getElementById('app-dialog');
  assertContains(textOf(dialog), 'Prompt library', 'prompt library dialog title missing');
  const starter = dialog.querySelectorAll('button').find((button) => textOf(button).includes('Which patients are on metformin?'));
  assert(starter, 'prompt library starter question missing');
  await starter.dispatch('click');
  assertEqualLocal(
    document.getElementById('ai-question').value,
    'Which patients are on metformin?',
    'prompt library must fill the composer without sending',
  );
  assertEqualLocal(document.activeElement, document.getElementById('ai-question'), 'prompt library must focus the composer');

  await document.getElementById('ai-new-conversation-rail').dispatch('click');
  assertEqualLocal(textOf(document.getElementById('ai-response-region')), '', 'left rail new conversation must reset the transcript');
  assertEqualLocal(document.activeElement, document.getElementById('ai-question'), 'new conversation must focus the composer');
});

report();
