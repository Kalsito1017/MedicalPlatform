// ---------------------------------------------------------------------------
// notification-center.js — global AI completion notifications.
//
// One reusable component for every authenticated page:
//   * a top-right/ mobile top-center toast stack (max three visible),
//   * a persistent topbar notification center backed by the existing
//     /ai/jobs read model,
//   * owner-scoped job actions supplied by ai-jobs.js.
//
// The component never stores clinical content, job answers or patient details.
// It renders only allowlisted job metadata (kind, status, opaque ids) and
// translated generic copy. Auto-dismiss hides a toast but deliberately does
// NOT acknowledge the job: the persistent center keeps the notification until
// the user opens or dismisses it.
// ---------------------------------------------------------------------------

import * as i18n from './i18n.js';
import * as ui from './ui.js';

export const AI_TOAST_DURATION_MS = 8000;
export const AI_TOAST_MAX_VISIBLE = 3;
const TOAST_EXIT_MS = 220;

let state = null;

function removeNode(node) {
  if (!node) return;
  const parent = node.parentNode || node.parent;
  if (parent && typeof parent.removeChild === 'function') parent.removeChild(node);
}

/**
 * The mobile shell places the sidebar above the sticky topbar, and the topbar
 * can wrap to several rows. A static CSS offset cannot describe that geometry,
 * so this component owns exactly one sanctioned layout write: the measured
 * viewport offset of the notification layer. The value is a CSS custom
 * property, never a content style; the smoke guardrail verifies this is the
 * only style write outside sheet.js.
 */
function syncTopbarOffset() {
  if (!state || typeof document === 'undefined') return;
  const topbar = document.querySelector('.topbar');
  let bottom = 0;
  if (topbar) {
    try {
      const rect = typeof topbar.getBoundingClientRect === 'function'
        ? topbar.getBoundingClientRect()
        : null;
      if (rect) bottom = Number(rect.bottom) || (Number(rect.y) + Number(rect.height)) || 0;
    } catch {
      bottom = 0;
    }
    if (!bottom && Number(topbar.offsetTop) + Number(topbar.offsetHeight)) {
      bottom = Number(topbar.offsetTop) + Number(topbar.offsetHeight);
    }
  }
  const next = Math.max(88, Math.round(bottom + 12));
  if (next === state.offset) return;
  state.offset = next;
  applyTopOffset(next);
}

function applyTopOffset(value) {
  if (typeof document === 'undefined' || !document.documentElement
    || !document.documentElement.style
    || typeof document.documentElement.style.setProperty !== 'function') return;
  document.documentElement.style.setProperty('--ai-notification-top', `${value}px`);
}

function notificationTitle(notification) {
  return i18n.t(notification.titleKey || 'AI Assistant — Task completed');
}

function notificationMessage(notification) {
  return i18n.t(notification.messageKey || 'Your response is ready. You can continue where you left off.');
}

function actionText(notification) {
  return notification.actionKey ? `${i18n.t(notification.actionKey)} →` : '';
}

function defaultDescribe(job) {
  const failed = job.status === 'failed';
  if (job.kind === 'patient') {
    return {
      tone: failed ? 'error' : 'success',
      titleKey: failed ? 'AI Patient — Task failed' : 'AI Patient — Task completed',
      messageKey: failed
        ? 'The request did not complete. Open the conversation to review what happened.'
        : 'Your patient-scoped response is ready. Open the conversation to view it.',
      actionKey: failed ? 'View details' : 'View response',
    };
  }
  return {
    tone: failed ? 'error' : 'success',
    titleKey: failed ? 'AI Assistant — Task failed' : 'AI Assistant — Task completed',
    messageKey: failed
      ? 'The request did not complete. Open the conversation to review what happened.'
      : 'Your response is ready. You can continue where you left off.',
    actionKey: failed ? 'View details' : 'View response',
  };
}

function describe(job) {
  if (!state) return defaultDescribe(job);
  try {
    return state.describeJob(job) || defaultDescribe(job);
  } catch {
    return defaultDescribe(job);
  }
}

function updateTrigger() {
  if (!state || !state.trigger) return;
  const count = state.jobs.size;
  state.trigger.setAttribute('aria-label', `${i18n.t('Notifications')}, ${count} ${i18n.t('unread')}`);
  if (state.badge) {
    state.badge.textContent = count > 0 ? String(count) : '';
    state.badge.hidden = count === 0;
  }
}

