// ---------------------------------------------------------------------------
// ai-assistant.js — top-level AI Assistant workspace: general lookups across
// patient records ("which patients are on metformin?").
// Endpoint (docs/API.md): POST /api/v1/ai/ask with { question, thread_id } (no
// patient_id = general lookup mode; the AI Patient tab sends patient_id for
// the patient-scoped mode and is unchanged). `ai-threads.js` owns the
// owner-scoped thread API and compact sidebar rows.
// The page is a ChatGPT-style chat surface: one unified sidebar (MediCore
// navigation + New chat + pinned/recent threads + server search), user
// questions on the right, readable assistant answers with source chips and
// record citations, and a bottom composer with send/stop and the 2,000-char
// limit. Threads are persisted server-side per user; the browser never stores
// clinical or conversation content. Every state is explicit: loading, inline
// stop, 503 "AI assistant unavailable", 429 with retry countdown, generic
// errors via api.describeApiError, and permission denial.
// Composer keys: Enter sends, Shift+Enter inserts a new line; IME composition
// Enter is ignored. A submission is locked before its first await so a double
// click/Enter cannot create two threads or send twice.
// The sidebar is fixed/collapsible on desktop, a drawer on tablet/phone with a
// backdrop, Escape, focus restoration, inert when closed and scroll lock.
// Permission gating: the nav item, sidebar and composer render only for
// accounts with patient:read; the backend re-checks every request server-side.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as aiThreads from './ai-threads.js';
import * as auth from './auth.js';
import * as cache from './cache.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import * as i18n from './i18n.js';
import * as markdown from './markdown.js';
import * as prefetch from './prefetch.js';
import * as ui from './ui.js';
import { createVoiceInput, formatDuration } from './voice-input.js';
import { transcribeViaJob } from './voice-job.js';

const QUESTION_MAX = 2000;

// Plain-text shortcuts that fill the composer. Real queries, no automation.
const SUGGESTED_QUESTIONS = [
  'Which patients have abnormal potassium results?',
  'Which patients are on metformin?',
  'Which patients have the most recent lab results?',
  'Which patients went through me in the last 7 days?',
];

const aiRequest = { controller: null, last: null };
const aiVoice = {
  input: null,
  threadId: null,
  generation: 0,
  preview: null,
  sending: false,
};
const state = {
  user: null,
  selectedThreadId: null,
  selectedThread: null,
  generation: 0,
  sending: false,
  messages: [],
  threads: { pinned: [], recent: [] },
  searchQuery: '',
  searchTimer: null,
  searchResults: null,
  recentOffset: 0,
  recentTotal: 0,
  recentLimit: 20,
  drawerOpen: false,
  denied: false,
};

function setHistoryStatus(message) {
  const status = document.getElementById('ai-history-status');
  if (status) status.textContent = message || '';
}

function setAiStatus(message) {
  const status = document.getElementById('ai-status');
  if (status) status.textContent = message;
}

function focusComposerInput() {
  const input = document.getElementById('ai-question');
  if (input && typeof input.focus === 'function') input.focus();
}

function markVoiceTiming(name) {
  if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return;
  try {
    performance.mark(name);
  } catch {
    // Timing must never affect recording or submission.
  }
}

function measureVoiceTiming(name, startMark, endMark) {
  if (typeof performance === 'undefined' || typeof performance.measure !== 'function') return;
  try {
    performance.measure(name, startMark, endMark);
  } catch {
    // A missing mark only means that one timing sample is unavailable.
  }
}

function aiVoiceActive() {
  return Boolean(aiVoice.input && aiVoice.input.isActive());
}

function updateAiVoiceControls() {
  if (aiVoice.input) {
    aiVoice.input.setDisabled(Boolean(aiRequest.controller) || aiVoice.sending);
  }
}

function voiceLanguageLabel(code) {
  const normalized = String(code || '').toLowerCase();
  if (normalized === 'en') return i18n.t('English');
  if (normalized === 'bg') return i18n.t('Bulgarian');
  return normalized ? normalized.toUpperCase() : '';
}

function renderVoiceMeta(preview) {
  if (!preview || !preview.meta) return;
  ui.clear(preview.meta);
  const items = [];
  const seconds = Number(preview.durationSeconds);
  if (preview.durationSeconds != null && Number.isFinite(seconds) && seconds >= 0) {
    items.push(ui.el('span', { class: 'ai-voice-preview__meta-item' },
      ui.el('span', { class: 'ai-voice-preview__meta-label', text: i18n.t('Duration') }),
      ` ${formatDuration(seconds)}`,
    ));
  }
  if (preview.language) {
    items.push(ui.el('span', { class: 'ai-voice-preview__meta-item' },
      ui.el('span', { class: 'ai-voice-preview__meta-label', text: i18n.t('Language') }),
      ` ${voiceLanguageLabel(preview.language)}`,
    ));
  }
  items.forEach((item, index) => {
    if (index > 0) {
      preview.meta.append(ui.el('span', {
        class: 'ai-voice-preview__meta-sep',
        'aria-hidden': 'true',
        text: '·',
      }));
    }
    preview.meta.append(item);
  });
  preview.meta.hidden = items.length === 0;
}

function setVoicePreviewEditing(editing, { focus = false } = {}) {
  const preview = aiVoice.preview;
  if (!preview) return;
  const next = Boolean(editing);
  preview.editing = next;
  preview.textarea.readOnly = !next;
  if (next) preview.textarea.removeAttribute('readonly');
  else preview.textarea.setAttribute('readonly', '');
  preview.textarea.hidden = !next;
  preview.previewText.hidden = next;
  preview.section.classList.toggle('is-editing', next);
  const editKey = next ? 'Save changes' : 'Edit text';
  preview.editLabel.textContent = i18n.t(editKey);
  preview.edit.setAttribute('aria-label', i18n.t(editKey));
  preview.editPencil.hidden = next;
  preview.editCheck.hidden = !next;
  if (next) {
    if (focus) {
      if (typeof preview.textarea.focus === 'function') preview.textarea.focus();
      if (typeof preview.textarea.setSelectionRange === 'function') {
        preview.textarea.setSelectionRange(0, preview.textarea.value.length);
      }
    }
    return;
  }
  preview.previewText.textContent = preview.textarea.value;
  if (preview.language) preview.previewText.setAttribute('lang', preview.language);
  else preview.previewText.removeAttribute('lang');
  if (focus && typeof preview.edit.focus === 'function') preview.edit.focus();
}

function clearVoicePreview({ focus = false } = {}) {
  const preview = aiVoice.preview;
  if (!preview) return;
  preview.section.hidden = true;
  preview.host.hidden = true;
  preview.textarea.value = '';
  preview.textarea.lang = '';
  preview.previewText.textContent = '';
  preview.previewText.lang = '';
  preview.language = '';
  preview.model = '';
  preview.durationSeconds = null;
  setVoicePreviewEditing(false);
  renderVoiceMeta(preview);
  preview.error.textContent = '';
  preview.error.hidden = true;
  preview.errorSource = '';
  preview.errorParams = null;
  preview.textarea.removeAttribute('aria-invalid');
  preview.count.textContent = i18n.t('0 / 2000 characters');
  preview.count.classList.remove('ai-voice-preview__count--over');
  preview.send.disabled = false;
  if (focus) focusComposerInput();
}

