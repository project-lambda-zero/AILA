import { Button, InlineLoading, InlineNotification } from "@carbon/react";
import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";

interface HealthCheckResult {
  status: "up" | "degraded" | "down";
  latency_ms: number | null;
  message: string | null;
}

interface HealthCheckResponse {
  status: "healthy" | "degraded" | "unhealthy";
  checks: Record<string, HealthCheckResult>;
}

/** Live GET /health aggregate and every non-up check, shown beside the
 * comprehensive subsystem table so a 200 response can never hide degradation. */
export default function PlatformHealthStatus(): JSX.Element {
  const query = useQuery({
    queryKey: ["admin", "health", "platform"],
    queryFn: () => apiFetch<HealthCheckResponse>("/health"),
    retry: false,
    refetchInterval: 15_000,
  });

  if (query.isPending) {
    return <InlineLoading status="active" description="Checking platform health…" />;
  }

  if (query.isError) {
    return (
      <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8 }}>
        <InlineNotification
          kind="error"
          lowContrast
          hideCloseButton
          role="alert"
          title="Could not load platform health."
          subtitle={query.error instanceof Error && query.error.message ? query.error.message : "Request failed."}
        />
        <Button type="button" kind="ghost" size="sm" onClick={() => void query.refetch()}>
          Retry
        </Button>
      </div>
    );
  }

  const health = query.data;
  const checks = Object.entries(health.checks);
  const nonUp = checks.filter(([, check]) => check.status !== "up");
  const color = health.status === "healthy"
    ? "var(--status-ok)"
    : health.status === "degraded"
      ? "var(--status-warn)"
      : "var(--status-signal)";

  return (
    <div
      role={health.status === "healthy" ? "status" : "alert"}
      aria-label={`Platform health: ${health.status}`}
      style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 8, fontSize: 13 }}
    >
      <span style={{ color: "var(--text-faint)" }}>platform health</span>
      <strong style={{ color, textTransform: "uppercase", letterSpacing: "0.06em" }}>{health.status}</strong>
      {checks.length === 0 ? <span style={{ color: "var(--text-faint)" }}>No health checks reported.</span> : null}
      {nonUp.map(([name, check]) => (
        <span key={name} style={{ color: "var(--text-muted)", borderLeft: "1px solid var(--border-soft)", paddingLeft: 8 }}>
          <span style={{ color }}>{name}: {check.status}</span>
          {check.message ? <span> -- {check.message}</span> : null}
        </span>
      ))}
    </div>
  );
}
