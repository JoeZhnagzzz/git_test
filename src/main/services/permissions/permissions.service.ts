/**
 * Permissions Service.
 * Handles system permission checks and prompts across platforms.
 *
 * Required permissions for Push-to-Talk:
 * - Input Monitoring (macOS) / global keyboard hook (Windows): for uiohook-napi
 * - Accessibility (macOS only): for text insertion via node-insert-text
 * - Microphone: for audio recording (handled by renderer via getUserMedia)
 *
 * On Windows:
 * - No special permissions are needed for keyboard hooks (SetWindowsHookEx works without elevation)
 * - No Accessibility permission concept exists for SendInput
 * - Microphone permission is handled by Chromium's getUserMedia dialog
 */

import { shell } from 'electron';
import log from 'electron-log';

const logger = log.scope('permissions-service');

/**
 * Platform-specific settings URLs for various permissions.
 */
const DARWIN_SETTINGS_URLS = {
  microphone: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone',
  accessibility: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
  inputMonitoring: 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent',
} as const;

/**
 * Windows settings URLs (ms-settings: protocol, Windows 10+).
 */
const WIN32_SETTINGS_URLS = {
  microphone: 'ms-settings:privacy-microphone',
  // Windows has no Accessibility permission concept for text input —
  // SendInput doesn't need special permissions. Return null so
  // openSettings() can provide a meaningful log message instead of
  // sending the user to an unrelated settings page.
  accessibility: null,
  // Windows has no Input Monitoring equivalent — low-level keyboard hooks
  // (SetWindowsHookEx) don't need special permissions.
  inputMonitoring: null,
} as const;

/**
 * Get platform-appropriate settings URLs.
 */
function getSettingsUrls(): Record<string, string | null> {
  if (process.platform === 'darwin') return DARWIN_SETTINGS_URLS;
  if (process.platform === 'win32') return WIN32_SETTINGS_URLS;
  // For unknown platforms, return darwin as safest default
  return DARWIN_SETTINGS_URLS;
}

/**
 * Permission types that can be checked.
 */
export type PermissionType = 'microphone' | 'accessibility' | 'inputMonitoring';

/**
 * Media access status type.
 * Includes all possible values that getMediaAccessStatus can return on macOS.
 */
export type MediaAccessStatus = 'not-determined' | 'granted' | 'denied' | 'restricted' | 'unknown';

/**
 * Permission status for all required permissions.
 */
export interface PermissionStatus {
  /** Microphone permission status */
  microphone: MediaAccessStatus;
  /** Accessibility permission for text insertion (macOS only; always true on Windows) */
  accessibility: boolean;
  /** All required permissions are granted */
  allGranted: boolean;
}

/**
 * Permissions Service for system permissions.
 *
 * On macOS:
 * - Uses systemPreferences API for permission checks
 * - Input Monitoring permission cannot be checked programmatically
 *
 * On Windows:
 * - No special permissions required for keyboard hooks or text insertion
 * - Microphone permission is handled by Chromium's getUserMedia in the renderer
 * - All checks return "granted" / true by default
 *
 * @example
 * ```typescript
 * const status = permissionsService.checkPermissions();
 * if (!status.allGranted) {
 *   permissionsService.openSettings('accessibility');
 * }
 * ```
 */
export class PermissionsService {
  /**
   * Check all required permissions.
   *
   * @returns Permission status for each permission type
   */
  checkPermissions(): PermissionStatus {
    const microphone = this.getMicrophoneStatus();
    const accessibility = this.getAccessibilityStatus();

    const allGranted = microphone === 'granted' && accessibility;

    logger.debug('Permission check result', { microphone, accessibility, allGranted });

    return {
      microphone,
      accessibility,
      allGranted,
    };
  }

  /**
   * Get microphone permission status.
   *
   * - macOS: Uses systemPreferences.getMediaAccessStatus('microphone')
   * - Windows: Returns 'granted' — actual permission is handled by
   *   Chromium's getUserMedia dialog in the renderer process.
   *
   * @returns Permission status string
   */
  getMicrophoneStatus(): MediaAccessStatus {
    if (process.platform !== 'darwin') {
      // On Windows, microphone access is controlled by the browser engine.
      // getUserMedia() in the renderer will trigger the native permission dialog.
      return 'granted';
    }

    try {
      const { systemPreferences } = require('electron');
      return systemPreferences.getMediaAccessStatus('microphone');
    } catch {
      return 'unknown';
    }
  }

