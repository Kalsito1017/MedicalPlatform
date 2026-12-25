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
import * as notificationCenter from './notification-center.js';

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

export function cancelJob(jobId) {
  return api.post(`/ai/jobs/${encodeURIComponent(jobId)}/cancel`, {});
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

const PATIENT_BRIEF_PREFIXES = [
  'Summarize this patient:',
  'Обобщете този пациент:',
];

/** A bounded label hint; the stored question is never rendered or logged. */
export function isPatientBriefJob(job) {
  return job
    && job.kind === 'patient'
    && typeof job.question === 'string'
    && PATIENT_BRIEF_PREFIXES.some((prefix) => job.question.startsWith(prefix));
}

/** Generic, content-free notification copy for both the toast and the center. */
function describeJob(job) {
  const failed = job.status === 'failed';
  const brief = isPatientBriefJob(job);
  const patient = job.kind === 'patient';
  if (brief) {
    return {
      tone: failed ? 'error' : 'success',
      titleKey: failed ? 'Patient Brief failed' : 'Patient Brief is ready',
      messageKey: failed
        ? 'The request did not complete. Open the conversation to review what happened.'
        : 'Your appointment preparation is complete.',
      actionKey: 'View Patient Brief',
    };
  }
  return {
    tone: failed ? 'error' : 'success',
    titleKey: failed
      ? (patient ? 'AI Patient — Task failed' : 'AI Assistant — Task failed')
      : (patient ? 'AI Patient — Task completed' : 'AI Assistant — Task completed'),
    messageKey: failed
      ? 'The request did not complete. Open the conversation to review what happened.'
      : (patient
        ? 'Your patient-scoped response is ready. Open the conversation to view it.'
        : 'Your response is ready. You can continue where you left off.'),
    actionKey: failed ? 'View details' : 'View response',
  };
}

function notify(job) {
  notificationCenter.publish(job);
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
    const page = await listJobs({ limit: 100 });
    const items = Array.isArray(page && page.items) ? page.items : [];
    const terminal = items.filter((job) => job && (job.status === 'completed' || job.status === 'failed'));
    notificationCenter.syncJobs(terminal);
    let active = 0;
    for (const job of items) {
      if (!job || !job.id) continue;
      if (job.status === 'queued' || job.status === 'running') {
        active += 1;
        continue;
      }
      if (job.status === 'failed' && job.error && job.error.code === 'cancelled') {
        // A stop initiated by the owner is not a failure notification.
        state.notified.add(String(job.id));
        notificationCenter.forget(job.id);
        ackQuietly(job.id);
        continue;
      }
      if (state.notified.has(String(job.id))) continue;
      state.notified.add(String(job.id));
      if (isViewingJob(job)) {
        // The page already has the conversation open. Let it refresh in place
        // and suppress the redundant toast/center entry.
        notificationCenter.forget(job.id);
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
  if (!userCanRead(user)) {
    stopAiJobNotifications();
    return;
  }
  // Called once per authenticated page load. Reset any module state left by a
  // prior page (the real app does a full navigation; the test DOM reuses the
  // module instance), then perform the immediate recovery read.
  stopAiJobNotifications();
  notificationCenter.mount({
    user,
    describeJob,
    onOpen: (job) => {
      ackQuietly(job.id);
      if (typeof window !== 'undefined' && window.location) {
        window.location.assign(jobUrl(job));
      }
    },
    onAck: (job) => ackQuietly(job.id),
  });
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
  notificationCenter.unmount();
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
