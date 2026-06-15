/**
 * AudioRecorder class for capturing microphone audio.
 * Uses Web Audio API to capture, process, and convert audio to PCM format.
 *
 * This is a vanilla TypeScript implementation that doesn't require React.
 * Can be used directly or wrapped in a React hook when needed.
 */

import { AUDIO_CONFIG, AUDIO_ERRORS } from '../constants';
import { float32ToArrayBuffer } from './pcm-converter';
import type {
  AudioChunkCallback,
  AudioRecorderState,
  AudioResources,
  StateChangeCallback,
} from '../types';

/**
 * AudioRecorder for capturing microphone audio and converting to PCM format.
 *
 * @example
 * ```typescript
 * const recorder = new AudioRecorder(
 *   (chunk) => {
 *     window.api.asr.sendAudio(chunk);
 *   },
 *   (state) => {
 *     console.log('Recording:', state.isRecording);
 *     if (state.error) console.error(state.error);
 *   }
 * );
 *
 * // Start recording
 * await recorder.start();
 *
 * // Stop recording
 * recorder.stop();
 *
 * // Clean up when done
 * recorder.destroy();
 * ```
 */
export class AudioRecorder {
  private state: AudioRecorderState = {
    isRecording: false,
    error: null,
  };

  private resources: AudioResources | null = null;
  private onAudioChunk: AudioChunkCallback;
  private onStateChange: StateChangeCallback | null;
  private onAudioLevel?: (level: number) => void;
  private isPrepared = false;

  /**
   * Track an in-flight ensurePrepared() call to prevent concurrent
   * prepare()/start() from creating duplicate AudioContext + MediaStream.
   * On Windows, getUserMedia can be slow enough to trigger this race.
   */
  private preparing: Promise<void> | null = null;

  /**
   * Track an in-flight start() call to prevent concurrent recording starts.
   * When the renderer receives both 'connecting' and 'listening' status
   * events very close together, two start() calls can race — the second
   * one sets isRecording=true while the first is still flushing preBuffer,
   * or worse, two separate onaudioprocess flows start writing chunks.
   */
  private starting: Promise<void> | null = null;

  /**
   * Ring buffer of recent audio chunks captured before recording starts.
   * When the user presses Right Alt, the preBuffer captures the few words
   * spoken during the 250ms hold-threshold + WebSocket handshake.
   * Max capacity: 8 chunks (~1024ms at bufferSize=2048, 16kHz mono).
   * Increased from 4 to cover longer connection setup times.
   */
  private preBuffer: Float32Array[] = [];
  private static readonly PREBUFFER_MAX = 8;

  /**
   * Flag set during warmup — we are intentionally running the AudioContext
   * before recording starts. onaudioprocess populates the preBuffer when
   * isRecording is false and isWarm is true.
   */
  private isWarm = false;

  /**
   * Creates a new AudioRecorder instance.
   *
   * @param onAudioChunk - Callback invoked with each audio chunk (PCM 16-bit ArrayBuffer)
   * @param onStateChange - Optional callback invoked when state changes
   */
  constructor(
    onAudioChunk: AudioChunkCallback,
    onStateChange?: StateChangeCallback,
    onAudioLevel?: (level: number) => void
  ) {
    this.onAudioChunk = onAudioChunk;
    this.onStateChange = onStateChange ?? null;
    this.onAudioLevel = onAudioLevel;
  }

  /**
   * Gets the current recorder state.
   */
  public getState(): AudioRecorderState {
    return { ...this.state };
  }

  /**
   * Whether recording is currently in progress.
   */
  public get isRecording(): boolean {
    return this.state.isRecording;
  }

  /**
   * Current error message, or null if no error.
   */
  public get error(): string | null {
    return this.state.error;
  }

  /**
   * Updates the internal state and notifies listeners.
   */
  private setState(newState: Partial<AudioRecorderState>): void {
    this.state = { ...this.state, ...newState };
    this.onStateChange?.(this.getState());
  }

  /**
   * Cleans up all audio resources.
   */
  private cleanupResources(): void {
    if (!this.resources) return;

    // Disconnect and close audio nodes
    this.resources.processorNode.disconnect();
    this.resources.sourceNode.disconnect();

    // Stop all media stream tracks
    this.resources.stream.getTracks().forEach((track: MediaStreamTrack) => {
      track.stop();
    });

    // Close the AudioContext
    void this.resources.audioContext.close();

    this.resources = null;
    this.isPrepared = false;
    this.isWarm = false;
    this.preBuffer.length = 0;
  }

  private async ensurePrepared(): Promise<void> {
    // If a preparation is already in flight, wait for it instead of
    // starting a concurrent one. This prevents duplicate AudioContext
    // and MediaStream creation on slow platforms like Windows.
    if (this.preparing) {
      await this.preparing;
      return;
    }

    if (this.resources && this.isPrepared) {
      return;
    }

    this.preparing = this.doPrepare();
    try {
      await this.preparing;
    } finally {
      this.preparing = null;
    }
  }

