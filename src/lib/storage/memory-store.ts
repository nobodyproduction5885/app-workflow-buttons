import type { ButtonCollection } from "../core";
import type { IButtonStore } from "../engine";

export class InMemoryButtonStore implements IButtonStore {
  private collections: ButtonCollection[] = [];

  constructor(initialCollections: ButtonCollection[] = []) {
    this.collections = initialCollections;
  }

  async getCollections(): Promise<ButtonCollection[]> {
    return this.collections;
  }

  async getCollection(id: string): Promise<ButtonCollection | undefined> {
    return this.collections.find((c) => c.id === id);
  }

  async saveCollection(collection: ButtonCollection): Promise<void> {
    const index = this.collections.findIndex((c) => c.id === collection.id);
    if (index >= 0) {
      this.collections[index] = collection;
    } else {
      this.collections.push(collection);
    }
  }

  async deleteCollection(id: string): Promise<void> {
    this.collections = this.collections.filter((c) => c.id !== id);
  }
}
