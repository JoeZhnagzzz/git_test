import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import log from 'electron-log';

const logger = log.scope('sound-service');

/**
 * Platform-specific sound file paths and player commands.
 */
const PLATFORM_SOUNDS = {
  darwin: {
    start: '/System/Library/Sounds/Glass.aiff',
    stop: '/System/Library/Sounds/Glass.aiff',
  },
  win32: {
    start: 'C:\\Windows\\Media\\Windows Notify.wav',
    stop: 'C:\\Windows\\Media\\Windows Notify.wav',
  },
} as const;

type PlatformSounds = {
  start: string;
  stop: string;
};

/**
 * Get platform-appropriate sound paths.
 * Falls back to darwin for unknown platforms.
 */
function getPlatformSounds(): PlatformSounds {
  const key = process.platform as keyof typeof PLATFORM_SOUNDS;
  return PLATFORM_SOUNDS[key] ?? PLATFORM_SOUNDS.darwin;
}

/**
 * Play a sound file using the platform-appropriate audio player.
 */
function playSoundFile(filePath: string, cue: 'start' | 'stop'): void {
  // Verify the sound file exists before trying to play
  if (!existsSync(filePath)) {
    logger.warn('Sound file not found, skipping cue. Sound cues are not essential — recording and text insertion still work.',
      { cue, filePath, platform: process.platform },
    );
    return;
  }

  try {
    let child;

    if (process.platform === 'darwin') {
      child = spawn('afplay', [filePath], {
        stdio: 'ignore',
        detached: true,
      });
    } else if (process.platform === 'win32') {
      // Use PowerShell to play system sounds on Windows
      // -NoProfile: skip loading PowerShell profiles (faster startup)
      // -WindowStyle Hidden: don't flash a console window
      child = spawn(
        'powershell',
        [
          '-NoProfile',
          '-WindowStyle',
          'Hidden',
          '-c',
          `(New-Object Media.SoundPlayer '${filePath}').Play()`,
        ],
        {
          stdio: 'ignore',
          detached: true,
        },
      );
    } else {
      // Unknown platform: silently skip
      logger.debug('No sound player available for platform', { platform: process.platform, cue });
      return;
    }

    child.unref();
    logger.debug('Played system sound cue', { cue, filePath, platform: process.platform });
  } catch (error) {
    logger.warn('Failed to play system sound cue', {
      cue,
      filePath,
      platform: process.platform,
      error,
    });
  }
}

export class SoundService {
  /**
   * Play a sound cue when recording starts.
   */
  playStartCue(): void {
    const sounds = getPlatformSounds();
    playSoundFile(sounds.start, 'start');
  }

  /**
   * Play a sound cue when recording stops.
   */
  playStopCue(): void {
    const sounds = getPlatformSounds();
    playSoundFile(sounds.stop, 'stop');
  }
}

export const soundService = new SoundService();
