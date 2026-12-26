import { DOCTOR } from './staff.mjs';

const AI_VOICE_DOCTOR = {
  ...DOCTOR,
  permissions: [...DOCTOR.permissions, 'appointment:write'],
};

function installAiVoiceMedia() {
  let stoppedTracks = 0;
  let permissionDenied = false;
  const stream = {
    getTracks() {
      return [{ stop() { stoppedTracks += 1; } }];
    },
  };
  const fakeNavigator = {
    mediaDevices: {
      async getUserMedia() {
        if (permissionDenied) {
          const error = new Error('Permission denied');
          error.name = 'NotAllowedError';
          throw error;
        }
        return stream;
      },
    },
  };
  class FakeMediaRecorder {
    static isTypeSupported() { return true; }
    constructor(_stream, options = {}) {
      this.mimeType = options.mimeType || 'audio/webm';
      this.state = 'inactive';
      this.listeners = {};
    }
    addEventListener(type, handler) {
      (this.listeners[type] = this.listeners[type] || []).push(handler);
    }
    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) handler(event);
    }
    start() { this.state = 'recording'; }
    stop() {
      if (this.state !== 'recording') return;
      this.state = 'inactive';
      this.emit('dataavailable', {
        data: new Blob(['ai-voice-test-'.repeat(80)], { type: this.mimeType }),
      });
      setTimeout(() => this.emit('stop'), 0);
    }
  }
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const originalRecorder = globalThis.MediaRecorder;
  Object.defineProperty(globalThis, 'navigator', {
    value: fakeNavigator,
    configurable: true,
    writable: true,
  });
  globalThis.MediaRecorder = FakeMediaRecorder;
  return {
    get stoppedTracks() { return stoppedTracks; },
    set permissionDenied(value) { permissionDenied = value; },
    restore() {
      if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
      if (originalRecorder === undefined) delete globalThis.MediaRecorder;
      else globalThis.MediaRecorder = originalRecorder;
    },
  };
}

function voiceJobRoutes({ voiceCalls = null, jobId = 'job-voice-1', status = null } = {}) {
  return [
    {
      method: 'POST',
      match: '/api/v1/voice/transcriptions/jobs',
      response: ({ formData }) => {
        if (voiceCalls) voiceCalls.push(formData);
        return {
          status: 202,
          ok: true,
          body: { job_id: jobId, status: 'queued', poll_after_ms: 100 },
        };
      },
    },
    {
      method: 'GET',
      match: `/api/v1/voice/transcriptions/jobs/${jobId}`,
      response: () => (typeof status === 'function' ? status() : status),
    },
    {
      method: 'DELETE',
      match: `/api/v1/voice/transcriptions/jobs/${jobId}`,
      response: { status: 204, ok: true },
    },
  ];
}

export { AI_VOICE_DOCTOR, installAiVoiceMedia, voiceJobRoutes };
