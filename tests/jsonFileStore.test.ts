import { describe, it, expect, beforeEach, vi } from "vitest";
import type { ButtonCollection } from "../src/lib/core";
import { __resetFs, __getFile, exists, createDir, readTextFile, writeTextFile } from "./mocks/tauri-fs";
import { appDataDir, join } from "@tauri-apps/api/path";

vi.mock("@tauri-apps/plugin-fs", () => ({
    exists,
    mkdir: createDir,
    readTextFile,
    writeTextFile,
}));

import { JsonFileButtonStore } from "../src/lib/storage/json-file-store.js";

function setTauriRuntime(enabled: boolean): void {
    if (enabled) {
        (window as unknown as Record<string, unknown>).__TAURI__ = {};
    } else {
        delete (window as unknown as Record<string, unknown>).__TAURI__;
    }
}

function installMockLocalStorage(): void {
    const store = new Map<string, string>();
    const mock = {
        getItem: (key: string): string | null => store.get(key) ?? null,
        setItem: (key: string, value: string): void => {
            store.set(key, value);
        },
        removeItem: (key: string): void => {
            store.delete(key);
        },
        clear: (): void => {
            store.clear();
        },
    } satisfies Storage;

    Object.defineProperty(globalThis, "localStorage", {
        value: mock,
        writable: true,
        configurable: true,
    });
}

const sampleCollection: ButtonCollection = {
    id: "col-1",
    name: "Demo",
    buttons: [],
    workflows: [],
};

beforeEach(() => {
    __resetFs();
    installMockLocalStorage();
    localStorage.clear();
    setTauriRuntime(false);
});

describe("JsonFileButtonStore", () => {
    it("returns empty when file is missing in Tauri runtime", async () => {
        setTauriRuntime(true);
        const store = new JsonFileButtonStore();
        const collections = await store.getCollections();
        expect(collections).toEqual([]);
    });

    it("persists collections via Tauri fs", async () => {
        setTauriRuntime(true);
        const store = new JsonFileButtonStore();

        await store.saveCollection(sampleCollection);

        const filePath = await join(await appDataDir(), "workflow-buttons-collections.json");
        const raw = __getFile(filePath);
        expect(raw).toBeDefined();

        const collections = await store.getCollections();
        expect(collections).toHaveLength(1);
        expect(collections[0]?.id).toBe(sampleCollection.id);
    });

    it("falls back to localStorage when not running in Tauri", async () => {
        const store = new JsonFileButtonStore();

        await store.saveCollection(sampleCollection);

        const stored = JSON.parse(localStorage.getItem("workflow-buttons-collections") ?? "[]");
        expect(stored).toHaveLength(1);

        const fetched = await store.getCollection(sampleCollection.id);
        expect(fetched?.name).toBe(sampleCollection.name);
    });
});
