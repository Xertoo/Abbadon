/**
 * Render budget shared by every animated component.
 *
 * A hidden, occluded or unfocused window does not need canvas frames, and a
 * window without hardware acceleration should not paint them at all: every
 * backdrop blur and tile is then drawn by the CPU. The main process owns the authoritative
 * focus state (it can see minimize/hide/focus for every BrowserWindow) while
 * `document.hidden` covers ordinary browser tabs. Both feed one small store so
 * the visualizer, the atmosphere canvas and the bloom loop stop together
 * instead of merely ticking slower (issue #1).
 */

import { useEffect, useState } from 'react';

export interface RenderState {
  /** The window is visible and focused - drawing frames is worth it. */
  active: boolean;
  /** Chromium is compositing on the CPU, including after a GPU reset. */
  software: boolean;
}

const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined';

function focusState(): boolean {
  if (!hasDom) return true;
  return (
    !document.hidden &&
    (typeof document.hasFocus !== 'function' || document.hasFocus())
  );
}

let state: RenderState = { active: focusState(), software: false };
const listeners = new Set<(next: RenderState) => void>();

let initCount = 0;
let unbindGlobal: (() => void) | null = null;

function update(patch: Partial<RenderState>): void {
  const next = { ...state, ...patch };
  if (next.active === state.active && next.software === state.software) return;
  state = next;
  listeners.forEach((listener) => listener(state));
}

/**
 * Wires the desktop events once for the whole renderer. Called from <App />,
 * so both the main window and the tray mini-player get their own store.
 */
export function initRenderActivity(): () => void {
  initCount += 1;
  if (!unbindGlobal && hasDom) {
    const onVisibility = () => update({ active: focusState() });
    const onFocus = () => update({ active: focusState() });
    const onBlur = () => update({ active: false });

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);

    const unbindActivity = window.desktop?.onRenderActivityChange?.((active) =>
      update({ active: Boolean(active) })
    );
    const unbindSoftware = window.desktop?.onSoftwareRenderingChange?.((software) =>
      update({ software: Boolean(software) })
    );

    // The event can be emitted before React mounts; ask for the current value.
    try {
      const status = window.desktop?.getPerformanceStatus?.();
      if (status && typeof status.then === 'function') {
        status
          .then((result) => {
            if (!result) return;
            const patch: Partial<RenderState> = {};
            if (typeof result.softwareRendering === 'boolean') {
              patch.software = result.softwareRendering;
            }
            if (typeof result.active === 'boolean') {
              patch.active = result.active;
            }
            update(patch);
          })
          .catch(() => {});
      }
    } catch {
      /* bridge not ready */
    }

    unbindGlobal = () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      unbindActivity?.();
      unbindSoftware?.();
    };
  }

  return () => {
    initCount = Math.max(0, initCount - 1);
    if (initCount === 0 && unbindGlobal) {
      unbindGlobal();
      unbindGlobal = null;
    }
  };
}

/** Subscribes a component to the shared render state. */
export function useRenderActivity(): RenderState {
  const [value, setValue] = useState<RenderState>(state);
  useEffect(() => {
    listeners.add(setValue);
    setValue(state);
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return value;
}

/**
 * True only while expensive animation work is safe. Feeding this into the
 * canvas effects (as a dependency) cancels their rAF loops entirely when the
 * user leaves the window or the GPU falls back to software rendering.
 */
export function useCanAnimate(): boolean {
  const { active, software } = useRenderActivity();
  return active && !software;
}

/** Mounted once in App; keeps the desktop listeners alive for the renderer. */
export function useRenderActivityInit(): void {
  useEffect(() => initRenderActivity(), []);
}

/** Applies the software-rendering fallback class to <html>. */
export function useSoftwareRenderingClass(): void {
  const { software } = useRenderActivity();
  useEffect(() => {
    if (!hasDom) return;
    document.documentElement.classList.toggle('software-rendering', software);
    return () => document.documentElement.classList.remove('software-rendering');
  }, [software]);
}
