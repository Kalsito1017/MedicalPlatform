// ---------------------------------------------------------------------------
// voice-input.js — reusable MediCore voice-message recorder.
//
// The component owns the microphone lifecycle, the integrated composer surface
// (recording timer, real Web Audio level waveform, Stop/Cancel, processing and
// error states) and the authenticated transcription request. It deliberately
// does not submit the transcript anywhere: the host page receives the text and
// owns the preview editor, confirmation and chat submission.
//
// States: idle → requesting → recording → processing → preview
//         (or error → retry / cancel) → idle.
//
// Example:
//   const voice = createVoiceInput({
//     buttonHost: document.getElementById('voice-button'),
//     surfaceHost: document.getElementById('voice-surface'),
//     language: 'auto',
//     transcribe: ({ blob, language, signal }) => api.postForm(...),
//     onTranscriptionComplete: ({ text, language, model }) => { ... },
//   });
// ---------------------------------------------------------------------------

import * as i18n from './i18n.js';
import * as ui from './ui.js';
import { createVoiceRecorder, VOICE_RECORDER_MAX_SECONDS } from './voice-recorder.js';

const ERROR_MESSAGES = {
  unsupported: 'Voice recording is not supported in this browser. Type your question instead.',
  permission_denied: 'Microphone access was denied. Allow access in the browser, or type your question.',
  no_microphone: 'No microphone was detected. Connect a microphone, or type your question.',
  microphone_busy: 'The microphone is busy or unavailable. Close other apps, then try again.',
  start_failed: 'The microphone could not be started. Try again, or type your question.',
  no_audio: 'No audio was captured. Try again, or type your question.',
  finalize_failed: 'Recording failed. Try again, or type your question.',
  record_failed: 'Recording failed. Try again, or type your question.',
  no_speech: 'No speech detected. Try again, or type your question instead.',
  transcription_failed: 'Transcription failed. Try again, or type your question instead.',
};

const WAVEFORM_BARS = 32;
const LEVEL_UPDATE_MS = 30;
const ACTIVE_STATES = new Set(['requesting', 'recording', 'processing']);
const VOICE_STATES = new Set(['requesting', 'recording', 'processing', 'preview', 'error']);

export function formatDuration(seconds) {
  const value = Math.max(0, Math.floor(Number(seconds) || 0));
  return `${String(Math.floor(value / 60)).padStart(2, '0')}:${String(value % 60).padStart(2, '0')}`;
}

function nowMs() {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : Date.now();
}