function refreshVoicePreviewLanguage() {
  const preview = aiVoice.preview;
  if (!preview) return;
  preview.eyebrow.textContent = i18n.t('Voice message');
  preview.title.textContent = i18n.t('Voice message ready');
  const editKey = preview.editing ? 'Save changes' : 'Edit text';
  preview.editLabel.textContent = i18n.t(editKey);
  preview.edit.setAttribute('aria-label', i18n.t(editKey));
  preview.transcriptLabel.textContent = i18n.t('Transcript');
  preview.previewText.setAttribute('aria-label', i18n.t('Transcript'));
  preview.sendLabel.textContent = i18n.t('Send voice message');
  preview.discard.textContent = i18n.t('Cancel');
  renderVoiceMeta(preview);
  if (preview.errorSource) {
    preview.error.textContent = i18n.t(preview.errorSource, preview.errorParams);
  }
  if (!preview.section.hidden) updateVoicePreviewCounter();
}

function setVoiceComposerState(voiceState) {
  const active = voiceState !== 'idle';
  const form = document.getElementById('ai-question-form');
  const box = document.getElementById('ai-composer-box');
  const actions = document.getElementById('ai-composer-actions');
  const input = document.getElementById('ai-question');
  if (form) {
    form.classList.toggle('is-voice-mode', active);
    form.classList.toggle('ai-composer--voice', active);
  }
  if (box) box.classList.toggle('is-voice-active', active);
  if (actions) actions.hidden = active;
  if (input) {
    input.hidden = active;
    input.disabled = active || Boolean(aiRequest.controller);
  }
  if (!active) clearVoicePreview();
  syncQuestionCounter();
}

function setVoicePreviewError(source, params = null) {
  const preview = aiVoice.preview;
  if (!preview) return;
  preview.errorSource = source || '';
  preview.errorParams = params;
  const message = source ? i18n.t(source, params) : '';
  preview.error.textContent = message;
  preview.error.hidden = !message;
  if (message) preview.textarea.setAttribute('aria-invalid', 'true');
  else preview.textarea.removeAttribute('aria-invalid');
}

function updateVoicePreviewCounter() {
  const preview = aiVoice.preview;
  if (!preview) return;
  const length = preview.textarea.value.length;
  const over = length > QUESTION_MAX;
  preview.count.textContent = `${length} / ${QUESTION_MAX} characters`;
  preview.count.classList.toggle('ai-voice-preview__count--over', over);
  if (over) {
    setVoicePreviewError(
      'Voice messages are limited to {max} characters. Shorten it before sending.',
      { max: QUESTION_MAX },
    );
  }
  preview.send.disabled = Boolean(
    aiVoice.sending
    || aiRequest.controller
    || over,
  );
}

function showVoicePreview({ text, language = '', model = '', durationSeconds = 0 }, { announce = true } = {}) {
  const preview = ensureVoicePreview();
  if (!preview) return;
  preview.textarea.value = text;
  preview.previewText.textContent = text;
  preview.language = language;
  preview.model = model;
  preview.durationSeconds = Number.isFinite(Number(durationSeconds))
    ? Number(durationSeconds)
    : 0;
  if (language) {
    preview.textarea.setAttribute('lang', language);
    preview.previewText.setAttribute('lang', language);
  } else {
    preview.textarea.removeAttribute('lang');
    preview.previewText.removeAttribute('lang');
  }
  preview.section.hidden = false;
  preview.host.hidden = false;
  setVoicePreviewEditing(false);
  renderVoiceMeta(preview);
  setVoicePreviewError('');
  updateVoicePreviewCounter();
  if (announce) setAiStatus(i18n.t('Voice message ready'));
  if (typeof preview.previewText.focus === 'function') preview.previewText.focus();
}

function showFailedVoicePreview(question, audioMeta) {
  if (!aiVoice.preview || !question) return;
  showVoicePreview({
    text: question,
    language: audioMeta && audioMeta.language ? String(audioMeta.language) : '',
    model: audioMeta && audioMeta.model ? String(audioMeta.model) : '',
    durationSeconds: audioMeta ? Number(audioMeta.durationSeconds) || 0 : 0,
  }, { announce: false });
}

function ensureVoicePreview() {
  if (aiVoice.preview) return aiVoice.preview;
  const host = document.getElementById('ai-voice-preview');
  if (!host) return null;

  const titleId = 'ai-voice-preview-title';
  const errorId = 'ai-voice-preview-error';
  const countId = 'ai-voice-preview-count';
  const transcriptId = 'ai-voice-transcript';

  const textarea = ui.el('textarea', {
    id: transcriptId,
    class: 'ai-voice-preview__transcript',
    rows: '3',
    spellcheck: 'true',
    readOnly: true,
    hidden: true,
    'data-no-i18n': '',
    'aria-describedby': `${countId} ${errorId}`,
  });
  const previewText = ui.el('p', {
    id: `${transcriptId}-preview`,
    class: 'ai-voice-preview__text',
    tabindex: '0',
    'data-no-i18n': '',
    'aria-label': i18n.t('Transcript'),
  });
  const meta = ui.el('p', { class: 'ai-voice-preview__meta', hidden: true });
  const count = ui.el('p', { class: 'ai-voice-preview__count', id: countId, text: i18n.t('0 / 2000 characters') });
  const error = ui.el('p', {
    class: 'ai-voice-preview__error',
    id: errorId,
    role: 'alert',
    hidden: true,
  });
  const send = ui.el('button', {
    type: 'button',
    class: 'ai-voice-preview__send',
    id: 'ai-voice-send',
  });
  const sendLabel = ui.el('span', { text: i18n.t('Send voice message') });
  send.append(ui.icon('send'), sendLabel);
  const discard = ui.el('button', {
    type: 'button',
    class: 'ai-voice-preview__discard',
    id: 'ai-voice-discard',
    text: i18n.t('Cancel'),
  });
  const edit = ui.el('button', {
    type: 'button',
    class: 'ai-voice-preview__edit',
    id: 'ai-voice-edit',
  });
  const editLabel = ui.el('span', { text: i18n.t('Edit text') });
  const editPencil = ui.icon('pencil');
  const editCheck = ui.icon('check');
  editCheck.hidden = true;
  edit.append(editPencil, editCheck, editLabel);

  const eyebrow = ui.el('p', { class: 'ai-voice-preview__eyebrow', text: i18n.t('Voice message') });
  const title = ui.el('h3', { class: 'ai-voice-preview__title', id: titleId, text: i18n.t('Voice message ready') });
  const transcriptLabel = ui.el('label', { class: 'visually-hidden', for: transcriptId, text: i18n.t('Transcript') });
  const section = ui.el('section', {
    class: 'ai-voice-preview',
    'aria-labelledby': titleId,
    hidden: true,
  },
    ui.el('div', { class: 'ai-voice-preview__head' },
      ui.el('span', { class: 'ai-voice-preview__icon' }, ui.icon('mic')),
      ui.el('div', { class: 'ai-voice-preview__copy' },
        eyebrow,
        title,
        meta,
      ),
      edit,
    ),
    transcriptLabel,
    previewText,
    textarea,
    error,
    ui.el('div', { class: 'ai-voice-preview__foot' }, count),
    ui.el('div', { class: 'ai-voice-preview__actions' }, discard, send),
  );

  textarea.addEventListener('input', () => {
    setVoicePreviewError('');
    updateVoicePreviewCounter();
  });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (event.preventDefault) event.preventDefault();
      const current = aiVoice.preview;
      if (current && current.editing) {
        setVoicePreviewEditing(false, { focus: true });
        return;
      }
      discardAiVoice();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      if (event.preventDefault) event.preventDefault();
      submitVoiceMessage();
    }
  });
  edit.addEventListener('click', () => {
    const current = aiVoice.preview;
    if (!current) return;
    setVoicePreviewEditing(!current.editing, { focus: true });
  });
  discard.addEventListener('click', () => discardAiVoice());
  send.addEventListener('click', () => submitVoiceMessage());

  host.append(section);
  aiVoice.preview = {
    host,
    section,
    textarea,
    previewText,
    meta,
    count,
    error,
    send,
    sendLabel,
    discard,
    edit,
    editLabel,
    editPencil,
    editCheck,
    eyebrow,
    title,
    transcriptLabel,
    editing: false,
    language: '',
    model: '',
    durationSeconds: null,
  };
  return aiVoice.preview;
}

