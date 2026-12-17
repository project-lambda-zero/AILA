import { useQuery } from "@tanstack/react-query";
import type { JSX } from "react";

import { apiFetch } from "../../api/client";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "cn";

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
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground" aria-busy="true">
        <Spinner />
        <span>Checking platform health…</span>
      </div>
    );
  }

  if (query.isError) {
    return (
      <Alert variant="destructive">
        <AlertTitle>Could not load platform health.</AlertTitle>
        <AlertDescription>{query.error instanceof Error && query.error.message ? query.error.message : "Request failed."}</AlertDescription>
        <AlertAction>
          <Button type="button" variant="ghost" size="sm" onClick={() => void query.refetch()}>Retry</Button>
        </AlertAction>
      </Alert>
    );
  }

  const health = query.data;
  const checks = Object.entries(health.checks);
  const nonUp = checks.filter(([, check]) => check.status !== "up");
  const tone = health.status === "healthy"
    ? "text-[var(--status-ok-text)]"
    : health.status === "degraded"
      ? "text-[var(--status-warn-text)]"
      : "text-[var(--status-signal-text)]";

  return (
    <div
      role={health.status === "healthy" ? "status" : "alert"}
      aria-label={`Platform health: ${health.status}`}
      className="flex flex-wrap items-center gap-2 text-sm"
    >
      <span className="text-muted-foreground">platform health</span>
      <strong className={cn("uppercase tracking-[0.06em]", tone)}>{health.status}</strong>
      {checks.length === 0 ? <span className="text-muted-foreground">No health checks reported.</span> : null}
      {nonUp.map(([name, check]) => (
        <span key={name} className="border-l border-border pl-2 text-muted-foreground">
          <span className={tone}>{name}: {check.status}</span>
          {check.message ? <span> -- {check.message}</span> : null}
        </span>
      ))}
    </div>
  );
}
