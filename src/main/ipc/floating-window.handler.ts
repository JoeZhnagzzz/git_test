/**
 * Floating Window IPC handlers.
 * Handles show/hide requests from the renderer process.
 */

import { ipcMain } from 'electron';
import log from 'electron-log';
import { IPC_CHANNELS } from '../../shared/constants/channels';
import { floatingWindow } from '../windows';

const logger = log.scope('floating-window-handler');

/**
 * Setup floating window IPC handlers.
 */
export function setupFloatingWindowHandlers(): void {
  // Handle show request
  ipcMain.handle(IPC_CHANNELS.FLOATING_WINDOW.SHOW, () => {
    try {
      floatingWindow.show();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to show floating window', { error: message });
      return { success: false, error: message };
    }
  });

  // Handle hide request
  ipcMain.handle(IPC_CHANNELS.FLOATING_WINDOW.HIDE, () => {
    try {
      floatingWindow.hide();
      return { success: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to hide floating window', { error: message });
      return { success: false, error: message };
    }
  });

  // Handle content height update for adaptive window sizing
  // Use ipcMain.on (not handle) since this is a fire-and-forget message
  ipcMain.on(IPC_CHANNELS.FLOATING_WINDOW.SET_CONTENT_HEIGHT, (_, height: number) => {
    try {
      floatingWindow.setContentHeight(height);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Failed to set floating window content height', {
        error: message,
        height,
      });
    }
  });
}
