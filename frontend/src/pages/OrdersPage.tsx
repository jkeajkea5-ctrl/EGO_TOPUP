import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { ReceiptText, Search } from "lucide-react";
import { apiFetch, type OrderRecord } from "../api/client";

export function OrdersPage() {
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [orders, setOrders] = useState<OrderRecord[]>([]);
  const [loading, setLoading] = useState(true);

  const loadOrders = async (q = "") => {
    setLoading(true);
    try {
      const url = q.trim() ? `/api/orders?q=${encodeURIComponent(q.trim())}` : "/api/orders";
      const res = await apiFetch<OrderRecord[]>(url);
      setOrders(res);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadOrders();
  }, []);

  const filtered = useMemo(() => {
    if (statusFilter === "all") return orders;
    return orders.filter((o) => o.status === statusFilter);
  }, [orders, statusFilter]);

  return (
    <div className="container" style={{ paddingTop: "24px", paddingBottom: "56px" }}>
      <div className="cinema-panel" style={{ padding: "24px", marginBottom: "18px" }}>
        <h1 style={{ margin: "0 0 6px", fontSize: "1.6rem" }}>Track Orders</h1>
        <p style={{ margin: "0 0 14px", color: "var(--color-muted-text)", fontSize: "0.9rem" }}>
          Search by order ID. Sign in to find your orders by player ID or phone number.
        </p>

        <form
          className="orderToolbar"
          onSubmit={(e) => {
            e.preventDefault();
            loadOrders(query);
          }}
        >
          <div className="search-input-wrap" style={{ flex: "1 1 280px" }}>
            <Search size={16} style={{ position: "absolute", left: "14px", color: "var(--color-muted-text)" }} />
            <input
              type="text"
              className="search-input"
              placeholder="Enter Order ID or Player ID..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <button type="submit" className="btn btn-gold">
            Search Orders
          </button>
        </form>

        <div className="category-tabs" style={{ marginTop: "8px" }}>
          {[
            ["all", "All Orders"],
            ["completed", "Completed"],
            ["pending_payment", "Pending Payment"],
            ["pending_fulfillment", "Pending Fulfillment"],
            ["failed", "Failed"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={`category-tab ${statusFilter === key ? "active" : ""}`}
              onClick={() => setStatusFilter(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      <div className="cinema-panel" style={{ padding: "18px", overflowX: "auto" }}>
        {loading ? (
          <p style={{ color: "var(--color-muted-text)", padding: "16px" }}>Loading orders...</p>
        ) : filtered.length === 0 ? (
          <p style={{ color: "var(--color-muted-text)", padding: "16px" }}>No orders found.</p>
        ) : (
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.9rem" }}>
            <thead>
              <tr style={{ textAlign: "left", color: "var(--color-muted-text)", borderBottom: "1px solid var(--color-border-subtle)" }}>
                <th style={{ padding: "10px" }}>Order ID</th>
                <th style={{ padding: "10px" }}>Game &amp; Package</th>
                <th style={{ padding: "10px" }}>Player ID</th>
                <th style={{ padding: "10px" }}>Total</th>
                <th style={{ padding: "10px" }}>Status</th>
                <th style={{ padding: "10px" }}>Receipt</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((o) => (
                <tr key={o.orderId} style={{ borderBottom: "1px solid rgba(255,255,255,0.05)" }}>
                  <td style={{ padding: "12px 10px", fontWeight: 700 }}>{o.orderId}</td>
                  <td style={{ padding: "12px 10px" }}>
                    <div>{o.gameName}</div>
                    <div style={{ fontSize: "0.78rem", color: "var(--color-muted-text)" }}>{o.packageName}</div>
                  </td>
                  <td style={{ padding: "12px 10px" }}>{o.userId}</td>
                  <td style={{ padding: "12px 10px", fontWeight: 700, color: "var(--color-cinema-gold)" }}>
                    ${o.totalUsd.toFixed(2)}
                  </td>
                  <td style={{ padding: "12px 10px" }}>
                    <span className="pill-badge" style={{ textTransform: "capitalize" }}>
                      {o.status.replace("_", " ")}
                    </span>
                  </td>
                  <td style={{ padding: "12px 10px" }}>
                    <Link to={`/receipt?orderId=${o.orderId}`} className="btn btn-ghost" style={{ padding: "6px 12px", fontSize: "0.8rem" }}>
                      <ReceiptText size={14} />
                      <span>View</span>
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
