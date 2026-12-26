// ai patient render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, waitFor, report } from './helpers/harness.mjs';
import { JS, bootDom, buttonByText, clickButton, dispatchWindowEvent, freshPage, settle, textOf } from './helpers/dom.mjs';
import { json, makeFetch } from './helpers/fetch.mjs';
import { AI_ANSWER, AI_MARKDOWN_ANSWER, CONVERSATIONS, EMPTY_CONVERSATIONS } from './helpers/fixtures/ai.mjs';
import { ENCOUNTERS, LABS, PATIENT, PRESCRIPTIONS, SUMMARY } from './helpers/fixtures/clinical.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { PATIENT_IDS, PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE } from './helpers/fixtures/patient.mjs';
import { DOCTOR, NO_PATIENT_READ } from './helpers/fixtures/staff.mjs';
import { AI_VOICE_DOCTOR, installAiVoiceMedia, voiceJobRoutes } from './helpers/fixtures/voice.mjs';

const i18n = await import(JS + 'i18n.js');

await check('Prepare Patient Brief deep link opens AI Patient and submits the summary question', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    encounters: ENCOUNTERS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1&brief=1';
  await freshPage('patient.js');
  await settle(40);

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'brief must use the existing AI ask workflow');
  assertEqualLocal(JSON.parse(askCall.init.body).patient_id, 'p1', 'brief must stay on this patient');
  assertContains(JSON.parse(askCall.init.body).question, 'Summarize this patient', 'brief question missing');
});

await check('AI panel renders the answer with tools and citations', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'AI endpoint not called');
  const body = JSON.parse(askCall.init.body);
  assertEqualLocal(body.patient_id, 'p1', 'patient_id missing from the AI request');
  assertEqualLocal(body.question, 'What is the latest haemoglobin?', 'question missing from the AI request');
  assertEqualLocal(input.value, '', 'a sent typed question must clear the AI Patient composer');

  const region = textOf(document.getElementById('ai-response-region'));
  assertContains(region, 'The latest haemoglobin is 13.5 g/dL.', 'answer text missing');
  assertContains(region, 'It is within the recorded reference range.', 'second answer paragraph missing');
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
  assertContains(region, 'get_patient_lab_results', 'tool chip missing');
  assertContains(region, 'Laboratory result', 'citation label missing');
  assert(!region.includes('LAB-0001'), 'raw citation id must not be visible');
  assert(!region.includes('Model:'), 'model name must not render');
  assert(!region.includes('model-1'), 'model identifier must not render');
  assertEqualLocal(
    document.getElementById('ai-response-region').querySelector('.heart-loader__img'),
    null,
    'the rendered answer must replace the heart loader',
  );
});

await check('AI panel shows a calm unavailable state on 503, not a crash', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: { status: 503, code: 'dependency_unavailable', message: 'The LLM is not configured.' },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const text = textOf(region);
  assertContains(text, 'AI Patient unavailable', 'unavailable title missing');
  assertContains(text, 'runs without a language model', 'unavailable explanation missing');
  assertEqualLocal(region.querySelector('.state-panel--error'), null, '503 must not render as an error crash');
  assertEqualLocal(document.getElementById('ai-submit').disabled, false, 'submit must stay usable after 503');
});

await check('AI panel rate limits with a retry countdown on 429', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: { status: 429, code: 'rate_limited', message: '', retryAfter: 45 },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const text = textOf(document.getElementById('ai-response-region'));
  assertContains(text, 'Too many questions', 'rate-limit title missing');
  assertContains(text, '45 seconds', 'retry countdown missing');
  assertEqualLocal(document.getElementById('ai-response-region').querySelector('.state-panel--error'), null, '429 must not render as a crash');
});

await check('AI panel enforces the 2000-character question limit', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  const submit = document.getElementById('ai-submit');
  input.value = 'x'.repeat(2001);
  await input.dispatch('input');
  assertContains(textOf(document.getElementById('ai-question-error')), '2000', 'over-limit error missing');
  assertEqualLocal(submit.disabled, true, 'submit must disable over the limit');
  assertEqualLocal(input.getAttribute('aria-invalid'), 'true', 'textarea must be marked invalid over the limit');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  assertEqualLocal(calls.filter((call) => call.url.includes('/ai/ask')).length, 0, 'no request may be sent over the limit');

  input.value = 'x'.repeat(2000);
  await input.dispatch('input');
  assertEqualLocal(submit.disabled, false, 'submit must enable at exactly 2000 characters');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'request missing at exactly 2000 characters');
  assertEqualLocal(JSON.parse(askCall.init.body).question.length, 2000, 'question length wrong');
});

