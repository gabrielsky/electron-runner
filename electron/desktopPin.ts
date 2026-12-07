import type { BrowserWindow } from 'electron';
import type { PinMode } from '../shared/types';

const GWL_EXSTYLE = -20;
const GWLP_HWNDPARENT = -8;

const WS_EX_TOOLWINDOW = 0x00000080n;
const WS_EX_APPWINDOW = 0x00040000n;

const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;

const HWND_BOTTOM = 1n;
const HWND_NOTOPMOST = -2n;

const WM_SYSCOMMAND = 0x0112;
const SC_MINIMIZE = 0xf020;

interface Win32User32 {
  FindWindowW: (lpClassName: string | null, lpWindowName: string | null) => bigint | number;
  FindWindowExW: (
    hwndParent: bigint | number,
    hwndChildAfter: bigint | number,
    lpszClass: string | null,
    lpszWindow: string | null,
  ) => bigint | number;
  GetShellWindow: () => bigint | number;
  GetWindowLongPtr: (hWnd: bigint | number, nIndex: number) => bigint | number;
  SetWindowLongPtr: (
    hWnd: bigint | number,
    nIndex: number,
    dwNewLong: bigint | number,
  ) => bigint | number;
  SetWindowPos: (
    hWnd: bigint | number,
    hWndInsertAfter: bigint | number,
    X: number,
    Y: number,
    cx: number,
    cy: number,
    uFlags: number,
  ) => boolean;
}

let cachedUser32: Win32User32 | null | undefined;

function getWin32User32(): Win32User32 | null {
  if (process.platform !== 'win32') {
    return null;
  }
  if (cachedUser32 !== undefined) {
    return cachedUser32;
  }

  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const koffi = require('koffi') as {
      load: (lib: string) => {
        func: (name: string, ret: string, args: string[]) => (...params: unknown[]) => unknown;
      };
    };
    const user32 = koffi.load('user32.dll');
    const is64Bit = process.arch === 'x64' || process.arch === 'arm64';

    const FindWindowW = user32.func('FindWindowW', 'uintptr_t', ['str16', 'str16']) as Win32User32['FindWindowW'];
    const FindWindowExW = user32.func('FindWindowExW', 'uintptr_t', [
      'uintptr_t',
      'uintptr_t',
      'str16',
      'str16',
    ]) as Win32User32['FindWindowExW'];
    const GetShellWindow = user32.func('GetShellWindow', 'uintptr_t', []) as Win32User32['GetShellWindow'];
    const GetWindowLongPtr = user32.func(
      is64Bit ? 'GetWindowLongPtrW' : 'GetWindowLongW',
      'intptr_t',
      ['uintptr_t', 'int'],
    ) as Win32User32['GetWindowLongPtr'];
    const SetWindowLongPtr = user32.func(
      is64Bit ? 'SetWindowLongPtrW' : 'SetWindowLongW',
      'intptr_t',
      ['uintptr_t', 'int', 'intptr_t'],
    ) as Win32User32['SetWindowLongPtr'];
    const SetWindowPos = user32.func('SetWindowPos', 'bool', [
      'uintptr_t',
      'intptr_t',
      'int',
      'int',
      'int',
      'int',
      'uint32',
    ]) as Win32User32['SetWindowPos'];

    cachedUser32 = {
      FindWindowW,
      FindWindowExW,
      GetShellWindow,
      GetWindowLongPtr,
      SetWindowLongPtr,
      SetWindowPos,
    };
    return cachedUser32;
  } catch (err) {
    console.error('[desktopPin] Failed to load user32.dll via koffi:', err);
    cachedUser32 = null;
    return null;
  }
}

function readWindowHandle(win: BrowserWindow): bigint {
  const buf = win.getNativeWindowHandle();
  if (buf.length >= 8) {
    return buf.readBigUInt64LE(0);
  }
  return BigInt(buf.readUInt32LE(0));
}

function findDesktopHostHwnd(api: Win32User32): bigint {
  const progman = BigInt(api.FindWindowW('Progman', null));
  if (progman !== 0n) {
    const defViewInProgman = BigInt(api.FindWindowExW(progman, 0n, 'SHELLDLL_DefView', null));
    if (defViewInProgman !== 0n) {
      return progman;
    }
  }

  let worker = 0n;
  for (let i = 0; i < 64; i += 1) {
    worker = BigInt(api.FindWindowExW(0n, worker, 'WorkerW', null));
    if (worker === 0n) {
      break;
    }
    const defView = BigInt(api.FindWindowExW(worker, 0n, 'SHELLDLL_DefView', null));
    if (defView !== 0n) {
      return worker;
    }
  }

  return progman !== 0n ? progman : BigInt(api.GetShellWindow());
}

export class DesktopPinController {
  private readonly win: BrowserWindow;
  private readonly isMacDesktopWindow: boolean;
  private mode: PinMode = 'desktop';
  private desktopPinActive = false;

  constructor(win: BrowserWindow, isMacDesktopWindow = false) {
    this.win = win;
    this.isMacDesktopWindow = isMacDesktopWindow;
    this.installAntiMinimizeGuards();
  }

