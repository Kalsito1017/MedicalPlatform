// ---------------------------------------------------------------------------
// messages.html page module — internal staff Messenger-style chat.
//
// Endpoints: GET /messages/conversations, GET /messages/conversations/{staff_id},
// POST /messages/conversations/{staff_id}/read, GET /messages/recipients,
// POST /messages, POST /messages/attachments,
// GET /messages/{id}/attachment. Legacy /messages and /messages/{id}/read
// remain available for compatibility. Only the caller's own conversations are
// returned; the backend re-checks message:read/message:write and attachment
// ownership. Message text is always inserted as text, never HTML.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as auth from './auth.js';
import * as commandMenu from './command-menu.js?v=20261109j';
import * as i18n from './i18n.js';
import * as toast from './toast.js';
import * as ui from './ui.js';
import { createVoiceInput } from './voice-input.js?v=20261203b';
import { transcribeViaJob } from './voice-job.js';

const PAGE_SIZE = 50;
const SEARCH_DEBOUNCE_MS = 200;
const MAX_MESSAGE_CHARS = 5000;
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
const ATTACHMENT_ACCEPT = '.pdf,.png,.jpg,.jpeg,.webp,.txt,.csv,.docx,.xlsx';
const ATTACHMENT_EXTENSIONS = new Set(
  ATTACHMENT_ACCEPT.split(',').map((value) => value.trim().toLowerCase()),
);

function freshDraft() {
  return {
    body: '',
    file: null,
    error: '',
  };
}

const state = {
  user: null,
  conversations: [],
  conversationTotal: 0,
  conversationsLoading: false,
  q: '',
  searchTimer: null,
  selectedStaffId: null,
  activeConversation: null,
  messages: [],
  messageTotal: 0,
  messagesLoading: false,
  messagesError: '',
  loadingOlder: false,
  openRequestSeq: 0,
  conversationsSeq: 0,
  conversationsQuery: '',
  recipients: [],
  recipientsLoaded: false,
  voice: null,
  voiceLanguageHandler: null,
  draft: freshDraft(),
  sending: false,
};

function setStatus(message) {
  const node = document.getElementById('messages-status');
  if (node) node.textContent = message || '';
}

function fullMessageTime(value) {
  return ui.formatDateTime(value) || 'Unknown time';
}

function relativeMessageTime(value) {
  return ui.formatRelativeTime(value) || fullMessageTime(value);
}

function roleText(record) {
  const roles = Array.isArray(record && record.roles)
    ? record.roles.map(ui.roleLabel).filter(Boolean)
    : [];
  return roles.length > 0 ? roles.join(' · ') : 'Internal staff';
}

function counterpartRecord(conversation) {
  return {
    id: conversation.staff_id,
    display_name: conversation.display_name,
    roles: Array.isArray(conversation.roles) ? conversation.roles : [],
  };
}

function formatFileSize(bytes) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return 'Unknown size';
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10 * 1024 ? 1 : 0)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

function attachmentExtension(name) {
  const match = /\.([^.]+)$/.exec(String(name || ''));
  return match ? `.${match[1].toLowerCase()}` : '';
}

function messagePreview(body) {
  return String(body || '').replace(/\s+/g, ' ').trim();
}

function isOutgoing(message) {
  return String(message.sender_id) === String(state.user && state.user.id);
}

function setComposerError(message) {
  if (state.draft) state.draft.error = message || '';
  const node = document.getElementById('message-compose-error');
  if (node) {
    node.textContent = message || '';
    node.hidden = !message;
  }
}

function openMobileConversation() {
  document.getElementById('messages-workspace')?.classList.add('is-reading');
}

function clearMobileConversation() {
  document.getElementById('messages-workspace')?.classList.remove('is-reading');
}

function emptyConversationState(region) {
  if (state.q) {
    ui.renderEmptyState(region, {
      title: 'No conversations match your search.',
      message: 'Try a different colleague name or message phrase.',
      headingTag: 'h2',
    });
    return;
  }
  ui.renderEmptyState(region, {
    title: 'No conversations yet.',
    message: 'No colleagues are available for internal messages.',
    headingTag: 'h2',
  });
}

function canWriteMessages() {
  return Boolean(state.user && auth.hasPermission(state.user, 'message:write'));
}

function canVoiceMessages() {
  return Boolean(state.user && auth.hasPermission(state.user, 'appointment:write'));
}

