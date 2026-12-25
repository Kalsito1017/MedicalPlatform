// appointments voice render-path scenarios.
import { assert, assertContains, assertEqualLocal, check, waitFor, report } from './helpers/harness.mjs';
import { bootDom, buttonByText, clickButton, freshPage, settle, textOf } from './helpers/dom.mjs';
import { makeFetch } from './helpers/fetch.mjs';
import { APPT_DOCTOR, APPT_IDS, APPT_PROPOSAL, appointmentRoutes } from './helpers/fixtures/appointments.mjs';
import { CHROME_IDS } from './helpers/fixtures/core.mjs';
import { voiceJobRoutes } from './helpers/fixtures/voice.mjs';

await check('voice listener runs idle, listening, processing, success, error, cancel and permission states', async () => {
  const calls = [];
  const voiceCalls = [];
  const suggestionCalls = [];
  const correctionCalls = [];
  const stoppedTracks = { count: 0 };
  let permissionDenied = false;
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks.count += 1; } }];
    },
  };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() {
        if (permissionDenied) {
          const error = new Error('Permission denied');
          error.name = 'NotAllowedError';
          throw error;
        }
        return stream;
      },
    },
  };

  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['voice-listener-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }

  class FakeAudioContext {
    constructor() { this.closed = false; }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0,
        connect() {},
        getByteTimeDomainData(data) { data.fill(170); },
      };
    }
  }

  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  const originalAudioContext = globalThis.AudioContext;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  let rafCount = 0;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.MediaRecorder = FakeMediaRecorder;
    globalThis.AudioContext = FakeAudioContext;
    globalThis.requestAnimationFrame = (handler) => {
      const id = ++rafCount;
      if (rafCount <= 4) setTimeout(handler, 0);
      return id;
    };
    globalThis.cancelAnimationFrame = () => {};

    const routes = [
      ...voiceJobRoutes({
        voiceCalls,
        jobId: 'job-scheduler-listener',
        status: () => ({
          job_id: 'job-scheduler-listener',
          status: 'completed',
          transcript: {
            text: 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.',
            language: 'en',
            model: 'large-v3-turbo-q8_0',
            duration_seconds: 2.4,
          },
          error: null,
        }),
      }),
      {
        method: 'POST',
        match: '/api/v1/appointments/patient-suggestions',
        response: ({ body }) => {
          suggestionCalls.push(body);
          return {
            items: [
              {
                display_name: 'Елена Георгиева',
                mrn: 'MRN-0001',
                matched_name_text: 'Elena Georgievah',
                matched_mrn_text: 'M-R-N-0-0-0-1',
              },
            ],
          };
        },
      },
      {
        method: 'POST',
        match: '/api/v1/appointments/transcription-corrections',
        response: ({ body }) => {
          correctionCalls.push(body);
          return {
            language: body.language,
            has_suggestions: false,
            suggestions: [],
            analysis_available: true,
            model: 'fake-correction-model',
          };
        },
      },
      {
        method: 'POST',
        match: '/api/v1/appointments/interpret',
        response: () => ({
          ...APPT_PROPOSAL,
          patient: null,
          patient_candidates: [],
          patient_query: 'Elena Georgievah',
        }),
      },
      {
        method: 'GET',
        match: '/api/v1/patients',
        response: {
          items: [{ id: 'p2', display_name: 'Елена Георгиева', mrn: 'MRN-0001' }],
          total: 1,
          limit: 20,
          offset: 0,
        },
      },
      ...appointmentRoutes([]),
    ];
    globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
    const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
    await freshPage('appointments.js');
    await settle();

    await document.getElementById('voice-open').dispatch('click');
    assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, true, 'voice scheduling modal must open');
    assert(document.body.classList.contains('voice-modal-open'), 'voice modal must lock background scrolling');

    const listener = document.getElementById('voice-listener');
    const orb = document.getElementById('voice-record');
    const status = document.getElementById('voice-status');
    const waveform = document.getElementById('voice-waveform');
    assertEqualLocal(listener.dataset.state, 'idle', 'voice listener must start idle');
    assertContains(textOf(status), 'Tap to speak', 'idle instruction missing');
    assertEqualLocal(orb.disabled, false, 'idle orb must be enabled');
    assertEqualLocal(orb.getAttribute('aria-label'), 'Start voice recording', 'idle accessible label missing');

    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'listening', 'listening state not entered');
    assertContains(textOf(status), 'Listening', 'listening label missing');
    assertEqualLocal(document.getElementById('voice-cancel').hidden, false, 'cancel action must be available while listening');
    assertContains(textOf(document.getElementById('voice-timer')), '0:0', 'recording timer missing');
    assertEqualLocal(waveform.dataset.level, '4', 'waveform must respond to microphone input');
    await document.getElementById('voice-modal-close').dispatch('click');
    await settle(20);
    assertEqualLocal(document.getElementById('voice-scheduling-dialog').open, true, 'close must be guarded while recording');
    assertEqualLocal(document.getElementById('voice-close-confirm').hidden, false, 'recording close confirmation missing');
    await document.getElementById('voice-close-keep').dispatch('click');
    assertEqualLocal(document.getElementById('voice-close-confirm').hidden, true, 'Keep working must preserve recording');

    await orb.dispatch('click');
    await waitFor(() => document.getElementById('voice-transcript').value.includes('follow-up'));
    await settle(40);
    assertEqualLocal(voiceCalls.length, 1, 'stopping must submit exactly one transcription request');
    assertEqualLocal(voiceCalls[0].get('file').type.startsWith('audio/'), true, 'audio upload type missing');
    assertEqualLocal(voiceCalls[0].get('language'), 'auto', 'auto-detect language not sent');
    assertEqualLocal(document.getElementById('voice-transcript').value, 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.', 'transcript not returned to workflow');
    assertEqualLocal(listener.dataset.state, 'success', 'success state missing');
    assertContains(textOf(status), 'Proposal ready for review', `auto proposal label missing: ${textOf(status)}`);
    assertEqualLocal(stoppedTracks.count >= 1, true, 'microphone tracks must be released after recording');
    const matchingSuggestionCalls = suggestionCalls.filter(
      (call) => call.text === 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.',
    );
    assertEqualLocal(matchingSuggestionCalls.length, 1, 'patient suggestion request missing');
    assertEqualLocal(correctionCalls.length, 1, 'transcription correction request missing');
    assertEqualLocal(correctionCalls[0].language, 'en', 'correction language not sent');
    assertEqualLocal(correctionCalls[0].text, 'Book a follow-up for Elena Georgievah. M-R-N-0-0-0-1.', 'correction text not sent');
    const proposal = document.getElementById('voice-proposal');
    assertContains(textOf(proposal), 'AI-generated', 'proposal is not shown inside the voice modal');
    assertContains(textOf(proposal), 'Review & create', 'proposal review action missing');
    assert(!(document.getElementById('app-dialog') && document.getElementById('app-dialog').open), 'proposal must not auto-open the appointment form');
    await clickButton(proposal, 'Review & create');
    await settle();
    const autoDialog = document.getElementById('app-dialog');
    assert(autoDialog && autoDialog.open, 'Review & create must open the appointment modal');
    assertContains(textOf(autoDialog.querySelector('#app-dialog-body')), 'Original request', 'original request missing from appointment modal');
    assertContains(textOf(autoDialog.querySelector('#app-dialog-body')), 'Did you mean:', 'patient Did-you-mean field missing from modal');
    const didYouMean = buttonByText(autoDialog.querySelector('#app-dialog-body'), 'Елена Георгиева · MRN-0001');
    assert(didYouMean, 'patient Did-you-mean suggestion missing');
    await didYouMean.dispatch('click');
    await settle();
    assertContains(textOf(autoDialog.querySelector('#app-dialog-body')), 'Елена Георгиева', 'Did-you-mean patient was not selected');
    await clickButton(autoDialog.querySelector('#app-dialog-actions'), 'Cancel');
    await settle();
    const suggestionsHost = document.getElementById('voice-suggestions');
    assertEqualLocal(suggestionsHost.hidden, false, 'Did-you-mean suggestions must be visible');
    assertContains(textOf(suggestionsHost), 'Did you mean', 'suggestion heading missing');
    assertContains(textOf(suggestionsHost), 'Елена Георгиева', 'correct patient name missing');
    assertContains(textOf(suggestionsHost), 'MRN-0001', 'correct MRN missing');
    await suggestionsHost.querySelector('.voice-suggestion').dispatch('click');
    assertEqualLocal(document.getElementById('voice-transcript').value, 'Book a follow-up for Елена Георгиева. MRN-0001.', 'suggestion did not correct the transcript');
    assertEqualLocal(suggestionsHost.querySelector('.voice-suggestion'), null, 'applied patient suggestion must be removed');
    assert(suggestionsHost.querySelector('.voice-corrections__applied'), 'applied correction undo row missing');

    permissionDenied = true;
    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'error', 'permission error state missing');
    assertContains(textOf(status), 'permission was denied', 'permission error message missing');
    assertEqualLocal(orb.disabled, false, 'orb must allow retry after permission error');
    permissionDenied = false;

    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'listening', 'retry did not start listening');
    await document.getElementById('voice-cancel').dispatch('click');
    await settle(40);
    assertEqualLocal(listener.dataset.state, 'idle', 'cancel must return to idle');
    assertContains(textOf(status), 'Recording cancelled', 'cancel message missing');
    assertEqualLocal(document.getElementById('voice-cancel').hidden, true, 'cancel action must hide after cancel');

    delete fakeNavigator.mediaDevices.getUserMedia;
    await orb.dispatch('click');
    await settle(20);
    assertEqualLocal(listener.dataset.state, 'error', 'unsupported microphone state missing');
    assertContains(textOf(status), 'not supported', 'unsupported microphone message missing');
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originalRecorder;
    if (originalAudioContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = originalAudioContext;
    if (originalRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRaf;
    if (originalCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancelRaf;
  }
});

