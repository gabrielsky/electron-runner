export const DEFAULT_TOGGLE_SHORTCUT = 'CommandOrControl+Alt+G';

export interface ShortcutKeyLikeEvent {
  key: string;
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

const CODE_TO_ACCELERATOR_KEY: Record<string, string> = {
  Space: 'Space',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Tab: 'Tab',
  Enter: 'Return',
  Backspace: 'Backspace',
  Delete: 'Delete',
};

const IGNORED_KEYS = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Dead', 'Process']);

function resolveMainKey(event: ShortcutKeyLikeEvent): string | null {
  if (IGNORED_KEYS.has(event.key)) {
    return null;
  }

  const { code } = event;
  if (/^Key[A-Z]$/.test(code)) {
    return code.slice(3);
  }
  if (/^Digit[0-9]$/.test(code)) {
    return code.slice(5);
  }
  if (/^F([1-9]|1[0-2])$/.test(code)) {
    return code;
  }
  if (CODE_TO_ACCELERATOR_KEY[code]) {
    return CODE_TO_ACCELERATOR_KEY[code];
  }
  return null;
}

/**
 * Converts a DOM KeyboardEvent into an Electron globalShortcut accelerator string.
 * Uses `event.code` so Option+Letter on macOS (which yields symbols like ©) still resolves cleanly.
 */
export function buildAcceleratorFromKeyboardEvent(
  event: ShortcutKeyLikeEvent,
  platform: string,
): string | null {
  const mainKey = resolveMainKey(event);
  if (!mainKey) {
    return null;
  }

  const isFunctionKey = /^F([1-9]|1[0-2])$/.test(mainKey);
  const modifiers: string[] = [];

  if (platform === 'darwin') {
    if (event.metaKey) modifiers.push('CommandOrControl');
    if (event.ctrlKey) modifiers.push('Control');
  } else {
    if (event.ctrlKey) modifiers.push('CommandOrControl');
    if (event.metaKey) modifiers.push('Super');
  }
  if (event.altKey) modifiers.push('Alt');
  if (event.shiftKey) modifiers.push('Shift');

  // Require at least one modifier for non-function keys so normal typing is never hijacked.
  if (modifiers.length === 0 && !isFunctionKey) {
    return null;
  }

  return [...modifiers, mainKey].join('+');
}

export function formatShortcutForDisplay(accelerator: string, platform: string): string {
  const trimmed = accelerator.trim();
  if (!trimmed) {
    return '未启用';
  }

  const isMac = platform === 'darwin';
  const parts = trimmed
    .split('+')
    .map((p) => p.trim())
    .filter(Boolean);

  if (isMac) {
    const mapped = parts.map((part) => {
      switch (part) {
        case 'CommandOrControl':
        case 'CmdOrCtrl':
        case 'Command':
        case 'Cmd':
          return '⌘';
        case 'Control':
        case 'Ctrl':
          return '⌃';
        case 'Alt':
        case 'Option':
          return '⌥';
        case 'Shift':
          return '⇧';
        case 'Space':
          return 'Space';
        case 'Return':
          return '↩';
        default:
          return part;
      }
    });
    return mapped.join('');
  }

  return parts
    .map((part) => {
      switch (part) {
        case 'CommandOrControl':
        case 'CmdOrCtrl':
          return 'Ctrl';
        case 'Command':
        case 'Cmd':
        case 'Super':
          return 'Win';
        case 'Option':
          return 'Alt';
        default:
          return part;
      }
    })
    .join('+');
}
