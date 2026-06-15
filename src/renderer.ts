/**
 * Main window renderer process.
 * Handles automatic audio recording when ASR status changes.
 */

import './index.css';
import { AudioRecorder } from './renderer/src/modules/asr';

console.log(
  '👋 This message is being logged by "renderer.ts", included via Vite',
);

// Audio recorder instance
let recorder: AudioRecorder | null = null;

/**
 * Initialize audio recorder with callback to send chunks to main process.
 */
function initRecorder(): AudioRecorder {
  return new AudioRecorder(
    (chunk) => {
      // Send audio chunk to main process via IPC
      window.api.asr.sendAudio(chunk);
    },
    (state) => {
      console.log('[Renderer] AudioRecorder state:', state);
    },
    (level) => {
      window.api.asr.sendAudioLevel(level);
    }
  );
}

async function prepareRecorder(): Promise<void> {
  if (!recorder) {
    recorder = initRecorder();
  }

  try {
    console.log('[Renderer] Preparing audio recorder...');
    await recorder.prepare();
    console.log('[Renderer] Audio recorder prepared');
  } catch (error) {
    console.error('[Renderer] Failed to prepare recorder:', error);
  }
}

/**
 * Start recording audio.
 */
async function startRecording(): Promise<void> {
  if (!recorder) {
    recorder = initRecorder();
  }

  if (recorder.isRecording) {
    return;
  }

  try {
    console.log('[Renderer] Starting audio recording...');
    await recorder.start();
    console.log('[Renderer] Audio recording started');
  } catch (error) {
    console.error('[Renderer] Failed to start recording:', error);
  }
}

/**
 * Stop recording audio.
 */
function stopRecording(): void {
  if (recorder) {
    console.log('[Renderer] Stopping audio recording...');
    recorder.stop();
    window.api.asr.sendAudioLevel(0);
    console.log('[Renderer] Audio recording stopped');
  }
}

// Track current status to avoid duplicate operations
let currentStatus = 'idle';
/** Guard against concurrent startRecording() calls from rapid status changes */
let startRecordingPromise: Promise<void> | null = null;

// Listen for ASR status changes from main process
window.api.asr.onStatus((status) => {
  console.log('[Renderer] ASR status changed:', status);

  // Avoid duplicate handling
  if (status === currentStatus) return;
  currentStatus = status;

  if (status === 'listening') {
    // Start recording when ASR is ready to accept live audio.
    // Serialize with any in-progress startRecording() call to prevent
    // concurrent recorder.start() invocations.
    if (startRecordingPromise) {
      startRecordingPromise = startRecordingPromise.then(() => startRecording());
    } else {
      startRecordingPromise = startRecording();
    }
    // Clear the guard when done (errors are caught inside startRecording)
    void (startRecordingPromise as Promise<void>).finally(() => {
      startRecordingPromise = null;
    });
  } else if (status === 'connecting') {
    // Start recording immediately while ASR WebSocket is still handshaking.
    // Early audio chunks are buffered by the ASR service (pendingAudioChunks)
    // and flushed as soon as the connection goes 'listening'.
    // This captures the user's first few words spoken during the handshake.
    if (startRecordingPromise) {
      startRecordingPromise = startRecordingPromise.then(() => startRecording());
    } else {
      startRecordingPromise = startRecording();
    }
    void (startRecordingPromise as Promise<void>).finally(() => {
      startRecordingPromise = null;
    });
  } else {
    // Stop recording for any other status.
    // Wait for any in-progress start to finish before stopping,
    // otherwise stop() sees isRecording=false and is a no-op —
    // then the pending start() sets isRecording=true, leaving the
    // recorder stuck in "recording" state with no active session.
    if (startRecordingPromise) {
      startRecordingPromise = startRecordingPromise.then(() => stopRecording());
    } else {
      stopRecording();
    }
  }
});

// Cleanup on window unload
window.addEventListener('beforeunload', () => {
  if (recorder) {
    recorder.destroy();
    recorder = null;
  }
});

console.log('[Renderer] Auto-recording initialized, waiting for ASR status...');
void prepareRecorder();
