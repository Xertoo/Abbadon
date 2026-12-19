/** True when the UI runs inside a native Capacitor shell (not Electron/browser). */
export function isNativeApp(): boolean {
  return false;
}

/** True specifically on the Android shell, false on desktop and in the browser. */
export function isAndroidApp(): boolean {
  return false;
}
