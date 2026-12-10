// ---------------------------------------------------------------------------
// ai-history.js — shared conversation-history surface for both AI entry points
// (the AI Assistant page and the AI Patient tab).
// API (docs/API.md "AI assistant"): GET /api/v1/ai/conversations returns ONLY
// the caller's own exchanges (newest first; optional patient filter via the
// patient-scoped entry point), DELETE /api/v1/ai/conversations clears the
// caller's own history, and DELETE /api/v1/ai/conversations/{id} removes one
// owned exchange. History is stored SERVER-SIDE per user - never in web
// storage, never logged, never shared between accounts.
// Each entry renders as a collapsible summary (question, relative timestamp,
// mode badge patient/general, which tools ran) that expands into the full
// answer turn with its record citations, styled like a live chat turn. The
// summary is a real button (aria-expanded + aria-controls); expanding moves
// focus into the detail so keyboard and screen-reader users land on the answer.
// ---------------------------------------------------------------------------

import * as aiCitations from './ai-citations.js?v=20261203g';
import * as api from './api.js';
import { localizeClinicalAnswer } from './clinical-i18n.js?v=20261210b';
import * as i18n from './i18n.js';
import * as markdown from './markdown.js?v=20261203g';
import * as overlayHistory from './overlay-history.js';
import * as ui from './ui.js';

/** One history page for the caller (patientId narrows to one patient). */
export async function fetchHistory({ patientId = null, limit = 20, offset = 0 } = {}) {
  const query = { limit, offset };
  if (patientId) query.patient_id = patientId;
  return api.get('/ai/conversations', query);
}

/** Clear the caller's ENTIRE own history (all patients and general lookups). */
export async function clearHistory() {
  return api.del('/ai/conversations');
}

/** Delete one owned exchange, leaving the rest of the history intact. */
export async function deleteHistoryEntry(conversationId) {
  return api.del(`/ai/conversations/${encodeURIComponent(conversationId)}`);
}

let entrySequence = 0;

// History-entry overlay handles (predictive back): one per expanded entry so
// Back collapses the topmost expanded entry first, in LIFO order.
const overlays = new WeakMap();

function setExpanded(summary, detail, expanded) {
  summary.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  detail.hidden = !expanded;
  if (expanded && typeof detail.focus === 'function') detail.focus();
}

function toggleEntry(summary, detail) {
  const open = summary.getAttribute('aria-expanded') === 'true';
  if (open) {
    // UI collapse: consume the entry's history entry (predictive back).
    const entry = overlays.get(detail);
    if (entry) {
      overlays.delete(detail);
      overlayHistory.releaseOverlay(entry);
    }
    ui.withViewTransition(() => setExpanded(summary, detail, false));
    return;
  }
  // Expand with a view transition (instant fallback / reduced motion), then
  // register the overlay: Back collapses it before leaving the page.
  ui.withViewTransition(() => setExpanded(summary, detail, true));
  overlays.set(
    detail,
    overlayHistory.pushOverlay(() => {
      overlays.delete(detail);
      setExpanded(summary, detail, false);
    }),
  );
}

function answerParagraphs(answer) {
  // Untrusted model output: the safe Markdown-subset renderer builds DOM
  // nodes only (never HTML); an empty answer keeps the calm fallback note.
  // The structured citations block below replaces the model's raw-ID tail.
  return markdown.answerBody(answer, { recordsTail: 'omit' })
    || ui.el('p', { class: 'text-muted', text: 'The assistant returned no answer text.' });
}

function withEntryPatientId(options, entry) {
  const patientId = options && options.patientId
    ? options.patientId
    : (entry && entry.patient_id ? String(entry.patient_id) : '');
  return { ...(options || {}), patientId };
}

/**
 * The saved question and answer as chat bubbles, shared by the inline history
 * entry and the AI Assistant page's selected-conversation view.
 */