  isDesktopPinActive(): boolean {
    return this.desktopPinActive;
  }

  private installAntiMinimizeGuards(): void {
    // 1. Electron-level safeguard: immediately restore if anything tries to minimize.
    this.win.on('minimize', () => {
      if (!this.win.isDestroyed()) {
        this.win.restore();
        this.reapplyCurrentMode();
      }
    });

    // 2. Win32 WM_SYSCOMMAND hook to block SC_MINIMIZE commands directly.
    if (process.platform === 'win32') {
      try {
        this.win.hookWindowMessage(WM_SYSCOMMAND, (wParam) => {
          const cmd = wParam.readUInt32LE(0) & 0xfff0;
          if (cmd === SC_MINIMIZE && !this.win.isDestroyed()) {
            setImmediate(() => {
              if (!this.win.isDestroyed() && this.win.isMinimized()) {
                this.win.restore();
              }
            });
          }
        });
      } catch {
        // Ignore if hookWindowMessage is unavailable in headless/test runs.
      }
    }
  }

  private enforceToolWindowStyle(api: Win32User32, hwnd: bigint): void {
    const currentStyle = BigInt(api.GetWindowLongPtr(hwnd, GWL_EXSTYLE));
    const desiredStyle = (currentStyle | WS_EX_TOOLWINDOW) & ~WS_EX_APPWINDOW;
    if (desiredStyle !== currentStyle) {
      api.SetWindowLongPtr(hwnd, GWL_EXSTYLE, desiredStyle);
      api.SetWindowPos(
        hwnd,
        0n,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
      );
    }
  }

  applyMode(mode: PinMode): boolean {
    this.mode = mode;
    if (this.win.isDestroyed()) {
      return false;
    }

    this.win.setSkipTaskbar(true);
    this.win.setMinimizable(false);

    if (process.platform === 'darwin') {
      if (mode === 'desktop') {
        // When created with `type: 'desktop'`, Electron configures kCGDesktopWindowLevel - 1
        // and NSWindowCollectionBehaviorCanJoinAllSpaces | Stationary | IgnoresCycle natively.
        // Do NOT call setVisibleOnAllWorkspaces here as it would overwrite Stationary.
        this.desktopPinActive = this.isMacDesktopWindow;
        if (!this.isMacDesktopWindow) {
          this.win.setAlwaysOnTop(false);
          this.win.setVisibleOnAllWorkspaces(true, {
            visibleOnFullScreen: false,
            skipTransformProcessType: true,
          });
        }
      } else {
        this.win.setAlwaysOnTop(true, mode === 'menubar' ? 'pop-up-menu' : 'floating');
        this.win.setVisibleOnAllWorkspaces(true, {
          visibleOnFullScreen: true,
          skipTransformProcessType: true,
        });
        this.desktopPinActive = false;
      }
      return this.desktopPinActive;
    }

    const api = getWin32User32();
    if (!api) {
      this.win.setAlwaysOnTop(mode !== 'desktop');
      this.desktopPinActive = false;
      return false;
    }

    const hwnd = readWindowHandle(this.win);
    this.enforceToolWindowStyle(api, hwnd);

    if (mode === 'desktop') {
      this.win.setAlwaysOnTop(false);
      const desktopHost = findDesktopHostHwnd(api);
      if (desktopHost !== 0n) {
        // Setting GWLP_HWNDPARENT (owner) to the desktop host (Progman / WorkerW with SHELLDLL_DefView)
        // keeps the widget visible on the desktop through Win+D ("Show Desktop") without breaking
        // Chromium input, dragging, or DPI scaling.
        api.SetWindowLongPtr(hwnd, GWLP_HWNDPARENT, desktopHost);
        this.desktopPinActive = true;
      } else {
        this.desktopPinActive = false;
      }
      api.SetWindowPos(
        hwnd,
        HWND_NOTOPMOST,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
      );
      api.SetWindowPos(
        hwnd,
        HWND_BOTTOM,
        0,
        0,
        0,
        0,
        SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
      );
    } else {
      // Topmost floating or tray popover mode: clear desktop owner, remain hidden from taskbar & Alt+Tab.
      api.SetWindowLongPtr(hwnd, GWLP_HWNDPARENT, 0n);
      this.win.setAlwaysOnTop(true, mode === 'menubar' ? 'pop-up-menu' : 'floating');
      this.enforceToolWindowStyle(api, hwnd);
      this.desktopPinActive = false;
    }

    return this.desktopPinActive;
  }

  reapplyCurrentMode(): void {
    this.applyMode(this.mode);
  }

  sendToDesktopLayer(): void {
    if (this.mode !== 'desktop' || this.win.isDestroyed()) {
      return;
    }
    if (process.platform === 'darwin') {
      this.win.blur();
      return;
    }
    const api = getWin32User32();
    if (!api) {
      return;
    }
    const hwnd = readWindowHandle(this.win);
    this.enforceToolWindowStyle(api, hwnd);
    api.SetWindowPos(
      hwnd,
      HWND_BOTTOM,
      0,
      0,
      0,
      0,
      SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
    );
  }
}
