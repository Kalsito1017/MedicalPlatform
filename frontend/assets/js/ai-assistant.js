// ---------------------------------------------------------------------------
// ai-assistant.js — top-level AI Assistant workspace: general lookups across
// patient records ("which patients are on metformin?").
// Endpoint (docs/API.md): POST /api/v1/ai/ask with { question, thread_id } (no
// patient_id = general lookup mode; the AI Patient tab sends patient_id for
// the patient-scoped mode and is unchanged). `ai-threads.js` owns the
// owner-scoped thread API and compact sidebar rows.
// The page uses the standard MediCore app shell/topbar and a separate
// conversation-history rail beside the AI card (threads, server search,
// pinned/recent, load-more, delete/clear). User questions appear on the right,
// assistant answers are readable Markdown with source chips and record
// citations, and the composer has send/stop plus the 2,000-char limit. Threads
// are persisted server-side per user; the browser never stores clinical or
// conversation content. Every state is explicit: loading, inline stop, 503
// "AI assistant unavailable", 429 with retry countdown, generic errors via
// api.describeApiError, and permission denial.
// Composer keys: Enter sends, Shift+Enter inserts a new line; IME composition
// Enter is ignored. A submission is locked before its first await so a double
// click/Enter cannot create two threads or send twice.
// Below 900px the history rail becomes a drawer with a backdrop, Escape, focus
// restoration, inert when closed and scroll lock.
// Permission gating: the nav item, history rail and composer render only for
// accounts with patient:read; the backend re-checks every request server-side.
// ---------------------------------------------------------------------------

import * as aiCitations from './ai-citations.js?v=20261203g';
import * as aiJobs from './ai-jobs.js';
import * as api from './api.js';
import * as aiThreads from './ai-threads.js?v=20261225a';
import * as auth from './auth.js';
import * as cache from './cache.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import { localizeClinicalAnswer } from './clinical-i18n.js?v=20261210b';
import * as i18n from './i18n.js';
import * as markdown from './markdown.js?v=20261203g';
import * as prefetch from './prefetch.js';
import * as ui from './ui.js';
import { createVoiceInput, formatDuration } from './voice-input.js?v=20261203b';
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
  loadingThreadId: null,
  threadLoadSeq: 0,
  generation: 0,
  sending: false,
  stoppingJobs: false,
  messages: [],
  pendingJobs: [],
  threads: { pinned: [], recent: [] },
  scrollPositions: new Map(),
  searchQuery: '',
  searchTimer: null,
  searchResults: null,
  recentOffset: 0,
  recentTotal: 0,
  recentLimit: 20,
  drawerOpen: false,
  historyMenuOpen: false,
  toolbarMenuOpen: false,
  railCollapsed: false,
  readingExpanded: false,
  preExpandRailCollapsed: false,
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

function refreshStaticCopy() {
  const title = document.getElementById('ai-empty-title');
  if (title) title.textContent = i18n.t('How can I help?');
  const subtitle = document.getElementById('ai-empty-subtitle');
  if (subtitle) {
    subtitle.textContent = i18n.t(
      'Ask about patient records, laboratory results, or medical information.',
    );
  }
  const disclaimer = document.getElementById('ai-disclaimer');
  if (disclaimer) {
    disclaimer.textContent = i18n.t(
      'AI responses may be incomplete or inaccurate. Verify against source records before clinical use.',
    );
  }
  const historyMenuButton = document.getElementById('ai-history-menu-button');
  if (historyMenuButton) {
    const label = i18n.t('Conversation options');
    historyMenuButton.setAttribute('aria-label', label);
    historyMenuButton.setAttribute('title', label);
  }
  const toolbarMenuButton = document.getElementById('ai-toolbar-menu-button');
  if (toolbarMenuButton) {
    const label = i18n.t('Workspace options');
    toolbarMenuButton.setAttribute('aria-label', label);
    toolbarMenuButton.setAttribute('title', label);
  }
  const attach = document.getElementById('ai-attach');
  if (attach) {
    const label = i18n.t('Attachments are not available in AI Assistant');
    attach.setAttribute('aria-label', label);
    attach.setAttribute('title', label);
  }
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

function voicePreviewWasEdited(preview) {
  if (!preview) return false;
  return preview.textarea.value.trim() !== String(preview.originalText || '').trim();
}

function updateVoicePreviewSendLabel(preview) {
  if (!preview) return;
  const key = voicePreviewWasEdited(preview) ? 'Send as text' : 'Send voice message';
  preview.sendLabel.textContent = i18n.t(key);
  preview.send.setAttribute('aria-label', i18n.t(key));
}

function clearVoicePreview({ focus = false } = {}) {
  const preview = aiVoice.preview;
  if (!preview) return;
  preview.section.hidden = true;
  preview.host.hidden = true;
  preview.textarea.value = '';
  preview.textarea.lang = '';
  preview.language = '';
  preview.model = '';
  preview.durationSeconds = null;
  preview.originalText = '';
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
  preview.transcriptLabel.textContent = i18n.t('Transcript');
  preview.textarea.setAttribute('aria-label', i18n.t('Transcript'));
  updateVoicePreviewSendLabel(preview);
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
  preview.originalText = text.trim();
  preview.language = language;
  preview.model = model;
  preview.durationSeconds = Number.isFinite(Number(durationSeconds))
    ? Number(durationSeconds)
    : 0;
  if (language) preview.textarea.setAttribute('lang', language);
  else preview.textarea.removeAttribute('lang');
  preview.section.hidden = false;
  preview.host.hidden = false;
  renderVoiceMeta(preview);
  setVoicePreviewError('');
  updateVoicePreviewCounter();
  updateVoicePreviewSendLabel(preview);
  if (announce) setAiStatus(i18n.t('Voice message ready'));
}

function showFailedVoicePreview(question, audioMeta) {
  if (!aiVoice.preview || !question) return;
  showVoicePreview({
    text: question,
    language: audioMeta && audioMeta.language ? String(audioMeta.language) : '',
    model: audioMeta && audioMeta.model ? String(audioMeta.model) : '',
    durationSeconds: audioMeta ? Number(audioMeta.durationSeconds) || 0 : 0,
  }, { announce: false });
  // The normal preview is entered from the voice component's `preview` state.
  // A stopped/failed send has already reset that component to idle, so put the
  // composer back into voice mode explicitly instead of showing both the typed
  // textarea and the voice preview.
  setVoiceComposerState('preview');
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
    'data-no-i18n': '',
    'aria-label': i18n.t('Transcript'),
    'aria-describedby': `${countId} ${errorId}`,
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
    ),
    transcriptLabel,
    textarea,
    error,
    ui.el('div', { class: 'ai-voice-preview__foot' }, count),
    ui.el('div', { class: 'ai-voice-preview__actions' }, discard, send),
  );

  textarea.addEventListener('input', () => {
    setVoicePreviewError('');
    updateVoicePreviewCounter();
    updateVoicePreviewSendLabel(aiVoice.preview);
  });
  textarea.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      if (event.preventDefault) event.preventDefault();
      discardAiVoice();
      return;
    }
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      if (event.preventDefault) event.preventDefault();
      submitVoiceMessage();
    }
  });
  discard.addEventListener('click', () => discardAiVoice());
  send.addEventListener('click', () => submitVoiceMessage());

  host.append(section);
  aiVoice.preview = {
    host,
    section,
    textarea,
    meta,
    count,
    error,
    send,
    sendLabel,
    discard,
    eyebrow,
    title,
    transcriptLabel,
    language: '',
    model: '',
    durationSeconds: null,
    originalText: '',
  };
  return aiVoice.preview;
}

