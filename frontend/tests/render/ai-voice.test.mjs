// ai voice render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, waitFor, report } from './helpers/harness.mjs';
import { bootDom, buttonByText, clickButton, freshPage, settle, textOf, JS } from './helpers/dom.mjs';
import { json, makeFetch } from './helpers/fetch.mjs';
import { AI_GENERAL_ANSWER, AI_PAGE_IDS } from './helpers/fixtures/ai.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { PATIENT_NURSE } from './helpers/fixtures/staff.mjs';
import { AI_VOICE_DOCTOR, installAiVoiceMedia, voiceJobRoutes } from './helpers/fixtures/voice.mjs';

const i18n = await import(JS + 'i18n.js');

await check('AI Assistant records into the integrated composer and waits for explicit voice Send', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-main',
    status: () => ({
      job_id: 'job-main',
      status: 'completed',
      transcript: {
        text: 'Which patients are on metformin?',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 2.4,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, routes, ai: AI_GENERAL_ANSWER });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();

    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const previewHost = document.getElementById('ai-voice-preview');
    const box = document.getElementById('ai-composer-box');
    const actions = document.getElementById('ai-composer-actions');
    const input = document.getElementById('ai-question');
    assert(orb && surface && previewHost && box && actions, 'integrated voice composer hosts missing');
    assertEqualLocal(document.getElementById('ai-voice-language'), null, 'spoken-language selector must be removed');
    assertEqualLocal(document.getElementById('ai-voice-button').hidden, false, 'microphone must be visible for appointment:write');
    assertEqualLocal(previewHost.hidden, true, 'preview must start hidden');
    assertEqualLocal(box.classList.contains('is-voice-active'), false, 'composer must start in text mode');

    input.value = 'Existing draft.';
    await input.dispatch('input');
    await orb.dispatch('click');
    await settle(30);

    assertEqualLocal(box.classList.contains('is-voice-active'), true, 'composer must enter voice mode');
    assertEqualLocal(actions.hidden, true, 'ordinary send actions must be replaced');
    assertEqualLocal(input.hidden, true, 'ordinary textarea must be replaced during recording');
    assertEqualLocal(surface.hidden, false, 'voice surface must fill the composer');
    assertContains(textOf(surface), 'Recording', 'recording hierarchy missing');
    assertContains(textOf(surface), 'Stop recording', 'large stop control missing');
    assertContains(textOf(surface), 'Cancel recording', 'cancel control missing');
    assertEqualLocal(input.value, 'Existing draft.', 'recording must not touch the text draft');
    assert(buttonByText(surface, 'Stop recording'), 'stop control not found');

    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !previewHost.hidden);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'one transcription request expected');
    assertEqualLocal(voiceCalls[0].get('language'), 'en', 'AI voice must send the selected EN language without auto-detection');
    assert(voiceCalls[0].get('file') instanceof Blob, 'audio blob missing from transcription request');
    assertEqualLocal(surface.hidden, true, 'processing surface must hide after transcription');
    assertEqualLocal(previewHost.hidden, false, 'voice preview must appear');
    const preview = previewHost.querySelector('.ai-voice-preview');
    assert(preview, 'voice preview markup missing');
    assertContains(textOf(preview), 'Voice message ready', 'preview heading missing');
    assertContains(textOf(preview), 'Send voice message', 'send voice message action missing');
    assert(!textOf(preview).includes('Edit text'), 'the separate Edit text toggle must be removed');
    const transcript = document.getElementById('ai-voice-transcript');
    assert(transcript, 'editable transcript missing');
    assertEqualLocal(transcript.value, 'Which patients are on metformin?', 'transcript preview missing');
    assert(!transcript.readOnly, 'transcript must be directly editable');
    assertEqualLocal(transcript.hidden, false, 'editable transcript must be visible');
    assertEqualLocal(transcript.getAttribute('data-no-i18n'), '', 'transcript must opt out of UI translation');
    assertEqualLocal(transcript.getAttribute('lang'), 'en', 'transcript language metadata missing');
    assertContains(textOf(preview), 'Duration 00:02', 'recording duration missing');
    assertContains(textOf(preview), 'Language English', 'detected language missing');
    const markNames = performance.getEntriesByType('mark').map((entry) => entry.name);
    for (const name of [
      'voice:recording-start',
      'voice:recording-stop',
      'voice:upload-start',
      'voice:upload-complete',
      'voice:transcription-ready',
      'voice:preview-ready',
    ]) {
      assert(markNames.includes(name), `voice timing mark missing: ${name}`);
    }
    const measureNames = performance.getEntriesByType('measure').map((entry) => entry.name);
    for (const name of ['voice:upload', 'voice:transcription-wait', 'voice:stop-to-preview']) {
      assert(measureNames.includes(name), `voice timing measure missing: ${name}`);
    }
    const uploadMark = performance.getEntriesByName('voice:upload-start').at(-1);
    assert(uploadMark && uploadMark.detail, 'upload timing detail missing');
    assert(uploadMark.detail.bytes > 0, 'upload blob size missing from timing detail');
    assert(String(uploadMark.detail.mime).startsWith('audio/'), 'upload MIME missing from timing detail');
    assertEqualLocal(input.value, 'Existing draft.', 'voice transcript must not enter the ordinary composer');

    transcript.value = '';
    await transcript.dispatch('input');
    await document.getElementById('ai-voice-send').dispatch('click');
    await settle(20);
    assert(!calls.some((call) => call.url.includes('/ai/ask')), 'empty voice message must not submit');
    assertContains(textOf(preview), 'Enter or edit a voice message', 'empty preview validation missing');
    assertEqualLocal(previewHost.hidden, false, 'empty preview must stay open');

    transcript.value = 'Which patients are on metformin? Please.';
    await transcript.dispatch('input');
    assertContains(
      textOf(preview),
      `${transcript.value.length} / 2000 characters`,
      'live transcript counter missing',
    );
    assertContains(textOf(preview), 'Send as text', 'edited transcript must switch the send action to text');
    await clickButton(preview, 'Send as text');
    await settle(100);

    const askCall = calls.find((call) => call.url.includes('/ai/ask'));
    assert(askCall, 'AI ask request missing');
    const askBody = JSON.parse(askCall.init.body);
    assertEqualLocal(askBody.question, 'Which patients are on metformin? Please.', 'edited voice transcript was not submitted');
    assertEqualLocal(askBody.source, 'typed', 'edited transcript must be sent as a text message');
    const region = document.getElementById('ai-response-region');
    const userBubble = region.querySelector('.chat-bubble--user');
    const questionNode = userBubble && userBubble.querySelector('.chat-bubble__question');
    assert(questionNode, 'text user bubble missing');
    assert(!textOf(userBubble).includes('Voice message'), 'edited transcript must not carry a voice badge');
    assert(!textOf(userBubble).includes('00:02'), 'edited transcript must not carry voice duration');
    assertEqualLocal(questionNode.getAttribute('data-no-i18n'), '', 'sent transcript must not be translated');
    assertEqualLocal(questionNode.getAttribute('lang'), null, 'edited text message must not carry voice language metadata');
    assertContains(textOf(region), 'Which patients are on metformin? Please.', 'text user bubble missing');
    assertContains(textOf(region), 'One patient is on metformin.', 'answer missing');
    assertEqualLocal(previewHost.hidden, true, 'preview must clear after submission');
    assertEqualLocal(box.classList.contains('is-voice-active'), false, 'composer must return to text mode');
    assertEqualLocal(input.hidden, false, 'ordinary textarea must return');
    assertEqualLocal(input.value, 'Existing draft.', 'typed draft must remain independent');
  } finally {
    media.restore();
  }
});

