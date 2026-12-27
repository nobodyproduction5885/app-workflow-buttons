import { vi } from "vitest";

export type MockCoreDb = {
  query: ReturnType<typeof vi.fn>;
  execute: ReturnType<typeof vi.fn>;
  getSetting: ReturnType<typeof vi.fn>;
  setSetting: ReturnType<typeof vi.fn>;
};

export function createMockCoreDb(overrides?: Partial<MockCoreDb>): MockCoreDb {
  return {
    query: vi.fn(),
    execute: vi.fn(),
    getSetting: vi.fn(),
    setSetting: vi.fn(),
    ...overrides,
  };
}

export type MockEventBus = {
  on: ReturnType<typeof vi.fn>;
  __emit: (event: string, data: unknown) => void;
};

export function createMockEventBus(): MockEventBus {
  const handlers = new Map<string, Array<(data: unknown) => void>>();

  return {
    on: vi.fn((event: string, handler: (data: unknown) => void) => {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return () => {
        const next = (handlers.get(event) ?? []).filter((h) => h !== handler);
        handlers.set(event, next);
      };
    }),
    __emit: (event: string, data: unknown) => {
      for (const handler of handlers.get(event) ?? []) handler(data);
    },
  };
}

export function createMockLoggerFactory() {
  return () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  });
}

export function createMockPlatformCoreModule(opts?: {
  coreDb?: Partial<MockCoreDb>;
  eventBus?: MockEventBus;
}) {
  const coreDb = createMockCoreDb(opts?.coreDb);
  const eventBus = opts?.eventBus ?? createMockEventBus();

  return {
    getCoreDb: () => coreDb,
    getEventBus: () => eventBus,
    createAppLoggerFactory: () => createMockLoggerFactory(),
    __mocks: { coreDb, eventBus },
  };
}