export function historyConversationNodes(entry, options = {}) {
  const question = typeof entry.question === 'string' ? entry.question.trim() : '';
  const answer = localizeClinicalAnswer(
    typeof entry.answer === 'string' ? entry.answer.trim() : '',
  );
  const tools = Array.isArray(entry.used_tools) ? entry.used_tools.map(String) : [];
  const citations = Array.isArray(entry.citations) ? entry.citations.filter(Boolean) : [];
  const whenExact = ui.formatDateTime(entry.created_at) || '';

  return [
    ui.el('div', { class: 'chat-bubble chat-bubble--user' },
      entry.source === 'voice'
        ? ui.el('p', { class: 'chat-bubble__voice' },
          ui.icon('mic'),
          ui.el('span', { text: i18n.t('Voice message') }),
        )
        : null,
      ui.el('p', {
        class: 'chat-bubble__question',
        text: question || '(no question text)',
        'data-no-i18n': '',
        lang: entry.voice_language || null,
      }),
      whenExact ? ui.el('p', { class: 'chat-bubble__meta', text: whenExact }) : null,
    ),
    ui.el('div', { class: 'chat-bubble chat-bubble--assistant' },
      ui.assistantTurnHead(),
      answerParagraphs(answer),
      tools.length > 0 ? aiCitations.sourcesBlock(tools) : null,
      citations.length > 0
        ? aiCitations.recordsBlock(citations, withEntryPatientId(options.citationOptions, entry))
        : null,
      whenExact
        ? ui.el('p', { class: 'chat-bubble__meta', text: whenExact })
        : null,
    ),
  ];
}

/** Stable key for a saved exchange in the AI Assistant conversation rail. */
export function historyRailKey(entry) {
  return String(
    entry.id ||
    entry.local_id ||
    `${entry.created_at || ''}|${entry.question || ''}`,
  );
}

/** One selectable conversation in the AI Assistant left rail. */
export function historyRailNode(entry, {
  selected = false,
  onSelect = null,
  onDelete = null,
} = {}) {
  const question = typeof entry.question === 'string' ? entry.question.trim() : '';
  const tools = Array.isArray(entry.used_tools) ? entry.used_tools.map(String) : [];
  const patientScoped = entry.patient_id != null && entry.patient_id !== '';
  const when = ui.formatRelativeTime(entry.created_at) || ui.formatDateTime(entry.created_at) || '';

  const deleteButton = ui.el('button', {
    class: 'ai-rail__delete hit-slop',
    type: 'button',
    'aria-label': i18n.t('Delete conversation'),
    title: i18n.t('Delete conversation'),
    onClick: (event) => {
      if (event && typeof event.stopPropagation === 'function') event.stopPropagation();
      if (typeof onDelete === 'function') onDelete(entry);
    },
  }, ui.icon('x'));

  return ui.el('li', { class: `ai-rail__item${selected ? ' is-active' : ''}` },
    ui.el('div', { class: 'ai-rail__row' },
      deleteButton,
      ui.el('button', {
        class: 'ai-rail__conversation',
        type: 'button',
        'aria-current': selected ? 'true' : null,
        onClick: () => {
          if (typeof onSelect === 'function') onSelect(entry);
        },
      },
        ui.el('span', { class: 'ai-rail__question', text: question || '(no question text)' }),
        ui.el('span', { class: 'ai-rail__meta' },
          ui.el('span', {
            class: patientScoped ? 'badge badge--info' : 'badge badge--neutral',
            text: i18n.t(patientScoped ? 'Patient' : 'General'),
          }),
          ui.el('span', { class: 'ai-rail__time', text: when || 'Time not recorded' }),
        ),
        tools.length > 0
          ? ui.el('span', { class: 'ai-rail__tools', text: tools.join(' · ') })
          : null,
      ),
    ),
  );
}

/**
 * One collapsible history entry. `entry` speaks the docs/API.md conversation
 * item shape: { question, answer, used_tools, citations, model, created_at,
 * patient_id? }.
 */
