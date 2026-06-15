/**
 * Floating window entry point.
 * This file is loaded by the floating window HTML and renders the FloatingWindow component.
 */

import React from 'react';
import { createRoot } from 'react-dom/client';
import { FloatingWindow } from '../src/modules/asr';
import '../src/styles/components/floating-window.css';

// Set platform data attribute for platform-specific CSS
// On Windows, this enables alternative background styling to compensate
// for the lack of native macOS vibrancy support.
// Use window.api.platform (exposed via contextBridge) rather than process.platform,
// because process is not available in the renderer with contextIsolation + Vite.
const platform = window.api.platform;
document.documentElement.setAttribute('data-platform', platform);

// Log platform for debugging
console.log('[floating-window] Initialized on', platform);

// Get the root element
const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element not found. Make sure there is a div with id="root" in the HTML.');
}

// Create root and render with error boundary logging
try {
  const root = createRoot(rootElement);
  root.render(React.createElement(FloatingWindow));
  console.log('[floating-window] React component mounted successfully');
} catch (error) {
  console.error('[floating-window] Failed to render React component:', error);
  // Show error in DOM so it's visible even if DevTools aren't open
  rootElement.innerHTML = `<div style="color:red;padding:10px;">Render Error: ${error instanceof Error ? error.message : String(error)}</div>`;
}
