/* Dedicated reusable voice-input component checks.
 *
 * Uses the same minimal DOM shim as the render suite plus fake MediaRecorder,
 * AudioContext and requestAnimationFrame. It verifies the component's own
 * state machine, integrated recording surface, 32-bar waveform levels, timer,
 * processing/cancel/error states, callbacks and resource cleanup. The AI
 * preview editor and AI submission are covered by
 * tests/render/ai-patient.test.mjs and tests/render/ai-voice.test.mjs.
 *
 * Run with: node frontend/tests/voice-input.test.mjs
 */
import { installDom, fixture, settle, textOf } from './domshim.mjs';
import { createVoiceInput } from '../assets/js/voice-input.js';
import * as i18n from '../assets/js/i18n.js';

const results = [];
async function check(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
  } catch (error) {
    results.push({ name, ok: false, detail: error && error.message ? error.message : String(error) });
  }
}
function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function assertContainsLocal(text, needle, message) {
  assert(String(text).includes(needle), `${message} — expected to find ${JSON.stringify(needle)}`);
}

/** Wait for a timer-driven DOM change instead of assuming an exact CI tick. */
async function waitFor(predicate, timeoutMs = 3000, stepMs = 25) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return true;
    await settle(stepMs);
  }
  return predicate();
}

function installFakeMedia() {
  let stoppedTracks = 0;
  let contextsClosed = 0;
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks += 1; } }];
    },
  };
  let permissionDenied = false;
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
        data: new Blob(['voice-input-component-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }
  class FakeAudioContext {
    close() {
      contextsClosed += 1;
      return Promise.resolve();
    }
    createMediaStreamSource() { return { connect() {} }; }
    createAnalyser() {
      return {
        fftSize: 1024,
        smoothingTimeConstant: 0.8,
        connect() {},
        getByteTimeDomainData(data) { data.fill(210); },
      };
    }
  }
  return {
    fakeNavigator,
    FakeMediaRecorder,
    FakeAudioContext,
    get stoppedTracks() { return stoppedTracks; },
    get contextsClosed() { return contextsClosed; },
    set permissionDenied(value) { permissionDenied = value; },
  };
}

function installMediaGlobals(media) {
  const originals = {
    navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator'),
    recorder: globalThis.MediaRecorder,
    audio: globalThis.AudioContext,
    raf: globalThis.requestAnimationFrame,
    cancelRaf: globalThis.cancelAnimationFrame,
  };
  let rafCount = 0;
  Object.defineProperty(globalThis, 'navigator', {
    value: media.fakeNavigator,
    configurable: true,
    writable: true,
  });
  globalThis.MediaRecorder = media.FakeMediaRecorder;
  globalThis.AudioContext = media.FakeAudioContext;
  globalThis.requestAnimationFrame = (handler) => {
    const id = ++rafCount;
    setTimeout(handler, 0);
    return id;
  };
  globalThis.cancelAnimationFrame = () => {};
  return () => {
    if (originals.navigator) Object.defineProperty(globalThis, 'navigator', originals.navigator);
    if (originals.recorder === undefined) delete globalThis.MediaRecorder;
    else globalThis.MediaRecorder = originals.recorder;
    if (originals.audio === undefined) delete globalThis.AudioContext;
    else globalThis.AudioContext = originals.audio;
    if (originals.raf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originals.raf;
    if (originals.cancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originals.cancelRaf;
  };
}

await check('voice-input records, reports levels, transcribes into preview and cleans up', async () => {
  const media = installFakeMedia();
  const restore = installMediaGlobals(media);
  try {
    const document = installDom();
    fixture(document, ['voice-button', 'voice-surface']);
    let completed = null;
    let transcribeCalls = 0;
    const states = [];
    const events = [];
    const voice = createVoiceInput({
      buttonHost: document.getElementById('voice-button'),
      surfaceHost: document.getElementById('voice-surface'),
      transcribe: async ({ blob, language }) => {
        transcribeCalls += 1;
        assert(blob instanceof Blob, 'transcribe callback must receive the audio Blob');
        assert(blob.size > 512, 'final data chunk missing from the Blob');
        assert(language === 'auto', 'default spoken language must be auto');
        return { text: 'Voice transcript.', language: 'en', model: 'large-v3' };
      },
      onRecordingStart: () => events.push('recording-start'),
      onRecordingStop: ({ seconds }) => events.push(`recording-stop:${seconds >= 0}`),
      onTranscriptionStart: () => events.push('transcription-start'),
      onTranscriptionComplete: (payload) => { completed = payload; },
      onStateChange: (state) => states.push(state),
    });

    const orb = document.getElementById('voice-input-orb');
    const surface = document.getElementById('voice-input-surface');
    const timer = surface.querySelector('.voice-input__timer');
    assert(orb && surface, 'component UI was not rendered');
    assert(surface.hidden, 'voice surface must start hidden');
    assert(orb.getAttribute('aria-pressed') === 'false', 'orb must start unpressed');

    await voice.start();
    await settle(50);
    assert(voice.getState() === 'recording', 'component did not enter recording');
    assert(!surface.hidden, 'integrated voice surface must show while recording');
    assert(surface.dataset.state === 'recording', 'surface must expose recording state');
    assert(orb.getAttribute('aria-pressed') === 'true', 'orb must expose recording state');
    assert(/^\d{2}:\d{2}$/.test(textOf(timer)), 'timer format must be mm:ss');
    const waveform = surface.querySelector('.voice-input__waveform');
    const bars = waveform.children;
    assert(bars.length === 32, 'waveform must render 32 level bars');
    assert(bars.some((bar) => Number(bar.dataset.level) > 0), 'waveform must reflect microphone level');
    assert(events.includes('recording-start'), 'recording-start callback missing');

    voice.stop();
    await settle(100);
    assert(transcribeCalls === 1, 'transcription callback must run once');
    assert(completed && completed.text === 'Voice transcript.', 'transcription result missing');
    assert(completed.language === 'en' && completed.model === 'large-v3', 'transcription metadata missing');
    assert(voice.getState() === 'preview', 'component did not enter preview');
    assert(surface.hidden, 'recording surface must hide once preview is ready');
    assert(media.stoppedTracks >= 1, 'microphone tracks must be released');
    assert(media.contextsClosed >= 1, 'AudioContext must be released');
    assert(events.includes('transcription-start'), 'transcription-start callback missing');
    assert(events.some((event) => event.startsWith('recording-stop:')), 'recording-stop callback missing');
    assert(
      states.includes('recording') && states.includes('processing') && states.includes('preview'),
      'state sequence incomplete',
    );

    voice.reset();
    assert(voice.getState() === 'idle', 'reset must return to idle');
    voice.destroy();
    assert(document.getElementById('voice-input-orb') === null, 'destroy must remove the orb');
    assert(document.getElementById('voice-input-surface') === null, 'destroy must remove the surface');
  } finally {
    restore();
  }
});

await check('voice-input cancel discards, permission errors are explicit, and retry works', async () => {
  const media = installFakeMedia();
  const restore = installMediaGlobals(media);
  try {
    const document = installDom();
    fixture(document, ['voice-button', 'voice-surface']);
    let transcribeCalls = 0;
    let mode = 'fail';
    let cancelledPhase = '';
    const voice = createVoiceInput({
      buttonHost: document.getElementById('voice-button'),
      surfaceHost: document.getElementById('voice-surface'),
      transcribe: async () => {
        transcribeCalls += 1;
        if (mode === 'fail') {
          const error = new Error('Speech service unavailable.');
          error.retryAfter = 7;
          throw error;
        }
        return { text: 'Recovered transcript.', language: 'en', model: 'large-v3' };
      },
      onCancel: ({ phase }) => { cancelledPhase = phase; },
    });
    const surface = document.getElementById('voice-input-surface');
    const status = document.getElementById('voice-surface').querySelector('.voice-input__status');

    await voice.start();
    await settle(30);
    voice.cancel();
    await settle(40);
    assert(voice.getState() === 'idle', 'cancel must return to idle');
    assert(transcribeCalls === 0, 'cancel must not upload');
    assert(media.stoppedTracks >= 1, 'cancel must release microphone tracks');
    assert(textOf(status).includes('Recording cancelled'), 'cancel should announce that the recording was discarded');
    assert(cancelledPhase === 'recording', 'cancel callback must report the recording phase');

    media.permissionDenied = true;
    await voice.start();
    await settle(40);
    assert(voice.getState() === 'error', 'permission denial must enter error');
    assert(!surface.hidden, 'error surface must be visible');
    assert(textOf(surface).includes('Microphone access was denied'), 'permission error must be explicit');
    assert(!surface.querySelector('.voice-input__error').hidden, 'error view must be visible');
    voice.cancel();
    await settle(20);
    assert(voice.getState() === 'idle', 'error cancel must return to idle');

    media.permissionDenied = false;
    mode = 'fail';
    await voice.start();
    await settle(30);
    voice.stop();
    await settle(80);
    assert(voice.getState() === 'error', 'transcription failure must enter error');
    assert(textOf(surface).includes('Speech service unavailable.'), 'service error text missing');
    assert(textOf(surface).includes('Retry after 7s'), 'retry hint missing');
    const retry = surface.querySelector('.voice-input__view.voice-input__error')
      .querySelectorAll('button')
      .find((button) => textOf(button) === 'Retry transcription');
    assert(retry && !retry.hidden, 'transcription failure must offer retry');
    mode = 'success';
    await retry.dispatch('click');
    await settle(80);
    assert(voice.getState() === 'preview', 'retry did not reach preview');
    voice.reset();
    voice.destroy();
  } finally {
    restore();
  }
});

await check('voice-input no-speech offers Record again instead of retrying the same silent clip', async () => {
  const media = installFakeMedia();
  const restore = installMediaGlobals(media);
  try {
    const document = installDom();
    fixture(document, ['voice-button', 'voice-surface']);
    let transcribeCalls = 0;
    const voice = createVoiceInput({
      buttonHost: document.getElementById('voice-button'),
      surfaceHost: document.getElementById('voice-surface'),
      transcribe: async () => {
        transcribeCalls += 1;
        return { text: '', language: 'en', model: 'base-q5_1' };
      },
    });
    const surface = document.getElementById('voice-input-surface');
    const status = document.getElementById('voice-surface').querySelector('.voice-input__status');

    await voice.start();
    await settle(30);
    voice.stop();
    await settle(80);

    assert(voice.getState() === 'error', 'empty transcription must enter error');
    assertContainsLocal(textOf(surface), 'No speech detected', 'no-speech error text missing');
    const buttons = surface.querySelector('.voice-input__view.voice-input__error').querySelectorAll('button');
    const recordAgain = buttons.find((button) => textOf(button) === 'Record again');
    const retry = buttons.find((button) => textOf(button) === 'Retry transcription');
    assert(recordAgain && !recordAgain.hidden, 'no-speech must offer Record again');
    assert(!retry || retry.hidden, 'no-speech must not offer pointless Retry transcription');
    assert(transcribeCalls === 1, 'no-speech must not auto-retry the same audio');

    await recordAgain.dispatch('click');
    await settle(30);
    assert(['requesting', 'recording'].includes(voice.getState()), 'Record again must start a new recording');
    assertContainsLocal(textOf(status), 'Recording', 'recording status missing after Record again');
    voice.cancel();
    await settle(20);
    voice.destroy();
  } finally {
    restore();
  }
});

await check('voice-input processing can be cancelled and stale results are ignored', async () => {
  const media = installFakeMedia();
  const restore = installMediaGlobals(media);
  try {
    const document = installDom();
    fixture(document, ['voice-button', 'voice-surface']);
    let resolveTranscription;
    let receivedSignal = null;
    const voice = createVoiceInput({
      buttonHost: document.getElementById('voice-button'),
      surfaceHost: document.getElementById('voice-surface'),
      transcribe: ({ signal }) => {
        receivedSignal = signal;
        return new Promise((resolve) => { resolveTranscription = resolve; });
      },
    });
    const surface = document.getElementById('voice-input-surface');
    await voice.start();
    await settle(30);
    voice.stop();
    await settle(40);
    assert(voice.getState() === 'processing', 'component must enter processing');
    assert(textOf(surface).includes('Transcribing voice message'), 'processing label missing');
    assert(surface.getAttribute('aria-busy') === 'true', 'processing surface must be busy');
    const processingTimer = surface.querySelector('.voice-input__processing-timer');
    assert(processingTimer && !processingTimer.hidden, 'processing elapsed timer missing');
    const timerAdvanced = await waitFor(
      () => /^00:0[1-9]$/.test(textOf(processingTimer)),
    );
    assert(timerAdvanced, 'processing elapsed timer did not advance');
    const cancel = surface.querySelector('.voice-input__view.voice-input__processing')
      .querySelectorAll('button')
      .find((button) => textOf(button) === 'Cancel');
    assert(cancel, 'processing cancel action missing');
    await cancel.dispatch('click');
    await settle(20);
    assert(voice.getState() === 'idle', 'processing cancel must return to idle');
    assert(receivedSignal && receivedSignal.aborted, 'processing cancel must abort the request');
    resolveTranscription({ text: 'Late transcript.', language: 'en', model: 'large-v3' });
    await settle(30);
    assert(voice.getState() === 'idle', 'late transcription must not reopen preview');
    voice.destroy();
  } finally {
    restore();
  }
});

await check('voice-input requesting state can be cancelled before permission resolves', async () => {
  const media = installFakeMedia();
  const restore = installMediaGlobals(media);
  try {
    let resolveMedia;
    let stopped = 0;
    const stream = { getTracks() { return [{ stop() { stopped += 1; } }]; } };
    media.fakeNavigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
      resolveMedia = () => resolve(stream);
    });
    const document = installDom();
    fixture(document, ['voice-button', 'voice-surface']);
    let cancelledPhase = '';
    const voice = createVoiceInput({
      buttonHost: document.getElementById('voice-button'),
      surfaceHost: document.getElementById('voice-surface'),
      transcribe: async () => ({ text: 'unused' }),
      onCancel: ({ phase }) => { cancelledPhase = phase; },
    });
    const surface = document.getElementById('voice-input-surface');
    const starting = voice.start();
    await settle(20);
    assert(voice.getState() === 'requesting', 'component must expose the permission-request state');
    assertContainsLocal(textOf(surface), 'Requesting microphone access', 'requesting label missing');
    assert(!surface.hidden, 'requesting surface must be visible');
    voice.cancel();
    await settle(20);
    assert(voice.getState() === 'idle', 'cancel during permission request must return to idle');
    assert(cancelledPhase === 'requesting', 'cancel callback must report the requesting phase');
    resolveMedia();
    await starting;
    await settle(30);
    assert(voice.getState() === 'idle', 'resolved permission must not start a cancelled recording');
    assert(stopped >= 1, 'late microphone stream must be stopped');
    voice.destroy();
  } finally {
    restore();
  }
});

await check('voice-input capacity error follows EN/BG language switches', async () => {
  const media = installFakeMedia();
  const restore = installMediaGlobals(media);
  const originalLanguage = i18n.getLanguage();
  try {
    i18n.setLanguage('en');
    const document = installDom();
    fixture(document, ['voice-button', 'voice-surface']);
    const voice = createVoiceInput({
      buttonHost: document.getElementById('voice-button'),
      surfaceHost: document.getElementById('voice-surface'),
      transcribe: async () => {
        const error = new Error('Speech recognition is at capacity. Please retry later.');
        error.retryAfter = 2;
        throw error;
      },
    });
    const surface = document.getElementById('voice-input-surface');
    await voice.start();
    await settle(30);
    voice.stop();
    await settle(90);
    assertContainsLocal(textOf(surface), 'Speech recognition is at capacity', 'English capacity error missing');
    assertContainsLocal(textOf(surface), 'Retry after 2s', 'English retry hint missing');

    i18n.setLanguage('bg');
    await settle(30);
    assertContainsLocal(textOf(surface), 'Разпознаването на реч', 'Bulgarian capacity error missing after switch');
    assertContainsLocal(textOf(surface), 'Опитайте отново след 2 сек.', 'Bulgarian retry hint missing after switch');

    i18n.setLanguage('en');
    await settle(30);
    assertContainsLocal(textOf(surface), 'Speech recognition is at capacity', 'English capacity error not restored');
    voice.destroy();
  } finally {
    i18n.setLanguage(originalLanguage === 'bg' ? 'bg' : 'en');
    restore();
  }
});

const failed = results.filter((result) => !result.ok);
for (const result of results) {
  if (!result.ok) console.log(`FAIL ${result.name}: ${result.detail}`);
}
console.log(`\n${results.length - failed.length}/${results.length} voice-input component checks passed\n`);
if (failed.length > 0) process.exitCode = 1;