  /**
   * Actual preparation logic. Callers must go through ensurePrepared() instead.
   */
  private async doPrepare(): Promise<void> {

    const AudioContextClass =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextClass) {
      this.setState({ error: AUDIO_ERRORS.AUDIO_CONTEXT_NOT_SUPPORTED });
      return;
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        sampleRate: AUDIO_CONFIG.sampleRate,
        channelCount: AUDIO_CONFIG.channelCount,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const audioContext = new AudioContextClass({
      sampleRate: AUDIO_CONFIG.sampleRate,
    });

    const sourceNode = audioContext.createMediaStreamSource(stream);
    const processorNode = audioContext.createScriptProcessor(
      AUDIO_CONFIG.bufferSize,
      AUDIO_CONFIG.channelCount,
      AUDIO_CONFIG.channelCount
    );

    const onChunk = this.onAudioChunk;
    const self = this;
    processorNode.onaudioprocess = (event: AudioProcessingEvent): void => {
      const inputData = event.inputBuffer.getChannelData(0);
      this.onAudioLevel?.(this.state.isRecording ? this.calculateAudioLevel(inputData) : 0);

      // Always capture a copy into the preBuffer when warm (pre-recording),
      // so we never miss the user's first words.
      if (self.isWarm && !this.state.isRecording) {
        self.preBuffer.push(new Float32Array(inputData));
        if (self.preBuffer.length > AudioRecorder.PREBUFFER_MAX) {
          self.preBuffer.shift();
        }
      }

      if (!this.state.isRecording) {
        return;
      }

      const pcmBuffer = float32ToArrayBuffer(inputData);
      onChunk(pcmBuffer);
    };

    sourceNode.connect(processorNode);
    processorNode.connect(audioContext.destination);

    this.resources = {
      stream,
      audioContext,
      sourceNode,
      processorNode,
    };

    await audioContext.suspend();
    this.isPrepared = true;
  }

  public async prepare(): Promise<void> {
    this.setState({ error: null });

    try {
      await this.ensurePrepared();

      // Warm up the preBuffer: resume the AudioContext so onaudioprocess
      // starts filling the ring buffer before the user ever presses Right Alt.
      // This captures the user's first words spoken during the keyboard
      // hold-threshold window (250ms) and the ASR WebSocket handshake.
      await this.warmup();
    } catch (err) {
      if (err instanceof DOMException) {
        switch (err.name) {
          case 'NotAllowedError':
          case 'PermissionDeniedError':
            this.setState({ error: AUDIO_ERRORS.PERMISSION_DENIED });
            break;
          case 'NotFoundError':
          case 'DevicesNotFoundError':
            this.setState({ error: AUDIO_ERRORS.DEVICE_NOT_AVAILABLE });
            break;
          default:
            this.setState({ error: `Microphone error: ${err.message}` });
        }
      } else if (err instanceof Error) {
        this.setState({ error: `Failed to prepare recording: ${err.message}` });
      } else {
        this.setState({
          error: 'An unknown error occurred while preparing recording',
        });
      }

      this.cleanupResources();
    }
  }

  /**
   * Resume the AudioContext so the ScriptProcessor continuously fires
   * onaudioprocess. The preBuffer ring-buffer captures recent audio,
   * ready to be flushed when recording starts.
   *
   * This is called after prepare() completes, so by the time the user
   * presses Right Alt, the preBuffer is already warm.
   */
  private async warmup(): Promise<void> {
    if (!this.resources) return;
    if (this.isWarm) return;

    const ctx = this.resources.audioContext;
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    this.isWarm = true;
  }