await check('AI voice language follows the interface language automatically', async () => {
  const calls = [];
  const voiceCalls = [];
  const routes = voiceJobRoutes({
    voiceCalls,
    jobId: 'job-language',
    status: () => ({
      job_id: 'job-language',
      status: 'completed',
      transcript: {
        text: 'Проверка на езика.',
        language: 'bg',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 1.1,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, routes, ai: AI_GENERAL_ANSWER });
  const media = installAiVoiceMedia();
  const previousLanguage = i18n.getLanguage();
  i18n.setLanguage('bg');
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    assertEqualLocal(document.getElementById('ai-voice-language'), null,
      'spoken-language selector must be removed from the composer');
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const previewHost = document.getElementById('ai-voice-preview');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Спри записа').dispatch('click');
    await waitFor(() => !previewHost.hidden);
    await settle(30);

    assertEqualLocal(voiceCalls.length, 1, 'one transcription request expected');
    assertEqualLocal(voiceCalls[0].get('language'), 'bg',
      'voice transcription must follow the active BG interface language');
    assertContains(textOf(previewHost), 'Език', 'detected language label missing');
    assertContains(textOf(previewHost), 'Български', 'detected language value missing');
  } finally {
    i18n.setLanguage(previousLanguage);
    media.restore();
  }
});

await check('AI Assistant voice Send is explicit and duplicate-safe', async () => {
  const calls = [];
  const routes = voiceJobRoutes({
    jobId: 'job-duplicate',
    status: () => ({
      job_id: 'job-duplicate',
      status: 'completed',
      transcript: { text: 'Voice question.', language: 'en', model: 'large-v3-turbo-q8_0' },
      error: null,
    }),
  });
  const baseFetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, routes, ai: AI_GENERAL_ANSWER });
  let askCalls = 0;
  let askBody = null;
  let resolveAsk = null;
  globalThis.fetch = (url, init = {}) => {
    if (String(url).includes('/ai/ask')) {
      askCalls += 1;
      askBody = JSON.parse(init.body);
      return new Promise((resolve) => {
        resolveAsk = () => resolve(json(200, AI_GENERAL_ANSWER));
      });
    }
    return baseFetch(url, init);
  };
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const preview = document.getElementById('ai-voice-preview');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !preview.hidden);
    await settle(30);
    const send = buttonByText(preview, 'Send voice message');
    assert(send, 'send voice message button missing');
    const first = send.dispatch('click');
    try {
      await waitFor(() => askCalls === 1);
      await send.dispatch('click');
      await settle(20);
      assertEqualLocal(askCalls, 1, 'duplicate voice submission must call the AI endpoint once');
    } finally {
      if (resolveAsk) resolveAsk();
      await first.catch(() => {});
    }
    await settle(40);
    const region = document.getElementById('ai-response-region');
    assertEqualLocal(askBody.source, 'voice', 'unchanged transcript must be sent as a voice message');
    assertEqualLocal(region.querySelectorAll('.chat-bubble__voice').length, 1, 'one voice-origin message expected');
    assertEqualLocal(preview.hidden, true, 'preview must stay cleared after duplicate click');
  } finally {
    media.restore();
  }
});

