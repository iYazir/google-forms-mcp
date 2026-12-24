export interface AuditEvent {
  tool: string;
  userId: string;
  status: "ok" | "error";
  latencyMs: number;
  /** A status code or error class. Never an error message: those can quote user content. */
  errorCode?: string;
}

export type LogSink = (line: string) => void;

/** stderr, because stdout carries the protocol in stdio mode. Cloud Logging parses both. */
export const stderrSink: LogSink = (line) => {
  process.stderr.write(`${line}\n`);
};

export function maskUserId(userId: string): string {
  return userId.length > 8 ? `${userId.slice(0, 6)}****` : "****";
}

export function auditLog(event: AuditEvent, sink: LogSink = stderrSink): void {
  sink(
    JSON.stringify({
      severity: event.status === "ok" ? "INFO" : "WARNING",
      type: "audit",
      timestamp: new Date().toISOString(),
      tool: event.tool,
      user: maskUserId(event.userId),
      status: event.status,
      latencyMs: Math.round(event.latencyMs),
      ...(event.errorCode ? { errorCode: event.errorCode } : {}),
    })
  );
}