  /**
   * Get accessibility permission status.
   *
   * - macOS: Checks systemPreferences.isTrustedAccessibilityClient
   * - Windows: Always returns true (SendInput doesn't need special permissions).
   *   Note: UIPI may still block input to elevated windows — see text-input.service.
   *
   * @param promptIfNeeded - If true, prompts user if not determined (macOS only)
   * @returns true if accessibility permission is granted or not required
   */
  getAccessibilityStatus(promptIfNeeded = false): boolean {
    if (process.platform !== 'darwin') {
      // Windows: no Accessibility permission concept for text input
      return true;
    }

    try {
      const { systemPreferences } = require('electron');
      return systemPreferences.isTrustedAccessibilityClient(promptIfNeeded);
    } catch {
      return true;
    }
  }

  /**
   * Request microphone permission.
   * Only works on signed macOS apps; unsigned apps inherit terminal permissions.
   *
   * On Windows, the actual permission request happens in the renderer process
   * via navigator.mediaDevices.getUserMedia().
   *
   * @returns Promise resolving to true if granted
   */
  async requestMicrophonePermission(): Promise<boolean> {
    if (process.platform !== 'darwin') {
      // Windows: permission is requested by Chromium in the renderer
      return true;
    }

    const status = this.getMicrophoneStatus();
    if (status === 'granted') {
      return true;
    }

    if (status === 'not-determined') {
      try {
        const { systemPreferences } = require('electron');
        return await systemPreferences.askForMediaAccess('microphone');
      } catch (error) {
        logger.error('Failed to request microphone permission', { error });
        return false;
      }
    }

    // If denied or restricted, guide to settings
    return false;
  }

  /**
   * Open system settings to the specified permission page.
   *
   * @param type - Permission type to open settings for
   */
  openSettings(type: PermissionType): void {
    const urls = getSettingsUrls();
    const url = urls[type];

    logger.info('Opening permission settings', { type, platform: process.platform, url });

    if (!url) {
      // No settings page for this permission on this platform.
      // This is expected — not every platform requires every permission.
      logger.info('No settings URL for permission type on this platform', { type, platform: process.platform });

      // Log helpful guidance when a user-actionable fix exists
      if (type === 'accessibility' && process.platform === 'win32') {
        logger.info(
          'Windows does not require Accessibility permission for text input. ' +
          'If text insertion fails, the target app may be running as administrator — ' +
          'try running Open Typeless as administrator too.',
        );
      }
      if (type === 'inputMonitoring' && process.platform === 'win32') {
        logger.info(
          'Windows does not require special permissions for keyboard hooks. ' +
          'If the right Alt key is not being detected, check if your antivirus is blocking uiohook-napi.',
        );
      }
      return;
    }

    shell.openExternal(url).catch((error) => {
      logger.error('Failed to open settings', { type, platform: process.platform, error });
    });
  }

  /**
   * Get a human-readable guide for required permissions on the current platform.
   * Useful for first-run setup wizards.
   *
   * @returns Platform-specific permission setup instructions
   */
  getPlatformPermissionsGuide(): string[] {
    if (process.platform === 'win32') {
      return [
        'Microphone: Will be requested automatically when you first use voice input.',
        'Keyboard input: No special permissions required on Windows.',
        'If the app cannot detect your keyboard, check that your antivirus is not blocking it.',
      ];
    }

    // macOS
    return [
      'Microphone: Enable in System Settings > Privacy & Security > Microphone',
      'Accessibility: Enable in System Settings > Privacy & Security > Accessibility (required for text insertion)',
      'Input Monitoring: Enable in System Settings > Privacy & Security > Input Monitoring (required for keyboard shortcut detection)',
    ];
  }

  /**
   * Log current permission status.
   * Useful for debugging permission issues.
   */
  logPermissionStatus(): void {
    const status = this.checkPermissions();
    logger.info('Current permission status', status);

    if (!status.allGranted) {
      logger.warn('Missing permissions detected');

      if (status.microphone !== 'granted') {
        if (process.platform === 'win32') {
          logger.warn('- Microphone: Check Windows Settings > Privacy > Microphone');
        } else {
          logger.warn('- Microphone: Not granted. Enable in System Settings > Privacy & Security > Microphone');
        }
      }

      if (!status.accessibility) {
        if (process.platform === 'win32') {
          logger.warn('- Text Input: If target app runs as administrator, run Open Typeless as administrator too');
        } else {
          logger.warn('- Accessibility: Not granted. Enable in System Settings > Privacy & Security > Accessibility');
        }
      }

      if (process.platform === 'darwin') {
        logger.warn('- Input Monitoring: Cannot check programmatically. Enable in System Settings > Privacy & Security > Input Monitoring');
      }
    }
  }
}

/**
 * Singleton instance of the permissions service.
 */
export const permissionsService = new PermissionsService();