  /**
   * Starts recording audio from the microphone.
   *
   * @returns Promise that resolves when recording starts, or rejects on error
   */
  public async start(): Promise<void> {
    // Check if already recording
    if (this.state.isRecording) {
      this.setState({ error: AUDIO_ERRORS.ALREADY_RECORDING });
      return;
    }

    // If a start() is already in progress, wait for it instead of racing
    if (this.starting) {
      console.log('[AudioRecorder] start() already in progress, waiting for it...');
      await this.starting;
      // After the previous start completes, check if we're now recording
      if (this.state.isRecording) {
        return;
      }
      // Otherwise fall through — the previous start may have failed
    }

    // Clear any previous error
    this.setState({ error: null });

    let startResolve!: () => void;
    this.starting = new Promise<void>((resolve) => {
      startResolve = resolve;
    });

    try {
      await this.ensurePrepared();

      if (!this.resources) {
        console.error('[AudioRecorder] No audio resources available after ensurePrepared(). '
          + 'This can happen if AudioContext creation failed silently (e.g. no mic permission, '
          + 'no audio device, or AudioContext creation threw an error that was caught). '
          + 'Check for prior errors in the console.');
        this.setState({ error: AUDIO_ERRORS.DEVICE_NOT_AVAILABLE });
        return;
      }

      // Ensure AudioContext is running (it may have been suspended by stop())
      if (this.resources.audioContext.state === 'suspended') {
        await this.resources.audioContext.resume();
        // Give the ScriptProcessor one tick to produce a fresh buffer.
        // Without this, the first onaudioprocess may fire with a partial
        // or empty buffer, causing the user's first words to be lost.
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      this.isWarm = true;

      // Flush the last few preBuffer chunks to give the ASR engine
      // enough continuous audio to recognize the user's first spoken word.
      // Flushing only 1 chunk (128ms) is often too short — the user's first
      // syllable may span multiple ScriptProcessor frames. Flushing all 8
      // chunks (~1s of silence from before the key press) overwhelms the
      // recognizer with stale silence and causes it to miss the transition.
      //
      // 3 chunks = 384ms, which covers the typical hold-threshold window
      // (250ms) plus one syllable (~100ms).
      const PREBUFFER_CHUNKS_TO_FLUSH = 3;
      const startIdx = Math.max(0, this.preBuffer.length - PREBUFFER_CHUNKS_TO_FLUSH);
      if (this.preBuffer.length > 0) {
        console.log(
          `[AudioRecorder] Flushing ${this.preBuffer.length - startIdx} pre-buffer chunks ` +
          `(had ${this.preBuffer.length}, keeping last ${PREBUFFER_CHUNKS_TO_FLUSH})`,
        );
        for (let i = startIdx; i < this.preBuffer.length; i++) {
          const pcmBuffer = float32ToArrayBuffer(this.preBuffer[i]);
          this.onAudioChunk(pcmBuffer);
        }
        this.preBuffer.length = 0;
      }

      this.setState({ isRecording: true });
    } catch (err) {
      // Handle specific error types
      if (err instanceof DOMException) {
        switch (err.name) {
          case 'NotAllowedError':
          case 'PermissionDeniedError':
            this.setState({ error: AUDIO_ERRORS.PERMISSION_DENIED });
            break;
          case 'NotFoundError':
          case 'DevicesNotFoundError':
            this.setState({ error: AUDIO_ERRORS.DEVICE_NOT_AVAILABLE });
            break;
          default:
            this.setState({ error: `Microphone error: ${err.message}` });
        }
      } else if (err instanceof Error) {
        this.setState({ error: `Failed to start recording: ${err.message}` });
      } else {
        this.setState({
          error: 'An unknown error occurred while starting recording',
        });
      }

      // Clean up any partially created resources
      this.cleanupResources();
    } finally {
      this.starting = null;
      startResolve();
    }
  }

  /**
   * Stops the current recording.
   */
  public stop(): void {
    if (!this.state.isRecording) {
      return;
    }

    this.setState({ isRecording: false });
    this.onAudioLevel?.(0);

    // Clear the preBuffer to prevent stale audio chunks from a previous
    // session bleeding into the next recording. Without this, old chunks
    // from the last session would be flushed at the start of the next one,
    // corrupting the ASR input with incoherent audio.
    this.preBuffer.length = 0;

    // NOTE: We deliberately do NOT suspend the AudioContext here.
    // Suspending stops the onaudioprocess callback, which means the
    // preBuffer stops filling. When the next session starts the
    // AudioContext would be asleep and only ~50ms of audio would be
    // captured before live recording begins — losing the user's
    // first couple of words.
    //
    // Instead, keep the AudioContext running. The ScriptProcessor
    // continues firing, preBuffer stays warm with recent audio,
    // and the next session's start() can flush the full ring buffer
    // immediately. The 150ms delay is replaced by just letting the
    // ScriptProcessor deliver one more frame after isRecording=false
    // (which goes into preBuffer rather than being sent).
    //
    // Power impact is minimal: the JS main thread already stays awake
    // while the app is running, and the mic permissions are already
    // granted. AudioContext "running" state just means the JS callback
    // fires — actual mic hardware is always on while the stream track
    // is live (which it is for the entire app lifetime after prepare()).
  }

  /**
   * Cleans up all resources. Call this when the recorder is no longer needed.
   */
  public destroy(): void {
    this.stop();
    this.onStateChange = null;
    this.onAudioLevel = undefined;
  }

  private calculateAudioLevel(inputData: Float32Array): number {
    let sumSquares = 0;
    for (let i = 0; i < inputData.length; i++) {
      const sample = inputData[i];
      sumSquares += sample * sample;
    }

    const rms = Math.sqrt(sumSquares / inputData.length);
    return Math.min(1, rms * 6);
  }
}