function resetAiVoice() {
  clearVoicePreview();
  if (aiVoice.input) aiVoice.input.reset();
  setVoiceComposerState('idle');
}

function discardAiVoice({ focus = true } = {}) {
  clearVoicePreview();
  if (aiVoice.input && aiVoice.input.isActive()) {
    aiVoice.input.cancel({ focus });
  } else {
    // A failed voice preview can be open while the voice component is already
    // idle; restore the ordinary text composer explicitly.
    setVoiceComposerState('idle');
    if (focus) focusComposerInput();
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

  const edited = voicePreviewWasEdited(preview);
  const source = edited ? 'typed' : 'voice';
  const audioMeta = edited ? null : {
    language: preview.language,
    model: preview.model,
    durationSeconds: preview.durationSeconds,
  };
  aiVoice.sending = true;
  preview.send.disabled = true;
  updateAiVoiceControls();
  clearVoicePreview();
  if (aiVoice.input) aiVoice.input.reset();
  setVoiceComposerState('idle');
  try {
    await askAssistant(text, { source, audioMeta, preserveDraft: edited });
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

  // Voice transcriptions follow the active interface language (EN or BG)
  // automatically, avoiding Whisper auto-detection latency and short-clip
  // misdetection while keeping the composer compact.
  let voiceLanguage = i18n.getLanguage() === 'bg' ? 'bg' : 'en';

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('medicore:languagechange', refreshVoicePreviewLanguage);
    document.addEventListener('medicore:languagechange', () => {
      voiceLanguage = i18n.getLanguage() === 'bg' ? 'bg' : 'en';
      if (aiVoice.input) aiVoice.input.setLanguage(voiceLanguage);
    });
  }

  aiVoice.input = createVoiceInput({
    buttonHost,
    surfaceHost,
    idPrefix: 'ai-voice',
    language: voiceLanguage,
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
    const label = i18n.t(question);
    host.append(ui.el('button', {
      class: 'chip chip--action hit-slop ai-suggestion',
      type: 'button',
      text: label,
      'data-suggestion': question,
      onClick: () => {
        const input = document.getElementById('ai-question');
        if (!input) return;
        input.value = label;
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

function citationsBlock(citations) {
  return aiCitations.recordsBlock(citations, {
    open: citations.length > 0 && citations.length <= 3,
  });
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
  const answer = localizeClinicalAnswer(
    typeof message.content === 'string' ? message.content.trim() : '',
  );
  const tools = Array.isArray(message.used_tools) ? message.used_tools : [];
  const citations = Array.isArray(message.citations) ? message.citations : [];
  const bubble = chatBubble('assistant');
  bubble.prepend(ui.assistantTurnHead());

  const answerNode = answer ? markdown.answerBody(answer, { recordsTail: 'omit' }) : null;
  if (answerNode) {
    answerNode.setAttribute('data-no-i18n', '');
    bubble.append(answerNode);
  } else {
    bubble.append(ui.el('p', { class: 'text-muted', text: i18n.t('The assistant returned no answer text.') }));
  }
  const sources = aiCitations.sourcesBlock(tools);
  if (sources) bubble.append(sources);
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

function showEmptyState() {
  const region = document.getElementById('ai-response-region');
  if (!region) return;
  ui.clear(region);
  state.messages = [];
  refreshStaticCopy();
  setSuggestionsVisible(true);
  renderSuggestedQuestions();
  region.scrollTop = 0;
}

function setSuggestionsVisible(visible) {
  const suggestions = document.getElementById('ai-suggestions');
  if (suggestions) suggestions.hidden = !visible;
  const empty = document.getElementById('ai-empty-state');
  if (empty) empty.hidden = !visible;
  const workspace = document.getElementById('ai-workspace');
  if (workspace) workspace.classList.toggle('is-empty', Boolean(visible));
}

function chatScrollRegion() {
  return document.getElementById('ai-response-region');
}

function scrollToBottom() {
  const region = chatScrollRegion();
  if (region) region.scrollTop = region.scrollHeight;
}

function rememberScrollPosition() {
  const region = chatScrollRegion();
  if (region && state.selectedThreadId) {
    state.scrollPositions.set(state.selectedThreadId, region.scrollTop);
  }
}

function renderThreadMessages({ preserveScroll = false, restoreScrollTop = null } = {}) {
  const region = chatScrollRegion();
  if (!region) return;
  const previous = preserveScroll ? region.scrollTop : 0;
  ui.clear(region);
  const pending = Array.isArray(state.pendingJobs) ? state.pendingJobs : [];
  if ((!Array.isArray(state.messages) || state.messages.length === 0) && pending.length === 0) {
    setSuggestionsVisible(true);
    renderSuggestedQuestions();
    region.scrollTop = 0;
    return;
  }
  setSuggestionsVisible(false);
  for (const message of state.messages) {
    if (message.role === 'user') renderUserMessage(region, message);
    else renderAssistantMessage(region, message);
  }
  for (const job of pending) {
    if (!job || job.status === 'completed' || job.status === 'failed') continue;
    if (job.thread_id && state.selectedThreadId
        && String(job.thread_id) !== String(state.selectedThreadId)) continue;
    renderBackgroundPending(region, job);
  }
  if (typeof restoreScrollTop === 'number') {
    region.scrollTop = restoreScrollTop;
  } else if (preserveScroll) {
    region.scrollTop = previous;
  } else {
    scrollToBottom();
  }
}

function renderBackgroundPending(container, job) {
  const question = typeof job.question === 'string' ? job.question.trim() : '';
  if (question) {
    container.append(chatBubble('user',
      ui.el('p', { class: 'chat-bubble__question', text: question, 'data-no-i18n': '' }),
    ));
  }
  container.append(ui.el('div', {
    class: 'state-panel ai-background-pending',
    role: 'status',
    'data-job-id': job.id,
  },
    ui.el('div', { class: 'state-panel__media' }, ui.heartLoader({ size: 'lg', label: '' })),
    ui.el('p', { class: 'state-panel__title', text: i18n.t('AI Assistant is working in the background.') }),
    ui.el('p', {
      class: 'state-panel__text',
      text: i18n.t('You can continue using MediCore. We\'ll notify you when the response is ready.'),
    }),
  ));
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
      && window.matchMedia('(max-width: 1180px)').matches,
    );
  } catch {
    return false;
  }
}

function compactToolbarMatches() {
  try {
    return Boolean(
      typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(max-width: 620px)').matches,
    );
  } catch {
    return false;
  }
}

function detachNode(node) {
  if (!node) return;
  const parent = node.parentNode || node.parent;
  if (parent && typeof parent.removeChild === 'function') {
    try {
      parent.removeChild(node);
    } catch {
      // Moving a detached node is already complete.
    }
  }
}

function syncCompactToolbar() {
  const compact = compactToolbarMatches();
  const menu = document.getElementById('ai-toolbar-menu');
  const userArea = document.getElementById('user-area');
  if (!menu || !userArea) return;
  const language = userArea.querySelector('.language-switcher');
  const theme = userArea.querySelector('.theme-switcher');
  if (compact) {
    if (language && (language.parentNode || language.parent) !== menu) {
      detachNode(language);
      menu.append(language);
    }
    if (theme && (theme.parentNode || theme.parent) !== menu) {
      detachNode(theme);
      menu.append(theme);
    }
    return;
  }
  const chip = userArea.querySelector('.user-chip');
  for (const node of [language, theme]) {
    if (!node || (node.parentNode || node.parent) === userArea) continue;
    detachNode(node);
    if (chip && typeof userArea.insertBefore === 'function') {
      userArea.insertBefore(node, chip);
    } else {
      userArea.append(node);
    }
  }
}

function setBackgroundInert(active) {
  for (const selector of ['.ai-page-card', '.page-header', '.topbar', '.sidebar']) {
    const node = document.querySelector(selector);
    if (!node) continue;
    if (active) node.setAttribute('inert', '');
    else node.removeAttribute('inert');
  }
}

function containsNode(container, target) {
  if (!container || !target) return false;
  if (typeof container.contains === 'function') return container.contains(target);
  return container === target;
}

function setHistoryMenuOpen(open, { focus = false } = {}) {
  const next = Boolean(open);
  if (next) setToolbarMenuOpen(false, { focus: false });
  state.historyMenuOpen = next;
  const menu = document.getElementById('ai-history-menu');
  const trigger = document.getElementById('ai-history-menu-button');
  if (menu) menu.hidden = !next;
  if (trigger) trigger.setAttribute('aria-expanded', next ? 'true' : 'false');
  if (next && focus) {
    const clear = document.getElementById('ai-history-clear');
    if (clear && typeof clear.focus === 'function') clear.focus();
  }
}

function setToolbarMenuOpen(open, { focus = false } = {}) {
  const next = Boolean(open);
  if (next) setHistoryMenuOpen(false, { focus: false });
  state.toolbarMenuOpen = next;
  const menu = document.getElementById('ai-toolbar-menu');
  const trigger = document.getElementById('ai-toolbar-menu-button');
  if (menu) menu.hidden = !next;
  if (trigger) trigger.setAttribute('aria-expanded', next ? 'true' : 'false');
  if (next && focus) {
    const reading = document.getElementById('ai-reading-toggle');
    if (reading && typeof reading.focus === 'function') reading.focus();
  }
}

function closeAiMenus() {
  let closed = false;
  if (state.historyMenuOpen) {
    setHistoryMenuOpen(false);
    closed = true;
  }
  if (state.toolbarMenuOpen) {
    setToolbarMenuOpen(false);
    closed = true;
  }
  return closed;
}

function updateRailToggle() {
  const toggle = document.getElementById('ai-history-toggle');
  if (!toggle) return;
  const drawer = drawerBreakpointMatches();
  const expanded = drawer ? state.drawerOpen : !state.railCollapsed;
  let label = 'Collapse conversations';
  if (drawer) label = state.drawerOpen ? 'Close conversations' : 'Open conversations';
  else if (state.readingExpanded || state.railCollapsed) label = 'Open conversations';
  toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  toggle.setAttribute('aria-label', i18n.t(label));
  toggle.setAttribute('title', i18n.t(label));
  const collapse = document.getElementById('ai-rail-collapse');
  if (collapse) collapse.setAttribute('aria-expanded', state.railCollapsed ? 'false' : 'true');
}

function updateReadingToggle() {
  const button = document.getElementById('ai-reading-toggle');
  if (!button) return;
  const text = i18n.t(state.readingExpanded ? 'Collapse view' : 'Expand view');
  const label = button.querySelector('.ai-reading-toggle__label');
  if (label) label.textContent = text;
  const accessible = i18n.t(state.readingExpanded ? 'Collapse reading view' : 'Expand reading view');
  button.setAttribute('aria-pressed', state.readingExpanded ? 'true' : 'false');
  button.setAttribute('aria-label', accessible);
  button.setAttribute('title', accessible);
}

function setRailCollapsed(collapsed, { focus = false } = {}) {
  state.railCollapsed = Boolean(collapsed);
  const workspace = document.getElementById('ai-workspace');
  const drawer = drawerBreakpointMatches();
  if (workspace) {
    workspace.classList.toggle(
      'is-rail-collapsed',
      state.railCollapsed && !drawer && !state.readingExpanded,
    );
  }
  const collapse = document.getElementById('ai-rail-collapse');
  if (collapse) collapse.setAttribute('aria-expanded', state.railCollapsed ? 'false' : 'true');
  updateRailToggle();
  if (focus) {
    const target = state.railCollapsed
      ? document.getElementById('ai-history-toggle')
      : document.getElementById('ai-rail-collapse');
    if (target && typeof target.focus === 'function') target.focus();
  }
}

function setReadingExpanded(expanded, { focus = false } = {}) {
  const next = Boolean(expanded);
  if (next !== state.readingExpanded) {
    if (next) {
      state.preExpandRailCollapsed = state.railCollapsed;
      state.readingExpanded = true;
      const workspace = document.getElementById('ai-workspace');
      if (workspace) workspace.classList.add('is-reading-expanded');
      setRailCollapsed(true);
    } else {
      state.readingExpanded = false;
      const workspace = document.getElementById('ai-workspace');
      if (workspace) workspace.classList.remove('is-reading-expanded');
      setRailCollapsed(state.preExpandRailCollapsed);
    }
  }
  updateReadingToggle();
  if (focus) {
    const button = document.getElementById('ai-reading-toggle');
    if (button && typeof button.focus === 'function') button.focus();
  }
}

function toggleConversations() {
  if (state.readingExpanded) {
    setReadingExpanded(false);
    if (drawerBreakpointMatches()) setDrawerOpen(true);
    else setRailCollapsed(false);
    return;
  }
  if (drawerBreakpointMatches()) {
    setDrawerOpen(true);
    return;
  }
  setRailCollapsed(!state.railCollapsed);
}

function setDrawerOpen(open, { focus = true } = {}) {
  if (!open) closeAiMenus();
  const sidebar = document.getElementById('ai-history');
  const backdrop = document.getElementById('ai-rail-backdrop');
  const close = document.getElementById('ai-history-close');
  const workspace = document.getElementById('ai-workspace');
  state.drawerOpen = Boolean(open);
  if (workspace) workspace.classList.toggle('is-rail-open', state.drawerOpen);
  if (sidebar) {
    sidebar.classList.toggle('is-open', state.drawerOpen);
    // On tablets/phones the closed sidebar is off-canvas; keep it out of the
    // tab order and make the covered main column inert while it is open.
    // Desktop always leaves both regions interactive.
    if (drawerBreakpointMatches()) {
      if (state.drawerOpen) {
        sidebar.removeAttribute('inert');
        sidebar.setAttribute('aria-hidden', 'false');
        setBackgroundInert(true);
      } else {
        sidebar.setAttribute('inert', '');
        sidebar.setAttribute('aria-hidden', 'true');
        setBackgroundInert(false);
      }
    } else {
      sidebar.removeAttribute('inert');
      sidebar.removeAttribute('aria-hidden');
      setBackgroundInert(false);
    }
  }
  updateRailToggle();
  if (backdrop) backdrop.hidden = !state.drawerOpen;
  if (typeof document !== 'undefined' && document.body) {
    document.body.classList.toggle('ai-drawer-open', state.drawerOpen);
  }
  if (state.drawerOpen && focus && close && typeof close.focus === 'function') close.focus();
}

function syncDrawerMode() {
  if (drawerBreakpointMatches()) {
    // Reading expansion is a desktop layout; do not leave it active behind a
    // hidden control when the viewport changes to the drawer breakpoint.
    if (state.readingExpanded) setReadingExpanded(false);
    const workspace = document.getElementById('ai-workspace');
    if (workspace) workspace.classList.remove('is-rail-collapsed');
    setDrawerOpen(state.drawerOpen, { focus: false });
    return;
  }
  // Returning to desktop: close any mobile drawer state without stealing focus,
  // then restore the inline rail's collapsed/expanded state.
  const sidebar = document.getElementById('ai-history');
  if (state.drawerOpen) {
    state.drawerOpen = false;
    if (sidebar) sidebar.classList.remove('is-open');
    const workspace = document.getElementById('ai-workspace');
    if (workspace) workspace.classList.remove('is-rail-open');
    const backdrop = document.getElementById('ai-rail-backdrop');
    if (backdrop) backdrop.hidden = true;
    if (document.body) document.body.classList.remove('ai-drawer-open');
  }
  if (sidebar) {
    sidebar.removeAttribute('inert');
    sidebar.removeAttribute('aria-hidden');
  }
  const workspace = document.getElementById('ai-workspace');
  if (workspace) {
    workspace.classList.toggle(
      'is-rail-collapsed',
      state.railCollapsed && !state.readingExpanded,
    );
  }
  updateRailToggle();
  setBackgroundInert(false);
}

function closeDrawer({ restoreFocus = true } = {}) {
  if (!state.drawerOpen) return;
  setDrawerOpen(false);
  if (restoreFocus) {
    const toggle = document.getElementById('ai-history-toggle');
    if (toggle && typeof toggle.focus === 'function') toggle.focus();
  }
}

const THREAD_TIME_GROUPS = [
  { key: 'today', label: 'Today' },
  { key: 'yesterday', label: 'Yesterday' },
  { key: 'older', label: 'Older' },
];

function threadGroupKey(thread, now = new Date()) {
  const stamp = Date.parse(thread && thread.updated_at);
  if (!Number.isFinite(stamp)) return 'older';
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 86400000;
  if (stamp >= startToday) return 'today';
  if (stamp >= startYesterday) return 'yesterday';
  return 'older';
}

function renderRecentThreadGroups(listNode, threads, {
  selectedKey = null,
  emptyText = 'No conversations yet.',
  onSelect = null,
  onPin = null,
  onRename = null,
  onDelete = null,
} = {}) {
  if (!listNode) return;
  ui.clear(listNode);
  const items = Array.isArray(threads) ? threads.filter(Boolean) : [];
  if (items.length === 0) {
    listNode.append(ui.el('li', { class: 'ai-thread-empty', text: emptyText }));
    return;
  }
  const buckets = new Map();
  for (const thread of items) {
    const key = threadGroupKey(thread);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(thread);
  }
  for (const group of THREAD_TIME_GROUPS) {
    const rows = buckets.get(group.key);
    if (!rows || rows.length === 0) continue;
    listNode.append(ui.el('li', {
      class: 'ai-thread-group-label',
      text: i18n.t(group.label),
    }));
    for (const thread of rows) {
      listNode.append(aiThreads.threadNode(thread, {
        selected: selectedKey != null && aiThreads.threadKey(thread) === selectedKey,
        onSelect,
        onPin,
        onRename,
        onDelete,
      }));
    }
  }
}

async function renameThread(thread) {
  const threadId = aiThreads.threadKey(thread);
  if (!threadId) return;
  const input = ui.el('input', {
    id: 'ai-thread-title-input',
    type: 'text',
    value: thread.title || '',
    maxlength: 100,
    autocomplete: 'off',
  });
  const error = ui.el('p', { class: 'field-error', hidden: true, role: 'alert' });
  const cancel = ui.el('button', {
    class: 'btn btn-secondary',
    type: 'button',
    onClick: () => close(),
  }, i18n.t('Cancel'));
  const save = ui.el('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: async () => {
      const title = input.value.trim();
      error.hidden = true;
      if (!title) {
        error.textContent = i18n.t('Conversation title is required.');
        error.hidden = false;
        input.focus();
        return;
      }
      save.disabled = true;
      try {
        const updated = await aiThreads.updateThread(threadId, { title });
        const replace = (items) => (Array.isArray(items) ? items.map((item) => (
          aiThreads.threadKey(item) === threadId
            ? { ...item, title: updated.title || title }
            : item
        )) : []);
        state.threads.pinned = replace(state.threads.pinned);
        state.threads.recent = replace(state.threads.recent);
        if (state.searchResults) state.searchResults = replace(state.searchResults);
        if (String(state.selectedThreadId) === String(threadId)) {
          state.selectedThread = {
            ...(state.selectedThread || {}),
            ...(updated || {}),
            id: threadId,
            title: updated.title || title,
          };
        }
        renderThreadLists();
        close();
        toast.showToast({ message: i18n.t('Conversation renamed.'), tone: 'success' });
      } catch (err) {
        error.textContent = api.describeApiError(err).message;
        error.hidden = false;
        save.disabled = false;
      }
    },
  }, i18n.t('Save'));
  const { close } = ui.openDialog({
    title: i18n.t('Rename conversation'),
    bodyNodes: [
      ui.el('div', { class: 'field' },
        ui.el('label', { for: 'ai-thread-title-input', text: i18n.t('Conversation title') }),
        input,
        error,
      ),
    ],
    actionNodes: [cancel, save],
  });
  if (input.focus) input.focus();
  if (input.select) input.select();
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
    onRename: renameThread,
    onDelete: deleteThread,
  });
  if (searching) {
    aiThreads.renderThreadList(recentList, recent, {
      selectedKey: state.selectedThreadId,
      emptyText: i18n.t('No conversations match your search.'),
      onSelect: selectThread,
      onPin: pinThread,
      onRename: renameThread,
      onDelete: deleteThread,
    });
  } else {
    renderRecentThreadGroups(recentList, recent, {
      selectedKey: state.selectedThreadId,
      emptyText: pinned.length > 0
        ? i18n.t('No recent conversations.')
        : i18n.t('No conversations yet.'),
      onSelect: selectThread,
      onPin: pinThread,
      onRename: renameThread,
      onDelete: deleteThread,
    });
  }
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

function activePendingJobs() {
  return (Array.isArray(state.pendingJobs) ? state.pendingJobs : []).filter((job) => (
    job
    && (job.status === 'queued' || job.status === 'running')
    && (!job.thread_id || !state.selectedThreadId
      || String(job.thread_id) === String(state.selectedThreadId))
  ));
}

function syncStopControl() {
  const busy = state.sending || activePendingJobs().length > 0;
  const submit = document.getElementById('ai-submit');
  const stop = document.getElementById('ai-stop');
  if (submit) submit.hidden = busy;
  if (stop) stop.hidden = !busy;
}

function setSending(sending) {
  state.sending = Boolean(sending);
  const input = document.getElementById('ai-question');
  if (input) input.disabled = state.sending || aiVoiceActive();
  syncStopControl();
  updateAiVoiceControls();
  syncQuestionCounter();
}

function resetRequestControls() {
  state.sending = false;
  const input = document.getElementById('ai-question');
  if (input) input.disabled = aiVoiceActive();
  syncStopControl();
  updateAiVoiceControls();
  syncQuestionCounter();
}

async function stopGeneration() {
  if (aiRequest.controller) {
    aiRequest.controller.abort();
    return;
  }
  const active = activePendingJobs();
  if (active.length === 0 || state.stoppingJobs) return;
  state.stoppingJobs = true;
  const stop = document.getElementById('ai-stop');
  if (stop) stop.disabled = true;
  setAiStatus(i18n.t('Stopping the response…'));
  let stopFailed = false;
  try {
    const results = await Promise.all(active.map(async (job) => {
      try {
        return { job, result: await aiJobs.cancelJob(job.id) };
      } catch (error) {
        return { job, error };
      }
    }));
    const removedIds = new Set();
    const stoppedJobs = [];
    const completedJobs = [];
    for (const entry of results) {
      const result = entry.result;
      if (result && result.status === 'failed'
          && result.error && result.error.code === 'cancelled') {
        removedIds.add(String(entry.job.id));
        stoppedJobs.push(entry.job);
      } else if (result && result.status === 'completed') {
        removedIds.add(String(entry.job.id));
        completedJobs.push(result);
      } else {
        stopFailed = true;
      }
    }
    if (removedIds.size > 0) {
      state.pendingJobs = state.pendingJobs.filter(
        (job) => !removedIds.has(String(job.id)),
      );
      for (const job of stoppedJobs) {
        const question = typeof job.question === 'string' ? job.question.trim() : '';
        if (!question) continue;
        state.messages = [...state.messages, {
          id: `local-stopped-${job.id}`,
          role: 'user',
          content: question,
          source: job.source || 'typed',
          used_tools: [],
          citations: [],
          model: null,
          created_at: job.created_at || new Date().toISOString(),
        }];
      }
      if (completedJobs.length > 0) {
        await reloadSelectedConversation();
      } else {
        renderThreadMessages();
        const region = chatScrollRegion();
        if (region) {
          region.append(ui.el('p', { class: 'text-muted', text: i18n.t('Request stopped.') }));
          scrollToBottom();
        }
        setAiStatus(i18n.t('Request stopped.'));
      }
    }
  } finally {
    state.stoppingJobs = false;
    if (stop) stop.disabled = false;
    syncStopControl();
    syncQuestionCounter();
  }
  if (stopFailed) {
    ui.showGlobalBanner({
      tone: 'danger',
      message: i18n.t('Could not stop the response. Please try again.'),
    });
  }
}

function setAiView(threadId) {
  if (typeof window === 'undefined') return;
  window.__MEDICORE_AI_VIEW = {
    threadId: threadId == null ? null : String(threadId),
    patientId: null,
    tab: 'assistant',
  };
}

async function loadPendingJobs(threadId) {
  try {
    const page = await aiJobs.listJobs({ limit: 50 });
    const items = Array.isArray(page && page.items) ? page.items : [];
    state.pendingJobs = items.filter((job) => (
      job
      && (job.status === 'queued' || job.status === 'running')
      && job.thread_id
      && String(job.thread_id) === String(threadId)
    ));
  } catch {
    state.pendingJobs = [];
  }
  syncStopControl();
}

async function reloadSelectedConversation() {
  const threadId = state.selectedThreadId;
  if (!threadId) return;
  const loadSeq = ++state.threadLoadSeq;
  try {
    const page = await aiThreads.fetchThreadMessages(threadId, { limit: 100 });
    if (state.selectedThreadId !== threadId || loadSeq !== state.threadLoadSeq) return;
    state.messages = Array.isArray(page.items) ? page.items : [];
    await loadPendingJobs(threadId);
    if (state.selectedThreadId !== threadId || loadSeq !== state.threadLoadSeq) return;
    renderThreadMessages({ preserveScroll: true });
  } catch {
    // The notification remains actionable; a transient refresh error must not
    // replace the current transcript with an error page or leave the loader
    // stuck when it superseded an in-flight thread selection.
    if (loadSeq === state.threadLoadSeq && state.selectedThreadId === threadId) {
      renderThreadMessages({ preserveScroll: true });
    }
  } finally {
    if (loadSeq === state.threadLoadSeq) state.loadingThreadId = null;
  }
}

async function showJobFailure(job) {
  const region = chatScrollRegion();
  if (!region) return;
  region.append(ui.el('div', { class: 'state-panel state-panel--empty', role: 'alert' },
    ui.el('h3', { class: 'state-panel__title', text: i18n.t('AI Assistant request failed') }),
    ui.el('p', {
      class: 'state-panel__text',
      text: (job && job.error && job.error.message) || i18n.t('The request did not complete. Please try again.'),
    }),
  ));
  scrollToBottom();
}

async function handleBackgroundJobFinished(event) {
  const job = event && event.detail ? event.detail.job : null;
  if (!job || !job.thread_id) return;
  if (String(job.thread_id) !== String(state.selectedThreadId)) return;
  state.pendingJobs = state.pendingJobs.filter((item) => String(item.id) !== String(job.id));
  syncStopControl();
  if (job.status === 'failed') {
    if (job.error && job.error.code === 'cancelled') {
      if (state.loadingThreadId && String(state.loadingThreadId) === String(state.selectedThreadId)) {
        state.threadLoadSeq += 1;
        state.loadingThreadId = null;
        const region = chatScrollRegion();
        if (region) ui.clear(region);
      }
      setAiStatus(i18n.t('Request stopped.'));
      return;
    }
    if (state.loadingThreadId && String(state.loadingThreadId) === String(state.selectedThreadId)) {
      state.threadLoadSeq += 1;
      state.loadingThreadId = null;
      const region = chatScrollRegion();
      if (region) ui.clear(region);
    }
    await showJobFailure(job);
    return;
  }
  await reloadSelectedConversation();
}

async function openBackgroundDeepLink() {
  if (typeof window === 'undefined') return;
  const params = new URLSearchParams(window.location.search);
  const threadId = params.get('thread');
  if (!threadId) return;
  try {
    const thread = await aiThreads.fetchThread(threadId);
    await selectThread(thread);
    const jobId = params.get('job');
    if (jobId) {
      const job = await aiJobs.fetchJob(jobId);
      if (job && (job.status === 'queued' || job.status === 'running')) {
        state.pendingJobs = [
          { ...job, question: job.question || '' },
          ...state.pendingJobs.filter((item) => String(item.id) !== String(job.id)),
        ];
        renderThreadMessages({ preserveScroll: true });
      } else if (job && job.status === 'failed') {
        await showJobFailure(job);
      }
    }
  } catch {
    // A deleted/foreign thread is concealed by the API; keep the normal empty
    // state instead of exposing an error detail.
  }
}

async function selectThread(thread) {
  if (!thread || !thread.id) return;
  const threadId = String(thread.id);
  closeAiMenus();
  resetAiVoice();
  if (state.selectedThreadId === threadId && (
    state.messages.length > 0
    || state.pendingJobs.length > 0
    || aiRequest.controller
    || state.loadingThreadId === threadId
  )) {
    closeDrawer();
    return;
  }
  rememberScrollPosition();
  state.generation += 1;
  const loadSeq = ++state.threadLoadSeq;
  state.loadingThreadId = threadId;
  state.selectedThreadId = threadId;
  state.selectedThread = thread;
  state.messages = [];
  state.pendingJobs = [];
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
  setSuggestionsVisible(false);
  renderThreadLists();
  try {
    const page = await aiThreads.fetchThreadMessages(threadId, { limit: 100 });
    if (state.selectedThreadId !== threadId || loadSeq !== state.threadLoadSeq) return;
    state.messages = Array.isArray(page.items) ? page.items : [];
    setAiView(threadId);
    await loadPendingJobs(threadId);
    if (state.selectedThreadId !== threadId || loadSeq !== state.threadLoadSeq) return;
    if (typeof window !== 'undefined' && window.location.pathname.endsWith('ai.html')
        && typeof window.history?.replaceState === 'function') {
      window.history.replaceState(null, '', `ai.html?thread=${encodeURIComponent(threadId)}`);
    }
    renderThreadMessages({
      restoreScrollTop: state.scrollPositions.has(threadId)
        ? state.scrollPositions.get(threadId)
        : null,
    });
    const input = document.getElementById('ai-question');
    if (input && typeof input.focus === 'function') input.focus();
  } catch (error) {
    if (state.selectedThreadId !== threadId || loadSeq !== state.threadLoadSeq) return;
    ui.clear(region);
    ui.renderErrorState(region, error, {
      describe: api.describeApiError,
      headingTag: 'h3',
      onRetry: () => selectThread(thread),
    });
  } finally {
    if (loadSeq === state.threadLoadSeq) state.loadingThreadId = null;
  }
}

function newChat() {
  if (state.denied) return;
  closeAiMenus();
  rememberScrollPosition();
  resetAiVoice();
  const input = document.getElementById('ai-question');
  if (input) input.value = '';
  state.generation += 1;
  state.threadLoadSeq += 1;
  state.loadingThreadId = null;
  state.selectedThreadId = null;
  state.selectedThread = null;
  state.pendingJobs = [];
  setAiView(null);
  if (typeof window !== 'undefined' && window.location.pathname.endsWith('ai.html')
      && typeof window.history?.replaceState === 'function') {
    window.history.replaceState(null, '', 'ai.html');
  }
  if (aiRequest.controller) aiRequest.controller.abort();
  resetRequestControls();
  showEmptyState();
  renderThreadLists();
  closeDrawer({ restoreFocus: false });
  syncQuestionCounter();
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
    state.scrollPositions.delete(String(thread.id));
    await refreshThreads();
    setHistoryStatus(i18n.t('Conversation deleted.'));
  } catch (error) {
    const info = api.describeApiError(error);
    ui.showGlobalBanner({ tone: 'danger', message: info.message });
  }
}

async function clearHistory() {
  closeAiMenus();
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
    state.scrollPositions.clear();
    renderThreadLists();
    setHistoryStatus(i18n.t('Your question history was cleared.'));
    setAiStatus(i18n.t('Your question history was cleared.'));
  } catch (error) {
    const list = document.getElementById('ai-history-list');
    if (list) aiThreads.renderThreadFailure(list, error, () => loadThreads());
  }
}

async function askAssistant(
  questionOverride = null,
  { source = 'text', audioMeta = null, preserveDraft = false } = {},
) {
  if (state.sending) return;
  const input = document.getElementById('ai-question');
  const region = document.getElementById('ai-response-region');
  const typed = input ? input.value : '';
  const question = (typeof questionOverride === 'string' ? questionOverride : typed).trim();
  const fromVoice = source === 'voice';
  const keepDraft = fromVoice || preserveDraft;

  if (!fromVoice && aiVoiceActive()) {
    setAiStatus(i18n.t('Finish or cancel the voice message first.'));
    return;
  }
  if (!question || question.length > QUESTION_MAX) {
    if (!fromVoice) syncQuestionCounter();
    return;
  }

  // A typed resend after a failed voice send dismisses the preserved preview.
  if (!keepDraft) clearVoicePreview();

  // Lock before the first await: a fast double Enter / double click must not
  // create two threads or send the question twice.
  setSending(true);

  if (!state.selectedThreadId) {
    try {
      const created = await aiThreads.createThread({ titleHint: question });
      state.selectedThreadId = String(created.id);
      state.selectedThread = created;
      setAiView(state.selectedThreadId);
      if (typeof window !== 'undefined' && window.location.pathname.endsWith('ai.html')
          && typeof window.history?.replaceState === 'function') {
        window.history.replaceState(null, '', `ai.html?thread=${encodeURIComponent(state.selectedThreadId)}`);
      }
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
  if (region) renderThreadMessages();
  const pending = region ? renderPendingTurn(region) : null;
  if (region) region.setAttribute('aria-busy', 'true');

  if (aiRequest.controller) aiRequest.controller.abort();
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  aiRequest.controller = controller;
  aiRequest.last = { question, source, audioMeta };
  setSending(true);
  setAiStatus(i18n.t('Consulting the assistant…'));
  if (input && !keepDraft) input.value = '';
  if (!keepDraft) syncQuestionCounter();

  try {
    let job = null;
    try {
      job = await aiJobs.createJob({
        question,
        threadId,
        source: fromVoice ? 'voice' : 'typed',
      });
    } catch (jobError) {
      // Compatibility with a backend that predates the job endpoint. The
      // current deployment always has it; the synchronous path is kept for
      // older API consumers and local test fixtures.
      const jobStatus = jobError instanceof api.ApiError ? jobError.status : 0;
      const endpointMissing = jobStatus === 404 || jobStatus === 0;
      if (!endpointMissing) throw jobError;
    }
    if (job) {
      if (pending) ui.clear(pending);
      if (state.selectedThreadId === threadId) {
        // The job's pending bubble renders the question while it runs; remove
        // the optimistic duplicate from the message list.
        state.messages = state.messages.filter((message) => message.id !== localUser.id);
        state.pendingJobs = [
          { ...job, question },
          ...state.pendingJobs.filter((item) => String(item.id) !== String(job.id)),
        ];
        renderThreadMessages();
      }
      setSending(false);
      setAiStatus(i18n.t('AI Assistant is working in the background.'));
      aiJobs.notifyAiJobCreated();
      return;
    }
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
      title: (state.selectedThread && state.selectedThread.title) || created.title || question.slice(0, 80),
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
    } else if (input && !preserveDraft) {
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
  closeAiMenus();
  setSuggestionsVisible(false);
  const form = document.getElementById('ai-question-form');
  if (form) form.hidden = true;
  const sidebar = document.getElementById('ai-history');
  if (sidebar) sidebar.hidden = true;
  const topbarControls = document.getElementById('ai-topbar-controls');
  if (topbarControls) topbarControls.hidden = true;
  const toggle = document.getElementById('ai-history-toggle');
  if (toggle) toggle.hidden = true;
  const readingToggle = document.getElementById('ai-reading-toggle');
  if (readingToggle) readingToggle.hidden = true;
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

  document.getElementById('ai-history-toggle')?.addEventListener('click', toggleConversations);
  document.getElementById('ai-history-close')?.addEventListener('click', () => closeDrawer());
  document.getElementById('ai-history-menu-button')?.addEventListener('click', () => {
    setToolbarMenuOpen(false);
    setHistoryMenuOpen(!state.historyMenuOpen, { focus: true });
  });
  document.getElementById('ai-toolbar-menu-button')?.addEventListener('click', () => {
    setHistoryMenuOpen(false);
    setToolbarMenuOpen(!state.toolbarMenuOpen, { focus: true });
  });
  document.getElementById('ai-rail-collapse')?.addEventListener('click', () => {
    closeAiMenus();
    setRailCollapsed(true, { focus: true });
  });
  document.getElementById('ai-reading-toggle')?.addEventListener('click', () => {
    const next = !state.readingExpanded;
    setReadingExpanded(next, { focus: false });
    setToolbarMenuOpen(false);
    const trigger = document.getElementById('ai-toolbar-menu-button');
    if (trigger && typeof trigger.focus === 'function') trigger.focus();
  });
  document.getElementById('ai-rail-backdrop')?.addEventListener('click', () => closeDrawer());
  document.getElementById('ai-new-conversation')?.addEventListener('click', newChat);
  document.getElementById('ai-history-clear')?.addEventListener('click', () => {
    closeAiMenus();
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

  document.addEventListener('click', (event) => {
    if (!event) return;
    const target = event.target;
    if (state.historyMenuOpen) {
      const trigger = document.getElementById('ai-history-menu-button');
      const menu = document.getElementById('ai-history-menu');
      if (!containsNode(trigger, target) && !containsNode(menu, target)) {
        setHistoryMenuOpen(false);
      }
    }
    if (state.toolbarMenuOpen) {
      const trigger = document.getElementById('ai-toolbar-menu-button');
      const menu = document.getElementById('ai-toolbar-menu');
      if (!containsNode(trigger, target) && !containsNode(menu, target)) {
        setToolbarMenuOpen(false);
      }
    }
  });
  document.addEventListener('keydown', (event) => {
    if (!event || event.key !== 'Escape') return;
    if (state.historyMenuOpen) {
      if (event.preventDefault) event.preventDefault();
      setHistoryMenuOpen(false);
      const trigger = document.getElementById('ai-history-menu-button');
      if (trigger && typeof trigger.focus === 'function') trigger.focus();
      return;
    }
    if (state.toolbarMenuOpen) {
      if (event.preventDefault) event.preventDefault();
      setToolbarMenuOpen(false);
      const trigger = document.getElementById('ai-toolbar-menu-button');
      if (trigger && typeof trigger.focus === 'function') trigger.focus();
      return;
    }
    if (state.drawerOpen) {
      if (event.preventDefault) event.preventDefault();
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
    void stopGeneration();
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

  refreshStaticCopy();
  syncCompactToolbar();
  initAiVoice(auth.hasPermission(user, 'appointment:write'));
  showEmptyState();
  renderThreadLists();
  loadThreads();
  void openBackgroundDeepLink();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('medicore:ai-job-finished', handleBackgroundJobFinished);
  }
  setDrawerOpen(false);
  syncDrawerMode();
  updateReadingToggle();
  syncQuestionCounter();

  document.addEventListener('medicore:languagechange', () => {
    refreshStaticCopy();
    if (state.denied) {
      showAiDeniedState();
      return;
    }
    if (!state.selectedThreadId) showEmptyState();
    else if (!state.sending) renderThreadMessages({ preserveScroll: true });
    renderThreadLists();
    updateRailToggle();
    updateReadingToggle();
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      syncCompactToolbar();
      syncDrawerMode();
    });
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