function closePanel({ restoreFocus = false } = {}) {
  if (!state || !state.panel) return;
  state.panelOpen = false;
  state.panel.hidden = true;
  if (state.trigger) state.trigger.setAttribute('aria-expanded', 'false');
  if (restoreFocus && state.trigger && typeof state.trigger.focus === 'function') {
    state.trigger.focus();
  }
}

function togglePanel() {
  if (!state || !state.panel) return;
  if (state.panelOpen) {
    closePanel({ restoreFocus: true });
    return;
  }
  // The center is the complete list; hide transient cards while it is open so
  // the two layers never overlap. Nothing is acknowledged, so every job stays
  // in the center and its durable result is untouched.
  state.suppressQueue = true;
  state.queue.length = 0;
  for (const entry of [...state.visible.values()]) {
    dismissToast(entry, { acknowledge: false, immediate: true });
  }
  state.suppressQueue = false;
  state.panelOpen = true;
  state.panel.hidden = false;
  if (state.trigger) state.trigger.setAttribute('aria-expanded', 'true');
  renderPanel();
}

function panelTime(job) {
  return ui.formatDateTime(job.completed_at || job.created_at) || '';
}

function panelActionLabel(notification) {
  return actionText(notification);
}

function removeJob(job) {
  if (!state) return;
  const id = String(job.id);
  state.jobs.delete(id);
  state.queue = state.queue.filter((entry) => entry.id !== id);
  removeVisibleForJob(id);
  renderPanel();
  updateTrigger();
}

function openFromCenter(job) {
  if (!state) return;
  closePanel();
  removeJob(job);
  try {
    const result = state.onOpen(job);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    // Navigation/acknowledgement failure must not leave a blocking overlay.
  }
}

function dismissFromCenter(job) {
  if (!state) return;
  removeJob(job);
  try {
    const result = state.onAck(job);
    if (result && typeof result.catch === 'function') result.catch(() => {});
  } catch {
    // Best-effort acknowledgement; the durable job row is unchanged.
  }
}

function rawJobFor(job) {
  return state && state.jobs.get(String(job.id)) ? state.jobs.get(String(job.id)) : job;
}

function renderPanel() {
  if (!state || !state.panel) return;
  const panel = state.panel;
  ui.clear(panel);

  const head = ui.el('div', { class: 'ai-notification-panel__head' },
    ui.el('h2', { class: 'ai-notification-panel__title', text: i18n.t('Notifications') }),
    ui.el('button', {
      class: 'ai-notification-panel__close',
      type: 'button',
      'aria-label': i18n.t('Close'),
      onClick: () => closePanel({ restoreFocus: true }),
    }, ui.icon('x', 'icon--sm')),
  );
  panel.append(head);

  const jobs = [...state.jobs.values()].sort((left, right) => {
    const leftTime = Date.parse(left.completed_at || left.created_at || '') || 0;
    const rightTime = Date.parse(right.completed_at || right.created_at || '') || 0;
    return rightTime - leftTime;
  });

  state.jobsSignature = jobs.map((job) => (
    `${job.id}:${job.status}:${job.completed_at || job.created_at || ''}`
  )).sort().join('|');

  if (jobs.length === 0) {
    panel.append(ui.el('div', { class: 'ai-notification-empty' },
      ui.el('p', { class: 'ai-notification-empty__title', text: i18n.t('No notifications') }),
      ui.el('p', { class: 'ai-notification-empty__text', text: i18n.t("You're all caught up.") }),
    ));
    return;
  }

  const list = ui.el('div', { class: 'ai-notification-list' });
  for (const job of jobs) {
    const notification = describe(job);
    const failed = notification.tone === 'error';
    const item = ui.el('article', {
      class: `ai-notification-item${failed ? ' ai-notification-item--error' : ''}`,
      'data-job-id': String(job.id),
    },
      ui.el('span', { class: 'ai-notification-item__icon', 'aria-hidden': 'true' },
        ui.icon(failed ? 'alert' : 'check', 'icon--sm')),
      ui.el('div', { class: 'ai-notification-item__body' },
        ui.el('p', { class: 'ai-notification-item__title', text: notificationTitle(notification) }),
        ui.el('p', { class: 'ai-notification-item__message', text: notificationMessage(notification) }),
        ui.el('p', { class: 'ai-notification-item__meta' },
          ui.el('span', { text: i18n.t(failed ? 'Failed' : 'Completed') }),
          panelTime(job) ? ui.el('span', { text: ` · ${panelTime(job)}` }) : null,
        ),
      ),
      ui.el('div', { class: 'ai-notification-item__actions' },
        notification.actionKey
          ? ui.el('button', {
            class: 'btn btn-primary btn-sm',
            type: 'button',
            onClick: () => openFromCenter(rawJobFor(job)),
          }, panelActionLabel(notification))
          : null,
        ui.el('button', {
          class: 'ai-notification-item__dismiss',
          type: 'button',
          'aria-label': i18n.t('Dismiss notification'),
          onClick: () => dismissFromCenter(rawJobFor(job)),
        }, ui.icon('x', 'icon--sm')),
      ),
    );
    list.append(item);
  }
  panel.append(list);
}