await check('AI Assistant no-speech error can be dismissed and typed into again', async () => {
  const calls = [];
  const routes = voiceJobRoutes({
    jobId: 'job-no-speech',
    status: () => ({
      job_id: 'job-no-speech',
      status: 'completed',
      transcript: { text: '', language: 'en', model: 'base-q5_1', duration_seconds: 1.1 },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    routes,
    ai: AI_GENERAL_ANSWER,
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();

    const input = document.getElementById('ai-question');
    const surface = document.getElementById('ai-voice-surface');
    const orb = document.getElementById('ai-voice-orb');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('No speech detected'));
    await settle(50);

    assertContains(textOf(surface), 'No speech detected', 'no-speech error missing');
    assertEqualLocal(input.hidden, true, 'no-speech error must not leave the textarea visible');
    const recordAgain = buttonByText(surface, 'Record again');
    const retry = buttonByText(surface, 'Retry transcription');
    assert(recordAgain && !recordAgain.hidden, 'no-speech must offer Record again');
    assert(!retry || retry.hidden, 'no-speech must not offer Retry transcription');

    await clickButton(surface, 'Cancel');
    await settle();
    assertEqualLocal(surface.hidden, true, 'canceling the no-speech error must hide it');
    assertEqualLocal(input.hidden, false, 'canceling the no-speech error must restore the textarea');
    assertEqualLocal(document.getElementById('ai-composer-actions').hidden, false, 'canceling the no-speech error must restore actions');

    input.value = 'Typed after the error.';
    await input.dispatch('input');
    await document.getElementById('ai-question-form').dispatch('submit');
    await settle();
    assert(calls.some((call) => call.url.includes('/ai/ask')), 'typing and sending after the error must work');
  } finally {
    media.restore();
  }
});

await check('AI Assistant keeps a failed voice transcript in the preview and preserves the typed draft', async () => {
  const calls = [];
  const routes = voiceJobRoutes({
    jobId: 'job-failed',
    status: () => ({
      job_id: 'job-failed',
      status: 'completed',
      transcript: {
        text: 'Voice question that failed to send.',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 1.7,
      },
      error: null,
    }),
  });
  globalThis.fetch = makeFetch({
    me: AI_VOICE_DOCTOR,
    calls,
    routes,
    ai: { status: 503, code: 'dependency_unavailable', message: 'The AI assistant is unavailable.' },
  });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();

    const input = document.getElementById('ai-question');
    input.value = 'Existing draft.';
    await input.dispatch('input');
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const previewHost = document.getElementById('ai-voice-preview');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !previewHost.hidden);
    await settle(30);
    const preview = previewHost.querySelector('.ai-voice-preview');
    await clickButton(preview, 'Send voice message');
    await settle(120);

    const region = document.getElementById('ai-response-region');
    assertContains(textOf(region), 'AI assistant unavailable', 'failed voice send must show the inline error');
    assertEqualLocal(region.querySelectorAll('.chat-bubble__voice').length, 0, 'failed send must not leave an optimistic voice bubble');
    assertEqualLocal(previewHost.hidden, false, 'failed send must reopen the voice preview');
    assertEqualLocal(document.getElementById('ai-voice-transcript').value, 'Voice question that failed to send.', 'failed transcript must remain available');
    assertContains(textOf(preview), 'Send voice message', 'failed preview must allow a retry');
    const retry = buttonByText(preview, 'Send voice message');
    assertEqualLocal(retry.disabled, false, 'retry must be enabled after the request settles');
    assertEqualLocal(input.value, 'Existing draft.', 'failed voice send must not overwrite the typed draft');
    assertEqualLocal(input.hidden, true, 'failed preview must own the composer instead of showing the textarea');
    assertEqualLocal(document.getElementById('ai-composer-actions').hidden, true, 'failed preview must hide the normal actions');

    await clickButton(preview, 'Cancel');
    await settle();
    assertEqualLocal(previewHost.hidden, true, 'canceling the failed preview must hide it');
    assertEqualLocal(input.hidden, false, 'canceling the failed preview must restore the textarea');
    assertEqualLocal(document.getElementById('ai-composer-actions').hidden, false, 'canceling the failed preview must restore the actions');
    assertEqualLocal(input.value, 'Existing draft.', 'canceling the failed preview must preserve the typed draft');
  } finally {
    media.restore();
  }
});