function previewContent(lastMessage) {
  const nodes = [];
  if (!lastMessage) {
    nodes.push(ui.el('span', { class: 'conversation-row__preview-text', text: 'No messages yet' }));
    return nodes;
  }
  if (String(lastMessage.sender_id) === String(state.user && state.user.id)) {
    nodes.push(ui.el('span', { class: 'conversation-row__you', text: 'You: ' }));
  }
  const text = messagePreview(lastMessage.body);
  if (text) {
    nodes.push(ui.el('span', {
      class: 'conversation-row__preview-text',
      'data-no-i18n': '',
      text,
    }));
    return nodes;
  }
  if (lastMessage.attachment) {
    nodes.push(ui.el('span', { text: 'Attachment' }));
    nodes.push(ui.el('span', { text: ': ' }));
    nodes.push(ui.el('span', {
      class: 'conversation-row__preview-text',
      'data-no-i18n': '',
      text: lastMessage.attachment.filename || '',
    }));
    return nodes;
  }
  nodes.push(ui.el('span', { class: 'conversation-row__preview-text', text: 'No text' }));
  return nodes;
}

function conversationRow(conversation) {
  const active = String(state.selectedStaffId || '') === String(conversation.staff_id);
  const unread = Number(conversation.unread_count) || 0;
  const record = counterpartRecord(conversation);
  const last = conversation.last_message || null;
  const time = last ? last.created_at : null;
  return ui.el('button', {
    type: 'button',
    class: `conversation-row${unread > 0 ? ' conversation-row--unread' : ''}${
      active ? ' is-active' : ''
    }`,
    'aria-current': active ? 'true' : null,
    onClick: () => openConversation(conversation),
  },
    ui.el('span', { class: 'conversation-row__avatar' },
      ui.avatarForUser(record, { size: 'lg' }),
    ),
    ui.el('span', { class: 'conversation-row__body' },
      ui.el('span', { class: 'conversation-row__top' },
        ui.el('span', {
          class: 'conversation-row__name',
          'data-no-i18n': '',
          text: conversation.display_name || 'Unknown staff',
        }),
        time
          ? ui.el('time', {
              class: 'conversation-row__time',
              datetime: time,
              title: fullMessageTime(time),
              text: relativeMessageTime(time),
            })
          : null,
      ),
      ui.el('span', { class: 'conversation-row__bottom' },
        ui.el('span', { class: 'conversation-row__preview' }, previewContent(last)),
        unread > 0
          ? ui.el('span', {
              class: 'conversation-row__unread',
              'aria-label': `${unread} unread`,
              text: String(unread),
            })
          : null,
      ),
    ),
  );
}

function conversationMatchesQuery(conversation, query) {
  const name = String(conversation.display_name || '').toLowerCase();
  const last = conversation.last_message || {};
  const subject = String(last.subject || '').toLowerCase();
  const body = String(last.body || '').toLowerCase();
  const roles = (Array.isArray(conversation.roles) ? conversation.roles : [])
    .map((role) => ui.roleLabel(role) || '')
    .join(' ')
    .toLowerCase();
  return name.includes(query) || subject.includes(query) || body.includes(query) || roles.includes(query);
}

function visibleConversations() {
  const query = state.q.trim().toLowerCase();
  let base = state.conversations;
  // While a live search request is in flight, immediately narrow the previous
  // directory/message rows so typing feels dynamic without a loading overlay.
  if (query && state.conversationsQuery !== state.q.trim()) {
    base = base.filter((item) => conversationMatchesQuery(item, query));
  }
  const items = base.slice();
  const seen = new Set(items.map((item) => String(item.staff_id)));
  for (const person of state.recipients) {
    const id = String(person.id);
    if (seen.has(id)) continue;
    if (query) {
      const haystack = [
        person.display_name,
        ...(Array.isArray(person.roles) ? person.roles.map((role) => ui.roleLabel(role)) : []),
      ].join(' ').toLowerCase();
      if (!haystack.includes(query)) continue;
    }
    items.push({
      staff_id: person.id,
      display_name: person.display_name,
      roles: Array.isArray(person.roles) ? person.roles : [],
      is_active: true,
      can_message: canWriteMessages(),
      unread_count: 0,
      last_message: null,
    });
  }
  return items;
}

function renderConversationPagination() {
  const host = document.getElementById('messages-list-pagination');
  if (!host) return;
  ui.clear(host);
  if (state.conversations.length >= state.conversationTotal) return;
  host.append(
    ui.el('button', {
      class: 'btn btn-secondary btn-sm hit-slop',
      type: 'button',
      id: 'messages-load-more',
      disabled: state.conversationsLoading,
      onClick: () => loadConversations({ append: true }),
    }, state.conversationsLoading ? 'Loading chats…' : 'Load more chats'),
  );
}

function renderConversations() {
  const region = document.getElementById('messages-region');
  if (!region) return;
  ui.clear(region);
  const chats = visibleConversations();
  if (state.conversationsLoading && chats.length === 0) {
    renderConversationPagination();
    return;
  }
  if (chats.length === 0) {
    emptyConversationState(region);
    renderConversationPagination();
    return;
  }
  const list = ui.el('div', { class: 'conversation-list' });
  for (const conversation of chats) {
    list.append(conversationRow(conversation));
  }
  region.append(list);
  renderConversationPagination();
}