function resetAiVoice() {
  clearVoicePreview();
  if (aiVoice.input) aiVoice.input.reset();
}

function discardAiVoice({ focus = true } = {}) {
  clearVoicePreview();
  if (aiVoice.input && aiVoice.input.isActive()) {
    aiVoice.input.cancel({ focus });
  } else if (focus) {
    focusComposerInput();
  }
}

async function submitVoiceMessage() {
  const preview = aiVoice.preview;
  if (!preview || preview.section.hidden || aiVoice.sending || aiRequest.controller) return;
  const text = preview.textarea.value.trim();
  if (!text) {
    setVoicePreviewError('Enter or edit a voice message before sending.');
    if (typeof preview.textarea.focus === 'function') preview.textarea.focus();
    return;
  }
  if (text.length > QUESTION_MAX) {
    setVoicePreviewError(
      'Voice messages are limited to {max} characters. Shorten it before sending.',
      { max: QUESTION_MAX },
    );
    if (typeof preview.textarea.focus === 'function') preview.textarea.focus();
    return;
  }
  if (
    aiVoice.threadId !== state.selectedThreadId
    || aiVoice.generation !== state.generation
  ) {
    resetAiVoice();
    setAiStatus(i18n.t('Transcription discarded because the conversation changed.'));
    return;
  }

  const audioMeta = {
    language: preview.language,
    model: preview.model,
    durationSeconds: preview.durationSeconds,
  };
  aiVoice.sending = true;
  preview.send.disabled = true;
  updateAiVoiceControls();
  clearVoicePreview();
  if (aiVoice.input) aiVoice.input.reset();
  try {
    await askAssistant(text, { source: 'voice', audioMeta });
  } finally {
    aiVoice.sending = false;
    updateAiVoiceControls();
    if (aiVoice.preview && !aiVoice.preview.section.hidden) {
      updateVoicePreviewCounter();
    }
    syncQuestionCounter();
    focusComposerInput();
  }
}

function initAiVoice(canVoice) {
  const buttonHost = document.getElementById('ai-voice-button');
  const surfaceHost = document.getElementById('ai-voice-surface-host');
  const previewHost = document.getElementById('ai-voice-preview');
  if (!buttonHost || !surfaceHost || !previewHost) return;
  if (!canVoice) {
    buttonHost.hidden = true;
    surfaceHost.hidden = true;
    previewHost.hidden = true;
    return;
  }
  buttonHost.hidden = false;
  surfaceHost.hidden = false;
  previewHost.hidden = true;
  ensureVoicePreview();
  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('medicore:languagechange', refreshVoicePreviewLanguage);
  }
  aiVoice.input = createVoiceInput({
    buttonHost,
    surfaceHost,
    idPrefix: 'ai-voice',
    language: 'auto',
    transcribe: ({ blob, language, signal }) => transcribeViaJob({ blob, language, signal }),
    onRecordingStart: () => {
      aiVoice.threadId = state.selectedThreadId;
      aiVoice.generation = state.generation;
      markVoiceTiming('voice:recording-start');
      setAiStatus(i18n.t('Recording'));
    },
    onRecordingStop: () => {
      markVoiceTiming('voice:recording-stop');
      measureVoiceTiming('voice:recording', 'voice:recording-start', 'voice:recording-stop');
      setAiStatus(i18n.t('Transcribing voice message…'));
    },
    onTranscriptionStart: () => {
      setAiStatus(i18n.t('Transcribing voice message…'));
    },
    onTranscriptionComplete: ({ text, language, model, durationSeconds }) => {
      markVoiceTiming('voice:preview-ready');
      measureVoiceTiming('voice:stop-to-preview', 'voice:recording-stop', 'voice:preview-ready');
      if (
        aiVoice.threadId !== state.selectedThreadId
        || aiVoice.generation !== state.generation
      ) {
        resetAiVoice();
        setAiStatus(i18n.t('Transcription discarded because the conversation changed.'));
        return;
      }
      showVoicePreview({ text, language, model, durationSeconds });
    },
    onStateChange: (voiceState) => {
      setVoiceComposerState(voiceState);
    },
    onCancel: ({ phase }) => {
      clearVoicePreview();
      setAiStatus(
        phase === 'requesting' || phase === 'recording'
          ? i18n.t('Recording cancelled.')
          : i18n.t('Voice message discarded.'),
      );
    },
    onError: (error) => {
      if (error && typeof error.message === 'string' && error.message.trim()) {
        setAiStatus(i18n.t(error.message));
      }
    },
  });
  updateAiVoiceControls();
}

function syncQuestionCounter() {
  const input = document.getElementById('ai-question');
  const submit = document.getElementById('ai-submit');
  const errorNode = document.getElementById('ai-question-error');
  if (!input || !submit) return;

  const length = input.value.length;
  const over = length > QUESTION_MAX;
  if (over) {
    input.setAttribute('aria-invalid', 'true');
    if (errorNode) {
      errorNode.textContent = `Questions are limited to ${QUESTION_MAX} characters. Shorten your question to ask.`;
      errorNode.hidden = false;
    }
  } else {
    input.removeAttribute('aria-invalid');
    if (errorNode) {
      errorNode.textContent = '';
      errorNode.hidden = true;
    }
  }
  submit.disabled = length === 0
    || over
    || aiVoiceActive()
    || aiVoice.sending
    || Boolean(aiRequest.controller);
}

