import {
  exists,
  mkdir,
  readTextFile,
  writeTextFile,
} from "@tauri-apps/plugin-fs";
import { appDataDir, join } from "@tauri-apps/api/path";
import type { ButtonCollection } from "../core";
import type { IButtonStore } from "../engine";

const STORAGE_KEY = "workflow-buttons-collections";
const FILE_NAME = "workflow-buttons-collections.json";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI__" in window;
}

function parseCollections(raw: string | null): ButtonCollection[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as ButtonCollection[]) : [];
  } catch {
    return [];
  }
}

async function ensureDir(dirPath: string): Promise<void> {
  const dirExists = await exists(dirPath);
  if (!dirExists) {
    await mkdir(dirPath, { recursive: true });
  }
}

export class JsonFileButtonStore implements IButtonStore {
  private readonly baseDir?: string;

  constructor(baseDir?: string) {
    this.baseDir = baseDir;
  }

  private async resolveFilePath(): Promise<string> {
    const dir = this.baseDir ?? (await appDataDir());
    await ensureDir(dir);
    return join(dir, FILE_NAME);
  }

  private async loadFromFs(): Promise<ButtonCollection[]> {
    try {
      const filePath = await this.resolveFilePath();
      const hasFile = await exists(filePath);
      if (!hasFile) return [];
      const raw = await readTextFile(filePath);
      return parseCollections(raw);
    } catch {
      return [];
    }
  }

  private async saveToFs(collections: ButtonCollection[]): Promise<void> {
    const filePath = await this.resolveFilePath();
    await writeTextFile(filePath, JSON.stringify(collections, null, 2));
  }

  private async loadFromLocalStorage(): Promise<ButtonCollection[]> {
    if (typeof localStorage === "undefined") return [];
    return parseCollections(localStorage.getItem(STORAGE_KEY));
  }

  private async saveToLocalStorage(
    collections: ButtonCollection[],
  ): Promise<void> {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(STORAGE_KEY, JSON.stringify(collections));
  }

  async getCollections(): Promise<ButtonCollection[]> {
    if (isTauriRuntime()) {
      const collections = await this.loadFromFs();
      if (collections.length) return collections;
      // Fall back to localStorage if the file is empty/missing to avoid data loss in dev.
      return this.loadFromLocalStorage();
    }
    return this.loadFromLocalStorage();
  }

  async getCollection(id: string): Promise<ButtonCollection | undefined> {
    const collections = await this.getCollections();
    return collections.find((c) => c.id === id);
  }

  async saveCollection(collection: ButtonCollection): Promise<void> {
    const collections = await this.getCollections();
    const index = collections.findIndex((c) => c.id === collection.id);
    if (index >= 0) {
      collections[index] = collection;
    } else {
      collections.push(collection);
    }

    if (isTauriRuntime()) {
      await this.saveToFs(collections);
    } else {
      await this.saveToLocalStorage(collections);
    }
  }

  async deleteCollection(id: string): Promise<void> {
    const collections = await this.getCollections();
    const filtered = collections.filter((c) => c.id !== id);

    if (isTauriRuntime()) {
      await this.saveToFs(filtered);
    } else {
      await this.saveToLocalStorage(filtered);
    }
  }
}