await check('AI panel shows a loading state and supports stopping the generation', async () => {
  const baseFetch = makeFetch({ patient: PATIENT, summary: SUMMARY, labs: LABS, prescriptions: PRESCRIPTIONS });
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/ai/ask')) {
      // Pending request that rejects with AbortError when the signal aborts,
      // exactly like a real fetch() in the browser.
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
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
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

await check('AI panel is not interactive without permission to view patients', async () => {
  globalThis.fetch = makeFetch({
    me: NO_PATIENT_READ,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  assertEqualLocal(document.getElementById('ai-question-form').hidden, true, 'question form must hide without patient:read');
  assertEqualLocal(document.getElementById('ai-expand-view').hidden, true, 'expand control must hide without patient:read');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'only available to accounts that can view this patient',
    'permission note missing',
  );
});

await check('clinical display vocabulary localizes only in English', async () => {
  const clinical = await import(`${JS}clinical-i18n.js?clinical-test=${Date.now()}`);
  const previousLanguage = i18n.getLanguage();
  try {
    i18n.setLanguage('en');
    assertEqualLocal(clinical.localizeClinicalText('Калий (K)'), 'Potassium (K)', 'lab test translation missing');
    assertEqualLocal(clinical.localizeClinicalText('Амлодипин'), 'Amlodipine', 'medication translation missing');
    assertEqualLocal(clinical.localizeClinicalText('перорално'), 'oral', 'route translation missing');
    assertEqualLocal(clinical.localizeClinicalText('веднъж дневно'), 'once daily', 'frequency translation missing');
    assertEqualLocal(
      clinical.localizeClinicalText('Амбулаторен преглед — контрола на кръвното налягане.'),
      'Outpatient visit — blood pressure review.',
      'encounter summary translation missing',
    );
    assertEqualLocal(
      clinical.localizeClinicalText('Хронична бъбречна болест, стадий 3'),
      'Chronic kidney disease, stage 3',
      'diagnosis translation missing',
    );
    const note = clinical.localizeClinicalText(
      'Бележка за Иван. Оплаквания: умора, световъртеж при изправяне. Оценка: анемия: хемоглобинът е под референтните стойности, вероятно желязодефицитна. Предложен план: повторно изследване на хемоглобин и феритин след 6 седмици; обмисляне на изследвания на желязния статус.',
    );
    assertContains(note, 'Note for Иван.', 'note heading translation missing');
    assertContains(note, 'Symptoms: fatigue, dizziness on standing.', 'note symptoms translation missing');
    assertContains(note, 'Assessment: anemia:', 'note assessment translation missing');
    assertContains(note, 'Proposed plan: repeat hemoglobin and ferritin in 6 weeks', 'note plan translation missing');
    assertEqualLocal(clinical.localizeClinicalText('Free text not in the catalogue'), 'Free text not in the catalogue', 'unknown clinical text must pass through');
    assertContains(
      clinical.localizeClinicalAnswer('**Амлодипин** 10 mg once daily; potassium is high.'),
      '**Amlodipine** 10 mg once daily',
      'English answer copied a Bulgarian medication name',
    );
    assertEqualLocal(
      clinical.localizeClinicalAnswer('Това е български отговор с Амлодипин.'),
      'Това е български отговор с Амлодипин.',
      'Bulgarian answers must not be rewritten as English',
    );
    i18n.setLanguage('bg');
    assertEqualLocal(clinical.localizeClinicalText('Калий (K)'), 'Калий (K)', 'Bulgarian must keep stored clinical text');
  } finally {
    i18n.setLanguage(previousLanguage);
  }
});

await check('AI Patient submits a background job and renders the completed answer', async () => {
  const calls = [];
  const jobs = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-patient-1',
          kind: 'patient',
          status: 'queued',
          patient_id: body.patient_id,
          thread_id: null,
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
      method: 'GET',
      match: '/api/v1/ai/jobs/job-patient-1',
      response: () => ({
        ...jobs[0],
        status: 'completed',
        completed_at: new Date().toISOString(),
        answer_available: true,
        answer: 'The latest haemoglobin is 13.5 g/dL.',
        used_tools: [],
        citations: [],
        model: 'stub-model',
      }),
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
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: EMPTY_CONVERSATIONS,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  assertEqualLocal(
    document.getElementById('ai-quick-suggestions').hidden,
    true,
    'suggestions must start collapsed',
  );
  assert(
    buttonByText(document.getElementById('ai-quick-actions'), 'View suggestions'),
    'View suggestions control missing',
  );

  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  assert(
    calls.some((call) => call.url.endsWith('/ai/jobs') && (call.init.method || 'GET') === 'POST'),
    'AI Patient background job endpoint not called',
  );
  assert(!calls.some((call) => call.url.includes('/ai/ask')), 'AI Patient job flow must not call sync ask');
  assertEqualLocal(input.value, '', 'the AI Patient composer must clear as soon as the job is accepted');
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'AI Patient is working in the background',
    'AI Patient background status missing',
  );
  assertEqualLocal(document.getElementById('ai-stop').hidden, false,
    'AI Patient stop button must show while the background job is pending');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true,
    'AI Patient send button must yield to stop while the background job is pending');

  jobs[0].status = 'completed';
  jobs[0].answer = 'The latest haemoglobin is 13.5 g/dL.';
  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job: jobs[0] } });
  await settle();
  assertContains(
    textOf(document.getElementById('ai-response-region')),
    'The latest haemoglobin is 13.5 g/dL.',
    'AI Patient completed answer missing',
  );
  assertEqualLocal(
    document.getElementById('ai-quick-suggestions').hidden,
    true,
    'completed first answer must keep the quick suggestions collapsed',
  );
  assertEqualLocal(input.value, '', 'the composer must stay empty after the completed answer');
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'AI Patient stop button must hide after the answer');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'AI Patient send button must return after the answer');
});