function mergeActiveConversationFromList() {
  if (!state.activeConversation) return;
  const refreshed = state.conversations.find(
    (item) => String(item.staff_id) === String(state.activeConversation.staff_id),
  );
  if (!refreshed) return;
  state.activeConversation = {
    ...state.activeConversation,
    ...refreshed,
  };
}

async function loadConversations({ append = false, silent = false } = {}) {
  if (append && state.conversationsLoading) return;
  const seq = (state.conversationsSeq += 1);
  const requestQuery = state.q;
  state.conversationsLoading = true;
  if (!append && !silent) setStatus('');
  if (append) renderConversationPagination();
  const query = {
    limit: PAGE_SIZE,
    offset: append ? state.conversations.length : 0,
  };
  if (requestQuery) query.q = requestQuery;
  try {
    const page = await api.get('/messages/conversations', query);
    if (seq !== state.conversationsSeq) return;
    if (requestQuery !== state.q.trim()) {
      state.conversationsLoading = false;
      return;
    }
    const items = Array.isArray(page.items) ? page.items : [];
    state.conversationTotal = Number.isFinite(Number(page.total))
      ? Number(page.total)
      : items.length;
    if (append) {
      const seen = new Set(state.conversations.map((item) => String(item.staff_id)));
      for (const item of items) {
        if (!seen.has(String(item.staff_id))) {
          state.conversations.push(item);
          seen.add(String(item.staff_id));
        }
      }
    } else {
      state.conversations = items;
    }
    state.conversationsQuery = requestQuery;
    mergeActiveConversationFromList();
    state.conversationsLoading = false;
    renderConversations();
    if (!silent) {
      const visible = visibleConversations();
      setStatus(visible.length === 0
        ? (state.q ? 'No conversations match your search.' : 'No conversations yet.')
        : '');
    }
  } catch (error) {
    if (seq !== state.conversationsSeq) return;
    state.conversationsLoading = false;
    if (!silent) {
      const region = document.getElementById('messages-region');
      ui.renderErrorState(region, error, {
        describe: api.describeApiError,
        onRetry: () => loadConversations(),
      });
      renderConversationPagination();
      setStatus('Conversations could not be loaded.');
    }
  }
}

async function ensureRecipients() {
  if (state.recipientsLoaded) return state.recipients;
  const response = await api.get('/messages/recipients');
  state.recipients = Array.isArray(response && response.items) ? response.items : [];
  state.recipientsLoaded = true;
  return state.recipients;
}

function messageAttachmentCard(attachment, messageId) {
  if (!attachment) return null;
  const href = api.buildUrl(
    `/messages/${encodeURIComponent(messageId)}/attachment`,
  );
  return ui.el('div', { class: 'message-attachment' },
    ui.el('span', { class: 'message-attachment__icon', 'aria-hidden': 'true' },
      ui.icon('file'),
    ),
    ui.el('span', { class: 'message-attachment__info' },
      ui.el('span', {
        class: 'message-attachment__name',
        'data-no-i18n': '',
        text: attachment.filename,
      }),
      ui.el('span', {
        class: 'message-attachment__size',
        text: formatFileSize(attachment.size_bytes),
      }),
    ),
    ui.el('a', {
      class: 'message-attachment__download hit-slop',
      href,
      download: attachment.filename,
      title: `Download ${attachment.filename}`,
      'aria-label': `Download ${attachment.filename}`,
    }, ui.icon('download', 'icon--sm')),
  );
}

function renderBubble(message) {
  const outgoing = isOutgoing(message);
  const partner = state.activeConversation || {};
  const subject = String(message.subject || '').trim();
  const meta = ui.el('p', { class: 'message-bubble__meta' },
    ui.el('time', {
      datetime: message.created_at || null,
      title: fullMessageTime(message.created_at),
      text: fullMessageTime(message.created_at),
    }),
  );
  if (outgoing) {
    meta.append(
      ui.el('span', { text: ' · ' }),
      ui.el('span', { text: message.read_at ? 'Read' : 'Unread' }),
    );
  }
  const bubble = ui.el('div', {
    class: `message-bubble ${
      outgoing ? 'message-bubble--outgoing' : 'message-bubble--incoming'
    }`,
  },
    subject
      ? ui.el('p', { class: 'message-bubble__subject' },
          ui.el('span', { text: 'Subject:' }),
          ' ',
          ui.el('span', { 'data-no-i18n': '', text: subject }),
        )
      : null,
    message.body
      ? ui.el('p', { class: 'message-bubble__body', 'data-no-i18n': '', text: message.body })
      : null,
    message.attachment ? messageAttachmentCard(message.attachment, message.id) : null,
    meta,
  );
  const record = outgoing
    ? {
        id: state.user.id,
        display_name: state.user.display_name,
        roles: state.user.roles || [],
      }
    : {
        id: partner.staff_id || message.sender_id,
        display_name: partner.display_name || message.sender_display_name,
        roles: partner.roles || [],
      };
  const avatar = ui.avatarForUser(record, { size: 'sm' });
  const row = ui.el('div', {
    class: `message-bubble-row ${outgoing ? 'is-outgoing' : 'is-incoming'}`,
  });
  if (outgoing) row.append(bubble, avatar);
  else row.append(avatar, bubble);
  return row;
}

