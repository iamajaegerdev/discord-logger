/**
 * Discord Webhook Logger
 * A simple logging utility that sends logs to Discord webhooks.
 * Supports batching, log levels, and automatic flushing.
 */

import { send } from "./send.ts";

// ============================================================================
// Types & Configuration
// ============================================================================

export type LogLevel = "debug" | "info" | "warn" | "error";

interface LogEntry {
  level: LogLevel;
  message: string;
  timestamp: number;
}

interface LoggerConfig {
  /** Discord webhook URL (falls back to DISCORD_WEBHOOK_URL env var) */
  webhookUrl?: string;
  /** Logger name/context shown in Discord */
  name: string;
  /** Minimum log level to send (default: "info") */
  minLevel?: LogLevel;
  /** Batch interval in ms (default: 2000) */
  batchIntervalMs?: number;
  /** Max logs per batch (default: 15) */
  maxBatchSize?: number;
  /** Include timestamps in log output (default: true) */
  includeTimestamp?: boolean;
  /** Also log to console (default: false) */
  consoleOutput?: boolean;
}

const LOG_PRIORITY: Record<LogLevel, number> = {
  debug: 0,
  info: 1,
  warn: 2,
  error: 3,
};

const LOG_EMOJI: Record<LogLevel, string> = {
  debug: "🔍",
  info: "ℹ️",
  warn: "⚠️",
  error: "❌",
};

// ============================================================================
// Logger Class
// ============================================================================

export class DiscordLogger {
  private webhookUrl: string | undefined;
  private name: string;
  private minLevel: LogLevel;
  private batchIntervalMs: number;
  private maxBatchSize: number;
  private includeTimestamp: boolean;
  private consoleOutput: boolean;

  private buffer: LogEntry[] = [];
  private flushTimer: number | null = null;
  private isFlushing = false;

  constructor(config: LoggerConfig) {
    this.webhookUrl = config.webhookUrl || Deno.env.get("DISCORD_WEBHOOK_URL");
    this.name = config.name;
    this.minLevel = config.minLevel ?? "info";
    this.batchIntervalMs = config.batchIntervalMs ?? 2000;
    this.maxBatchSize = config.maxBatchSize ?? 15;
    this.includeTimestamp = config.includeTimestamp ?? true;
    this.consoleOutput = config.consoleOutput ?? false;
  }

  // ============================================================================
  // Public Logging Methods
  // ============================================================================

  debug(message: string): void {
    this.log("debug", message);
  }

  info(message: string): void {
    this.log("info", message);
  }

  warn(message: string): void {
    this.log("warn", message);
  }

  error(message: string, error?: Error): void {
    const details = error
      ? `\n\`\`\`\n${error.message}\n${
        error.stack?.slice(0, 500) ?? "No stack"
      }\n\`\`\``
      : "";
    this.log("error", message + details);
  }

  // ============================================================================
  // Core Logic
  // ============================================================================

  private log(level: LogLevel, message: string): void {
    if (LOG_PRIORITY[level] < LOG_PRIORITY[this.minLevel]) {
      return;
    }

    this.buffer.push({ level, message, timestamp: Date.now() });

    // Flush immediately for errors or when batch is full
    if (level === "error" || this.buffer.length >= this.maxBatchSize) {
      this.flush();
    } else {
      this.scheduleFlush();
    }

    if (this.consoleOutput) {
      console.log(`[${level.toUpperCase()}] [${this.name}] ${message}`);
    }
  }

  private scheduleFlush(): void {
    if (this.flushTimer !== null) return;

    this.flushTimer = setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, this.batchIntervalMs);
  }

  // ============================================================================
  // Flush to Discord
  // ============================================================================

  async flush(): Promise<void> {
    if (this.isFlushing || this.buffer.length === 0 || !this.webhookUrl) {
      if (!this.webhookUrl) this.buffer = [];
      return;
    }

    this.isFlushing = true;
    const entries = [...this.buffer];
    this.buffer = [];

    try {
      const message = this.formatBatch(entries);
      await send(message, this.webhookUrl, { username: `${this.name} Logger` });
    } catch {
      // Silent fail - can't log logging failures
    } finally {
      this.isFlushing = false;
    }
  }

  private formatBatch(entries: LogEntry[]): string {
    const lines = entries.map((entry) => {
      const emoji = LOG_EMOJI[entry.level];
      const time = this.includeTimestamp
        ? `\`${new Date(entry.timestamp).toISOString().slice(11, 19)}\` `
        : "";
      return `${emoji} ${time}${entry.message}`;
    });

    return `**[${this.name}]** - ${entries.length} log(s)\n${lines.join("\n")}`;
  }

  // ============================================================================
  // Lifecycle
  // ============================================================================

  /** Call at the end of execution to ensure all logs are sent */
  async finalize(): Promise<void> {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    await this.flush();
  }
}

// ============================================================================
// Factory Functions
// ============================================================================

/**
 * Create a logger instance
 *
 * @example
 * const logger = createLogger("MyService");
 * logger.info("Service started");
 * logger.error("Something failed", new Error("details"));
 * await logger.finalize(); // Call at end of execution
 */
export function createLogger(
  name: string,
  options?: Omit<LoggerConfig, "name">,
): DiscordLogger {
  return new DiscordLogger({ name, ...options });
}

// ============================================================================
// Quick Logging (Singleton)
// ============================================================================

let defaultLogger: DiscordLogger | null = null;

function getDefaultLogger(): DiscordLogger {
  if (!defaultLogger) {
    defaultLogger = createLogger("App");
  }
  return defaultLogger;
}

/**
 * Quick logging functions using a default "App" logger
 *
 * @example
 * import { log } from "./logger.ts";
 *
 * log.info("Hello!");
 * log.error("Failed", new Error("reason"));
 * await log.flush(); // Call at end
 */
export const log = {
  debug: (msg: string) => getDefaultLogger().debug(msg),
  info: (msg: string) => getDefaultLogger().info(msg),
  warn: (msg: string) => getDefaultLogger().warn(msg),
  error: (msg: string, err?: Error) => getDefaultLogger().error(msg, err),
  flush: () => getDefaultLogger().finalize(),
};