export function historyEntryNode(entry, { compact = false, citationOptions = null } = {}) {
  const question = typeof entry.question === 'string' ? entry.question.trim() : '';
  const tools = Array.isArray(entry.used_tools) ? entry.used_tools.map(String) : [];
  const patientScoped = entry.patient_id != null && entry.patient_id !== '';
  const when = ui.formatRelativeTime(entry.created_at) || ui.formatDateTime(entry.created_at) || '';

  entrySequence += 1;
  const detailId = `ai-history-detail-${entrySequence}`;

  const detail = ui.el('div', {
    class: 'ai-history__detail',
    id: detailId,
    tabindex: '-1',
    hidden: true,
  }, historyConversationNodes(entry, { citationOptions }));

  const summary = ui.el('button', {
    class: 'ai-history__summary',
    type: 'button',
    'aria-expanded': 'false',
    'aria-controls': detailId,
    onClick: () => toggleEntry(summary, detail),
  },
    ui.el('span', { class: 'ai-history__question', text: question || '(no question text)' }),
    ui.el('span', { class: 'ai-history__meta' },
      ui.el('span', {
        class: patientScoped ? 'badge badge--info' : 'badge badge--neutral',
        text: i18n.t(patientScoped ? 'Patient' : 'General'),
      }),
      ui.el('span', { class: 'ai-history__time', text: when || 'Time not recorded' }),
      ui.el('span', { class: 'ai-history__tools' },
        tools.length > 0
          ? tools.map((tool) => ui.el('span', { class: 'chip', text: tool }))
          : ui.el('span', { class: 'text-muted', text: i18n.t('No record tools called') }),
      ),
    ),
  );

  return ui.el('li', { class: compact ? 'ai-history__item ai-history__item--compact' : 'ai-history__item' },
    summary,
    detail,
  );
}

/** Render a full history list (newest first); an empty list gets a calm note. */
export function renderHistoryList(listNode, entries, {
  compact = false,
  emptyText = 'No questions yet.',
  citationOptions = null,
} = {}) {
  if (!listNode) return;
  ui.clear(listNode);
  const items = Array.isArray(entries) ? entries.filter(Boolean) : [];
  if (items.length === 0) {
    listNode.append(ui.el('p', { class: 'text-muted ai-history__empty', text: emptyText }));
    return;
  }
  for (const entry of items) listNode.append(historyEntryNode(entry, { compact, citationOptions }));
}

/** Render the AI Assistant conversation rail (newest first). */
export function renderHistoryRail(
  listNode,
  entries,
  {
    selectedKey = null,
    onSelect = null,
    onDelete = null,
    emptyText = 'No questions yet.',
  } = {},
) {
  if (!listNode) return;
  ui.clear(listNode);
  const items = Array.isArray(entries) ? entries.filter(Boolean) : [];
  if (items.length === 0) {
    listNode.append(ui.el('p', { class: 'text-muted ai-history__empty', text: emptyText }));
    return;
  }
  for (const entry of items) {
    listNode.append(historyRailNode(entry, {
      selected: selectedKey != null && historyRailKey(entry) === selectedKey,
      onSelect,
      onDelete,
    }));
  }
}

/** Prepend one just-completed exchange so it appears without a reload. */
export function appendHistoryEntry(listNode, entry, { compact = false, citationOptions = null } = {}) {
  if (!listNode || !entry) return;
  const empty = listNode.querySelector('.ai-history__empty');
  if (empty) listNode.removeChild(empty);
  listNode.prepend(historyEntryNode(entry, { compact, citationOptions }));
}

/** History load/clear failures: a small honest state, never a crash. */
export function renderHistoryFailure(listNode, error) {
  if (!listNode) return;
  ui.renderErrorState(listNode, error, {
    describe: api.describeApiError,
    headingTag: 'h3',
  });
}