function renderThread(thread) {
  if (state.messages.length < state.messageTotal) {
    thread.append(
      ui.el('button', {
        class: 'btn btn-secondary btn-sm message-thread__older hit-slop',
        type: 'button',
        id: 'message-load-older',
        disabled: state.loadingOlder,
        onClick: () => loadOlderMessages(),
      }, state.loadingOlder ? 'Loading older messages…' : 'Load older messages'),
    );
  }
  if (state.messages.length === 0) {
    ui.renderEmptyState(thread, {
      title: 'No messages yet',
      message: 'Start the conversation with the composer below.',
      headingTag: 'h3',
    });
    return;
  }
  let lastDay = null;
  for (const message of state.messages) {
    const day = ui.formatDate(message.created_at) || 'Unknown date';
    if (day !== lastDay) {
      thread.append(
        ui.el('div', { class: 'message-day' },
          ui.el('span', { class: 'message-day__label', text: day }),
        ),
      );
      lastDay = day;
    }
    thread.append(renderBubble(message));
  }
}

function messageDetailBackButton() {
  return ui.el('button', {
    class: 'link-button message-detail__back hit-slop',
    type: 'button',
    'aria-label': i18n.t('Back to chats'),
    title: i18n.t('Back to chats'),
    onClick: () => closeConversation(),
  },
    ui.icon('chevronLeft', 'icon--sm'),
    ui.el('span', { class: 'visually-hidden', text: i18n.t('Back to chats') }),
  );
}

function contactDetailsDialog(conversation) {
  const record = counterpartRecord(conversation);
  let handle = null;
  const closeButton = ui.el('button', {
    class: 'btn btn-primary',
    type: 'button',
    onClick: () => handle && handle.close(),
  }, 'Close');
  const body = ui.el('div', { class: 'message-contact-details' },
    ui.el('div', { class: 'message-contact-details__avatar' },
      ui.avatarForUser(record, { size: 'lg' }),
    ),
    ui.el('h3', {
      class: 'message-contact-details__name',
      'data-no-i18n': '',
      text: conversation.display_name || 'Unknown staff',
    }),
    ui.el('p', { class: 'message-contact-details__role', text: roleText(record) }),
    ui.el('dl', { class: 'message-contact-details__list' },
      ui.el('dt', { text: 'Status' }),
      ui.el('dd', { text: conversation.is_active ? 'Active' : 'Inactive' }),
      ui.el('dt', { text: 'Messaging' }),
      ui.el('dd', {
        text: conversation.can_message ? 'Available for messages' : 'History only',
      }),
    ),
    ui.el('p', {
      class: 'message-contact-details__note',
      text: 'Private staff conversation.',
    }),
  );
  handle = ui.openDialog({
    title: 'Contact details',
    bodyNodes: [body],
    actionNodes: [closeButton],
    icon: 'info',
  });
}

function conversationHeader(conversation) {
  const record = counterpartRecord(conversation);
  return ui.el('header', { class: 'message-detail__header' },
    messageDetailBackButton(),
    ui.el('div', { class: 'message-detail__avatar' },
      ui.avatarForUser(record, { size: 'lg' }),
    ),
    ui.el('div', { class: 'message-detail__identity' },
      ui.el('h2', {
        class: 'message-detail__name',
        'data-no-i18n': '',
        text: conversation.display_name || 'Unknown staff',
      }),
      ui.el('p', { class: 'message-detail__role', text: roleText(record) }),
    ),
    ui.el('button', {
      class: 'message-detail__info hit-slop',
      type: 'button',
      id: 'message-contact-info',
      'aria-label': 'Contact details',
      title: 'Contact details',
      onClick: () => contactDetailsDialog(conversation),
    }, ui.icon('info', 'icon--sm')),
  );
}

function destroyComposerVoice() {
  if (state.voiceLanguageHandler && typeof document !== 'undefined') {
    document.removeEventListener('medicore:languagechange', state.voiceLanguageHandler);
    state.voiceLanguageHandler = null;
  }
  if (state.voice) {
    try { state.voice.destroy(); } catch { /* already detached */ }
    state.voice = null;
  }
}

