// ---------------------------------------------------------------------------
// voice-job.js — authenticated polling for one short-lived transcription job.
//
// The browser uploads through the existing authenticated backend, receives a
// job id, and polls its owner-only status route. This keeps long recordings
// independent of one reverse-proxy request deadline. Audio/transcript contents
// remain on the server; the result is handed back in memory to the caller.
//
// `transcribeViaJob` is transport/request logic only. Pages own the recording,
// transcript preview, confirmation and business workflow.
// ---------------------------------------------------------------------------

import * as api from './api.js';
import * as i18n from './i18n.js';

/** Non-clinical browser timing marks; Playwright/devtools can read them. */
function mark(name, detail = null) {
  if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return;
  try {
    performance.mark(name, detail ? { detail } : undefined);
  } catch {
    // Timing must never affect transcription.
  }
}

function measure(name, startMark, endMark) {
  if (typeof performance === 'undefined' || typeof performance.measure !== 'function') return;
  try {
    performance.measure(name, startMark, endMark);
  } catch {
    // A missing mark only means that one timing sample is unavailable.
  }
}

function abortedError() {
  const error = new Error('Aborted');
  error.name = 'AbortError';
  return error;
}

function waitForPoll(delayMs, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(abortedError());
      return;
    }
    const timer = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(100, Number(delayMs) || 500));
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortedError());
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * POST one audio Blob to the async transcription job route, then poll until it
 * completes. Cancellation aborts polling and sends a best-effort job DELETE.
 *
 * @param {{
 *   blob: Blob,
 *   language: 'auto'|'en'|'bg',
 *   signal?: AbortSignal,
 *   filename?: string,
 * }} options
 * @returns {Promise<{text: string, language: string, model: string, duration_seconds: number}>}
 */
export async function transcribeViaJob({
  blob,
  language,
  signal,
  filename = 'recording.webm',
} = {}) {
  const form = new FormData();
  form.append('file', blob, filename);
  form.append('language', language);
  mark('voice:upload-start', {
    bytes: blob && Number(blob.size) ? Number(blob.size) : 0,
    mime: blob && blob.type ? String(blob.type) : '',
  });
  const created = await api.postForm('/voice/transcriptions/jobs', form, { signal });
  mark('voice:upload-complete');
  measure('voice:upload', 'voice:upload-start', 'voice:upload-complete');
  const jobId = created && typeof created.job_id === 'string' ? created.job_id : '';
  if (!jobId) throw new Error(i18n.t('Transcription failed. Please try again.'));
  mark('voice:transcription-wait-start');

  let cancelRequested = false;
  const cancelJob = () => {
    if (cancelRequested) return;
    cancelRequested = true;
    api.del(`/voice/transcriptions/jobs/${encodeURIComponent(jobId)}`).catch(() => {
      // The job may already be complete or expired; no transcript is logged.
    });
  };
  const onAbort = () => cancelJob();
  if (signal) {
    if (signal.aborted) {
      cancelJob();
      throw abortedError();
    }
    signal.addEventListener('abort', onAbort, { once: true });
  }

  let delay = Number(created.poll_after_ms) || 500;
  try {
    while (true) {
      await waitForPoll(delay, signal);
      let status;
      try {
        status = await api.get(
          `/voice/transcriptions/jobs/${encodeURIComponent(jobId)}`,
          null,
          signal ? { signal } : undefined,
        );
      } catch (error) {
        if (error && error.name === 'AbortError') throw error;
        if (error instanceof api.ApiError && error.status === 404) {
          throw new Error(i18n.t('The transcription job expired. Please try again.'));
        }
        throw error;
      }
      if (status && status.status === 'completed' && status.transcript) {
        mark('voice:transcription-ready');
        measure('voice:transcription-wait', 'voice:transcription-wait-start', 'voice:transcription-ready');
        measure('voice:upload-to-transcript', 'voice:upload-start', 'voice:transcription-ready');
        return status.transcript;
      }
      if (status && status.status === 'failed') {
        const message = status.error && status.error.message
          ? status.error.message
          : i18n.t('Transcription failed. Please try again.');
        const error = new Error(message);
        if (status.error && status.error.retry_after) error.retryAfter = status.error.retry_after;
        throw error;
      }
      delay = Math.min(2000, Math.max(500, Math.round(delay * 1.25)));
    }
  } finally {
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}