function renderSuggestedQuestions() {
  const host = document.getElementById('ai-suggestions');
  if (!host) return;
  ui.clear(host);
  for (const question of SUGGESTED_QUESTIONS) {
    host.append(ui.el('button', {
      class: 'chip chip--action hit-slop',
      type: 'button',
      text: question,
      onClick: () => {
        const input = document.getElementById('ai-question');
        if (!input) return;
        input.value = i18n.t(question);
        syncQuestionCounter();
        if (typeof input.focus === 'function') input.focus();
      },
    }));
  }
}

/** Enter sends; Shift+Enter inserts a new line (documented in the hint). */
function onComposerKeydown(event) {
  if (!event || event.key !== 'Enter') return;
  if (event.shiftKey) return;
  // `isComposing` covers modern IMEs; keyCode 229 covers older browsers that
  // report the composition-confirm Enter as a normal key.
  if (event.isComposing || event.keyCode === 229) return;
  if (event.preventDefault) event.preventDefault();
  void askAssistant();
}

function chatBubble(variant, ...children) {
  return ui.el('div', { class: `chat-bubble chat-bubble--${variant}` }, children.flat());
}

function chatMeta(text) {
  return ui.el('p', { class: 'chat-bubble__meta', text });
}

const CITATION_TYPE_LABELS = {
  patient: 'Patient',
  encounter: 'Encounter',
  clinical_note: 'Clinical note',
  lab_result: 'Lab result',
  prescription: 'Prescription',
};

function citationLabel(citation) {
  const reference = i18n.t('Record reference');
  if (typeof citation === 'string') return `${reference}: ${citation}`;
  if (citation && typeof citation === 'object') {
    const type = citation.type || citation.resource_type || citation.kind;
    const id = citation.id || citation.resource_id || citation.record_id;
    if (type && id) {
      const fallback = String(type).replace(/_/g, ' ');
      const kind = i18n.t(CITATION_TYPE_LABELS[type] || `${fallback.charAt(0).toUpperCase()}${fallback.slice(1)}`);
      return `${kind} ${id}`;
    }
    if (id) return `${reference}: ${id}`;
  }
  return reference;
}

function citationHref(citation, knownPatientId) {
  if (!citation || typeof citation !== 'object') return null;
  const type = citation.type || citation.resource_type || citation.kind;
  const id = citation.id || citation.resource_id || citation.record_id;
  if (!id) return null;
  if (type === 'patient') return `patient.html?id=${encodeURIComponent(id)}`;
  if (knownPatientId && ['encounter', 'lab_result', 'prescription'].includes(type)) {
    return `patient.html?id=${encodeURIComponent(knownPatientId)}`;
  }
  return null;
}

function citationsBlock(citations) {
  const patientIds = [...new Set(
    citations
      .filter((citation) => citation && typeof citation === 'object' && (citation.type || citation.resource_type) === 'patient')
      .map((citation) => String(citation.id || citation.resource_id || '')),
  )].filter(Boolean);
  const knownPatientId = patientIds.length === 1 ? patientIds[0] : null;

  return ui.el('div', { class: 'ai-citations' },
    ui.el('p', { class: 'field-hint', text: i18n.t('Records consulted:') }),
    ui.el('ul', { class: 'compact-list' },
      citations.map((citation) => {
        const href = citationHref(citation, knownPatientId);
        return ui.el('li', {},
          href
            ? ui.el('a', { href, text: citationLabel(citation) })
            : ui.el('span', { text: citationLabel(citation) }),
        );
      }),
    ),
  );
}

function copyResponseButton(answer) {
  const label = ui.el('span', { text: i18n.t('Copy') });
  const button = ui.el('button', {
    type: 'button',
    class: 'ai-message-action',
    onClick: async () => {
      try {
        if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
          throw new Error('clipboard unavailable');
        }
        await navigator.clipboard.writeText(answer);
        label.textContent = i18n.t('Copied');
        button.dataset.state = 'success';
      } catch {
        label.textContent = i18n.t('Copy failed');
        button.dataset.state = 'error';
      }
      setTimeout(() => {
        label.textContent = i18n.t('Copy');
        delete button.dataset.state;
      }, 2000);
    },
  }, ui.icon('copy'), label);
  return button;
}

function renderAssistantMessage(container, message) {
  const answer = typeof message.content === 'string' ? message.content.trim() : '';
  const tools = Array.isArray(message.used_tools) ? message.used_tools : [];
  const citations = Array.isArray(message.citations) ? message.citations : [];
  const bubble = chatBubble('assistant');
  bubble.prepend(ui.assistantTurnHead());

  const answerNode = answer ? markdown.answerBody(answer) : null;
  if (answerNode) {
    answerNode.setAttribute('data-no-i18n', '');
    bubble.append(answerNode);
  } else {
    bubble.append(ui.el('p', { class: 'text-muted', text: i18n.t('The assistant returned no answer text.') }));
  }
  if (tools.length > 0) {
    bubble.append(
      ui.el('div', { class: 'ai-sources' },
        ui.el('p', { class: 'field-hint', text: i18n.t('Sources consulted:') }),
        ui.el('ul', { class: 'chip-list' },
          tools.map((tool) => ui.el('li', { class: 'chip', text: String(tool) })),
        ),
      ),
    );
  }
  if (citations.length > 0) bubble.append(citationsBlock(citations));
  if (answer) {
    bubble.append(ui.el('div', { class: 'ai-message-actions' }, copyResponseButton(answer)));
  }
  const when = ui.formatDateTime(message.created_at) || '';
  if (when) bubble.append(chatMeta(when));
  container.append(bubble);
}

function voiceMessageBadge(message) {
  const seconds = message ? Number(message.durationSeconds) : NaN;
  const duration = Number.isFinite(seconds) && seconds >= 0 ? formatDuration(seconds) : '';
  return ui.el('p', { class: 'chat-bubble__voice' },
    ui.icon('mic'),
    ui.el('span', { text: i18n.t('Voice message') }),
    duration ? ui.el('span', { class: 'chat-bubble__voice-time', text: duration }) : null,
  );
}

function renderUserMessage(container, message) {
  const text = typeof message.content === 'string' ? message.content.trim() : '';
  container.append(
    chatBubble('user',
      message.source === 'voice' ? voiceMessageBadge(message) : null,
      ui.el('p', {
        class: 'chat-bubble__question',
        text,
        'data-no-i18n': '',
        lang: message.language || null,
      }),
      chatMeta(ui.formatDateTime(message.created_at) || ''),
    ),
  );
}

