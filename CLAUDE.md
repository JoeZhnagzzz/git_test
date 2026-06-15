# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Open Typeless is a cross-platform (macOS + Windows) Electron desktop voice-input app. It provides two dictation modes triggered by the right Alt/Option key: **realtime dictation** (hold to record, release to insert) and **integrated dictation** (tap to start, tap to stop, LLM-polished output). A floating overlay window shows status and transcript without stealing focus.

## Commands

```bash
# Install dependencies (skip native rebuild — prebuilt .node binaries exist)
npm install --ignore-scripts

# Type check
npx tsc --noEmit

# Lint
npx eslint --ext .ts,.tsx .

# Start dev (Electron Forge + Vite)
npx electron-forge start

# Package and make installers
npx electron-forge package
npx electron-forge make
```

## Architecture

```
User (Right Alt key)
  → KeyboardService (uiohook-napi global hook)
    → PushToTalkService (orchestrator)
      → SoundService (start/stop cues)
      → ASRService (Volcengine streaming ASR via WebSocket)
      → DoubaoFormatterService (LLM transcript polish, integrated mode only)
      → TextInputService (native keyboard simulation into focused app)
      → FloatingWindowManager (status + transcript overlay)
```

### Two-process Electron app

- **Main process** (`src/main/`): All services run as singletons. IPC handlers bridge main↔renderer.
- **Renderer process** (`src/renderer/`): Two entry points — `main_window` (auto-recording logic, `renderer.ts`) and `floating_window` (React overlay UI, `renderer/floating/index.ts`).
- **Preload** (`src/preload.ts`): Exposes typed `window.api` via `contextBridge` for ASR and floating window IPC.

### Vite build (4 entry points via `forge.config.ts`)

| Target | Entry | Output |
|--------|-------|--------|
| `main` | `src/main.ts` | `.vite/build/main.js` |
| `preload` | `src/preload.ts` | `.vite/build/preload.js` |
| `main_window` | `index.html` → `src/renderer.ts` | `.vite/renderer/main_window/` |
| `floating_window` | `floating.html` → `src/renderer/floating/index.ts` | `.vite/renderer/floating_window/` |

### Key services (all singletons, `src/main/services/`)

| Service | Responsibility |
|---------|---------------|
| `PushToTalkService` | Orchestrator: hooks keyboard gestures → ASR lifecycle → text insertion |
| `KeyboardService` | Global right-Alt key detection via `uiohook-napi`. Short press vs long press (250ms threshold). Esc cancels. |
| `ASRService` | State machine: `idle → connecting → listening → processing → done`. Owns `VolcengineClient` WebSocket. Buffers audio during connection phase. |
| `TextInputService` | Native keystroke simulation via `@xitanggg/node-insert-text`. macOS: CGEvent, Windows: SendInput. |
| `PermissionsService` | Platform-permission checks. macOS: systemPreferences API. Windows: delegates to Chromium getUserMedia. |
| `SoundService` | Audio cues for recording start/stop. macOS: `afplay`. Windows: PowerShell Media.SoundPlayer. |
| `DoubaoFormatterService` | LLM transcript polishing via Ark API (integrated mode only). Pure HTTP, no platform deps. |

### Floating window (`src/main/windows/floating.ts`)

Borderless, transparent, always-on-top, focusable=false overlay. Auto-positions at screen bottom center. Height adapts to transcript content (1–4 lines). Uses `showInactive()` to avoid stealing focus. macOS gets native vibrancy; Windows compensates with CSS `data-platform` attribute.

### IPC channels (`src/shared/constants/channels.ts`)

ASR channels: `asr:start`, `asr:stop`, `asr:send-audio`, `asr:audio-level`, `asr:result`, `asr:status`, `asr:ui-state`, `asr:error`. Floating window channels: `floating-window:show`, `floating-window:hide`, `floating-window:set-content-height`.

## Platform-specific patterns

Each service uses a **platform-config map** pattern internally. No separate platform strategy classes — differences are small enough (1–2 methods each) to keep in one file:

```typescript
const PLATFORM_CONFIG = {
  darwin: { /* macOS values */ },
  win32: { /* Windows values */ },
} as const;
// fallback: PLATFORM_CONFIG[process.platform] ?? PLATFORM_CONFIG.darwin
```

`systemPreferences` (Electron, macOS-only) is accessed via dynamic `require('electron')` inside try/catch blocks to avoid crashes on Windows, where the module exists but the method throws.

## Native modules

- **`uiohook-napi`** (v1.5.4): Global keyboard hook. Prebuilt `.node` binaries in `prebuilds/win32-x64/`, `prebuilds/darwin-x64/`, etc. Windows uses `SetWindowsHookEx`; macOS uses `CGEventTap`.
- **`@xitanggg/node-insert-text`** (v1.5.1): Text insertion via keystroke simulation. Platform-specific packages resolved at runtime (e.g., `@xitanggg/node-insert-text-win32-x64-msvc`). Uses NAPI-RS.
- `rebuildConfig.force` is set to `false` — prebuilt binaries are sufficient; no build toolchain needed unless binaries are missing.

## Environment variables (`.env`)

```
VOLCENGINE_APP_ID=           # Volcengine ASR app ID
VOLCENGINE_ACCESS_TOKEN=     # Volcengine ASR access token
VOLCENGINE_RESOURCE_ID=volc.bigasr.sauc.duration
DOUBAO_API_KEY=              # Ark / Doubao API key
DOUBAO_MODEL=                # Doubao model ID or endpoint ID
```

## TypeScript

Strict mode enabled. `src/types/global.d.ts` augments `Window` with the `window.api` preload interface. `src/shared/types/asr.ts` defines shared ASR types (`ASRStatus`, `ASRResult`, `DictationMode`). No path aliases — imports use relative paths.
