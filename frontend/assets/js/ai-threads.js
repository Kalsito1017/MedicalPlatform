// ---------------------------------------------------------------------------
// ai-threads.js — private multi-turn AI conversation API + sidebar rendering.
//
// Threads are server-side, owner-scoped and independent of the legacy
// per-exchange /ai/conversations history. The AI Assistant page uses threads;
// the patient-scoped AI tab keeps its existing exchange history.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as i18n from './i18n.js';
import * as ui from './ui.js';

export function threadKey(thread) {
  return String(thread && (thread.id || thread.local_id) || '');
}

export function fetchThreads({ pinned = null, q = '', limit = 20, offset = 0, scope = 'general' } = {}) {
  const query = { limit, offset, scope };
  if (pinned !== null) query.pinned = pinned ? 'true' : 'false';
  if (q) query.q = q;
  return api.get('/ai/threads', query);
}

export function createThread({ title = null, titleHint = null, patientId = null } = {}) {
  const body = {};
  if (title) body.title = title;
  if (titleHint) body.title_hint = titleHint;
  if (patientId) body.patient_id = patientId;
  return api.post('/ai/threads', body);
}

export function fetchThread(threadId) {
  return api.get(`/ai/threads/${encodeURIComponent(threadId)}`);
}

export function fetchThreadMessages(threadId, { limit = 100, offset = 0 } = {}) {
  return api.get(`/ai/threads/${encodeURIComponent(threadId)}/messages`, { limit, offset });
}

export function updateThread(threadId, patch) {
  return api.patch(`/ai/threads/${encodeURIComponent(threadId)}`, patch);
}

export function deleteThread(threadId) {
  return api.del(`/ai/threads/${encodeURIComponent(threadId)}`);
}

export function clearThreads() {
  return api.del('/ai/threads');
}

/** One compact conversation row: delete X on the left, select, pin on right. */
export function threadNode(thread, {
  selected = false,
  onSelect = null,
  onPin = null,
  onRename = null,
  onDelete = null,
} = {}) {
  const title = String(thread.title || '').trim() || i18n.t('New conversation');
  const when = ui.formatRelativeTime(thread.updated_at) || ui.formatDateTime(thread.updated_at) || '';

  const deleteButton = ui.el('button', {
    class: 'ai-thread__delete hit-slop',
    type: 'button',
    'aria-label': i18n.t('Delete conversation'),
    title: i18n.t('Delete conversation'),
    onClick: (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof onDelete === 'function') onDelete(thread);
    },
  }, ui.icon('x'));

  const selectButton = ui.el('button', {
    class: 'ai-thread__select',
    type: 'button',
    'aria-current': selected ? 'true' : null,
    onClick: () => {
      if (typeof onSelect === 'function') onSelect(thread);
    },
  },
    ui.el('span', { class: 'ai-thread__title', text: title, 'data-no-i18n': '' }),
    ui.el('span', { class: 'ai-thread__meta' },
      when ? ui.el('span', { class: 'ai-thread__time', text: when }) : null,
      thread.message_count ? ui.el('span', {
        class: 'ai-thread__count',
        text: i18n.t('{count} messages', { count: thread.message_count }),
      }) : null,
    ),
  );

  const renameButton = ui.el('button', {
    class: 'ai-thread__rename hit-slop',
    type: 'button',
    'aria-label': i18n.t('Rename conversation'),
    title: i18n.t('Rename conversation'),
    onClick: (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof onRename === 'function') onRename(thread);
    },
  }, ui.icon('pencil'));

  const pinButton = ui.el('button', {
    class: 'ai-thread__pin hit-slop',
    type: 'button',
    'aria-label': i18n.t(thread.pinned ? 'Unpin conversation' : 'Pin conversation'),
    title: i18n.t(thread.pinned ? 'Unpin conversation' : 'Pin conversation'),
    'aria-pressed': thread.pinned ? 'true' : 'false',
    onClick: (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof onPin === 'function') onPin(thread);
    },
  }, ui.icon('pin'));

  return ui.el('li', {
    class: `ai-thread${selected ? ' is-active' : ''}${thread.pinned ? ' is-pinned' : ''}`,
    'data-thread-id': threadKey(thread),
  },
    deleteButton,
    selectButton,
    renameButton,
    pinButton,
  );
}

export function renderThreadList(listNode, threads, {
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
  for (const thread of items) {
    listNode.append(threadNode(thread, {
      selected: selectedKey != null && threadKey(thread) === selectedKey,
      onSelect,
      onPin,
      onRename,
      onDelete,
    }));
  }
}

export function renderThreadFailure(listNode, error, onRetry = null) {
  if (!listNode) return;
  ui.clear(listNode);
  listNode.append(ui.el('li', { class: 'ai-thread-error', role: 'alert' },
    ui.el('p', { class: 'ai-thread-error__text', text: i18n.t('Conversations could not be loaded.') }),
    ui.el('button', {
      class: 'btn btn-secondary btn-sm',
      type: 'button',
      text: i18n.t('Retry'),
      onClick: onRetry,
    }),
  ));
}
