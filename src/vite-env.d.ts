/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_SPOTIFY_CLIENT_ID?: string;
}
interface ImportMeta {
  readonly env: ImportMetaEnv;
}

/** Exposed by electron/preload.cjs when running as the desktop app. */
interface DesktopBridge {
  isDesktop: true;
  setIgnoreMouse(ignore: boolean): void;
  resizeWidget(delta: number): void;
  hideWidget(): void;
  exitScreensaver(): void;
  openWindow(): void;
  onLocked(cb: (locked: boolean) => void): void;
  moveWidgetStart(): void;
  moveWidgetBy(dx: number, dy: number): void;
  moveWidgetEnd(): void;
  setLocked(locked: boolean): void;
  openSettings(): void;
  getAppSettings(): Promise<DesktopAppSettings>;
  setAppSetting<K extends keyof DesktopAppSettings>(key: K, value: DesktopAppSettings[K]): void;
  onAppSettings(cb: (s: DesktopAppSettings) => void): void;
  /** Tell the shell whether the sphere is pinned in place (for the tray checkbox). */
  reportPinned(pinned: boolean): void;
  /** Ctrl+Alt+P / tray: this window should toggle "pin in place". */
  onTogglePin(cb: () => void): void;
  /** Music gestures fallback: press Windows media keys for an action. */
  mediaKey(action: string): Promise<boolean>;
}
interface DesktopAppSettings {
  locked: boolean;
  screensaverMinutes: number;
  widget: boolean;
  widgetSize: number;
}
interface Window {
  desktop?: DesktopBridge;
}