await check('AI Patient stop button cancels a pending background job', async () => {
  const calls = [];
  const jobs = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/ai/jobs',
      response: ({ body }) => {
        const job = {
          id: 'job-patient-stop-1',
          kind: 'patient',
          status: 'queued',
          patient_id: body.patient_id,
          thread_id: null,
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
      match: '/api/v1/ai/jobs/job-patient-stop-1/cancel',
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
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: EMPTY_CONVERSATIONS,
    routes,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();
  const region = document.getElementById('ai-response-region');
  assertEqualLocal(document.getElementById('ai-stop').hidden, false, 'stop must show for the pending patient job');
  assertEqualLocal(document.getElementById('ai-submit').hidden, true, 'send must hide while the patient job is pending');
  const job = jobs[0];
  await document.getElementById('ai-stop').dispatch('click');
  await settle();

  const cancelCall = calls.find(
    (call) => call.url.endsWith(`/ai/jobs/${job.id}/cancel`)
      && (call.init.method || 'GET') === 'POST',
  );
  assert(cancelCall, 'stop must call the patient job cancel endpoint');
  const text = textOf(region);
  assertContains(text, 'What is the latest haemoglobin?', 'stopped patient question must stay visible');
  assertContains(text, 'Request stopped.', 'stopped note missing');
  assert(!text.includes('working in the background'), 'patient pending panel must clear after stop');
  assertEqualLocal(document.getElementById('ai-stop').hidden, true, 'stop must hide after patient cancellation');
  assertEqualLocal(document.getElementById('ai-submit').hidden, false, 'send must return after patient cancellation');

  dispatchWindowEvent('medicore:ai-job-finished', { detail: { job: jobs[0] } });
  await settle();
  assert(!textOf(region).includes('AI Patient request failed'),
    'cancelled patient jobs must not render a failure panel');
});

await check('legacy payload keys (provenance, disclaimer) are ignored gracefully', async () => {
  // The de-marked contract drops `provenance` from clinical payloads and
  // `disclaimer` from the ask response. A stale backend may still send them
  // (or any other extra keys): rendering must neither crash nor surface them.
  globalThis.fetch = makeFetch({
    patient: { ...PATIENT, provenance: 'legacy-tag', extra_field: 'ignored' },
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: { ...AI_ANSWER, disclaimer: 'OBSOLETE-COPY-MARKER', unused_key: 1 },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const header = textOf(document.getElementById('demographics-region'));
  assert(!header.includes('legacy-tag'), 'a legacy provenance value must never render');
  assertContains(header, 'MRN-0001', 'the patient header must still render');

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = textOf(document.getElementById('ai-response-region'));
  assert(!region.includes('OBSOLETE-COPY-MARKER'), 'a legacy disclaimer key must never render');
  assertContains(region, 'The latest haemoglobin is 13.5 g/dL.', 'the answer must still render');
});

await check('AI panel send button sends and compose is disabled while in flight', async () => {
  const calls = [];
  const baseFetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  let resolveAsk = null;
  globalThis.fetch = async (url, init = {}) => {
    if (url.includes('/ai/ask')) {
      calls.push({ url, init });
      return new Promise((resolve) => {
        resolveAsk = resolve;
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  const send = document.getElementById('ai-submit');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await send.dispatch('click');
  await settle();

  assertEqualLocal(calls.filter((call) => call.url.includes('/ai/ask')).length, 1, 'the send button must ask once');
  assertEqualLocal(input.disabled, true, 'compose must be disabled while the request is in flight');
  assertEqualLocal(send.disabled, true, 'the send button must disable while the request is in flight');

  resolveAsk(json(200, AI_ANSWER));
  await settle();
  assertContains(textOf(document.getElementById('ai-response-region')), '13.5 g/dL', 'answer missing after the send button');
  assertEqualLocal(input.disabled, false, 'compose must re-enable when the request finishes');
  assertEqualLocal(input.value, '', 'a sent typed question must leave the composer empty');
  assertEqualLocal(send.disabled, true, 'the send button stays disabled while the cleared composer is empty');
});

await check('AI Patient voice fills the question box and waits for explicit Send', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-patient',
    status: () => ({
      job_id: 'job-patient',
      status: 'completed',
      transcript: {
        text: 'What is the latest haemoglobin?',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 2.2,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
    routes,
    ai: AI_ANSWER,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();
    await document.getElementById('tab-ai-patient').dispatch('click');
    await settle();

    assertEqualLocal(document.getElementById('ai-voice-language'), null,
      'AI Patient spoken-language selector must be removed');
    const input = document.getElementById('ai-question');
    input.value = 'Existing draft.';
    await input.dispatch('input');

    const orb = document.getElementById('patient-voice-orb');
    const surface = document.getElementById('patient-voice-surface');
    const help = document.getElementById('ai-voice-help');
    assert(orb && surface && help, 'AI Patient voice hosts missing');
    await orb.dispatch('click');
    await settle(30);
    assert(
      document.getElementById('ai-composer-box').classList.contains('is-voice-active'),
      'AI Patient composer must enter voice mode',
    );
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !help.hidden);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'one AI Patient transcription request expected');
    assertEqualLocal(voiceCalls[0].get('language'), 'en', 'AI Patient voice must send the selected language');
    assertEqualLocal(
      input.value,
      'Existing draft. What is the latest haemoglobin?',
      'voice transcript must append to the editable question box',
    );
    assertContains(textOf(help), 'Voice transcript ready', 'voice review note missing');
    assertEqualLocal(document.getElementById('patient-voice-orb').hidden, false,
      'microphone must return after a completed transcription');
    assertEqualLocal(document.getElementById('ai-submit').getAttribute('aria-label'), 'Send voice message',
      'unchanged voice transcript must offer Send voice message');
    assert(!calls.some((call) => call.url.includes('/ai/ask')), 'voice transcript must not auto-send');

    await document.getElementById('ai-submit').dispatch('click');
    await settle();
    const askCall = calls.find((call) => call.url.includes('/ai/ask'));
    assert(askCall, 'AI Patient ask request missing after explicit Send');
    const body = JSON.parse(askCall.init.body);
    assertEqualLocal(body.patient_id, 'p1', 'AI Patient voice send must keep the patient context');
    assertEqualLocal(body.source, 'voice', 'unchanged voice transcript must be sent as voice');
    assertContains(body.question, 'What is the latest haemoglobin?', 'voice transcript missing from the ask');
    const region = document.getElementById('ai-response-region');
    assertContains(textOf(region), 'The latest haemoglobin is 13.5 g/dL.', 'voice answer missing');
    assertEqualLocal(region.querySelectorAll('.chat-bubble__voice').length, 1,
      'the sent voice turn must retain its microphone indicator');
    assertEqualLocal(help.hidden, true, 'voice review note must clear after sending');
  } finally {
    media.restore();
  }
});

await check('AI Patient edited voice transcript is sent as typed text', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-patient-edit',
    status: () => ({
      job_id: 'job-patient-edit',
      status: 'completed',
      transcript: {
        text: 'What is the latest haemoglobin?',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 2.2,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
    routes,
    ai: AI_ANSWER,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
    globalThis.location.search = '?id=p1';
    await freshPage('patient.js');
    await settle();
    await document.getElementById('tab-ai-patient').dispatch('click');
    await settle();

    await document.getElementById('patient-voice-orb').dispatch('click');
    await settle(30);
    await buttonByText(document.getElementById('patient-voice-surface'), 'Stop recording').dispatch('click');
    await waitFor(() => !document.getElementById('ai-voice-help').hidden);
    await settle(30);

    const input = document.getElementById('ai-question');
    input.value = `${input.value} Please explain.`;
    await input.dispatch('input');
    assertEqualLocal(document.getElementById('ai-submit').getAttribute('aria-label'), 'Send as text',
      'edited voice transcript must switch to Send as text');

    await document.getElementById('ai-submit').dispatch('click');
    await settle();
    const askCall = calls.find((call) => call.url.includes('/ai/ask'));
    assert(askCall, 'edited voice question was not sent');
    const body = JSON.parse(askCall.init.body);
    assertEqualLocal(body.source, 'typed', 'edited voice transcript must be sent as typed text');
    assertEqualLocal(
      document.getElementById('ai-response-region').querySelectorAll('.chat-bubble__voice').length,
      0,
      'typed message must not retain a microphone indicator',
    );
  } finally {
    media.restore();
  }
});

await check('AI panel history is filtered to the patient and grows without a reload', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    conversations: CONVERSATIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE, PRINT_BUTTON_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  // Opening the AI Patient tab starts the lazy patient-filtered history request.
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  const historyCall = calls.find((call) => call.url.includes('/ai/conversations'));
  assert(historyCall, 'history endpoint not called');
  assert(historyCall.url.includes('patient_id=p1'), `history must filter by patient: ${historyCall.url}`);

  const list = document.getElementById('ai-history-list');
  assertContains(textOf(list), 'What is the latest haemoglobin?', 'past patient question missing');
  const storedDetail = list.querySelector('.ai-history__detail');
  assert(storedDetail, 'saved history answer detail missing');
  assert(!textOf(storedDetail).includes('AI-generated'), 'saved history answer must not carry an AI-generated badge');
  assert(
    !textOf(storedDetail).includes('AI answers may be incomplete or wrong.'),
    'saved history answer must not carry the removed caution text',
  );
  assertEqualLocal(
    storedDetail.querySelectorAll('.badge--ai').length,
    0,
    'saved history answer must not carry an AI-generated badge',
  );
  assertEqualLocal(
    storedDetail.querySelectorAll('.ai-turn__note').length,
    0,
    'saved history answer must not carry an AI answer caution',
  );
  await storedDetail.parentNode.querySelector('.ai-history__summary').dispatch('click');
  await settle();
  assertEqualLocal(
    storedDetail.parentNode.querySelector('.ai-history__summary').getAttribute('aria-expanded'),
    'true',
    'saved history answer must expand to show its detail',
  );

  const input = document.getElementById('ai-question');
  input.value = 'What changed since the last visit?';
  await input.dispatch('input');
  await document.getElementById('ai-submit').dispatch('click');
  await settle();

  // The new exchange joins the list without any reload or refetch.
  const firstEntry = list.querySelectorAll('.ai-history__item')[0];
  assertContains(textOf(firstEntry), 'What changed since the last visit?', 'new exchange missing from history');
  assertContains(textOf(firstEntry), '13.5 g/dL', 'new answer missing from history');
});

await check('AI panel quick action "Summarize this patient" sends without filling the composer', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const quick = document.getElementById('ai-quick-actions');
  assertContains(textOf(quick), 'Summarize this patient', 'quick action missing');
  assertContains(textOf(quick), 'What are the latest abnormal results?', 'lab suggestion chip missing');
  assertContains(textOf(quick), 'Current medications and proposed plan?', 'medication suggestion chip missing');
  assertContains(textOf(quick), 'What changed since the last visit?', 'change suggestion chip missing');
  assertContains(textOf(quick), 'What recent encounters are recorded?', 'encounter suggestion chip missing');
  assert(quick.querySelector('.ai-quick__suggestions'), 'compact suggestions group missing');
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, true,
    'suggestions must start collapsed');
  const initialToggle = buttonByText(quick, 'View suggestions');
  assert(initialToggle, 'View suggestions control missing before any answer');
  assertEqualLocal(initialToggle.getAttribute('aria-expanded'), 'false',
    'suggestions control must start collapsed');

  await clickButton(quick, 'Summarize this patient');
  await settle();

  const askCall = calls.find((call) => call.url.includes('/ai/ask'));
  assert(askCall, 'the quick action must ask the assistant');
  const body = JSON.parse(askCall.init.body);
  assertEqualLocal(body.patient_id, 'p1', 'quick action must stay patient-scoped');
  assertContains(body.question, 'Summarize this patient', 'quick action must send the canonical summary question');
  assertEqualLocal(
    document.getElementById('ai-question').value,
    '',
    'quick action must not put the internal prompt in the composer',
  );
  assertContains(textOf(document.getElementById('ai-response-region')), '13.5 g/dL', 'quick action answer missing');

  // The suggestion chips stay collapsed behind the disclosure after the first answer.
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, true,
    'suggestions must stay collapsed after the first answer');
  const suggestionsToggle = buttonByText(quick, 'View suggestions');
  assert(suggestionsToggle, 'View suggestions control missing after the first answer');
  await suggestionsToggle.dispatch('click');
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, false,
    'View suggestions must expand on demand');
  assertEqualLocal(suggestionsToggle.getAttribute('aria-expanded'), 'true',
    'expanded control must report aria-expanded=true');
  assertContains(textOf(suggestionsToggle), 'Hide suggestions',
    'expanded control must offer Hide suggestions');

  // Suggestion chips fill the composer without sending (review before send)
  // and fold the list away again to return space to the conversation.
  await clickButton(quick, 'What are the latest abnormal results?');
  assertEqualLocal(
    document.getElementById('ai-question').value,
    'What are the latest abnormal results?',
    'suggestion chip must fill the composer',
  );
  assertEqualLocal(quick.querySelector('.ai-quick__suggestions').hidden, true,
    'picking a suggestion must collapse the suggestions again');
});

await check('AI Patient tab + history render Markdown answers through the safe renderer', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_MARKDOWN_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Има ли отклонения в калия?';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const answerBody = document.getElementById('ai-response-region').querySelector('.ai-answer');
  assert(answerBody, 'the answer body must render');
  assert(answerBody.querySelector('table'), 'the patient answer must render a real table');
  assertEqualLocal(answerBody.querySelectorAll('details').length, 0, 'the duplicate raw-ID tail must be omitted');
  const answerRecords = document.getElementById('ai-response-region').querySelector('.ai-records');
  assert(answerRecords, 'the patient answer must render the structured records disclosure');
  assertContains(textOf(answerRecords), 'Patient record', 'patient citation label missing');
  assert(!textOf(answerRecords).includes('5340c8c2'), 'raw record id must not be visible in citations');

  // The same Markdown answer in the conversation history (ai-history.js).
  const historyList = document.getElementById('ai-history-list');
  const historyAnswer = historyList.querySelector('.ai-answer');
  assert(historyAnswer, 'the history entry must render the answer body');
  assert(historyAnswer.querySelector('table'), 'the history entry must render the table');
  const historyRecords = historyList.querySelector('.ai-records');
  assert(historyRecords, 'the history entry must render the structured records disclosure');
  assert(!textOf(historyRecords).includes('5340c8c2'), 'raw record id must not be visible in history citations');
});

await check('AI Patient appends consecutive turns and follows the conversation bottom', async () => {
  let askCount = 0;
  const baseFetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/ai/ask')) {
      askCount += 1;
      return json(200, {
        ...AI_ANSWER,
        answer: `Answer ${askCount}: the recorded haemoglobin is 13.5 g/dL.`,
        citations: [{ type: 'patient', id: 'p1' }],
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const scroller = document.getElementById('ai-chat-scroll');
  scroller.scrollHeight = 1000;
  scroller.clientHeight = 300;
  scroller.scrollTop = 700;
  const input = document.getElementById('ai-question');

  input.value = 'First patient question';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  input.value = 'Second patient question';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--user').length, 2, 'both user turns must remain');
  assertEqualLocal(region.querySelectorAll('.chat-bubble--assistant').length, 2, 'both assistant turns must remain');
  assertContains(textOf(region), 'Answer 1', 'the first answer must not be replaced');
  assertContains(textOf(region), 'Answer 2', 'the second answer missing');
  assertEqualLocal(document.getElementById('ai-history-list').querySelectorAll('.ai-history__item').length, 2,
    'both exchanges must join the patient history');
  assertEqualLocal(document.getElementById('ai-history-count').textContent, '2', 'history count must stay in sync');
  assert(scroller.scrollToCalls.length >= 2, 'sending must follow the conversation bottom');
  assertEqualLocal(scroller.scrollToCalls[scroller.scrollToCalls.length - 1].top, 1000,
    'the conversation must scroll to its latest turn');
});

await check('AI Patient records are grouped, labelled from authorized data, and collapsible', async () => {
  const citations = [
    { type: 'patient', id: 'p1' },
    { type: 'encounter', id: 'e1' },
    { type: 'lab_result', id: 'l1' },
    { type: 'prescription', id: 'rx1' },
    { type: 'lab_result', id: 'unknown-lab' },
  ];
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: {
      ...AI_ANSWER,
      answer: 'The recorded haemoglobin is 13.5 g/dL. Amoxicillin is active.',
      used_tools: ['get_patient_summary', 'get_patient_lab_results', 'get_recent_prescriptions'],
      citations,
    },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  // Load the lab and prescription metadata the page is already authorized to read.
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  await document.getElementById('tab-prescriptions').dispatch('click');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Summarize the latest results and medications.';
  await input.dispatch('input');
  await document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = document.getElementById('ai-response-region');
  const sources = region.querySelector('.ai-sources');
  const records = region.querySelector('.ai-records');
  assert(sources, 'tool sources block missing');
  assert(records, 'records disclosure missing');
  assertContains(textOf(sources), 'get_patient_lab_results', 'tool chip missing');
  assertEqualLocal(records.open, false, 'a long record list starts collapsed');
  assertContains(textOf(records), 'Records consulted', 'records summary missing');
  assertContains(textOf(records), '5 records', 'record count missing');

  const groups = records.querySelectorAll('.ai-records__group-title').map((node) => node.textContent);
  for (const expected of ['Patient records', 'Encounters', 'Laboratory results', 'Prescriptions']) {
    assert(groups.includes(expected), `missing record group: ${expected}`);
  }
  const recordsText = textOf(records);
  assertContains(recordsText, 'Ann Test', 'patient metadata missing');
  assertContains(recordsText, 'Haemoglobin', 'lab metadata missing');
  assertContains(recordsText, 'Amoxicillin', 'prescription metadata missing');
  for (const raw of ['p1', 'e1', 'l1', 'rx1', 'unknown-lab']) {
    assert(!recordsText.includes(raw), `raw record id leaked: ${raw}`);
  }

  const hrefs = records.querySelectorAll('a').map((node) => node.getAttribute('href'));
  for (const expected of ['#patient-heading', '#tab-encounters', '#tab-labs', '#tab-prescriptions']) {
    assert(hrefs.includes(expected), `missing authorized destination: ${expected}`);
  }
  const tabHrefs = records.querySelectorAll('a')
    .map((node) => node.getAttribute('data-patient-tab'))
    .filter(Boolean);
  for (const expected of ['tab-encounters', 'tab-labs', 'tab-prescriptions']) {
    assert(tabHrefs.includes(expected), `record link must activate ${expected}`);
  }

  i18n.setLanguage('bg');
  try {
    i18n.applyLanguage(records);
    const localized = textOf(records);
    assertContains(localized, 'Прегледани записи', 'records summary not translated');
    assertContains(localized, 'Пациентски записи', 'patient group not translated');
    assertContains(localized, 'Лабораторни резултати', 'lab group not translated');
    assertContains(localized, 'Ann Test', 'patient metadata must not be translated');
  } finally {
    i18n.setLanguage('en');
    i18n.applyLanguage(records);
  }
});

await check('AI Patient preserves conversation scroll across patient tabs', async () => {
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Keep my place';
  await input.dispatch('input');
  document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const scroller = document.getElementById('ai-chat-scroll');
  scroller.scrollHeight = 1200;
  scroller.clientHeight = 300;
  scroller.scrollTop = 120;
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();
  assertEqualLocal(scroller.scrollTop, 120, 'tab switching must preserve the conversation scroll');
});

await check('AI Patient does not force the reader to the bottom after scrolling up', async () => {
  const baseFetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  let releaseAnswer = null;
  globalThis.fetch = async (url, init = {}) => {
    if (String(url).includes('/ai/ask')) {
      return new Promise((resolve) => {
        releaseAnswer = () => resolve(json(200, {
          ...AI_ANSWER,
          answer: `Long answer. ${'Clinical detail. '.repeat(80)}`,
          citations: [{ type: 'patient', id: 'p1' }],
        }));
      });
    }
    return baseFetch(url, init);
  };
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Read earlier content while waiting';
  await input.dispatch('input');
  document.getElementById('ai-question-form').dispatch('submit');
  await waitFor(() => typeof releaseAnswer === 'function');

  const scroller = document.getElementById('ai-chat-scroll');
  scroller.scrollHeight = 1600;
  scroller.clientHeight = 300;
  scroller.scrollTop = 0;
  scroller.dispatch('scroll');
  releaseAnswer();
  await settle(40);

  assertEqualLocal(scroller.scrollTop, 0, 'a long answer must not yank a reader who scrolled upward');
  assertContains(textOf(document.getElementById('ai-response-region')), 'Long answer.', 'answer missing after scroll test');
});

await check('AI Patient re-renders citation dates in the active locale', async () => {
  i18n.setLanguage('bg');
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: {
      ...AI_ANSWER,
      citations: [
        { type: 'patient', id: 'p1' },
        { type: 'encounter', id: 'e1' },
        { type: 'lab_result', id: 'l1' },
      ],
    },
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  await document.getElementById('tab-ai-patient').dispatch('click');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'Покажи датите';
  await input.dispatch('input');
  document.getElementById('ai-question-form').dispatch('submit');
  await settle();

  const region = () => textOf(document.getElementById('ai-response-region'));
  assertContains(region(), '2026 г.', 'Bulgarian citation date missing');
  i18n.setLanguage('en');
  await settle(40);
  assert(!region().includes('2026 г.'), 'Bulgarian date must not remain after switching to English');
  assertContains(region(), '2026', 'English citation date missing');
  assertContains(region(), 'Атанас'.repeat(0) + 'Ann Test', 'clinical patient name must survive re-render');
  i18n.setLanguage('bg');
  await settle(40);
  assertContains(region(), '2026 г.', 'Bulgarian date must return after switching back');
  i18n.setLanguage('en');
  await settle(40);
});

await check('AI Patient can dynamically expand and restore the reading view', async () => {
  i18n.setLanguage('en');
  globalThis.fetch = makeFetch({
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS, ...PATIENT_TAB_FIXTURE]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const button = document.getElementById('ai-expand-view');
  assert(button, 'expand-view control missing');
  assertEqualLocal(button.getAttribute('aria-pressed'), 'false', 'view must start collapsed');
  assertEqualLocal(button.getAttribute('aria-label'), 'Expand view', 'expand label missing');

  await button.dispatch('click');
  await settle();
  assertEqualLocal(document.body.classList.contains('ai-patient-view-expanded'), true,
    'expand must add the focused-view class');
  assertEqualLocal(button.getAttribute('aria-pressed'), 'true', 'expand must update aria-pressed');
  assertEqualLocal(button.querySelector('.ai-patient-expand__label').textContent, 'Collapse view',
    'expanded label must switch to Collapse view');

  await button.dispatch('click');
  await settle();
  assertEqualLocal(document.body.classList.contains('ai-patient-view-expanded'), false,
    'collapse must remove the focused-view class');
  assertEqualLocal(button.getAttribute('aria-pressed'), 'false', 'collapse must reset aria-pressed');

  await button.dispatch('click');
  await settle();
  await document.getElementById('tab-labs').dispatch('click');
  await settle();
  assertEqualLocal(document.body.classList.contains('ai-patient-view-expanded'), false,
    'changing patient tabs must leave the focused AI view');
});

await check('AI asks carry an Idempotency-Key with a fresh value per request', async () => {
  const calls = [];
  globalThis.fetch = makeFetch({
    calls,
    patient: PATIENT,
    summary: SUMMARY,
    labs: LABS,
    prescriptions: PRESCRIPTIONS,
    ai: AI_ANSWER,
  });
  const document = bootDom([...CHROME_IDS, ...PATIENT_IDS]);
  globalThis.location.search = '?id=p1';
  await freshPage('patient.js');
  await settle();

  const input = document.getElementById('ai-question');
  input.value = 'What is the latest haemoglobin?';
  await input.dispatch('input');
  await document.getElementById('ai-submit').dispatch('click');
  await settle();

  input.value = 'And the potassium?';
  await input.dispatch('input');
  await document.getElementById('ai-submit').dispatch('click');
  await settle();

  const askCalls = calls.filter((call) => call.url.includes('/ai/ask'));
  assertEqualLocal(askCalls.length, 2, 'two asks expected');
  const keys = askCalls.map((call) => call.init.headers['Idempotency-Key']);
  for (const key of keys) {
    assert(typeof key === 'string' && key.length > 0, 'every mutating call must carry an Idempotency-Key');
  }
  assert(keys[0] !== keys[1], 'each NEW request must get a fresh key');
  assert(!JSON.stringify(keys).includes('haemoglobin'), 'the key must never encode clinical data');
});

report();
