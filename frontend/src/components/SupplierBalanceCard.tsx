import { useEffect, useState } from "react";
import { apiFetch } from "../api/client";

interface SupplierStatus {
  connected: boolean;
  availableUsd?: number;
  currency?: string;
  reason?: string;
}

const REFRESH_MS = 15_000;
const reasons: Record<string, string> = {
  invalid_credentials: "Check the supplier API key.",
  access_denied: "G2Bulk denied this server. Check the key’s IP restrictions.",
  forbidden: "Check the key’s permissions.",
  invalid_base_url: "Check the supplier URL on the backend.",
  not_configured: "API key is missing.",
  rate_limited: "The supplier is rate-limiting requests.",
  invalid_response: "G2Bulk returned an unexpected balance response.",
  unavailable: "Could not reach G2Bulk from the server. Check network access and the key’s IP allowlist.",
  audit_unavailable: "Supplier responded, but the audit database is unavailable. Configure MONGODB_AUDIT_URI on the server.",
};

export function SupplierBalanceCard({ name, supplier, live }: {
  name: string;
  supplier: "webbuilder" | "g2bulk";
  live: boolean;
}) {
  const [status, setStatus] = useState<SupplierStatus | null>(null);
  const [refreshRequest, setRefreshRequest] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    let timer: number | undefined;
    async function refresh() {
      try {
        const next = await apiFetch<SupplierStatus>("/api/admin/suppliers/" + supplier, {
          signal: controller.signal,
          cache: "no-store",
        });
        if (!controller.signal.aborted) setStatus(next);
      } catch {
        if (!controller.signal.aborted) setStatus({ connected: false, reason: "unavailable" });
      } finally {
        if (live && !controller.signal.aborted) timer = window.setTimeout(refresh, REFRESH_MS);
      }
    }
    void refresh();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [live, refreshRequest, supplier]);

  return (
    <div className="cinema-panel" style={{ padding: 16, background: "rgba(9,12,20,0.7)" }}>
      <div style={{ fontSize: ".8rem", color: "var(--color-muted-text)" }}>{name}</div>
      <div role="status" style={{ margin: "4px 0 8px" }}>
        <div style={{ fontSize: "1.15rem", fontWeight: 850, color: status?.connected ? "#86efac" : status ? "#fda4af" : undefined }}>
          {!status ? "Checking…" : status.connected ? "Connected" : "Disconnected"}
        </div>
        {status && (
          <div style={{ fontSize: ".82rem", color: "var(--color-muted-text)" }}>
            {status.connected && status.availableUsd !== undefined
              ? status.availableUsd.toFixed(2) + " " + (status.currency ?? "USD") + " available"
              : (status.reason && reasons[status.reason]) || "Balance unavailable."}
          </div>
        )}
      </div>
      <button type="button" className="btn btn-ghost" onClick={() => setRefreshRequest((count) => count + 1)}
        aria-label={"Refresh " + name + " balance"}>Refresh</button>
    </div>
  );
}