function emptyStateNode() {
  return ui.el('section', {
    class: 'ai-empty',
    id: 'ai-empty-state',
    'aria-labelledby': 'ai-empty-heading',
  },
    ui.el('p', { class: 'ai-empty__eyebrow', text: i18n.t('AI Assistant') }),
    ui.el('h2', { id: 'ai-empty-heading', text: i18n.t('How can MediCore help today?') }),
    ui.el('p', {
      class: 'ai-empty__text',
      id: 'ai-empty-note',
      text: i18n.t('Ask questions about authorized patient records, laboratory results, prescriptions and clinical workflows.'),
    }),
    ui.el('div', { class: 'ai-suggestions', id: 'ai-suggestions', 'aria-label': i18n.t('Suggested questions') }),
    ui.el('p', {
      class: 'ai-empty__notice',
      text: i18n.t('Answers are informational and built only from records your account may read. Review every answer before clinical use.'),
    }),
  );
}

function showEmptyState() {
  const region = document.getElementById('ai-response-region');
  if (!region) return;
  ui.clear(region);
  region.append(emptyStateNode());
  state.messages = [];
  renderSuggestedQuestions();
  setAiContext();
  scrollToBottom();
}

function setAiContext() {
  const label = document.getElementById('ai-context-label');
  if (!label) return;
  label.textContent = i18n.t('General lookup');
}

function scrollToBottom() {
  const scroll = document.getElementById('ai-chat-scroll');
  if (!scroll) return;
  scroll.scrollTop = scroll.scrollHeight;
}

function renderThreadMessages() {
  const region = document.getElementById('ai-response-region');
  if (!region) return;
  ui.clear(region);
  if (!Array.isArray(state.messages) || state.messages.length === 0) {
    region.append(emptyStateNode());
    renderSuggestedQuestions();
    setAiContext();
    return;
  }
  for (const message of state.messages) {
    if (message.role === 'user') renderUserMessage(region, message);
    else renderAssistantMessage(region, message);
  }
  scrollToBottom();
}

function renderPendingTurn(container) {
  const turn = ui.el('div', { class: 'ai-turn', role: 'status' });
  turn.classList.add('blur-region', 'is-loading');
  turn.append(
    ui.el('div', { class: 'state-panel' },
      ui.el('div', { class: 'state-panel__media' }, ui.heartLoader({ size: 'lg', label: '' })),
      ui.el('p', { class: 'state-panel__title', text: i18n.t('Consulting the assistant…') }),
      ui.el('p', {
        class: 'state-panel__text',
        text: i18n.t('The assistant is searching the records your account may read.'),
      }),
    ),
  );
  container.append(turn);
  scrollToBottom();
  return turn;
}

function renderAiUnavailable(container) {
  container.append(
    ui.el('div', { class: 'state-panel state-panel--empty' },
      ui.el('h3', { class: 'state-panel__title', text: i18n.t('AI assistant unavailable') }),
      ui.el('p', {
        class: 'state-panel__text',
        text: i18n.t('The AI assistant is switched off or unreachable in this deployment. It runs without a language model unless one is configured, so assistant answers can be unavailable. Everything else on this page keeps working, and you can try again later.'),
      }),
    ),
  );
  setAiStatus(i18n.t('AI assistant unavailable.'));
}

function renderAiRateLimited(container, error) {
  const seconds = error && error.retryAfter ? Math.ceil(error.retryAfter) : null;
  container.append(
    ui.el('div', { class: 'state-panel state-panel--empty' },
      ui.el('h3', { class: 'state-panel__title', text: i18n.t('Too many questions') }),
      ui.el('p', {
        class: 'state-panel__text',
        text: seconds
          ? i18n.t('You have asked too many questions in a short time. Please retry in {seconds} seconds.', { seconds })
          : i18n.t('You have asked too many questions in a short time. Please wait a moment and try again.'),
      }),
    ),
  );
  setAiStatus(seconds ? i18n.t('Too many questions. Retry in {seconds} seconds.', { seconds }) : i18n.t('Too many questions.'));
}

function renderAiError(container, error) {
  if (error instanceof api.ApiError && error.status === 503) {
    renderAiUnavailable(container);
    return;
  }
  if (error instanceof api.ApiError && error.status === 429) {
    renderAiRateLimited(container, error);
    return;
  }
  ui.renderErrorState(container, error, {
    describe: api.describeApiError,
    headingTag: 'h3',
  });
  setAiStatus(i18n.t('The assistant request did not succeed. See the message on this page.'));
}

/* ------------------------------------------------------- sidebar + threads */

function drawerBreakpointMatches() {
  try {
    return Boolean(
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 959px)').matches,
    );
  } catch {
    return false;
  }
}

function setDrawerOpen(open, { focus = true } = {}) {
  const sidebar = document.getElementById('ai-history');
  const toggle = document.getElementById('ai-history-toggle');
  const backdrop = document.getElementById('ai-rail-backdrop');
  const close = document.getElementById('ai-history-close');
  const main = document.getElementById('main');
  state.drawerOpen = Boolean(open);
  if (sidebar) {
    sidebar.classList.toggle('is-open', state.drawerOpen);
    // On tablets/phones the closed sidebar is off-canvas; keep it out of the
    // tab order and make the covered main column inert while it is open.
    // Desktop always leaves both regions interactive.
    if (drawerBreakpointMatches()) {
      if (state.drawerOpen) {
        sidebar.removeAttribute('inert');
        sidebar.setAttribute('aria-hidden', 'false');
        if (main) main.setAttribute('inert', '');
      } else {
        sidebar.setAttribute('inert', '');
        sidebar.setAttribute('aria-hidden', 'true');
        if (main) main.removeAttribute('inert');
      }
    } else {
      sidebar.removeAttribute('inert');
      sidebar.removeAttribute('aria-hidden');
      if (main) main.removeAttribute('inert');
    }
  }
  if (toggle) toggle.setAttribute('aria-expanded', state.drawerOpen ? 'true' : 'false');
  if (backdrop) backdrop.hidden = !state.drawerOpen;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('ai-drawer-open', state.drawerOpen);
  }
  if (state.drawerOpen && focus && close && typeof close.focus === 'function') close.focus();
}

function syncDrawerMode() {
  if (drawerBreakpointMatches()) {
    // The desktop collapse state would hide the drawer's own contents; phones
    // and tablets always use the full drawer. Do not steal focus on resize.
    setSidebarCollapsed(false);
    setDrawerOpen(state.drawerOpen, { focus: false });
    return;
  }
  // Returning to desktop: the sidebar is always visible, so close the mobile
  // drawer state without stealing focus.
  const sidebar = document.getElementById('ai-history');
  if (state.drawerOpen) {
    state.drawerOpen = false;
    if (sidebar) sidebar.classList.remove('is-open');
    const backdrop = document.getElementById('ai-rail-backdrop');
    if (backdrop) backdrop.hidden = true;
    const toggle = document.getElementById('ai-history-toggle');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    if (document.body) document.body.classList.remove('ai-drawer-open');
  }
  if (sidebar) {
    sidebar.removeAttribute('inert');
    sidebar.removeAttribute('aria-hidden');
  }
  const main = document.getElementById('main');
  if (main) main.removeAttribute('inert');
}

