import pino from "pino";

export interface LoggerOptions {
  level: string;
  serviceName?: string;
  /**
   * Where log lines go. The stdio transport speaks JSON-RPC on stdout, so any log line
   * written there corrupts the protocol stream: stdio servers must log to stderr.
   */
  destination?: "stdout" | "stderr";
}

export function createLogger(options: LoggerOptions) {
  const baseOptions: pino.LoggerOptions = {
    level: options.level,
    name: options.serviceName ?? "coding-mcp",
    formatters: {
      level(label) {
        return { level: label };
      }
    },
    timestamp: pino.stdTimeFunctions.isoTime
  };

  const forceJsonLogs = process.env.LOG_FORMAT?.toLowerCase() === "json";
  const showTime = process.env.LOG_SHOW_TIME
    ? ["1", "true", "yes", "on"].includes(process.env.LOG_SHOW_TIME.toLowerCase())
    : process.env.NODE_ENV !== "development";
  const ignoreFields = showTime ? "pid,hostname" : "time,pid,hostname";

  const toStderr = options.destination === "stderr";
  const stream = toStderr ? process.stderr : process.stdout;

  const prettyTransport =
    stream.isTTY && !forceJsonLogs
      ? pino.transport({
          target: "pino-pretty",
          options: {
            destination: toStderr ? 2 : 1,
            colorize: true,
            translateTime: "SYS:yyyy-mm-dd HH:MM:ss.l",
            ignore: ignoreFields,
            levelFirst: true,
            singleLine: true,
            messageFormat: "{msg}"
          }
        })
      : undefined;

  if (prettyTransport) {
    return pino(baseOptions, prettyTransport);
  }

  return pino(baseOptions, toStderr ? pino.destination({ dest: 2, sync: true }) : undefined);
}

export type AppLogger = ReturnType<typeof createLogger>;
