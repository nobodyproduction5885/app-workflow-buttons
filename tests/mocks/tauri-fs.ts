const files = new Map<string, string>();
const directories = new Set<string>();

export async function exists(target: string): Promise<boolean> {
    return files.has(target) || directories.has(target);
}

export async function createDir(target: string, options?: { recursive?: boolean }): Promise<void> {
    void options;
    directories.add(target);
}

export async function readTextFile(target: string): Promise<string> {
    if (!files.has(target)) {
        throw new Error(`File not found: ${target}`);
    }
    return files.get(target) as string;
}

export async function writeTextFile(target: string, data: string): Promise<void> {
    files.set(target, data);
}

export function __resetFs(): void {
    files.clear();
    directories.clear();
}

export function __getFile(target: string): string | undefined {
    return files.get(target);
}