function closeDrawer({ restoreFocus = true } = {}) {
  if (!state.drawerOpen) return;
  setDrawerOpen(false);
  if (restoreFocus) {
    const toggle = document.getElementById('ai-history-toggle');
    if (toggle && typeof toggle.focus === 'function') toggle.focus();
  }
}

function setSidebarCollapsed(collapsed) {
  const shell = document.getElementById('ai-workspace');
  const button = document.getElementById('ai-sidebar-collapse');
  if (!shell) return;
  shell.classList.toggle('is-sidebar-collapsed', collapsed);
  if (button) {
    button.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    button.setAttribute('aria-label', collapsed ? i18n.t('Expand sidebar') : i18n.t('Collapse sidebar'));
  }
}

function renderThreadLists() {
  const pinnedSection = document.getElementById('ai-pinned-section');
  const pinnedList = document.getElementById('ai-pinned-list');
  const recentList = document.getElementById('ai-history-list');
  const recentHeading = document.getElementById('ai-recent-heading');
  const loadMore = document.getElementById('ai-load-more');
  const searching = Boolean(state.searchQuery.trim());
  const pinned = state.threads.pinned;
  const recent = searching ? (state.searchResults || []) : state.threads.recent;

  if (pinnedSection) pinnedSection.hidden = searching || pinned.length === 0;
  if (recentHeading) recentHeading.textContent = searching ? i18n.t('Search results') : i18n.t('Recent');
  aiThreads.renderThreadList(pinnedList, pinned, {
    selectedKey: state.selectedThreadId,
    emptyText: i18n.t('No conversations yet.'),
    onSelect: selectThread,
    onPin: pinThread,
    onDelete: deleteThread,
  });
  aiThreads.renderThreadList(recentList, recent, {
    selectedKey: state.selectedThreadId,
    emptyText: searching
      ? i18n.t('No conversations match your search.')
      : (pinned.length > 0 ? i18n.t('No recent conversations.') : i18n.t('No conversations yet.')),
    onSelect: selectThread,
    onPin: pinThread,
    onDelete: deleteThread,
  });
  if (loadMore) {
    loadMore.hidden = searching || state.recentOffset >= state.recentTotal;
  }
}

async function loadThreads({ quiet = false } = {}) {
  const list = document.getElementById('ai-history-list');
  if (!quiet && list) {
    aiThreads.renderThreadList(list, [], { emptyText: i18n.t('Loading conversations…') });
  }
  try {
    const [pinned, recent] = await Promise.all([
      aiThreads.fetchThreads({ pinned: true, scope: 'general', limit: 20 }),
      aiThreads.fetchThreads({ pinned: false, scope: 'general', limit: state.recentLimit }),
    ]);
    state.threads.pinned = Array.isArray(pinned.items) ? pinned.items : [];
    state.threads.recent = Array.isArray(recent.items) ? recent.items : [];
    state.recentOffset = state.threads.recent.length;
    state.recentTotal = Number(recent.total) || 0;
    renderThreadLists();
  } catch (error) {
    if (list) aiThreads.renderThreadFailure(list, error, () => loadThreads());
  }
}

async function refreshThreads() {
  if (state.searchQuery.trim()) await runSearch();
  else await loadThreads({ quiet: true });
}

async function runSearch() {
  const query = state.searchQuery.trim();
  if (!query) {
    state.searchResults = null;
    await loadThreads();
    return;
  }
  const list = document.getElementById('ai-history-list');
  if (list) aiThreads.renderThreadList(list, [], { emptyText: i18n.t('Searching…') });
  try {
    const page = await aiThreads.fetchThreads({ q: query, scope: 'general', limit: 20 });
    if (state.searchQuery.trim() !== query) return;
    state.searchResults = Array.isArray(page.items) ? page.items : [];
    renderThreadLists();
  } catch (error) {
    if (list) aiThreads.renderThreadFailure(list, error, () => runSearch());
  }
}

async function loadMoreThreads() {
  if (state.searchQuery.trim() || state.recentOffset >= state.recentTotal) return;
  try {
    const page = await aiThreads.fetchThreads({
      pinned: false,
      scope: 'general',
      limit: state.recentLimit,
      offset: state.recentOffset,
    });
    const items = Array.isArray(page.items) ? page.items : [];
    state.threads.recent = [...state.threads.recent, ...items];
    state.recentOffset += items.length;
    state.recentTotal = Number(page.total) || state.recentTotal;
    renderThreadLists();
  } catch (error) {
    const list = document.getElementById('ai-history-list');
    if (list) aiThreads.renderThreadFailure(list, error, () => loadMoreThreads());
  }
}

function setSending(sending) {
  state.sending = Boolean(sending);
  const input = document.getElementById('ai-question');
  const submit = document.getElementById('ai-submit');
  const stop = document.getElementById('ai-stop');
  if (submit) {
    submit.hidden = state.sending;
    submit.disabled = state.sending;
  }
  if (stop) stop.hidden = !state.sending;
  if (input) input.disabled = state.sending || aiVoiceActive();
  updateAiVoiceControls();
  syncQuestionCounter();
}

function resetRequestControls() {
  state.sending = false;
  const input = document.getElementById('ai-question');
  const submit = document.getElementById('ai-submit');
  const stop = document.getElementById('ai-stop');
  if (submit) {
    submit.hidden = false;
    submit.disabled = false;
  }
  if (stop) stop.hidden = true;
  if (input) input.disabled = aiVoiceActive();
  updateAiVoiceControls();
  syncQuestionCounter();
}

async function selectThread(thread) {
  if (!thread || !thread.id) return;
  const threadId = String(thread.id);
  resetAiVoice();
  if (state.selectedThreadId === threadId && state.messages.length > 0) {
    closeDrawer();
    return;
  }
  state.generation += 1;
  state.selectedThreadId = threadId;
  state.selectedThread = thread;
  state.messages = [];
  if (aiRequest.controller) aiRequest.controller.abort();
  resetRequestControls();
  closeDrawer({ restoreFocus: false });
  const region = document.getElementById('ai-response-region');
  if (region) {
    ui.clear(region);
    region.append(ui.el('div', { class: 'state-panel' },
      ui.el('div', { class: 'state-panel__media' }, ui.heartLoader({ size: 'lg', label: '' })),
      ui.el('p', { class: 'state-panel__title', text: i18n.t('Loading conversation…') }),
    ));
  }
  setAiContext();
  renderThreadLists();
  try {
    const page = await aiThreads.fetchThreadMessages(threadId, { limit: 100 });
    if (state.selectedThreadId !== threadId) return;
    state.messages = Array.isArray(page.items) ? page.items : [];
    renderThreadMessages();
    const input = document.getElementById('ai-question');
    if (input && typeof input.focus === 'function') input.focus();
  } catch (error) {
    if (state.selectedThreadId !== threadId) return;
    ui.clear(region);
    ui.renderErrorState(region, error, {
      describe: api.describeApiError,
      headingTag: 'h3',
      onRetry: () => selectThread(thread),
    });
  }
}

