import { afterEach, describe, expect, it } from 'vitest';
import {
  MAX_LIST_WIDTH,
  MIN_LIST_WIDTH,
  NUDGE_STEP,
  clampListWidth,
  readStoredWidth,
  stepListWidth,
  writeStoredWidth,
} from './use-resizable-width';

function installMockStorage(initial: Record<string, string> = {}) {
  const store = new Map<string, string>(Object.entries(initial));
  const mock: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mock,
    configurable: true,
    writable: true,
  });
  return store;
}

const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

afterEach(() => {
  if (originalStorage) {
    Object.defineProperty(globalThis, 'localStorage', originalStorage);
  } else {
    // eslint-disable-next-line @typescript-eslint/no-dynamic-delete
    delete (globalThis as Record<string, unknown>).localStorage;
  }
});

describe('clampListWidth', () => {
  it('clamps values below MIN_LIST_WIDTH and above MAX_LIST_WIDTH', () => {
    expect(clampListWidth(100)).toBe(MIN_LIST_WIDTH);
    expect(clampListWidth(MIN_LIST_WIDTH)).toBe(MIN_LIST_WIDTH);
    expect(clampListWidth(400)).toBe(400);
    expect(clampListWidth(MAX_LIST_WIDTH)).toBe(MAX_LIST_WIDTH);
    expect(clampListWidth(999)).toBe(MAX_LIST_WIDTH);
  });

  it('rounds fractional pixel widths before clamping', () => {
    expect(clampListWidth(400.4)).toBe(400);
    expect(clampListWidth(400.6)).toBe(401);
  });
});

describe('stepListWidth', () => {
  it('steps narrow and widen by NUDGE_STEP', () => {
    expect(stepListWidth(400, -NUDGE_STEP)).toBe(400 - NUDGE_STEP);
    expect(stepListWidth(400, NUDGE_STEP)).toBe(400 + NUDGE_STEP);
  });

  it('clamps at MIN_LIST_WIDTH and MAX_LIST_WIDTH when stepping past bounds', () => {
    expect(stepListWidth(MIN_LIST_WIDTH, -NUDGE_STEP)).toBe(MIN_LIST_WIDTH);
    expect(stepListWidth(MIN_LIST_WIDTH + 8, -NUDGE_STEP)).toBe(MIN_LIST_WIDTH);
    expect(stepListWidth(MAX_LIST_WIDTH, NUDGE_STEP)).toBe(MAX_LIST_WIDTH);
    expect(stepListWidth(MAX_LIST_WIDTH - 8, NUDGE_STEP)).toBe(MAX_LIST_WIDTH);
  });
});

describe('readStoredWidth / writeStoredWidth', () => {
  const KEY = 'mailhub:list-width';

  it('persists and reads back clamped widths', () => {
    const store = installMockStorage();
    writeStoredWidth(KEY, 424);
    expect(store.get(KEY)).toBe('424');
    expect(readStoredWidth(KEY, 400)).toBe(424);

    writeStoredWidth(KEY, 999);
    expect(store.get(KEY)).toBe(String(MAX_LIST_WIDTH));
    expect(readStoredWidth(KEY, 400)).toBe(MAX_LIST_WIDTH);

    writeStoredWidth(KEY, 120);
    expect(store.get(KEY)).toBe(String(MIN_LIST_WIDTH));
    expect(readStoredWidth(KEY, 400)).toBe(MIN_LIST_WIDTH);
  });

  it('falls back when stored value is missing or invalid, and clamps out-of-range stored values', () => {
    installMockStorage({});
    expect(readStoredWidth(KEY, 400)).toBe(400);

    installMockStorage({ [KEY]: 'not-a-number' });
    expect(readStoredWidth(KEY, 400)).toBe(400);

    installMockStorage({ [KEY]: '900' });
    expect(readStoredWidth(KEY, 400)).toBe(MAX_LIST_WIDTH);

    installMockStorage({ [KEY]: '100' });
    expect(readStoredWidth(KEY, 400)).toBe(MIN_LIST_WIDTH);
  });

  it('ignores localStorage errors gracefully', () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: {
        getItem() {
          throw new Error('SecurityError');
        },
        setItem() {
          throw new Error('QuotaExceededError');
        },
      },
      configurable: true,
      writable: true,
    });

    expect(readStoredWidth(KEY, 400)).toBe(400);
    expect(() => writeStoredWidth(KEY, 448)).not.toThrow();
  });
});
