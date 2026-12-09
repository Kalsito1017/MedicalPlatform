// ---------------------------------------------------------------------------
// ai-jobs.js — background AI request API + owner-scoped notification manager.
//
// Jobs are durable PostgreSQL status rows. The browser never treats in-memory
// state or local storage as the source of truth. The manager polls only while
// an active job exists (plus one immediate recovery read after a reload),
// shows one persistent toast per terminal job, and acknowledges the job when
// that toast is opened or dismissed.
//
// Notification text contains no question, patient name, answer, or clinical
// content. Only the job kind/status and the opaque ids needed for navigation
// cross into the UI.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as i18n from './i18n.js';
import * as toast from './toast.js';

const POLL_MS = 5000;
const RETRY_MS = 15000;

let state = {
  user: null,
  timer: null,
  inFlight: false,
  needsRefresh: false,
  stopped: true,
  notified: new Set(),
  listenerBound: false,
};

function userCanRead(user) {
  return Boolean(
    user
    && Array.isArray(user.permissions)
    && user.permissions.includes('patient:read')
  );
}

export function createJob({ question, threadId = null, patientId = null, source = 'typed' }) {
  const body = { question, source };
  if (threadId) body.thread_id = threadId;
  if (patientId) body.patient_id = patientId;
  return api.post('/ai/jobs', body);
}

export function listJobs({ limit = 20, offset = 0 } = {}) {
  return api.get('/ai/jobs', { limit, offset });
}

export function fetchJob(jobId) {
  return api.get(`/ai/jobs/${encodeURIComponent(jobId)}`);
}

export function acknowledgeJob(jobId) {
  return api.post(`/ai/jobs/${encodeURIComponent(jobId)}/ack`, {});
}

function currentView() {
  if (typeof window === 'undefined') return null;
  const view = window.__MEDICORE_AI_VIEW;
  return view && typeof view === 'object' ? view : null;
}

function isViewingJob(job) {
  const view = currentView();
  if (view) {
    if (job.patient_id) {
      return view.tab === 'ai-patient'
        && view.patientId
        && String(view.patientId) === String(job.patient_id);
    }
    return Boolean(
      job.thread_id
      && view.threadId
      && String(view.threadId) === String(job.thread_id)
    );
  }
  if (typeof window === 'undefined' || !window.location) return false;
  const path = String(window.location.pathname || '');
  const params = new URLSearchParams(window.location.search || '');
  if (job.patient_id && path.endsWith('patient.html')) {
    return params.get('id') === String(job.patient_id)
      && String(window.location.hash || '').includes('tab-ai-patient');
  }
  if (job.thread_id && path.endsWith('ai.html')) {
    return params.get('thread') === String(job.thread_id);
  }
  return false;
}

function jobUrl(job) {
  if (job.patient_id) {
    return `patient.html?id=${encodeURIComponent(job.patient_id)}&job=${encodeURIComponent(job.id)}#tab-ai-patient`;
  }
  if (job.thread_id) {
    return `ai.html?thread=${encodeURIComponent(job.thread_id)}&job=${encodeURIComponent(job.id)}`;
  }
  return 'ai.html';
}

function ackQuietly(jobId) {
  if (!jobId) return;
  acknowledgeJob(jobId).catch(() => {
    // A failed acknowledgement only means the notification may reappear after
    // the next reload; it must never block navigation.
  });
}

function notify(job) {
  const assistant = job.kind !== 'patient';
  const failed = job.status === 'failed';
  const title = failed
    ? (assistant
      ? i18n.t('AI Assistant request failed')
      : i18n.t('AI Patient request failed'))
    : (assistant
      ? i18n.t('AI Assistant has finished!')
      : i18n.t('AI Patient response is ready!'));
  const detail = failed
    ? i18n.t('Open the conversation to review what happened.')
    : (assistant
      ? i18n.t('Your response is ready. Open the conversation to view it.')
      : i18n.t('Your requested analysis has been completed. Open the patient conversation to view it.'));
  const actionLabel = assistant ? i18n.t('Open Conversation') : i18n.t('View Response');

  toast.showToast({
    message: `${title} ${detail}`,
    tone: failed ? 'error' : 'success',
    actionLabel,
    onAction: async () => {
      ackQuietly(job.id);
      window.location.assign(jobUrl(job));
    },
    onDismiss: () => ackQuietly(job.id),
    duration: 0,
  });
}

function schedule(ms) {
  if (state.stopped) return;
  if (state.timer) clearTimeout(state.timer);
  state.timer = setTimeout(() => {
    state.timer = null;
    void refresh();
  }, ms);
  if (state.timer && typeof state.timer.unref === 'function') state.timer.unref();
}

async function refresh() {
  if (state.stopped || state.inFlight || !state.user) return;
  state.inFlight = true;
  try {
    const page = await listJobs({ limit: 50 });
    const items = Array.isArray(page && page.items) ? page.items : [];
    let active = 0;
    for (const job of items) {
      if (!job || !job.id) continue;
      if (job.status === 'queued' || job.status === 'running') {
        active += 1;
        continue;
      }
      if (state.notified.has(String(job.id))) continue;
      state.notified.add(String(job.id));
      if (isViewingJob(job)) {
        // The page already has the conversation open. Let it refresh in place
        // and suppress the redundant toast.
        ackQuietly(job.id);
        if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
          window.dispatchEvent(new CustomEvent('medicore:ai-job-finished', { detail: { job } }));
        }
      } else {
        notify(job);
      }
    }
    if (active > 0) schedule(POLL_MS);
  } catch (error) {
    if (error instanceof api.ApiError && [401, 403, 404].includes(error.status)) {
      stopAiJobNotifications();
      return;
    }
    schedule(RETRY_MS);
  } finally {
    state.inFlight = false;
    if (state.needsRefresh && !state.stopped) {
      state.needsRefresh = false;
      schedule(0);
    }
  }
}

function onJobCreated() {
  if (state.stopped) return;
  state.needsRefresh = true;
  if (state.inFlight) schedule(0);
  else void refresh();
}

export function startAiJobNotifications(user) {
  if (!userCanRead(user)) return;
  // Called once per authenticated page load. Reset any module state left by a
  // prior page (the real app does a full navigation; the test DOM reuses the
  // module instance), then perform the immediate recovery read.
  stopAiJobNotifications();
  state.user = user;
  state.stopped = false;
  state.needsRefresh = false;
  state.notified.clear();
  if (!state.listenerBound && typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('medicore:ai-job-created', onJobCreated);
    state.listenerBound = true;
  }
  void refresh();
}

export function stopAiJobNotifications() {
  state.stopped = true;
  state.user = null;
  state.inFlight = false;
  state.needsRefresh = false;
  if (state.timer) {
    clearTimeout(state.timer);
    state.timer = null;
  }
  if (state.listenerBound && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
    window.removeEventListener('medicore:ai-job-created', onJobCreated);
    state.listenerBound = false;
  }
}

export function notifyAiJobCreated() {
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('medicore:ai-job-created'));
  }
}