await check('voice recording stops after 3 seconds without input and asks Were you talking', async () => {
  const calls = [];
  const voiceCalls = [];
  const stoppedTracks = { count: 0 };
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks.count += 1; } }];
    },
  };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() { return stream; },
    },
  };
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['silent-appointment-recording'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }
  class SilentAudioContext {
    constructor() { this.closed = false; }
    resume() { return Promise.resolve(); }
    close() { this.closed = true; return Promise.resolve(); }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0,
        connect() {},
        getByteTimeDomainData(data) { data.fill(128); },
      };
    }
  }
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  const originalAudioContext = globalThis.AudioContext;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCancelRaf = globalThis.cancelAnimationFrame;
  const originalNow = Date.now;
  let now = originalNow();
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.MediaRecorder = FakeMediaRecorder;
    globalThis.AudioContext = SilentAudioContext;
    globalThis.requestAnimationFrame = () => 1;
    globalThis.cancelAnimationFrame = () => {};
    Date.now = () => now;

    globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes: appointmentRoutes(calls) });
    const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
    await freshPage('appointments.js');
    await settle();
    await document.getElementById('voice-open').dispatch('click');
    const orb = document.getElementById('voice-record');
    await orb.dispatch('click');
    await settle(40);
    assertEqualLocal(document.getElementById('voice-listener').dataset.state, 'listening', 'silence test did not start listening');

    now += 3500;
    await settle(360);
    await settle(80);

    const status = document.getElementById('voice-status');
    assertContains(textOf(status), 'Were you talking?', 'silence auto-stop message missing');
    assertEqualLocal(document.getElementById('voice-listener').dataset.state, 'error', 'silence auto-stop must end the recording');
    assertEqualLocal(document.getElementById('voice-transcript').value, '', 'silence auto-stop must not fill a transcript');
    assertEqualLocal(voiceCalls.length, 0, 'silence auto-stop must not upload a silent recording');
    assert(stoppedTracks.count > 0, 'silence auto-stop must release the microphone stream');
    assertEqualLocal(document.getElementById('voice-timer').textContent, '', 'silence auto-stop must clear the timer');
  } finally {
    Date.now = originalNow;
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originalRecorder;
    if (originalAudioContext === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = originalAudioContext;
    if (originalRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRaf;
    if (originalCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancelRaf;
  }
});

await check('voice flow waits for corrections, then opens the appointment modal', async () => {
  const calls = [];
  const voiceCalls = [];
  const correctionCalls = [];
  const stream = { getTracks() { return [{ stop() {} }]; } };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() { return stream; },
    },
  };
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['voice-correction-flow-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }

  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  try {
    Object.defineProperty(globalThis, 'navigator', {
      value: fakeNavigator,
      configurable: true,
      writable: true,
    });
    globalThis.MediaRecorder = FakeMediaRecorder;

    const routes = [
      ...voiceJobRoutes({
        voiceCalls,
        jobId: 'job-scheduler-correction',
        status: () => ({
          job_id: 'job-scheduler-correction',
          status: 'completed',
          transcript: {
            text: 'Book a follow-up for Elena Georgievah tomorrow at 10:00.',
            language: 'en',
            model: 'large-v3-turbo-q8_0',
            duration_seconds: 2.4,
          },
          error: null,
        }),
      }),
      {
        method: 'POST',
        match: '/api/v1/appointments/patient-suggestions',
        response: () => ({ items: [] }),
      },
      {
        method: 'POST',
        match: '/api/v1/appointments/transcription-corrections',
        response: ({ body }) => {
          correctionCalls.push(body);
          return {
            language: body.language,
            has_suggestions: true,
            analysis_available: true,
            model: 'fake-correction-model',
            suggestions: [
              {
                original_text: 'follow-up',
                suggested_text: 'Follow-up Visit',
                reason: 'Possible appointment-type mismatch',
                confidence: 'medium',
                category: 'appointment_type',
              },
            ],
          };
        },
      },
      ...appointmentRoutes([]),
    ];
    globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
    const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
    await freshPage('appointments.js');
    await settle();
    await document.getElementById('voice-open').dispatch('click');

    const orb = document.getElementById('voice-record');
    await orb.dispatch('click');
    await settle(40);
    await orb.dispatch('click');
    await waitFor(() => textOf(document.getElementById('voice-suggestions')).includes('Did you mean'));

    assertEqualLocal(voiceCalls.length, 1, 'voice transcription not requested');
    assertEqualLocal(correctionCalls.length, 1, 'correction request missing');
    const dialog = document.getElementById('app-dialog');
    assert(!(dialog && dialog.open), 'appointment modal must wait until corrections are resolved');
    const host = document.getElementById('voice-suggestions');
    assertContains(textOf(host), 'Follow-up Visit', 'correction suggestion missing');

    await clickButton(host, 'Keep original');
    await waitFor(() => textOf(document.getElementById('voice-proposal')).includes('AI-generated'));
    assertContains(textOf(document.getElementById('voice-proposal')), 'Review & create', 'proposal review action missing after corrections');
    assert(!(document.getElementById('app-dialog') && document.getElementById('app-dialog').open), 'corrections must resolve into the proposal without auto-opening the form');
    await clickButton(document.getElementById('voice-proposal'), 'Review & create');
    await settle();
    const openedDialog = document.getElementById('app-dialog');
    assert(openedDialog && openedDialog.open, 'appointment modal did not open after Review & create');
    assertContains(textOf(openedDialog.querySelector('#app-dialog-body')), 'Original request', 'original request missing after Review & create');
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    if (originalRecorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originalRecorder;
  }
});

await check('transcription corrections can be checked, accepted, rejected, undone, and invalidated', async () => {
  const calls = [];
  const correctionCalls = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/transcription-corrections',
      response: ({ body }) => {
        correctionCalls.push(body);
        return {
          language: body.language,
          has_suggestions: true,
          analysis_available: true,
          model: 'fake-correction-model',
          suggestions: [
            {
              original_text: 'follow-up',
              suggested_text: 'Follow-up Visit',
              reason: 'Possible appointment-type mismatch',
              confidence: 'medium',
              category: 'appointment_type',
            },
            {
              original_text: 'tomorrow',
              suggested_text: 'next Monday',
              reason: 'Possible weekday mismatch',
              confidence: 'low',
              category: 'weekday',
            },
          ],
        };
      },
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const transcript = document.getElementById('voice-transcript');
  const host = document.getElementById('voice-suggestions');
  transcript.value = 'Book a follow-up for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  assertContains(textOf(host), 'Check transcription', 'manual transcription check action missing');

  await clickButton(host, 'Check transcription');
  await waitFor(() => textOf(host).includes('Did you mean'));
  assertEqualLocal(correctionCalls.length, 1, 'correction endpoint not called');
  assertEqualLocal(correctionCalls[0].language, 'en', 'correction language not sent');
  assertContains(textOf(host), 'Did you mean', `correction heading missing: ${textOf(host)}`);
  assertContains(textOf(host), 'follow-up', 'original correction phrase missing');
  assertContains(textOf(host), 'Follow-up Visit', 'suggested correction phrase missing');
  assertContains(textOf(host), 'Keep original', 'keep-original action missing');

  const cards = host.querySelectorAll('.voice-correction');
  assertEqualLocal(cards.length, 2, 'two correction cards expected');
  const weekdayCard = cards.find((card) => textOf(card).includes('next Monday'));
  assert(weekdayCard, 'weekday correction card missing');
  await clickButton(weekdayCard, 'Keep original');
  await settle();
  assert(!textOf(host).includes('next Monday'), 'dismissed correction must disappear');
  assertContains(textOf(host), 'Follow-up Visit', 'remaining correction must stay visible');

  const typeCard = host.querySelectorAll('.voice-correction').find((card) => textOf(card).includes('Follow-up Visit'));
  assert(typeCard, 'appointment-type correction card missing');
  await clickButton(typeCard, 'Use suggestion');
  await settle();
  assertContains(transcript.value, 'Follow-up Visit', 'accepted correction not applied to transcript');
  assertContains(textOf(host), 'Applied', 'applied-correction row missing');
  assertContains(textOf(host), 'Applied · Appointment type', 'applied-correction category missing');
  assertContains(textOf(host), 'Transcript changed. Check transcription again.', 'post-apply recheck state missing');
  assert(buttonByText(host, 'Check transcription'), 'post-apply recheck action missing');
  assert(
    !textOf(host).includes('No obvious transcription issues detected.'),
    'an applied correction must not report that no issues were detected',
  );
  const undo = buttonByText(host, 'Undo');
  assert(undo, 'undo action missing');
  await undo.dispatch('click');
  await settle();
  assertEqualLocal(
    transcript.value,
    'Book a follow-up for Elena Georgievah tomorrow at 10:00.',
    'undo did not restore the transcript',
  );

  transcript.value = 'Book a Follow-up Visit for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  assert(!textOf(host).includes('Use suggestion'), 'stale correction cards must be removed after manual edit');
  assertContains(textOf(host), 'Check transcription', 'recheck action missing after manual edit');
});

await check('transcription correction failure is non-blocking and retryable', async () => {
  const calls = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/transcription-corrections',
      response: () => ({ status: 503, message: 'Correction analysis unavailable.' }),
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const transcript = document.getElementById('voice-transcript');
  const host = document.getElementById('voice-suggestions');
  transcript.value = 'Book a follow-up for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  await clickButton(host, 'Check transcription');
  await waitFor(() => textOf(host).includes('Unable to check transcription'));

  assertContains(textOf(host), 'Unable to check transcription. You can still edit it manually.', 'correction failure state missing');
  assertContains(textOf(host), 'Retry check', 'retry action missing');
  assertEqualLocal(document.getElementById('voice-interpret').disabled, false, 'correction failure must not disable appointment proposal');
});

await check('transcription correction empty state is honest', async () => {
  const calls = [];
  const routes = [
    {
      method: 'POST',
      match: '/api/v1/appointments/patient-suggestions',
      response: () => ({ items: [] }),
    },
    {
      method: 'POST',
      match: '/api/v1/appointments/transcription-corrections',
      response: ({ body }) => ({
        language: body.language,
        has_suggestions: false,
        suggestions: [],
        analysis_available: true,
        model: 'fake-correction-model',
      }),
    },
    ...appointmentRoutes(calls),
  ];
  globalThis.fetch = makeFetch({ me: APPT_DOCTOR, calls, routes });
  const document = bootDom([...CHROME_IDS, ...APPT_IDS]);
  await freshPage('appointments.js');
  await settle();

  const transcript = document.getElementById('voice-transcript');
  const host = document.getElementById('voice-suggestions');
  transcript.value = 'Book a follow-up for Elena Georgievah tomorrow at 10:00.';
  await transcript.dispatch('input');
  await settle(30);
  await clickButton(host, 'Check transcription');
  await waitFor(() => textOf(host).includes('No obvious transcription issues detected'));

  assertContains(textOf(host), 'No obvious transcription issues detected.', 'empty correction state missing');
  assertEqualLocal(document.getElementById('voice-interpret').disabled, false, 'empty correction state must not block proposal');
});

report();
