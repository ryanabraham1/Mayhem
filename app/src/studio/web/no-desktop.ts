/** The web Studio's stand-in for @tauri-apps/api (vite.studio.config.ts aliases core and event here), so no
 * desktop code ships in the web bundle. Nothing calls these: suite/native.ts and three/advantageScope.ts
 * reach Tauri only on the desktop. */
const desktopOnly = (): Promise<never> => Promise.reject(new Error("This needs the Mayhem desktop app."));
export const invoke = desktopOnly;
export const listen = desktopOnly;