function initComposerVoice(buttonHost, surfaceHost, bodyInput, form) {
  destroyComposerVoice();
  if (!buttonHost || !surfaceHost || !bodyInput) return;
  if (!canVoiceMessages()) {
    buttonHost.append(ui.el('button', {
      class: 'message-composer__icon',
      id: 'message-voice-orb',
      type: 'button',
      disabled: true,
      'aria-label': 'Record voice message',
      title: 'Voice messages are unavailable for this account.',
    }, ui.icon('mic')));
    surfaceHost.hidden = true;
    return;
  }
  let voiceLanguage = i18n.getLanguage() === 'bg' ? 'bg' : 'en';
  const languageHandler = () => {
    voiceLanguage = i18n.getLanguage() === 'bg' ? 'bg' : 'en';
    if (state.voice) state.voice.setLanguage(voiceLanguage);
  };
  state.voiceLanguageHandler = languageHandler;
  document.addEventListener('medicore:languagechange', languageHandler);
  state.voice = createVoiceInput({
    buttonHost,
    surfaceHost,
    idPrefix: 'message-voice',
    language: voiceLanguage,
    transcribe: ({ blob, language, signal }) => transcribeViaJob({ blob, language, signal }),
    onTranscriptionComplete: ({ text }) => {
      const transcript = String(text || '').trim();
      if (!transcript) return;
      const existing = String(bodyInput.value || '').trimEnd();
      const next = existing ? `${existing} ${transcript}` : transcript;
      if (state.draft) {
        state.draft.body = next;
        state.draft.error = '';
      }
      bodyInput.value = next;
      setComposerError('');
      if (typeof bodyInput.focus === 'function') bodyInput.focus();
    },
    onStateChange: (voiceState) => {
      if (form) form.classList.toggle('is-voice-active', voiceState !== 'idle');
    },
  });
  if (state.voice) state.voice.setDisabled(Boolean(state.sending));
}

function attachmentChip(file, onRemove) {
  return ui.el('div', { class: 'message-attachment-chip' },
    ui.el('span', { class: 'message-attachment-chip__icon', 'aria-hidden': 'true' },
      ui.icon('file', 'icon--sm'),
    ),
    ui.el('span', { class: 'message-attachment-chip__info' },
      ui.el('span', {
        class: 'message-attachment-chip__name',
        'data-no-i18n': '',
        text: file.name,
      }),
      ui.el('span', {
        class: 'message-attachment-chip__size',
        text: formatFileSize(file.size),
      }),
    ),
    ui.el('button', {
      class: 'message-composer__icon message-composer__icon--remove hit-slop',
      type: 'button',
      'aria-label': 'Remove attachment',
      title: 'Remove attachment',
      onClick: onRemove,
    }, ui.icon('x', 'icon--sm')),
  );
}

function composerNode() {
  const draft = state.draft;
  const errorNode = ui.el('p', {
    class: 'field-error message-composer__error',
    id: 'message-compose-error',
    role: 'alert',
    hidden: !draft.error,
    text: draft.error || '',
  });

  const bodyInput = ui.el('textarea', {
    id: 'message-body',
    class: 'message-composer__body',
    rows: 1,
    maxlength: MAX_MESSAGE_CHARS,
    placeholder: 'Write a message…',
    'aria-label': 'Message',
  });
  bodyInput.value = draft.body;
  bodyInput.addEventListener('input', () => {
    draft.body = bodyInput.value;
    draft.error = '';
  });
  bodyInput.addEventListener('keydown', (event) => {
    if (!event || event.key !== 'Enter') return;
    if (event.shiftKey) return;
    // Modern IMEs set isComposing; older WebKit/Chromium report keyCode 229.
    if (event.isComposing || event.keyCode === 229) return;
    if (event.preventDefault) event.preventDefault();
    void submitDraft();
  });

  const fileInput = ui.el('input', {
    id: 'message-file',
    type: 'file',
    accept: ATTACHMENT_ACCEPT,
    hidden: true,
  });
  const attachmentHost = ui.el('div', {
    class: 'message-composer__attachment',
    id: 'message-attachment-preview',
  });
  const renderSelectedFile = () => {
    ui.clear(attachmentHost);
    if (!draft.file) return;
    attachmentHost.append(
      attachmentChip(draft.file, () => {
        draft.file = null;
        fileInput.value = '';
        renderSelectedFile();
        bodyInput.focus();
      }),
    );
  };
  fileInput.addEventListener('change', () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    if (!ATTACHMENT_EXTENSIONS.has(attachmentExtension(file.name))) {
      setComposerError('Unsupported attachment type.');
      fileInput.value = '';
      return;
    }
    if (Number(file.size) > MAX_ATTACHMENT_BYTES) {
      setComposerError('The attachment exceeds the 5 MB limit.');
      fileInput.value = '';
      return;
    }
    draft.file = file;
    setComposerError('');
    renderSelectedFile();
  });

  const attachButton = ui.el('button', {
    class: 'message-composer__icon hit-slop',
    type: 'button',
    id: 'message-attach',
    'aria-label': 'Attach a file',
    title: 'Attach a file',
    onClick: () => {
      if (typeof fileInput.click === 'function') fileInput.click();
    },
  }, ui.icon('paperclip'));

  const sendButton = ui.el('button', {
    class: 'message-composer__send hit-slop',
    type: 'submit',
    id: 'message-send',
    'aria-label': 'Send message',
    title: 'Send message',
  }, ui.icon('send', 'icon--sm'), ui.el('span', { class: 'message-composer__send-label', text: 'Send' }));

  const voiceButtonHost = ui.el('div', {
    class: 'message-composer__voice-host voice-input__button-host',
    id: 'message-voice-button',
  });
  const voiceSurfaceHost = ui.el('div', {
    class: 'message-composer__voice-surface voice-input__surface-host',
    id: 'message-voice-surface-host',
    hidden: true,
  });

  const form = ui.el('form', {
    class: 'message-composer',
    id: 'message-composer',
    onSubmit: (event) => {
      if (event && event.preventDefault) event.preventDefault();
      void submitDraft();
    },
  },
    attachmentHost,
    ui.el('div', { class: 'message-composer__row' },
      attachButton,
      fileInput,
      bodyInput,
      voiceButtonHost,
      sendButton,
    ),
    voiceSurfaceHost,
    ui.el('p', {
      class: 'message-composer__hint',
      text: 'Enter to send · Shift+Enter for a new line',
    }),
    errorNode,
  );
  renderSelectedFile();
  initComposerVoice(voiceButtonHost, voiceSurfaceHost, bodyInput, form);
  return form;
}