function newChat() {
  if (state.denied) return;
  resetAiVoice();
  state.generation += 1;
  state.selectedThreadId = null;
  state.selectedThread = null;
  if (aiRequest.controller) aiRequest.controller.abort();
  resetRequestControls();
  showEmptyState();
  renderThreadLists();
  closeDrawer({ restoreFocus: false });
  focusComposerInput();
}

async function pinThread(thread) {
  if (!thread || !thread.id) return;
  try {
    await aiThreads.updateThread(thread.id, { pinned: !thread.pinned });
    await refreshThreads();
    setHistoryStatus(i18n.t(thread.pinned ? 'Conversation unpinned.' : 'Conversation pinned.'));
  } catch (error) {
    const info = api.describeApiError(error);
    ui.showGlobalBanner({ tone: 'danger', message: info.message });
  }
}

async function deleteThread(thread) {
  if (!thread || !thread.id) return;
  const confirmed = await ui.confirmDialog({
    title: i18n.t('Delete this conversation?'),
    message: i18n.t('This removes this question and answer from your history. Other conversations are kept. This cannot be undone.'),
    confirmLabel: i18n.t('Delete conversation'),
    cancelLabel: i18n.t('Keep conversation'),
    danger: true,
  });
  if (!confirmed) return;
  try {
    await aiThreads.deleteThread(thread.id);
    if (state.selectedThreadId === String(thread.id)) newChat();
    await refreshThreads();
    setHistoryStatus(i18n.t('Conversation deleted.'));
  } catch (error) {
    const info = api.describeApiError(error);
    ui.showGlobalBanner({ tone: 'danger', message: info.message });
  }
}

async function clearHistory() {
  const confirmed = await ui.confirmDialog({
    title: i18n.t('Clear your question history?'),
    message: i18n.t('This permanently removes every saved question and answer from your account — all patients and general lookups. It cannot be undone.'),
    confirmLabel: i18n.t('Clear history'),
    cancelLabel: i18n.t('Keep history'),
    danger: true,
  });
  if (!confirmed) return;
  try {
    await aiThreads.clearThreads();
    state.threads = { pinned: [], recent: [] };
    state.searchResults = null;
    state.searchQuery = '';
    const search = document.getElementById('ai-history-search');
    if (search) search.value = '';
    newChat();
    renderThreadLists();
    setHistoryStatus(i18n.t('Your question history was cleared.'));
    setAiStatus(i18n.t('Your question history was cleared.'));
  } catch (error) {
    const list = document.getElementById('ai-history-list');
    if (list) aiThreads.renderThreadFailure(list, error, () => loadThreads());
  }
}

async function askAssistant(questionOverride = null, { source = 'text', audioMeta = null } = {}) {
  if (state.sending) return;
  const input = document.getElementById('ai-question');
  const region = document.getElementById('ai-response-region');
  const typed = input ? input.value : '';
  const question = (typeof questionOverride === 'string' ? questionOverride : typed).trim();
  const fromVoice = source === 'voice';

  if (!fromVoice && aiVoiceActive()) {
    setAiStatus(i18n.t('Finish or cancel the voice message first.'));
    return;
  }
  if (!question || question.length > QUESTION_MAX) {
    if (!fromVoice) syncQuestionCounter();
    return;
  }

  // A typed resend after a failed voice send dismisses the preserved preview.
  if (!fromVoice) clearVoicePreview();

  // Lock before the first await: a fast double Enter / double click must not
  // create two threads or send the question twice.
  setSending(true);

  if (!state.selectedThreadId) {
    try {
      const created = await aiThreads.createThread({
        title: question.replace(/\s+/g, ' ').slice(0, 80),
      });
      state.selectedThreadId = String(created.id);
      state.selectedThread = created;
      state.threads.recent = [created, ...state.threads.recent];
      state.recentOffset += 1;
      state.recentTotal += 1;
      renderThreadLists();
    } catch (error) {
      resetRequestControls();
      const info = api.describeApiError(error);
      ui.showGlobalBanner({ tone: 'danger', message: info.message });
      return;
    }
  }

  const threadId = state.selectedThreadId;
  const generation = state.generation;
  const localUser = {
    id: `local-user-${Date.now()}`,
    role: 'user',
    content: question,
    source: fromVoice ? 'voice' : 'typed',
    used_tools: [],
    citations: [],
    model: null,
    language: fromVoice && audioMeta && audioMeta.language ? String(audioMeta.language) : null,
    durationSeconds: fromVoice && audioMeta ? audioMeta.durationSeconds : null,
    created_at: new Date().toISOString(),
  };
  state.messages = [...state.messages, localUser];
  if (region) {
    const empty = region.querySelector('#ai-empty-state');
    if (empty) ui.clear(region);
    renderThreadMessages();
  }
  const pending = region ? renderPendingTurn(region) : null;
  if (region) region.setAttribute('aria-busy', 'true');

  if (aiRequest.controller) aiRequest.controller.abort();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  aiRequest.controller = controller;
  aiRequest.last = { question, source, audioMeta };
  setSending(true);
  setAiStatus(i18n.t('Consulting the assistant…'));
  if (input && !fromVoice) input.value = '';
  if (!fromVoice) syncQuestionCounter();

  try {
    const payload = await api.post(
      '/ai/ask',
      {
        question,
        thread_id: threadId,
        source: fromVoice ? 'voice' : 'typed',
      },
      controller ? { signal: controller.signal } : undefined,
    );
    if (state.generation !== generation || state.selectedThreadId !== threadId) return;
    if (pending) ui.clear(pending);
    const assistant = {
      id: `local-assistant-${Date.now()}`,
      role: 'assistant',
      content: payload.answer,
      source: fromVoice ? 'voice' : 'typed',
      used_tools: Array.isArray(payload.used_tools) ? payload.used_tools : [],
      citations: Array.isArray(payload.citations) ? payload.citations : [],
      model: payload.model || '',
      created_at: new Date().toISOString(),
    };
    state.messages = [...state.messages, assistant];
    renderThreadMessages();
    const updatedThread = {
      ...(state.selectedThread || { id: threadId, title: question.slice(0, 80), pinned: false }),
      id: threadId,
      title: (state.selectedThread && state.selectedThread.title) || question.slice(0, 80),
      message_count: ((state.selectedThread && state.selectedThread.message_count) || 0) + 2,
      updated_at: new Date().toISOString(),
    };
    state.selectedThread = updatedThread;
    if (updatedThread.pinned) {
      state.threads.pinned = [
        updatedThread,
        ...state.threads.pinned.filter((item) => String(item.id) !== threadId),
      ];
      state.threads.recent = state.threads.recent.filter((item) => String(item.id) !== threadId);
    } else {
      state.threads.recent = [
        updatedThread,
        ...state.threads.recent.filter((item) => String(item.id) !== threadId),
      ];
    }
    renderThreadLists();
    setAiStatus(i18n.t('Answer received.'));
    scrollToBottom();
    if (input && typeof input.focus === 'function') input.focus();
  } catch (error) {
    if (state.generation !== generation || state.selectedThreadId !== threadId) return;
    if (pending) ui.clear(pending);
    if (fromVoice) {
      // The typed draft stays untouched; the voice transcript reopens in the
      // preview so a stopped/failed send never loses it. Defer one task so the
      // voice component's idle reset cannot clear the reopened preview.
      setTimeout(() => {
        if (state.generation !== generation || state.selectedThreadId !== threadId) return;
        showFailedVoicePreview(question, audioMeta);
      }, 0);
    } else if (input) {
      // Keep the typed question available for a retry after stop or failure.
      input.value = question;
      syncQuestionCounter();
    }
    if (error && error.name === 'AbortError') {
      if (region) {
        region.append(ui.el('p', {
          class: 'text-muted',
          text: i18n.t('Request stopped. The assistant may still finish saving this answer.'),
        }));
        scrollToBottom();
      }
      setAiStatus(i18n.t('Request stopped.'));
    } else {
      // The server did not persist this turn. Drop the optimistic bubble so
      // the retry (with the restored question) cannot duplicate it.
      state.messages = state.messages.filter((message) => message.id !== localUser.id);
      if (region) {
        renderThreadMessages();
        const turn = ui.el('div', { class: 'ai-turn' });
        region.append(turn);
        renderAiError(turn, error);
        scrollToBottom();
      } else {
        renderAiError(document.getElementById('ai-workspace'), error);
      }
    }
  } finally {
    if (aiRequest.controller === controller) {
      aiRequest.controller = null;
      if (state.generation === generation) resetRequestControls();
      if (region) region.removeAttribute('aria-busy');
      if (aiVoice.preview && !aiVoice.preview.section.hidden) {
        updateVoicePreviewCounter();
      }
    }
  }
}