function refreshToastLabels(entry) {
  if (!entry || !entry.notification) return;
  const notification = entry.notification;
  if (entry.titleNode) entry.titleNode.textContent = notificationTitle(notification);
  if (entry.messageNode) entry.messageNode.textContent = notificationMessage(notification);
  if (entry.actionButton) entry.actionButton.textContent = actionText(notification);
  if (entry.closeButton) entry.closeButton.setAttribute('aria-label', i18n.t('Dismiss notification'));
}

function clearTimer(entry) {
  if (!entry) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
}

function startTimer(entry) {
  if (!entry || entry.dismissing || entry.paused || !(entry.duration > 0)) return;
  entry.startedAt = Date.now();
  entry.timer = setTimeout(() => {
    entry.timer = null;
    dismissToast(entry, { acknowledge: false });
  }, Math.max(0, entry.remaining));
  if (entry.timer && typeof entry.timer.unref === 'function') entry.timer.unref();
}

function pauseTimer(entry) {
  if (!entry || entry.dismissing || entry.paused) return;
  if (entry.timer) {
    clearTimer(entry);
    entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.startedAt));
  }
  entry.paused = true;
}

function resumeTimer(entry) {
  if (!entry || entry.dismissing || !entry.paused) return;
  entry.paused = false;
  if (entry.remaining <= 0) {
    dismissToast(entry, { acknowledge: false });
    return;
  }
  startTimer(entry);
}

function flushQueue() {
  if (!state || state.suppressQueue) return;
  while (state.visible.size < AI_TOAST_MAX_VISIBLE && state.queue.length > 0) {
    const next = state.queue.shift();
    if (!next || state.visible.has(next.id)) continue;
    renderToast(next.job, next.options);
  }
}

function removeVisibleForJob(jobId) {
  if (!state) return;
  const entry = state.visible.get(String(jobId));
  if (entry) dismissToast(entry, { acknowledge: false, immediate: false });
}