function disabledComposer(conversation) {
  const canWrite = Boolean(
    state.user && auth.hasPermission(state.user, 'message:write'),
  );
  const text = conversation && conversation.is_active === false
    ? 'This colleague is inactive. History remains available, but sending is disabled.'
    : !canWrite
      ? 'You do not have permission to send messages.'
      : 'Sending is unavailable for this conversation.';
  return ui.el('div', {
    class: 'message-composer message-composer--disabled',
    role: 'status',
  }, ui.el('p', { class: 'message-composer__disabled', text }));
}

function renderConversationDetail(region, conversation) {
  region.append(conversationHeader(conversation));
  const thread = ui.el('div', {
    class: 'message-detail__thread',
    id: 'message-thread',
    role: 'log',
    'aria-label': 'Messages',
    tabindex: '0',
  });
  if (state.messagesLoading && state.messages.length === 0) {
    ui.renderLoading(thread, { label: 'Loading conversation' });
  } else if (state.messagesError) {
    thread.append(
      ui.el('div', { class: 'state-panel state-panel--error', role: 'alert' },
        ui.el('h3', { class: 'state-panel__title', text: 'Conversation could not be loaded' }),
        ui.el('p', { class: 'state-panel__text', text: state.messagesError }),
        ui.el('div', { class: 'state-panel__actions' },
          ui.el('button', {
            class: 'btn btn-secondary',
            type: 'button',
            onClick: () => openConversation(conversation),
          }, 'Try again'),
        ),
      ),
    );
  } else {
    renderThread(thread);
  }
  region.append(thread);
  const canWrite = Boolean(
    state.user && auth.hasPermission(state.user, 'message:write'),
  );
  if (canWrite && conversation.can_message) {
    region.append(composerNode());
  } else {
    region.append(disabledComposer(conversation));
  }
}

function emptyDetailNode() {
  return ui.el('div', { class: 'messages-detail__empty' },
    ui.el('span', { class: 'messages-detail__empty-icon', 'aria-hidden': 'true' },
      ui.icon('mail'),
    ),
    ui.el('h2', { class: 'messages-detail__empty-title', text: 'Select a chat' }),
    ui.el('p', {
      class: 'messages-detail__empty-text',
      text: 'Choose a colleague from the list to view your conversation.',
    }),
  );
}

function renderDetail() {
  const region = document.getElementById('messages-detail');
  if (!region) return;
  destroyComposerVoice();
  ui.clear(region);
  if (!state.activeConversation) {
    region.append(emptyDetailNode());
    return;
  }
  renderConversationDetail(region, state.activeConversation);
}

function syncMessageViewport() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const vv = window.visualViewport;
  const viewportHeight = vv && Number(vv.height) ? Number(vv.height) : Number(window.innerHeight);
  const height = Math.round(viewportHeight);
  if (!Number.isFinite(height) || height <= 0) return;
  const root = document.documentElement;
  if (root && root.style && typeof root.style.setProperty === 'function') {
    root.style.setProperty('--messages-viewport-height', `${height}px`);
  }
}