await check('AI Assistant discards a late transcription after the conversation changes', async () => {
  const calls = [];
  let resolveStatus;
  const statusResponse = new Promise((resolve) => {
    resolveStatus = () => resolve(json(200, {
      job_id: 'job-stale',
      status: 'completed',
      transcript: {
        text: 'Late transcript that must not appear.',
        language: 'en',
        model: 'large-v3-turbo-q8_0',
        duration_seconds: 1.2,
      },
      error: null,
    }));
  });
  let jobDeleted = false;
  const baseFetch = makeFetch({ me: AI_VOICE_DOCTOR, calls, ai: AI_GENERAL_ANSWER });
  globalThis.fetch = async (url, init = {}) => {
    const method = (init.method || 'GET').toUpperCase();
    const path = String(url).split('?')[0];
    if (path.endsWith('/voice/transcriptions/jobs') && method === 'POST') {
      return json(202, { job_id: 'job-stale', status: 'queued', poll_after_ms: 100 });
    }
    if (path.endsWith('/voice/transcriptions/jobs/job-stale') && method === 'GET') {
      return statusResponse;
    }
    if (path.endsWith('/voice/transcriptions/jobs/job-stale') && method === 'DELETE') {
      jobDeleted = true;
      return json(204, null);
    }
    return baseFetch(url, init);
  };
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const preview = document.getElementById('ai-voice-preview');
    const input = document.getElementById('ai-question');
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await settle(60);
    assertEqualLocal(surface.dataset.state, 'processing', 'processing state missing');
    assertContains(textOf(surface), 'Transcribing voice message', 'transcribing label missing');

    await document.getElementById('ai-new-conversation').dispatch('click');
    await settle(20);
    assertEqualLocal(input.value, '', 'new conversation must clear the composer');
    assertEqualLocal(preview.hidden, true, 'conversation change must clear the voice preview');
    assertEqualLocal(jobDeleted, true, 'conversation change must cancel the remote transcription job');
    resolveStatus();
    await settle(80);
    assertEqualLocal(preview.hidden, true, 'late transcript must not open a preview');
    assertEqualLocal(input.value, '', 'late transcript must not enter the new conversation');
    assertEqualLocal(orb.getAttribute('aria-pressed'), 'false', 'late response must leave the microphone idle');
  } finally {
    media.restore();
  }
});

