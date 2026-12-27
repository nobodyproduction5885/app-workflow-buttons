import path from "node:path";

const DEFAULT_BASE_DIR = path.join("/", "mock-app-data");

export async function appDataDir(): Promise<string> {
    return DEFAULT_BASE_DIR;
}

export async function join(...segments: string[]): Promise<string> {
    return path.join(...segments);
}