function wireMessageViewport() {
  if (typeof window === 'undefined') return;
  syncMessageViewport();
  window.addEventListener('resize', syncMessageViewport, { passive: true });
  const vv = window.visualViewport;
  if (vv && typeof vv.addEventListener === 'function') {
    vv.addEventListener('resize', syncMessageViewport, { passive: true });
    vv.addEventListener('scroll', syncMessageViewport, { passive: true });
  }
}

function scrollToNewest() {
  const thread = document.getElementById('message-thread');
  if (!thread) return;
  thread.scrollTop = Number(thread.scrollHeight) || 0;
}

async function markConversationRead(staffId, requestSeq) {
  try {
    await api.post(`/messages/conversations/${encodeURIComponent(staffId)}/read`, {});
    if (requestSeq !== state.openRequestSeq) return;
    const now = new Date().toISOString();
    for (const message of state.messages) {
      if (
        String(message.recipient_id) === String(state.user && state.user.id)
        && !message.read_at
      ) {
        message.read_at = now;
      }
    }
    if (
      state.activeConversation
      && String(state.activeConversation.staff_id) === String(staffId)
    ) {
      state.activeConversation.unread_count = 0;
    }
    const conversation = state.conversations.find(
      (item) => String(item.staff_id) === String(staffId),
    );
    if (conversation) conversation.unread_count = 0;
    renderConversations();
  } catch (error) {
    toast.showToast({ message: api.describeApiError(error).message, tone: 'error' });
  }
}

async function openConversation(conversation) {
  if (!conversation || !conversation.staff_id) return;
  state.openRequestSeq += 1;
  const requestSeq = state.openRequestSeq;
  state.selectedStaffId = conversation.staff_id;
  state.activeConversation = { ...conversation };
  state.draft = freshDraft();
  state.messages = [];
  state.messageTotal = 0;
  state.messagesError = '';
  state.messagesLoading = true;
  state.loadingOlder = false;
  openMobileConversation();
  renderConversations();
  renderDetail();
  try {
    const page = await api.get(
      `/messages/conversations/${encodeURIComponent(conversation.staff_id)}`,
      { limit: PAGE_SIZE, offset: 0 },
    );
    if (requestSeq !== state.openRequestSeq) return;
    const items = Array.isArray(page.items) ? page.items : [];
    state.messages = items.slice().reverse();
    state.messageTotal = Number.isFinite(Number(page.total))
      ? Number(page.total)
      : state.messages.length;
    const hasUnread = Boolean(
      state.messages.some((message) => (
        String(message.recipient_id) === String(state.user && state.user.id)
        && !message.read_at
      ))
      || Number(state.activeConversation.unread_count) > 0,
    );
    if (hasUnread) {
      await markConversationRead(conversation.staff_id, requestSeq);
      if (requestSeq !== state.openRequestSeq) return;
    }
    state.messagesLoading = false;
    renderDetail();
    scrollToNewest();
  } catch (error) {
    if (requestSeq !== state.openRequestSeq) return;
    state.messagesLoading = false;
    state.messagesError = api.describeApiError(error).message;
    renderDetail();
  }
}

async function loadOlderMessages() {
  const conversation = state.activeConversation;
  if (
    !conversation
    || state.loadingOlder
    || state.messagesLoading
    || state.messages.length >= state.messageTotal
  ) return;
  state.loadingOlder = true;
  const threadBefore = document.getElementById('message-thread');
  const previousTop = Number(threadBefore && threadBefore.scrollTop) || 0;
  const previousHeight = Number(threadBefore && threadBefore.scrollHeight) || 0;
  const button = document.getElementById('message-load-older');
  if (button) {
    button.disabled = true;
    button.textContent = 'Loading older messages…';
  }
  try {
    const page = await api.get(
      `/messages/conversations/${encodeURIComponent(conversation.staff_id)}`,
      { limit: PAGE_SIZE, offset: state.messages.length },
    );
    if (String(state.activeConversation && state.activeConversation.staff_id)
      !== String(conversation.staff_id)) return;
    const items = Array.isArray(page.items) ? page.items : [];
    state.messages = [...items.slice().reverse(), ...state.messages];
    state.messageTotal = Number.isFinite(Number(page.total))
      ? Number(page.total)
      : state.messages.length;
    state.loadingOlder = false;
    renderDetail();
    const threadAfter = document.getElementById('message-thread');
    if (threadAfter) {
      const addedHeight = Math.max(
        0,
        (Number(threadAfter.scrollHeight) || 0) - previousHeight,
      );
      threadAfter.scrollTop = previousTop + addedHeight;
    }
  } catch (error) {
    state.loadingOlder = false;
    if (button) {
      button.disabled = false;
      button.textContent = 'Load older messages';
    }
    toast.showToast({ message: api.describeApiError(error).message, tone: 'error' });
  }
}