await check('AI Assistant handles empty transcriptions with Record again and service failures with retry', async () => {
  let mode = 'empty';
  const routes = voiceJobRoutes({
    jobId: 'job-mode',
    status: () => {
      if (mode === 'empty') {
        return {
          job_id: 'job-mode',
          status: 'completed',
          transcript: { text: '', language: 'en', model: 'large-v3-turbo-q8_0', duration_seconds: 1.0 },
          error: null,
        };
      }
      if (mode === 'unavailable') {
        return {
          job_id: 'job-mode',
          status: 'failed',
          transcript: null,
          error: { code: 'dependency_unavailable', message: 'Speech service unavailable.' },
        };
      }
      if (mode === 'rate') {
        return {
          job_id: 'job-mode',
          status: 'failed',
          transcript: null,
          error: { code: 'rate_limited', message: 'Too many transcription requests.', retry_after: 7 },
        };
      }
      return {
        job_id: 'job-mode',
        status: 'completed',
        transcript: { text: 'Recovered transcript.', language: 'en', model: 'large-v3-turbo-q8_0', duration_seconds: 1.0 },
        error: null,
      };
    },
  });
  globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, routes, ai: AI_GENERAL_ANSWER });
  const media = installAiVoiceMedia();
  try {
    const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
    await freshPage('ai-assistant.js');
    await settle();
    const orb = document.getElementById('ai-voice-orb');
    const surface = document.getElementById('ai-voice-surface');
    const preview = document.getElementById('ai-voice-preview');
    const input = document.getElementById('ai-question');

    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('No speech detected'));
    assertContains(textOf(surface), 'No speech detected', 'empty transcription error missing');
    assertEqualLocal(input.value, '', 'empty transcription must not touch the composer');
    const recordAgain = buttonByText(surface, 'Record again');
    const retry = buttonByText(surface, 'Retry transcription');
    assert(recordAgain && !recordAgain.hidden, 'empty transcription must offer Record again');
    assert(!retry || retry.hidden, 'empty transcription must not retry the same silent clip');

    mode = 'success';
    await recordAgain.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => !preview.hidden);
    assertEqualLocal(preview.hidden, false, 'record again must open the voice preview');
    assertEqualLocal(document.getElementById('ai-voice-transcript').value, 'Recovered transcript.', 'record again transcript missing');
    await clickButton(preview, 'Cancel');
    await settle(30);
    assertEqualLocal(preview.hidden, true, 'cancelled preview must hide');

    mode = 'unavailable';
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('Speech service unavailable'));
    assertContains(textOf(surface), 'Speech service unavailable', 'service error missing');
    const serviceRetry = buttonByText(surface, 'Retry transcription');
    assert(serviceRetry && !serviceRetry.hidden, 'service error must offer retry');

    mode = 'success';
    await serviceRetry.dispatch('click');
    await waitFor(() => !preview.hidden);
    assertEqualLocal(preview.hidden, false, 'service retry must open the preview');
    await clickButton(preview, 'Cancel');
    await settle(30);

    mode = 'rate';
    await orb.dispatch('click');
    await settle(30);
    await buttonByText(surface, 'Stop recording').dispatch('click');
    await waitFor(() => textOf(surface).includes('Too many transcription requests'));
    assertContains(textOf(surface), 'Too many transcription requests', 'rate-limit message missing');
    assertContains(textOf(surface), 'Retry after 7s', 'rate-limit retry hint missing');
    const rateRetry = buttonByText(surface, 'Retry transcription');
    assert(rateRetry && !rateRetry.hidden, 'rate-limit error must offer retry');
    await buttonByText(surface, 'Cancel').dispatch('click');
    await settle(20);
    assertEqualLocal(preview.hidden, true, 'rate-limit cancel must close the voice composer');
  } finally {
    media.restore();
  }
});

