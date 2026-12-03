// ---------------------------------------------------------------------------
// voice-recorder.js — shared MediaRecorder lifecycle for one bounded recording.
//
// This is the same lifecycle used by the appointment scheduler, extracted for
// the AI Assistant microphone: request permission, collect `dataavailable`
// chunks, wait for the recorder's `stop` event before building the Blob,
// release the microphone tracks, and auto-stop at the configured duration.
// It never uploads, stores, or logs audio; callers own the returned Blob and
// must keep it in memory only.
//
// States emitted through onState:
//   requesting -> listening -> processing -> idle (cancel) or error
// `onComplete({ blob, seconds })` fires only for a usable recording after the
// final chunk has arrived. `onError({ code })` carries a stable code so page
// code can localize the message.
// ---------------------------------------------------------------------------

const MIME_CANDIDATES = [
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/ogg;codecs=opus',
  'audio/mp4',
];

export const VOICE_RECORDER_MAX_SECONDS = 60;

function pickMimeType() {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return '';
  }
  for (const candidate of MIME_CANDIDATES) {
    if (
      typeof window.MediaRecorder.isTypeSupported !== 'function'
      || window.MediaRecorder.isTypeSupported(candidate)
    ) {
      return candidate;
    }
  }
  return '';
}

function recorderSupported() {
  return typeof window !== 'undefined'
    && typeof window.MediaRecorder !== 'undefined'
    && typeof navigator !== 'undefined'
    && navigator.mediaDevices
    && typeof navigator.mediaDevices.getUserMedia === 'function';
}