function showAiDeniedState() {
  state.denied = true;
  state.messages = [];
  const form = document.getElementById('ai-question-form');
  if (form) form.hidden = true;
  const sidebar = document.getElementById('ai-history');
  if (sidebar) sidebar.hidden = true;
  const toggle = document.getElementById('ai-history-toggle');
  if (toggle) toggle.hidden = true;
  const topNew = document.getElementById('ai-new-chat-top');
  if (topNew) topNew.hidden = true;
  const workspace = document.getElementById('ai-workspace');
  if (workspace) workspace.classList.add('ai-workspace--no-rail');
  const region = document.getElementById('ai-response-region');
  if (!region) return;
  ui.clear(region);
  for (const suggestions of document.querySelectorAll('.ai-suggestions')) {
    suggestions.hidden = true;
  }
  const suggestionsById = document.getElementById('ai-suggestions');
  if (suggestionsById) suggestionsById.hidden = true;
  region.append(ui.el('div', { class: 'state-panel state-panel--empty' },
    ui.el('h3', { class: 'state-panel__title', text: i18n.t('AI assistant not available') }),
    ui.el('p', {
      class: 'state-panel__text',
      text: i18n.t('The AI assistant is only available to accounts that can view patient data. Access is enforced by the backend.'),
    }),
  ));
  setAiStatus(i18n.t('The AI assistant is not available for this account.'));
}

function initAiPage(user) {
  state.user = user;
  const form = document.getElementById('ai-question-form');
  const input = document.getElementById('ai-question');
  const cancel = document.getElementById('ai-stop');
  const region = document.getElementById('ai-response-region');
  if (!form || !input || !cancel || !region) return;

  if (!auth.hasPermission(user, 'patient:read')) {
    showAiDeniedState();
    return;
  }

  document.getElementById('ai-sidebar-collapse')?.addEventListener('click', () => {
    const shell = document.getElementById('ai-workspace');
    setSidebarCollapsed(!shell?.classList.contains('is-sidebar-collapsed'));
  });
  document.getElementById('ai-history-toggle')?.addEventListener('click', () => setDrawerOpen(true));
  document.getElementById('ai-history-close')?.addEventListener('click', () => closeDrawer());
  document.getElementById('ai-rail-backdrop')?.addEventListener('click', () => closeDrawer());
  document.getElementById('ai-new-conversation')?.addEventListener('click', newChat);
  document.getElementById('ai-new-chat-top')?.addEventListener('click', newChat);
  document.getElementById('ai-history-clear')?.addEventListener('click', () => {
    void clearHistory();
  });
  document.getElementById('ai-load-more')?.addEventListener('click', () => {
    void loadMoreThreads();
  });

  const search = document.getElementById('ai-history-search');
  search?.addEventListener('input', () => {
    state.searchQuery = search.value;
    if (state.searchTimer) clearTimeout(state.searchTimer);
    state.searchTimer = setTimeout(() => {
      state.searchTimer = null;
      state.searchResults = null;
      if (state.searchQuery.trim()) runSearch();
      else loadThreads();
    }, 250);
    if (state.searchTimer && typeof state.searchTimer.unref === 'function') state.searchTimer.unref();
  });

  document.addEventListener('keydown', (event) => {
    if (event && event.key === 'Escape' && state.drawerOpen) {
      event.preventDefault();
      closeDrawer();
    }
  });

  input.addEventListener('input', () => {
    syncQuestionCounter();
    });
  input.addEventListener('keydown', onComposerKeydown);
  document.getElementById('ai-submit')?.addEventListener('click', () => {
    void askAssistant();
  });
  cancel.addEventListener('click', () => {
    if (aiRequest.controller) aiRequest.controller.abort();
  });
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    askAssistant();
  });

  const suggestions = SUGGESTED_QUESTIONS.map((question) => ({
    id: `suggest-${question}`,
    title: question,
    hint: i18n.t('Fill the question box (you review before sending)'),
    keywords: 'ai assistant question suggestion',
    group: i18n.t('Actions'),
    run: () => {
      input.value = i18n.t(question);
      syncQuestionCounter();
          if (typeof input.focus === 'function') input.focus();
    },
  }));
  commandMenu.initCommandMenu({ user, commands: suggestions });
  prefetch.warmModules(['assets/js/patient.js', 'assets/js/patients.js']);

  initAiVoice(auth.hasPermission(user, 'appointment:write'));
  showEmptyState();
  renderThreadLists();
  loadThreads();
  setSidebarCollapsed(false);
  setDrawerOpen(false);
  setAiContext();
  syncQuestionCounter();

  document.addEventListener('medicore:languagechange', () => {
    if (state.denied) {
      showAiDeniedState();
      return;
    }
    if (!state.selectedThreadId) showEmptyState();
    else if (!state.sending) renderThreadMessages();
    renderThreadLists();
    setAiContext();
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', syncDrawerMode);
  }
}

ui.onReady(async () => {
  ui.setRetryHandler(() => window.location.reload());
  let user;
  try {
    user = await auth.initAuthChrome({ active: 'ai' });
    if (!user) return;
  } catch (error) {
    ui.renderErrorState(document.getElementById('ai-workspace'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
    return;
  }
  initAiPage(user);
});