export function createVoiceInput({
  buttonHost,
  surfaceHost,
  language = 'auto',
  maxSeconds = VOICE_RECORDER_MAX_SECONDS,
  transcribe = null,
  onRecordingStart = () => {},
  onRecordingStop = () => {},
  onTranscriptionStart = () => {},
  onTranscriptionComplete = () => {},
  onStateChange = () => {},
  onError = () => {},
  onCancel = () => {},
  idPrefix = 'voice-input',
} = {}) {
  if (!buttonHost || !surfaceHost) {
    throw new Error('createVoiceInput requires buttonHost and surfaceHost');
  }

  let state = 'idle';
  let disabled = false;
  let destroyed = false;
  let sequence = 0;
  let controller = null;
  let lastBlob = null;
  let lastSeconds = 0;
  let pageHideHandler = null;
  let lastLevelAt = 0;
  let levels = Array(WAVEFORM_BARS).fill(0);
  let processingTimerId = null;
  let processingStartedAt = 0;
  let errorSource = '';
  let errorRetryAfter = null;
  let statusSource = '';

  const orb = ui.el('button', {
    type: 'button',
    class: 'voice-input__orb',
    id: `${idPrefix}-orb`,
    'aria-label': i18n.t('Record voice message'),
    'aria-pressed': 'false',
    'aria-controls': `${idPrefix}-surface`,
  });
  orb.append(ui.icon('mic'), ui.el('span', { class: 'voice-input__spinner', 'aria-hidden': 'true' }));

  const surface = ui.el('div', {
    class: 'voice-input__surface',
    id: `${idPrefix}-surface`,
    role: 'group',
    'aria-label': i18n.t('Voice message'),
    hidden: true,
  });

  const waveform = ui.el('div', { class: 'voice-input__waveform', 'aria-hidden': 'true' });
  const bars = [];
  for (let index = 0; index < WAVEFORM_BARS; index += 1) {
    const bar = ui.el('span', { 'data-level': '0' });
    bars.push(bar);
    waveform.append(bar);
  }

  const timer = ui.el('span', { class: 'voice-input__timer', 'aria-hidden': 'true', text: '00:00' });

  const cancelButton = ui.el('button', {
    type: 'button',
    class: 'voice-input__action voice-input__action--ghost',
    text: '',
  });
  const cancelLabel = ui.el('span', { text: i18n.t('Cancel recording') });
  cancelButton.append(ui.icon('x'), cancelLabel);

  const stopButton = ui.el('button', {
    type: 'button',
    class: 'voice-input__action voice-input__action--primary',
    text: '',
  });
  const stopLabel = ui.el('span', { text: i18n.t('Stop recording') });
  stopButton.append(ui.icon('stop'), stopLabel);

  const liveLabel = ui.el('span', { class: 'voice-input__label', text: i18n.t('Recording') });
  const recordingView = ui.el('div', { class: 'voice-input__view voice-input__recording' },
    ui.el('div', { class: 'voice-input__live' },
      ui.el('span', { class: 'voice-input__live-dot', 'aria-hidden': 'true' }),
      liveLabel,
      timer,
    ),
    waveform,
    ui.el('div', { class: 'voice-input__actions' }, cancelButton, stopButton),
  );

  const processingCancelButton = ui.el('button', {
    type: 'button',
    class: 'voice-input__action voice-input__action--ghost',
    text: '',
  });
  const processingCancelLabel = ui.el('span', { text: i18n.t('Cancel') });
  processingCancelButton.append(ui.icon('x'), processingCancelLabel);
  const processingLabel = ui.el('span', {
    class: 'voice-input__label',
    text: i18n.t('Transcribing voice message…'),
  });
  const processingTimer = ui.el('span', {
    class: 'voice-input__processing-timer',
    'aria-hidden': 'true',
    text: '00:00',
  });
  const processingView = ui.el('div', { class: 'voice-input__view voice-input__processing' },
    ui.el('div', { class: 'voice-input__processing-head' },
      ui.el('span', { class: 'voice-input__spinner voice-input__spinner--lg', 'aria-hidden': 'true' }),
      processingLabel,
      processingTimer,
    ),
    ui.el('div', { class: 'voice-input__processing-track', 'aria-hidden': 'true' },
      ui.el('span', {}),
    ),
    ui.el('div', { class: 'voice-input__actions voice-input__actions--end' }, processingCancelButton),
  );

  const errorText = ui.el('p', { class: 'voice-input__error-text', role: 'alert' });
  const retryButton = ui.el('button', {
    type: 'button',
    class: 'voice-input__action voice-input__action--primary',
    text: '',
    hidden: true,
  });
  const retryLabel = ui.el('span', { text: i18n.t('Retry transcription') });
  retryButton.append(ui.icon('mic'), retryLabel);
  const recordAgainButton = ui.el('button', {
    type: 'button',
    class: 'voice-input__action voice-input__action--primary',
    text: '',
    hidden: true,
  });
  const recordAgainLabel = ui.el('span', { text: i18n.t('Record again') });
  recordAgainButton.append(ui.icon('mic'), recordAgainLabel);
  const errorCancelButton = ui.el('button', {
    type: 'button',
    class: 'voice-input__action voice-input__action--ghost',
    text: '',
  });
  const errorCancelLabel = ui.el('span', { text: i18n.t('Cancel') });
  errorCancelButton.append(ui.icon('x'), errorCancelLabel);
  const errorView = ui.el('div', { class: 'voice-input__view voice-input__error' },
    ui.el('div', { class: 'voice-input__error-head' },
      ui.el('span', { class: 'voice-input__error-icon', 'aria-hidden': 'true' }, ui.icon('alert')),
      errorText,
    ),
    ui.el('div', { class: 'voice-input__actions' }, errorCancelButton, recordAgainButton, retryButton),
  );

  surface.append(recordingView, processingView, errorView);

  const status = ui.el('p', {
    class: 'voice-input__status visually-hidden',
    role: 'status',
    'aria-live': 'polite',
  });

  buttonHost.append(orb);
  surfaceHost.append(surface, status);

  const setStatus = (message, tone = 'info') => {
    statusSource = message || '';
    status.textContent = i18n.t(statusSource);
    status.dataset.tone = tone;
  };

  const renderLevels = () => {
    bars.forEach((bar, index) => {
      bar.dataset.level = String(levels[index]);
    });
  };

  const resetLevels = () => {
    levels = Array(WAVEFORM_BARS).fill(0);
    renderLevels();
  };

  const updateLevels = (level) => {
    const timestamp = nowMs();
    if (timestamp - lastLevelAt < LEVEL_UPDATE_MS) return;
    lastLevelAt = timestamp;
    const normalized = Math.max(0, Math.min(4, Number(level) || 0));
    levels = [...levels.slice(1), normalized];
    renderLevels();
  };

  const stopProcessingTimer = () => {
    if (processingTimerId) {
      clearInterval(processingTimerId);
      processingTimerId = null;
    }
  };

  const startProcessingTimer = () => {
    stopProcessingTimer();
    processingStartedAt = Date.now();
    processingTimer.textContent = '00:00';
    processingTimerId = setInterval(() => {
      processingTimer.textContent = formatDuration((Date.now() - processingStartedAt) / 1000);
    }, 1000);
    if (processingTimerId && typeof processingTimerId.unref === 'function') {
      processingTimerId.unref();
    }
  };

  const refreshLanguage = () => {
    if (destroyed) return;
    orb.setAttribute('aria-label', labelForState());
    orb.setAttribute('title', labelForState());
    surface.setAttribute('aria-label', i18n.t('Voice message'));
    liveLabel.textContent = i18n.t('Recording');
    cancelLabel.textContent = i18n.t('Cancel recording');
    stopLabel.textContent = i18n.t('Stop recording');
    processingCancelLabel.textContent = i18n.t('Cancel');
    retryLabel.textContent = i18n.t('Retry transcription');
    recordAgainLabel.textContent = i18n.t('Record again');
    errorCancelLabel.textContent = i18n.t('Cancel');
    if (state === 'requesting') {
      processingLabel.textContent = i18n.t('Requesting microphone access…');
    } else if (state === 'processing') {
      processingLabel.textContent = i18n.t('Transcribing voice message…');
    }
    if (state === 'error') {
      const display = localizedError(errorSource, errorRetryAfter);
      errorText.textContent = display;
      status.textContent = display;
    } else if (statusSource) {
      status.textContent = i18n.t(statusSource);
    }
  };

  const labelForState = () => {
    const labels = {
      idle: 'Record voice message',
      requesting: 'Requesting microphone access…',
      recording: 'Stop recording',
      processing: 'Transcribing voice message…',
      preview: 'Record voice message',
      error: 'Record voice message',
    };
    return i18n.t(labels[state] || labels.idle);
  };

  const update = () => {
    if (destroyed) return;
    const active = ACTIVE_STATES.has(state);
    orb.hidden = state !== 'idle';
    orb.disabled = disabled;
    orb.classList.toggle('is-recording', state === 'recording');
    orb.setAttribute('aria-pressed', state === 'recording' ? 'true' : 'false');
    orb.dataset.state = state;
    const label = labelForState();
    orb.setAttribute('aria-label', label);
    orb.setAttribute('title', label);

    const surfaceVisible = VOICE_STATES.has(state) && state !== 'preview';
    // Collapse the host while idle/preview so the empty recorder never steals
    // flex width from the textarea or the AI-owned preview.
    surfaceHost.hidden = !surfaceVisible;
    surface.hidden = !surfaceVisible;
    surface.dataset.state = state;
    surface.setAttribute('aria-busy', active ? 'true' : 'false');
    recordingView.hidden = state !== 'recording';
    processingView.hidden = state !== 'requesting' && state !== 'processing';
    processingView.dataset.phase = state;
    processingLabel.textContent = state === 'requesting'
      ? i18n.t('Requesting microphone access…')
      : i18n.t('Transcribing voice message…');
    processingTimer.hidden = state !== 'processing';
    errorView.hidden = state !== 'error';
    retryButton.hidden = !lastBlob;
    recordAgainButton.hidden = Boolean(lastBlob);
    for (const button of [
      cancelButton,
      stopButton,
      processingCancelButton,
      retryButton,
      recordAgainButton,
      errorCancelButton,
    ]) {
      button.disabled = disabled;
    }
    onStateChange(state);
  };

  const localizedError = (source, retryAfter) => {
    const base = i18n.t(source || ERROR_MESSAGES.transcription_failed);
    const retry = retryAfter
      ? ` ${i18n.t('Retry after {seconds}s.', { seconds: retryAfter })}`
      : '';
    return `${base}${retry}`;
  };

  const setState = (next, message, tone = 'info', meta = {}) => {
    const previous = state;
    state = next;
    if (next === 'processing' && previous !== 'processing') startProcessingTimer();
    if (next !== 'processing') stopProcessingTimer();
    if (next === 'error') {
      errorSource = meta.source || message || '';
      errorRetryAfter = meta.retryAfter ?? null;
      const display = localizedError(errorSource, errorRetryAfter);
      statusSource = display;
      status.textContent = display;
      status.dataset.tone = tone;
      errorText.textContent = display;
    } else {
      errorSource = '';
      errorRetryAfter = null;
      errorText.textContent = '';
      if (message !== undefined) setStatus(message, tone);
    }
    update();
  };

  const focusErrorAction = () => {
    const target = !retryButton.hidden
      ? retryButton
      : !recordAgainButton.hidden
        ? recordAgainButton
        : errorCancelButton;
    if (target && typeof target.focus === 'function') target.focus();
  };

  const errorMessage = (code) => ERROR_MESSAGES[code] || ERROR_MESSAGES.transcription_failed;

  const abortController = () => {
    if (!controller) return;
    try {
      controller.abort();
    } catch {
      // The request may already be complete.
    }
    controller = null;
  };

  const processBlob = async (blob, seconds) => {
    if (!blob || destroyed || controller) return;
    if (typeof transcribe !== 'function') {
      setState('error', errorMessage('transcription_failed'), 'error');
      focusErrorAction();
      return;
    }

    lastBlob = blob;
    lastSeconds = seconds;
    const current = (sequence += 1);
    controller = typeof AbortController === 'function' ? new AbortController() : null;
    setState('processing', 'Transcribing voice message…');
    onTranscriptionStart({ seconds });
    if (typeof processingCancelButton.focus === 'function') processingCancelButton.focus();

    try {
      const result = await transcribe({
        blob,
        language,
        signal: controller ? controller.signal : undefined,
      });
      if (destroyed || current !== sequence) return;
      const text = result && typeof result.text === 'string' ? result.text.trim() : '';
      if (!text) {
        // Re-sending the same silent clip cannot produce speech. Clear the
        // retained blob so the error action becomes "Record again", not a
        // pointless "Retry transcription" loop.
        lastBlob = null;
        lastSeconds = 0;
        setState('error', errorMessage('no_speech'), 'error');
        onError({ code: 'no_speech' });
        focusErrorAction();
        return;
      }
      lastBlob = null;
      lastSeconds = 0;
      const reportedDuration = result && Number(result.duration_seconds);
      const durationSeconds = Number.isFinite(reportedDuration) && reportedDuration >= 0
        ? reportedDuration
        : seconds;
      setState('preview', 'Voice message ready', 'success');
      onTranscriptionComplete({
        text,
        language: result && result.language ? String(result.language) : '',
        model: result && result.model ? String(result.model) : '',
        seconds,
        durationSeconds,
      });
    } catch (error) {
      if (error && error.name === 'AbortError') {
        if (current === sequence) setState('idle', '');
        return;
      }
      if (destroyed || current !== sequence) return;
      const message = error && typeof error.message === 'string' && error.message.trim()
        ? error.message
        : errorMessage('transcription_failed');
      setState('error', message, 'error', { retryAfter: error && error.retryAfter });
      onError(error);
      focusErrorAction();
    } finally {
      if (current === sequence) controller = null;
    }
  };

  const recorder = createVoiceRecorder({
    maxSeconds,
    onState: (voiceState, detail = {}) => {
      if (voiceState === 'requesting') {
        resetLevels();
        setState('requesting', 'Requesting microphone access…');
      } else if (voiceState === 'listening') {
        lastLevelAt = 0;
        setState('recording', 'Recording');
        onRecordingStart({ maxSeconds });
        if (!stopButton.hidden && typeof stopButton.focus === 'function') stopButton.focus();
      } else if (voiceState === 'processing') {
        onRecordingStop({ seconds: detail.seconds });
      } else if (voiceState === 'idle' && (state === 'requesting' || state === 'recording')) {
        setState('idle', '');
      }
    },
    onElapsed: (seconds) => {
      timer.textContent = formatDuration(seconds);
    },
    onLevel: updateLevels,
    onComplete: ({ blob, seconds }) => {
      void processBlob(blob, seconds);
    },
    onError: ({ code }) => {
      lastBlob = null;
      lastSeconds = 0;
      const message = errorMessage(code);
      setState('error', message, 'error');
      onError({ code });
      focusErrorAction();
    },
  });

  const start = () => {
    if (destroyed || disabled) return;
    if (state === 'preview') reset();
    if (state !== 'idle' && state !== 'error') return;
    lastBlob = null;
    lastSeconds = 0;
    resetLevels();
    void recorder.start();
  };

  const stop = () => {
    if (state === 'recording') recorder.stop();
  };

  const reset = () => {
    sequence += 1;
    abortController();
    lastBlob = null;
    lastSeconds = 0;
    recorder.cancel();
    if (state !== 'idle') setState('idle', '');
    resetLevels();
  };

  const cancel = ({ focus = true, announce = true } = {}) => {
    const phase = state;
    if (!VOICE_STATES.has(phase)) return;
    const message = announce ? 'Recording cancelled.' : '';
    sequence += 1;
    abortController();
    lastBlob = null;
    lastSeconds = 0;
    recorder.cancel();
    setState('idle', message);
    resetLevels();
    onCancel({ phase });
    if (focus && typeof orb.focus === 'function') orb.focus();
  };

  const retry = () => {
    if (destroyed || disabled) return;
    if (lastBlob) {
      void processBlob(lastBlob, lastSeconds);
      return;
    }
    if (state === 'error') start();
  };

  const setDisabled = (next) => {
    disabled = Boolean(next);
    update();
  };

  const setLanguage = (next) => {
    language = next === 'bg' || next === 'en' ? next : 'auto';
  };

  const languageHandler = () => refreshLanguage();
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('medicore:languagechange', languageHandler);
  }

  orb.addEventListener('click', start);
  cancelButton.addEventListener('click', () => cancel());
  stopButton.addEventListener('click', stop);
  processingCancelButton.addEventListener('click', () => cancel());
  retryButton.addEventListener('click', retry);
  recordAgainButton.addEventListener('click', start);
  errorCancelButton.addEventListener('click', () => cancel());

  const destroy = () => {
    if (destroyed) return;
    destroyed = true;
    sequence += 1;
    abortController();
    stopProcessingTimer();
    recorder.dispose();
    if (pageHideHandler && typeof window !== 'undefined') {
      window.removeEventListener('pagehide', pageHideHandler);
      pageHideHandler = null;
    }
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('medicore:languagechange', languageHandler);
    }
    try { buttonHost.removeChild(orb); } catch { /* already detached */ }
    try { surfaceHost.removeChild(surface); } catch { /* already detached */ }
    try { surfaceHost.removeChild(status); } catch { /* already detached */ }
  };

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    pageHideHandler = () => destroy();
    window.addEventListener('pagehide', pageHideHandler);
  }

  update();
  return {
    start,
    stop,
    cancel,
    retry,
    reset,
    setLanguage,
    setDisabled,
    isBusy: () => ACTIVE_STATES.has(state),
    isActive: () => state !== 'idle',
    getState: () => state,
    destroy,
    orb,
    surface,
  };
}