export function createVoiceRecorder({
  maxSeconds = VOICE_RECORDER_MAX_SECONDS,
  onState = () => {},
  onElapsed = () => {},
  onLevel = () => {},
  onComplete = () => {},
  onError = () => {},
} = {}) {
  let session = 0;
  let recorder = null;
  let stream = null;
  let chunks = [];
  let startedAt = 0;
  let timer = null;
  let stopTimer = null;
  let cancelRequested = false;
  let active = false;
  let audioContext = null;
  let analyser = null;
  let meterData = null;
  let meterFrame = null;

  const emit = (state, detail = {}) => {
    onState(state, detail);
  };

  const clearTimer = () => {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
  };

  const clearStopTimer = () => {
    if (stopTimer) {
      clearTimeout(stopTimer);
      stopTimer = null;
    }
  };

  const stopStream = () => {
    if (stream) {
      for (const track of stream.getTracks()) track.stop();
      stream = null;
    }
  };

  const stopMeter = () => {
    if (meterFrame != null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(meterFrame);
      meterFrame = null;
    }
    analyser = null;
    meterData = null;
    if (audioContext) {
      const context = audioContext;
      audioContext = null;
      if (typeof context.close === 'function') {
        try {
          const closing = context.close();
          if (closing && typeof closing.catch === 'function') closing.catch(() => {});
        } catch {
          // The audio context may already be closed.
        }
      }
    }
    onLevel(0);
  };

  const startMeter = (media, current) => {
    stopMeter();
    const AudioCtor = typeof window !== 'undefined'
      ? (window.AudioContext || window.webkitAudioContext)
      : null;
    if (!AudioCtor || typeof requestAnimationFrame !== 'function') {
      onLevel(0);
      return;
    }
    try {
      const context = new AudioCtor();
      if (typeof context.resume === 'function') {
        const resumed = context.resume();
        if (resumed && typeof resumed.catch === 'function') resumed.catch(() => {});
      }
      const source = context.createMediaStreamSource(media);
      const node = context.createAnalyser();
      node.fftSize = 1024;
      node.smoothingTimeConstant = 0.8;
      source.connect(node);
      audioContext = context;
      analyser = node;
      meterData = new Uint8Array(node.fftSize);
      const sample = () => {
        if (current !== session || !meterData || typeof requestAnimationFrame !== 'function') return;
        try {
          analyser.getByteTimeDomainData(meterData);
        } catch {
          onLevel(0);
          return;
        }
        let sum = 0;
        for (let index = 0; index < meterData.length; index += 1) {
          const value = (meterData[index] - 128) / 128;
          sum += value * value;
        }
        const rms = Math.sqrt(sum / meterData.length);
        const level = rms < 0.01 ? 0 : rms < 0.035 ? 1 : rms < 0.08 ? 2 : rms < 0.16 ? 3 : 4;
        onLevel(level);
        if (current === session && meterData && typeof requestAnimationFrame === 'function') {
          meterFrame = requestAnimationFrame(sample);
        }
      };
      meterFrame = requestAnimationFrame(sample);
    } catch {
      stopMeter();
      onLevel(0);
    }
  };

  const finish = () => {
    clearTimer();
    clearStopTimer();
    stopMeter();
    stopStream();
    recorder = null;
    chunks = [];
    active = false;
    onElapsed(0);
  };

  const fail = (code) => {
    session += 1;
    cancelRequested = false;
    finish();
    emit('error');
    onError({ code });
  };

  function startErrorCode(error) {
    const name = error && error.name ? error.name : '';
    if (name === 'NotAllowedError' || name === 'SecurityError') return 'permission_denied';
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') return 'no_microphone';
    if (name === 'NotReadableError' || name === 'TrackStartError') return 'microphone_busy';
    return 'start_failed';
  }

  async function start() {
    if (active) return false;
    if (!recorderSupported()) {
      fail('unsupported');
      return false;
    }
    const current = (session += 1);
    active = true;
    cancelRequested = false;
    chunks = [];
    emit('requesting');
    try {
      const media = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: false,
        },
      });
      if (current !== session || cancelRequested || !active) {
        // Permission resolved after the user cancelled/disposed the recorder:
        // never start a MediaRecorder or leave the microphone live.
        for (const track of media.getTracks()) track.stop();
        return false;
      }
      const mimeType = pickMimeType();
      const rec = mimeType
        ? new window.MediaRecorder(media, { mimeType })
        : new window.MediaRecorder(media);
      stream = media;
      recorder = rec;
      startedAt = Date.now();
      chunks = [];

      rec.addEventListener('dataavailable', (event) => {
        if (current === session && event.data && event.data.size > 0) {
          chunks.push(event.data);
        }
      });
      rec.addEventListener('error', () => {
        if (current !== session) return;
        fail('record_failed');
      });
      rec.addEventListener('stop', () => {
        if (current !== session) return;
        clearTimer();
        clearStopTimer();
        const elapsed = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
        const type = rec.mimeType || mimeType || 'audio/webm';
        const blob = chunks.length > 0 ? new Blob(chunks, { type }) : null;
        finish();
        if (cancelRequested) {
          cancelRequested = false;
          emit('idle');
          return;
        }
        if (!blob || blob.size < 512) {
          emit('error');
          onError({ code: 'no_audio' });
          return;
        }
        emit('processing', { seconds: elapsed });
        onComplete({ blob, seconds: elapsed });
      });

      rec.start(1000);
      startedAt = Date.now();
      startMeter(media, current);
      emit('listening');
      onElapsed(0);
      timer = setInterval(() => {
        const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
        onElapsed(elapsed);
        if (elapsed >= maxSeconds) stop();
      }, 250);
      if (timer && typeof timer.unref === 'function') timer.unref();
      return true;
    } catch (error) {
      fail(startErrorCode(error));
      return false;
    }
  }

  function stop() {
    if (!recorder || recorder.state !== 'recording') return;
    clearTimer();
    try {
      recorder.stop();
    } catch {
      fail('finalize_failed');
      return;
    }
    // Safety net for a recorder that never emits `stop` after the final chunk.
    clearStopTimer();
    stopTimer = setTimeout(() => {
      stopTimer = null;
      if (active) fail('finalize_failed');
    }, 1500);
    if (stopTimer && typeof stopTimer.unref === 'function') stopTimer.unref();
  }

  function cancel() {
    cancelRequested = true;
    clearTimer();
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        finish();
        emit('idle');
      }
      return;
    }
    finish();
    emit('idle');
  }

  function dispose() {
    session += 1;
    cancelRequested = false;
    if (recorder && recorder.state === 'recording') {
      try {
        recorder.stop();
      } catch {
        // The recorder may already be closing.
      }
    }
    finish();
    emit('idle');
  }

  return {
    start,
    stop,
    cancel,
    dispose,
    isActive: () => active,
  };
}