await check('AI Assistant microphone is hidden without appointment:write', async () => {
  globalThis.fetch = makeFetch({ me: PATIENT_NURSE, ai: AI_GENERAL_ANSWER });
  const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
  await freshPage('ai-assistant.js');
  await settle();
  assertEqualLocal(document.getElementById('ai-voice-button').hidden, true, 'microphone host must be hidden for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-surface-host').hidden, true, 'voice surface host must be hidden for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-preview').hidden, true, 'voice preview must be hidden for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-orb'), null, 'no microphone control must render for a nurse');
  await document.getElementById('ai-new-conversation').dispatch('click');
  await settle();
  assertEqualLocal(document.getElementById('ai-voice-button').hidden, true, 'new conversation must not reveal the microphone for a nurse');
  assertEqualLocal(document.getElementById('ai-voice-orb'), null, 'new conversation must not render a microphone for a nurse');
});

await check('AI Assistant voice labels follow the active language', async () => {
  i18n.setLanguage('bg');
  try {
    const routes = voiceJobRoutes({
      jobId: 'job-bg',
      status: () => ({
        job_id: 'job-bg',
        status: 'completed',
        transcript: {
          text: 'Which patients are on metformin?',
          language: 'en',
          model: 'large-v3-turbo-q8_0',
          duration_seconds: 12.4,
        },
        error: null,
      }),
    });
    globalThis.fetch = makeFetch({ me: AI_VOICE_DOCTOR, routes, ai: AI_GENERAL_ANSWER });
    const media = installAiVoiceMedia();
    try {
      const document = bootDom([...CHROME_IDS, ...AI_PAGE_IDS]);
      await freshPage('ai-assistant.js');
      await settle();
      const orb = document.getElementById('ai-voice-orb');
      const surface = document.getElementById('ai-voice-surface');
      const preview = document.getElementById('ai-voice-preview');
      assertEqualLocal(orb.getAttribute('aria-label'), 'Запиши гласово съобщение', 'Bulgarian microphone label missing');
      await orb.dispatch('click');
      await settle(30);
      assertContains(textOf(surface), 'Запис', 'Bulgarian recording label missing');
      await buttonByText(surface, 'Спри записа').dispatch('click');
      await waitFor(() => !preview.hidden);
      i18n.setLanguage('en');
      await settle();
      i18n.setLanguage('bg');
      await settle();
      assertContains(textOf(preview), 'Гласовото съобщение е готово', 'Bulgarian preview heading missing');
      assertContains(textOf(preview), 'Изпрати гласово съобщение', 'Bulgarian send action missing');
      assertContains(textOf(preview), 'Продължителност 00:12', 'Bulgarian duration label missing');
      assertContains(textOf(preview), 'Език Английски', 'Bulgarian language label missing');
      const transcript = document.getElementById('ai-voice-transcript');
      assertEqualLocal(
        transcript.value,
        'Which patients are on metformin?',
        'English speech must stay English under the Bulgarian interface',
      );
      assertEqualLocal(transcript.getAttribute('lang'), 'en', 'English transcript language missing');
      await clickButton(preview, 'Изпрати гласово съобщение');
      await settle(100);
      const region = document.getElementById('ai-response-region');
      const questionNode = region.querySelector('.chat-bubble__question');
      assert(questionNode, 'Bulgarian voice user bubble missing');
      assertEqualLocal(
        textOf(questionNode),
        'Which patients are on metformin?',
        'sent English transcript must not be translated',
      );
      assertEqualLocal(questionNode.getAttribute('lang'), 'en', 'sent English transcript language missing');
      assertContains(textOf(region), 'Гласово съобщение', 'Bulgarian voice-origin label missing');
      assertContains(textOf(region), 'One patient is on metformin.', 'voice answer missing');
    } finally {
      media.restore();
    }
  } finally {
    i18n.setLanguage('en');
  }
});

report();