function dismissToast(entry, { acknowledge = true, immediate = false } = {}) {
  if (!state || !entry || entry.dismissing) return;
  entry.dismissing = true;
  clearTimer(entry);

  if (acknowledge) {
    removeJob(entry.job);
    try {
      const result = state.onAck(entry.job);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch {
      // Best-effort; the durable row remains and can reappear after reload.
    }
  }

  const remove = () => {
    removeNode(entry.node);
    state.visible.delete(entry.id);
    flushQueue();
  };

  if (immediate || !entry.node || !entry.node.classList) {
    remove();
    return;
  }
  entry.node.classList.add('is-closing');
  const timer = setTimeout(remove, TOAST_EXIT_MS);
  if (timer && typeof timer.unref === 'function') timer.unref();
}

function bindPause(entry, node) {
  let hovered = false;
  let focused = false;
  const update = () => {
    if (hovered || focused) pauseTimer(entry);
    else resumeTimer(entry);
  };
  if (typeof node.addEventListener !== 'function') return;
  node.addEventListener('mouseenter', () => {
    hovered = true;
    update();
  });
  node.addEventListener('mouseleave', () => {
    hovered = false;
    update();
  });
  node.addEventListener('focusin', () => {
    focused = true;
    update();
  });
  node.addEventListener('focusout', () => {
    focused = false;
    update();
  });
}

function renderToast(job, options = {}) {
  if (!state || !state.region) return;
  const id = String(job.id);
  if (state.visible.has(id)) return;

  const notification = describe(job);
  const failed = notification.tone === 'error';
  const node = ui.el('article', {
    class: `ai-toast ai-toast--${failed ? 'error' : 'success'}`,
    'data-job-id': id,
    role: 'status',
  });
  const iconNode = ui.el('span', { class: 'ai-toast__icon', 'aria-hidden': 'true' },
    ui.icon(failed ? 'alert' : 'check', 'icon--sm'));
  const titleNode = ui.el('p', { class: 'ai-toast__title', text: notificationTitle(notification) });
  const messageNode = ui.el('p', { class: 'ai-toast__message', text: notificationMessage(notification) });
  const actionButton = notification.actionKey
    ? ui.el('button', {
      class: 'btn btn-primary btn-sm ai-toast__action',
      type: 'button',
      onClick: () => {
        if (entry.dismissing) return;
        actionButton.disabled = true;
        try {
          const result = state.onOpen(rawJobFor(job));
          if (result && typeof result.catch === 'function') result.catch(() => {});
        } catch {
          // Keep the toast actionable if opening the target fails.
        }
        dismissToast(entry, { acknowledge: false });
      },
    }, actionText(notification))
    : null;
  const closeButton = ui.el('button', {
    class: 'ai-toast__close',
    type: 'button',
    'aria-label': i18n.t('Dismiss notification'),
    onClick: () => dismissToast(entry, { acknowledge: true }),
  }, ui.icon('x', 'icon--sm'));

  node.append(
    iconNode,
    ui.el('div', { class: 'ai-toast__body' },
      titleNode,
      messageNode,
      actionButton ? ui.el('div', { class: 'ai-toast__actions' }, actionButton) : null,
    ),
    closeButton,
  );

  const entry = {
    id,
    job,
    notification,
    node,
    titleNode,
    messageNode,
    actionButton,
    closeButton,
    duration: Number.isFinite(options.duration) ? options.duration : AI_TOAST_DURATION_MS,
    remaining: Number.isFinite(options.duration) ? options.duration : AI_TOAST_DURATION_MS,
    startedAt: 0,
    paused: false,
    timer: null,
    dismissing: false,
  };
  state.visible.set(id, entry);
  state.region.append(node);
  node.addEventListener('keydown', (event) => {
    if (event && event.key === 'Escape') {
      event.preventDefault();
      dismissToast(entry, { acknowledge: true });
    }
  });
  bindPause(entry, node);
  startTimer(entry);
}

export function mount({ user = null, describeJob = null, onOpen = null, onAck = null } = {}) {
  if (typeof document === 'undefined' || !document.body) return null;
  unmount();
  const host = document.getElementById('user-area');
  if (!host) return null;

  state = {
    user,
    jobs: new Map(),
    visible: new Map(),
    queue: [],
    describeJob: typeof describeJob === 'function' ? describeJob : defaultDescribe,
    onOpen: typeof onOpen === 'function' ? onOpen : () => {},
    onAck: typeof onAck === 'function' ? onAck : () => {},
    mounted: true,
    panelOpen: false,
    trigger: null,
    badge: null,
    panel: null,
    region: null,
    resizeHandler: null,
    observer: null,
    languageHandler: null,
    outsideClick: null,
    keydown: null,
    scrollHandler: null,
    offset: null,
    suppressQueue: false,
    jobsSignature: '',
  };

  const badge = ui.el('span', {
    class: 'ai-notification-badge',
    'aria-hidden': 'true',
    hidden: true,
  });
  const trigger = ui.el('button', {
    id: 'ai-notification-trigger',
    class: 'btn btn-ghost btn-sm ai-notification-trigger',
    type: 'button',
    'aria-haspopup': 'true',
    'aria-expanded': 'false',
    'aria-controls': 'ai-notification-panel',
    'aria-label': i18n.t('Notifications'),
    onClick: togglePanel,
  }, ui.icon('bell', 'icon--sm'), badge);
  const panel = ui.el('section', {
    id: 'ai-notification-panel',
    class: 'ai-notification-panel',
    role: 'region',
    'aria-label': i18n.t('Notifications'),
    hidden: true,
  });
  const region = ui.el('div', {
    id: 'ai-toast-region',
    class: 'ai-toast-region',
    role: 'status',
    'aria-live': 'polite',
    'aria-label': i18n.t('Notifications'),
  });

  state.badge = badge;
  state.trigger = trigger;
  state.panel = panel;
  state.region = region;
  host.prepend(trigger);
  document.body.append(panel, region);

  const outsideClick = (event) => {
    if (!state || !state.panelOpen) return;
    const target = event && event.target;
    if (!target) return;
    if (panel.contains && panel.contains(target)) return;
    if (trigger.contains && trigger.contains(target)) return;
    closePanel();
  };
  const keydown = (event) => {
    if (!state || !event || event.key !== 'Escape') return;
    if (state.panelOpen) {
      event.preventDefault();
      closePanel({ restoreFocus: true });
    }
  };
  const languageHandler = () => {
    syncTopbarOffset();
    renderPanel();
    for (const entry of state.visible.values()) refreshToastLabels(entry);
    updateTrigger();
  };

  state.languageHandler = languageHandler;
  state.outsideClick = outsideClick;
  state.keydown = keydown;
  document.addEventListener('click', outsideClick);
  document.addEventListener('keydown', keydown);
  document.addEventListener('medicore:languagechange', languageHandler);

  state.resizeHandler = () => syncTopbarOffset();
  state.scrollHandler = () => syncTopbarOffset();
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('resize', state.resizeHandler);
    window.addEventListener('scroll', state.scrollHandler, { passive: true });
  }
  if (typeof ResizeObserver === 'function' && document.querySelector('.topbar')) {
    try {
      state.observer = new ResizeObserver(() => syncTopbarOffset());
      state.observer.observe(document.querySelector('.topbar'));
    } catch {
      state.observer = null;
    }
  }

  syncTopbarOffset();
  renderPanel();
  updateTrigger();
  return { trigger, panel, region };
}

