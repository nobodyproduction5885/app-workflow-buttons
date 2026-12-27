import { type SerializedError } from "@nobodyworld/contracts";
export declare const logLevels: readonly ["debug", "info", "warn", "error", "fatal"];
export type LogLevel = (typeof logLevels)[number];
export interface LogEntry {
    readonly timestamp: string;
    readonly level: LogLevel;
    readonly message: string;
    readonly context: Readonly<Record<string, unknown>>;
    readonly error?: SerializedError;
}
export interface LogSink {
    write(entry: LogEntry): void | Promise<void>;
    flush?(): void | Promise<void>;
}
export interface LoggerOptions {
    readonly level?: LogLevel;
    readonly context?: Readonly<Record<string, unknown>>;
    readonly sinks?: readonly LogSink[];
    readonly now?: () => Date;
    readonly onSinkError?: (error: unknown, entry: LogEntry) => void;
    readonly redactKey?: (key: string) => boolean;
}
export interface Logger {
    debug(message: string, context?: Readonly<Record<string, unknown>>): void;
    info(message: string, context?: Readonly<Record<string, unknown>>): void;
    warn(message: string, context?: Readonly<Record<string, unknown>>): void;
    error(message: string, error?: unknown, context?: Readonly<Record<string, unknown>>): void;
    fatal(message: string, error?: unknown, context?: Readonly<Record<string, unknown>>): void;
    child(context: Readonly<Record<string, unknown>>): Logger;
    flush(): Promise<void>;
}
export declare function createLogger(options?: LoggerOptions): Logger;
export declare function createConsoleSink(consoleLike?: Pick<Console, "debug" | "info" | "warn" | "error">): LogSink;
export interface MemorySink extends LogSink {
    readonly entries: readonly LogEntry[];
    clear(): void;
}
export declare function createMemorySink(capacity?: number): MemorySink;
