/**
 * Text Input Service.
 * Inserts text at cursor position using native keyboard simulation.
 *
 * Uses @xitanggg/node-insert-text which leverages:
 * - macOS: CGEventKeyboardSetUnicodeString
 * - Windows: SendInput API
 *
 * to simulate typing without polluting the clipboard.
 */

import { insertText } from '@xitanggg/node-insert-text';
import { shell } from 'electron';
import log from 'electron-log';

const logger = log.scope('text-input-service');

/**
 * Platform-specific configuration for text input.
 */
const PLATFORM_CONFIG = {
  darwin: {
    /** URL to open Accessibility permission settings */
    permissionSettingsUrl: 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
    /** Whether the platform requires Accessibility permission for text insertion */
    requiresAccessibilityPermission: true,
    /** Chunk size for large text insertion (0 = no chunking needed) */
    chunkSize: 0,
    /** Delay between chunks in ms */
    chunkDelayMs: 0,
  },
  win32: {
    permissionSettingsUrl: 'ms-settings:privacy-speechtyping',
    requiresAccessibilityPermission: false,
    /** Windows SendInput has a keyboard buffer limit; chunk to avoid dropped characters */
    chunkSize: 100,
    chunkDelayMs: 10,
  },
} as const;

type PlatformConfig = typeof PLATFORM_CONFIG[keyof typeof PLATFORM_CONFIG];

/**
 * Get the platform-specific configuration.
 * Falls back to darwin for unknown platforms.
 */
function getPlatformConfig(): PlatformConfig {
  const key = process.platform as keyof typeof PLATFORM_CONFIG;
  return PLATFORM_CONFIG[key] ?? PLATFORM_CONFIG.darwin;
}

/**
 * Result of a text insertion operation.
 */
export interface TextInsertResult {
  success: boolean;
  error?: string;
}

/**
 * Text Input Service for inserting text at cursor position.
 *
 * Uses native keyboard simulation to insert text without clipboard pollution.
 * On macOS, requires Accessibility permission to function.
 * On Windows, works without special permissions but may be blocked
 * by UIPI (User Interface Privilege Isolation) when the target app
 * runs with administrator privileges and this app does not.
 *
 * @example
 * ```typescript
 * // Check permission first
 * if (!textInputService.checkPermission()) {
 *   textInputService.openPermissionSettings();
 *   return;
 * }
 *
 * // Insert text
 * const result = textInputService.insert("Hello, world!");
 * if (!result.success) {
 *   console.error(result.error);
 * }
 * ```
 */
export class TextInputService {
  /**
   * Check if the required permissions for text insertion are granted.
   *
   * - macOS: Checks Accessibility permission via systemPreferences.
   * - Windows: No special permission needed (SendInput works without it).
   *   However, UIPI may block input to elevated (admin) windows unless
   *   this app also runs elevated.
   *
   * @param promptIfNeeded - If true, shows system prompt when permission is not granted (macOS only)
   * @returns true if permission is granted or not required
   */
  checkPermission(promptIfNeeded = false): boolean {
    const config = getPlatformConfig();

    if (!config.requiresAccessibilityPermission) {
      // Windows: no special permission required for SendInput.
      // Note: UIPI will block input to elevated windows unless this app is also elevated.
      return true;
    }

    // macOS: check Accessibility permission
    // Dynamic import to avoid crash on Windows where systemPreferences is not available
    try {
      const { systemPreferences } = require('electron');
      return systemPreferences.isTrustedAccessibilityClient(promptIfNeeded);
    } catch {
      return true; // Non-macOS fallback
    }
  }

  /**
   * Open system settings to the appropriate permission/configuration page.
   */
  openPermissionSettings(): void {
    const config = getPlatformConfig();
    const url = config.permissionSettingsUrl;

    logger.info('Opening permission settings', { platform: process.platform, url });

    shell.openExternal(url).catch((error) => {
      logger.error('Failed to open permission settings', { error, url });
    });
  }

  /**
   * Insert text at the current cursor position.
   *
   * On Windows, large text is automatically split into chunks to avoid
   * overflowing the keyboard input buffer (a known SendInput limitation).
   *
   * @param text - Text to insert
   * @returns Promise resolving to a result indicating success or failure with error message
   */
  async insert(text: string): Promise<TextInsertResult> {
    // Validate input
    if (!text) {
      return { success: true }; // Empty text is a no-op
    }

    // Check permission first
    if (!this.checkPermission()) {
      logger.warn('Text insertion permission not granted');
      return {
        success: false,
        error: this.getPermissionErrorMessage(),
      };
    }

    try {
      const config = getPlatformConfig();

      // Use chunking for platforms that need it (e.g., Windows)
      if (config.chunkSize > 0 && text.length > config.chunkSize) {
        await this.insertChunked(text, config.chunkSize, config.chunkDelayMs);
      } else {
        insertText(text);
      }

      logger.info('Text inserted successfully', { length: text.length, platform: process.platform });
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to insert text', { error: message, platform: process.platform });
      return { success: false, error: this.getInsertErrorMessage(message) };
    }
  }

  /**
   * Insert text in chunks to avoid keyboard buffer overflow.
   * Used on Windows where SendInput has limited buffer capacity.
   *
   * Each chunk is sent synchronously with a small delay between chunks
   * to allow Windows to drain the keyboard input buffer before the next
   * chunk arrives. Without this delay, back-to-back SendInput calls can
   * overflow the buffer and silently drop characters.
   *
   * @param text - Full text to insert
   * @param chunkSize - Maximum characters per chunk
   * @param delayMs - Delay between chunks in milliseconds
   */
  private async insertChunked(
    text: string,
    chunkSize: number,
    delayMs: number,
  ): Promise<void> {
    const totalChunks = Math.ceil(text.length / chunkSize);
    logger.debug('Inserting text in chunks', {
      totalLength: text.length,
      chunkSize,
      delayMs,
      totalChunks,
    });

    for (let i = 0; i < text.length; i += chunkSize) {
      const chunk = text.substring(i, i + chunkSize);
      insertText(chunk);

      // Wait between chunks to let Windows drain the SendInput buffer.
      // Skip delay after the last chunk — nothing follows.
      if (i + chunkSize < text.length && delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    logger.debug('Chunked text insertion complete', { totalChunks });
  }

  /**
   * Get a platform-appropriate permission error message.
   */
  private getPermissionErrorMessage(): string {
    if (process.platform === 'darwin') {
      return 'Accessibility permission required. Please enable in System Settings > Privacy & Security > Accessibility.';
    }
    return 'Text insertion failed. If the target application is running as administrator, try running Open Typeless as administrator as well.';
  }

  /**
   * Get a platform-appropriate insert error message with guidance.
   */
  private getInsertErrorMessage(originalError: string): string {
    if (process.platform === 'win32') {
      return `Text insertion failed: ${originalError}. If the target app runs as administrator, restart Open Typeless as administrator.`;
    }
    return originalError;
  }
}

/**
 * Singleton instance of the text input service.
 */
export const textInputService = new TextInputService();
