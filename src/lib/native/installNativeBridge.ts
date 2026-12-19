/**
 * Installs the native bridge when running inside a Capacitor shell.
 * No-op in desktop/browser builds.
 */
export function installNativeBridge(): void {
  // No native shell in this build.
}