function closeConversation() {
  state.openRequestSeq += 1;
  state.selectedStaffId = null;
  state.activeConversation = null;
  state.messages = [];
  state.messageTotal = 0;
  state.messagesError = '';
  state.messagesLoading = false;
  state.loadingOlder = false;
  state.draft = freshDraft();
  clearMobileConversation();
  renderConversations();
  renderDetail();
}

async function submitDraft() {
  if (state.sending) return;
  const draft = state.draft;
  if (!draft || !state.activeConversation) return;
  const recipientId = state.activeConversation.staff_id;
  if (!recipientId) return;
  const bodyValue = String(draft.body || '').trim();
  if (!bodyValue && !draft.file) {
    setComposerError('Write a message or attach a file.');
    document.getElementById('message-body')?.focus();
    return;
  }
  if (bodyValue.length > MAX_MESSAGE_CHARS) {
    setComposerError('The message must be at most 5000 characters.');
    document.getElementById('message-body')?.focus();
    return;
  }
  setComposerError('');
  state.sending = true;
  const sendButton = document.getElementById('message-send');
  if (sendButton) {
    sendButton.disabled = true;
    sendButton.setAttribute('aria-busy', 'true');
  }
  if (state.voice) state.voice.setDisabled(true);
  try {
    let response;
    if (draft.file) {
      const formData = new FormData();
      formData.append('recipient_id', recipientId);
      formData.append('body', draft.body);
      formData.append('file', draft.file, draft.file.name);
      response = await api.postForm('/messages/attachments', formData);
    } else {
      response = await api.post('/messages', {
        recipient_id: recipientId,
        subject: null,
        body: draft.body,
      });
    }
    state.draft = freshDraft();
    toast.showToast({ message: 'Message sent.', tone: 'success' });
    state.messages.push(response);
    state.messageTotal += 1;
    if (state.activeConversation) {
      state.activeConversation = {
        ...state.activeConversation,
        last_message: response,
        unread_count: 0,
      };
    }
    state.messagesLoading = false;
    state.messagesError = '';
    renderDetail();
    scrollToNewest();
    await loadConversations({ silent: true });
  } catch (error) {
    if (state.draft) {
      setComposerError(api.describeApiError(error).message);
    }
  } finally {
    state.sending = false;
    if (state.voice) state.voice.setDisabled(false);
    const currentSend = document.getElementById('message-send');
    if (currentSend) {
      currentSend.disabled = false;
      currentSend.removeAttribute('aria-busy');
    }
  }
}

function wireSearch() {
  const form = document.getElementById('messages-search-form');
  const input = document.getElementById('messages-search');
  if (!form || !input) return;
  const apply = ({ immediate = false } = {}) => {
    if (state.searchTimer) {
      clearTimeout(state.searchTimer);
      state.searchTimer = null;
    }
    state.q = input.value.trim();
    // Reply immediately from the loaded directory while the server search for
    // older message text runs in the background (no loading overlay).
    renderConversations();
    if (immediate) {
      void loadConversations();
      return;
    }
    state.searchTimer = setTimeout(() => {
      state.searchTimer = null;
      void loadConversations();
    }, SEARCH_DEBOUNCE_MS);
    if (state.searchTimer && typeof state.searchTimer.unref === 'function') {
      state.searchTimer.unref();
    }
  };
  form.addEventListener('submit', (event) => {
    if (event && event.preventDefault) event.preventDefault();
    apply({ immediate: true });
  });
  input.addEventListener('input', () => apply());
}

function renderPermissionDenied() {
  const body = ui.clear(document.getElementById('page-body'));
  body.append(
    ui.el('div', { class: 'state-panel state-panel--error', role: 'alert' },
      ui.el('h2', { class: 'state-panel__title', text: 'You do not have permission' }),
      ui.el('p', {
        class: 'state-panel__text',
        text: 'Messages are limited to accounts with the message:read permission. The backend enforces this on every request.',
      }),
      ui.el('div', { class: 'state-panel__actions' },
        ui.el('a', { class: 'btn btn-primary', href: 'dashboard.html' }, 'Back to dashboard'),
      ),
    ),
  );
}

ui.onReady(async () => {
  ui.setRetryHandler(() => window.location.reload());
  let user;
  try {
    user = await auth.initAuthChrome({ active: 'messages' });
    if (!user) return;
  } catch (error) {
    ui.renderErrorState(document.getElementById('page-body'), error, {
      describe: api.describeApiError,
      onRetry: () => window.location.reload(),
    });
    return;
  }
  state.user = user;
  commandMenu.initCommandMenu({ user, commands: [] });
  if (!auth.hasPermission(user, 'message:read')) {
    renderPermissionDenied();
    return;
  }
  const loading = document.getElementById('messages-loading');
  if (loading) loading.hidden = true;
  wireMessageViewport();
  wireSearch();
  renderDetail();
  try {
    await ensureRecipients();
  } catch {
    state.recipients = [];
    state.recipientsLoaded = false;
  }
  await loadConversations();
});