export function unmount() {
  if (!state) return;
  for (const entry of state.visible.values()) {
    clearTimer(entry);
    removeNode(entry.node);
  }
  state.visible.clear();
  state.queue.length = 0;
  if (state.panel) removeNode(state.panel);
  if (state.region) removeNode(state.region);
  if (state.trigger) removeNode(state.trigger);
  if (typeof document !== 'undefined') {
    document.removeEventListener('click', state.outsideClick);
    document.removeEventListener('keydown', state.keydown);
    document.removeEventListener('medicore:languagechange', state.languageHandler);
  }
  if (state.resizeHandler && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('resize', state.resizeHandler);
    window.removeEventListener('scroll', state.scrollHandler);
  }
  if (state.observer) {
    try { state.observer.disconnect(); } catch { /* best effort */ }
  }
  applyTopOffset(88);
  state = null;
}

/** Remove one job from the center/toast layer without acknowledging it. */
export function forget(jobId) {
  if (!state || jobId == null) return;
  const id = String(jobId);
  state.jobs.delete(id);
  state.queue = state.queue.filter((entry) => entry.id !== id);
  const entry = state.visible.get(id);
  if (entry) dismissToast(entry, { acknowledge: false, immediate: true });
  renderPanel();
  updateTrigger();
}

/** Replace the persistent center list with the latest unacknowledged jobs. */
export function syncJobs(jobs = []) {
  if (!state) return;
  const next = new Map();
  for (const job of jobs) {
    if (!job || !job.id) continue;
    if (job.status !== 'completed' && job.status !== 'failed') continue;
    next.set(String(job.id), job);
  }
  const nextSignature = [...next.values()].map((job) => (
    `${job.id}:${job.status}:${job.completed_at || job.created_at || ''}`
  )).sort().join('|');
  const changed = nextSignature !== state.jobsSignature;
  state.jobs = next;
  state.queue = state.queue.filter((entry) => next.has(entry.id));
  for (const entry of [...state.visible.values()]) {
    if (!next.has(entry.id)) dismissToast(entry, { acknowledge: false, immediate: true });
  }
  if (changed || state.panelOpen) renderPanel();
  updateTrigger();
}

/** Show one completion/failure toast. Duplicate job ids are ignored. */
export function publish(job, options = {}) {
  if (!state || !job || !job.id) return;
  const id = String(job.id);
  if (state.visible.has(id)) return;
  if (state.queue.some((entry) => entry.id === id)) return;
  if (!state.jobs.has(id)) {
    state.jobs.set(id, job);
    renderPanel();
    updateTrigger();
  }
  if (state.panelOpen) return;
  const item = { id, job, options };
  if (state.visible.size >= AI_TOAST_MAX_VISIBLE) {
    state.queue.push(item);
    return;
  }
  renderToast(job, options);
}

/** Exposed for layout tests: the measured fixed top offset in pixels. */
export function currentTopbarOffset() {
  return state ? state.offset : 88;
}
