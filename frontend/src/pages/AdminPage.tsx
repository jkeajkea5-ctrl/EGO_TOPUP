import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router-dom";
import {
  Boxes,
  CalendarDays,
  CheckCircle2,
  ClipboardCheck,
  FileSpreadsheet,
  Gamepad2,
  Images,
  LogOut,
  Menu,
  Plus,
  Printer,
  RefreshCw,
  Save,
  Search,
  Send,
  Settings,
  Trash2,
  TrendingUp,
  Upload,
  Users,
  WalletCards,
  X,
} from "lucide-react";
import { apiFetch, getStoredToken, type GameItem, type OrderRecord, type SlideItem } from "../api/client";
import { AdminSecuritySettings } from "../components/AdminSecuritySettings";
import { SupplierBalanceCard } from "../components/SupplierBalanceCard";
import { PackageEditor } from "../components/PackageEditor";
import { useAuth } from "../context/AuthContext";

type TabId =
  | "orders"
  | "profit"
  | "games"
  | "packages"
  | "slides"
  | "events"
  | "users"
  | "telegram"
  | "settings";

const TABS: { id: TabId; label: string; icon: typeof ClipboardCheck }[] = [
  { id: "orders", label: "Orders", icon: ClipboardCheck },
  { id: "profit", label: "Sales & Wallet", icon: TrendingUp },
  { id: "games", label: "Games", icon: Gamepad2 },
  { id: "packages", label: "Packages", icon: Boxes },
  { id: "slides", label: "Slides", icon: Images },
  { id: "events", label: "Events", icon: CalendarDays },
  { id: "users", label: "Users", icon: Users },
  { id: "telegram", label: "Telegram", icon: Send },
  { id: "settings", label: "Settings", icon: Settings },
];

interface DashboardResponse {
  stats: {
    totalGames: number;
    totalOrders: number;
    completedOrders: number;
    totalRevenueUsd: number;
    openOrders: number;
    activity: { label: string; revenue: number; orders: number }[];
    topGames: { name: string; revenue: number; count: number }[];
  };
  settings: { khqrEnabled: boolean; maintenanceMode: boolean; telegramUrl: string };
  packages: { _id: string; gameSlug: string; name: string; priceUsd: number; active?: boolean; inStock?: boolean }[];
  promos: { code: string; description?: string; discountPercent: number; active: boolean }[];
  users: { _id: string; email: string; name: string; role: string }[];
  canManageAdmins?: boolean;
  slides?: SlideItem[];
  games: GameItem[];
  orders: OrderRecord[];
}

export function AdminPage() {
  const { user, logout } = useAuth();
  const { pathname } = useLocation();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const [activeTab, setActiveTab] = useState<TabId>(() => TABS.find((tab) => tab.id === pathname.split("/")[2])?.id ?? "orders");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [liveSync, setLiveSync] = useState(true);
  const [syncingG2Bulk, setSyncingG2Bulk] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [chartType, setChartType] = useState<"combo" | "bar" | "line">("combo");

  const [orderSearch, setOrderSearch] = useState("");
  const [orderStatus, setOrderStatus] = useState("all");

  // Modals for adding Game or Package
  const [gameModal, setGameModal] = useState(false);
  const [newGameName, setNewGameName] = useState("");
  const [newGameSlug, setNewGameSlug] = useState("");
  const [newGameCategory, setNewGameCategory] = useState("MOBA");
  const [newGameCurrency, setNewGameCurrency] = useState("Diamonds");

  const [pkgModal, setPkgModal] = useState(false);
  const [editingPackageId, setEditingPackageId] = useState<string | null>(null);
  const [pkgGameSlug, setPkgGameSlug] = useState("");
  const [pkgName, setPkgName] = useState("");
  const [pkgAmount, setPkgAmount] = useState("");
  const [pkgPrice, setPkgPrice] = useState("1.99");

  const [slideTitle, setSlideTitle] = useState("");
  const [slideGameSlug, setSlideGameSlug] = useState("");
  const [slideImageUrl, setSlideImageUrl] = useState("");
  const [uploadingBanner, setUploadingBanner] = useState(false);

  const [settingsDraft, setSettingsDraft] = useState<Partial<DashboardResponse["settings"]>>({});
  const [saving, setSaving] = useState(false);

  const loadDash = () => {
    setLoading(true);
    apiFetch<DashboardResponse>("/api/admin/dashboard?include_supplier=false")
      .then((res) => {
        setDash(res);
        setError("");
      })
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  };

  const saveDashboardChange = async (path: string, body: object, message: string, reset?: () => void) => {
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await apiFetch(path, { method: "PATCH", body: JSON.stringify(body) });
      const next = await apiFetch<DashboardResponse>("/api/admin/dashboard?include_supplier=false");
      setDash(next);
      reset?.();
      setNotice(message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  useEffect(() => {
    if (user?.role === "admin") loadDash();
  }, [user?.role]);

  useEffect(() => {
    if (user?.role !== "admin" || !liveSync) return;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const result = await apiFetch<DashboardResponse>("/api/admin/dashboard?include_supplier=false", { signal: controller.signal });
        if (!controller.signal.aborted) setDash(result);
      } catch (err) {
        if (!controller.signal.aborted) setError((err as Error).message);
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(refresh, 5000);
      }
    };
    timer = setTimeout(refresh, 5000);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [user?.role, liveSync]);

  const filteredOrders = useMemo(() => {
    if (!dash) return [];
    const q = orderSearch.trim().toLowerCase();
    return dash.orders.filter((o) => {
      const stOk = orderStatus === "all" || o.status === orderStatus;
      const qOk =
        !q ||
        o.orderId.toLowerCase().includes(q) ||
        o.gameName.toLowerCase().includes(q) ||
        o.userId.toLowerCase().includes(q);
      return stOk && qOk;
    });
  }, [dash, orderSearch, orderStatus]);

  const liveChartSeries = dash?.stats.activity ?? [];
  const topGamesSeries = dash?.stats.topGames ?? [];

  const updateOrderStatus = async (orderId: string, status: string) => {
    await apiFetch(`/api/admin/orders/${orderId}/status`, {
      method: "PATCH",
      body: JSON.stringify({ status }),
    });
    setNotice(`Order ${orderId} marked as ${status}.`);
    loadDash();
  };

  const confirmBankPayment = async (order: OrderRecord) => {
    const bankReference = window.prompt(
      `Enter the bank transaction reference after verifying the USD ${order.totalUsd.toFixed(2)} payment.`,
    )?.trim();
    if (!bankReference) return;
    setError("");
    try {
      await apiFetch(`/api/orders/${order.orderId}/confirm-payment`, {
        method: "POST",
        body: JSON.stringify({ bankReference, amountCents: Math.round(order.totalUsd * 100) }),
      });
      setNotice(`Payment recorded for ${order.orderId}.`);
      await loadDash();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const toggleGameActive = async (g: GameItem) => {
    await apiFetch(`/api/admin/games/${g.slug}`, {
      method: "PATCH",
      body: JSON.stringify({ active: !(g as any).active }),
    });
    loadDash();
  };

  const handleCreateGame = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch("/api/admin/games", {
      method: "POST",
      body: JSON.stringify({
        name: newGameName,
        slug: newGameSlug || newGameName.toLowerCase().replace(/\s+/g, "-"),
        category: newGameCategory,
        currencyLabel: newGameCurrency,
      }),
    });
    setGameModal(false);
    setNewGameName("");
    setNewGameSlug("");
    setNotice("New game created.");
    loadDash();
  };

  const handleCreatePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch("/api/admin/packages", {
      method: "POST",
      body: JSON.stringify({
        gameSlug: pkgGameSlug || dash?.games[0]?.slug,
        name: pkgName,
        amountLabel: pkgAmount || pkgName,
        priceUsd: Number(pkgPrice),
      }),
    });
    setPkgModal(false);
    setPkgName("");
    setPkgAmount("");
    setNotice("New package added.");
    loadDash();
  };

  const guessG2BulkPackages = async () => {
    setSyncingG2Bulk(true);
    setError("");
    try {
      const result = await apiFetch<{ games: { game: string; matched: number; unmatched: number }[] }>(
        "/api/admin/supplier/g2bulk/sync",
        { method: "POST", body: JSON.stringify({}) },
      );
      const matched = result.games.reduce((sum, game) => sum + game.matched, 0);
      const unmatched = result.games.reduce((sum, game) => sum + game.unmatched, 0);
      setNotice(`G2Bulk matched ${matched} packages. ${unmatched} need a manual match.`);
      loadDash();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncingG2Bulk(false);
    }
  };

  const exportOrdersCsv = () => {
    const header = ["OrderID", "Game", "Package", "PlayerID", "TotalUSD", "Status", "CreatedAt"];
    const rows = filteredOrders.map((o) => [
      o.orderId,
      o.gameName,
      o.packageName,
      o.userId,
      o.totalUsd.toFixed(2),
      o.status,
      o.createdAt,
    ]);
    const csv = [header, ...rows].map((r) => r.join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "ego-topup-orders.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  if (!user) return null;

  return (
    <div className="adminShell">
      {/* Cloned Global Admin Topbar */}
      <header className="adminTopbar">
        <div className="adminTopbarInner">
          <div className="adminBrand">
            <img src="/branding/ego-logo.png" alt="EGO TOPUP" className="adminBrandLogo" />
            <div>
              <strong>EGO TOPUP</strong>
              <small>Global Admin Dashboard</small>
            </div>
          </div>

          <nav className="adminDesktopTabs" aria-label="Admin sections">
            {TABS.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.id}
                  type="button"
                  className={activeTab === t.id ? "active" : ""}
                  onClick={() => setActiveTab(t.id)}
                >
                  <Icon size={15} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </nav>

          <div style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: "8px" }}>
            <button
              type="button"
              className="btn btn-ghost"
              style={{ padding: "8px 10px" }}
              onClick={loadDash}
              title="Refresh data"
            >
              <RefreshCw size={15} />
            </button>
            <Link to="/" className="btn btn-ghost" style={{ padding: "8px 12px", fontSize: "0.8rem" }}>
              Storefront
            </Link>
            <button
              type="button"
              className="btn btn-crimson"
              style={{ padding: "8px 10px" }}
              onClick={logout}
              title="Sign out"
            >
              <LogOut size={15} />
            </button>
            <button
              type="button"
              className="adminMobileMenuBtn"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open admin menu"
            >
              <Menu size={18} />
            </button>
          </div>
        </div>
      </header>

      {/* Mobile Admin Drawer */}
      {mobileMenuOpen ? (
        <div className="vigoModalBackdrop" onClick={() => setMobileMenuOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <strong>Admin Navigation</strong>
              <button type="button" className="btn btn-ghost" style={{ padding: "6px" }} onClick={() => setMobileMenuOpen(false)}>
                <X size={16} />
              </button>
            </div>
            <div style={{ display: "grid", gap: "8px" }}>
              {TABS.map((t) => {
                const Icon = t.icon;
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`paymentChoice ${activeTab === t.id ? "selected" : ""}`}
                    style={{ display: "flex", alignItems: "center", gap: "10px" }}
                    onClick={() => {
                      setActiveTab(t.id);
                      setMobileMenuOpen(false);
                    }}
                  >
                    <Icon size={16} color="#f5c451" />
                    <span>{t.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      ) : null}

      <main className="adminMain">
        {error ? <p role="alert" style={{ color: "#fda4af" }}>{error}</p> : null}
        {notice ? (
          <div
            style={{
              marginBottom: "14px",
              padding: "10px 14px",
              borderRadius: "12px",
              background: "rgba(34,197,94,0.14)",
              border: "1px solid rgba(34,197,94,0.35)",
              color: "#86efac",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              fontSize: "0.86rem",
              fontWeight: 700,
            }}
          >
            <span>{notice}</span>
            <button type="button" onClick={() => setNotice("")} style={{ background: "transparent", border: 0, color: "inherit", cursor: "pointer" }}>
              <X size={15} />
            </button>
          </div>
        ) : null}

        {/* KPI Summary Strip */}
        <section className="adminSummaryCards">
          {[
            { label: "Total Revenue", val: dash ? `$${dash.stats.totalRevenueUsd.toFixed(2)}` : "—", sub: "Completed orders", icon: WalletCards },
            { label: "Total Orders", val: dash?.stats.totalOrders ?? "—", sub: dash ? `${dash.stats.completedOrders} delivered` : "", icon: ClipboardCheck },
            { label: "Active Games", val: dash?.stats.totalGames ?? "—", sub: "Storefront catalog", icon: Gamepad2 },
            { label: "Open Orders", val: dash?.stats.openOrders ?? "—", sub: "Awaiting payment or fulfillment", icon: TrendingUp },
          ].map((k) => {
            const Icon = k.icon;
            return (
              <article key={k.label} className="cinema-panel" style={{ padding: "16px 18px", display: "flex", alignItems: "center", gap: "14px" }}>
                <div className="packageTypeIcon" style={{ width: 44, height: 44, gridRow: "auto" }}>
                  <Icon size={20} />
                </div>
                <div>
                  <div style={{ fontSize: "0.78rem", color: "var(--color-muted-text)", fontWeight: 700 }}>{k.label}</div>
                  <div style={{ fontSize: "1.45rem", fontWeight: 900, color: "var(--color-cinema-gold)" }}>{k.val}</div>
                  <div style={{ fontSize: "0.74rem", color: "var(--color-muted-text)" }}>{k.sub}</div>
                </div>
              </article>
            );
          })}
        </section>

        {/* Live Revenue & Top Games Charts */}
        {(activeTab === "orders" || activeTab === "profit") ? (
          <section className="adminChartsGrid">
            <div className="cinema-panel" style={{ padding: "20px" }}>
              <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "10px", marginBottom: "14px" }}>
                <div>
                  <h2 style={{ margin: 0, fontSize: "1.08rem" }}>Revenue &amp; orders ? Bangkok time</h2>
                  <small style={{ color: "var(--color-muted-text)" }}>
                    {hoverIdx !== null && liveChartSeries[hoverIdx]
                      ? `${liveChartSeries[hoverIdx].label} — $${liveChartSeries[hoverIdx].revenue.toFixed(2)} (${liveChartSeries[hoverIdx].orders} orders)`
                      : "Last 24 hours ? four-hour intervals"}
                  </small>
                </div>
                <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                  {(["combo", "bar", "line"] as const).map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      className={`category-tab ${chartType === mode ? "active" : ""}`}
                      style={{ padding: "5px 11px", fontSize: "0.74rem", textTransform: "capitalize" }}
                      onClick={() => setChartType(mode)}
                    >
                      {mode === "combo" ? "Combo" : mode === "bar" ? "Bar Graph" : "Line Graph"}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="pill-badge"
                    style={{
                      cursor: "pointer",
                      background: liveSync ? "rgba(34,197,94,0.14)" : "rgba(148,163,184,0.12)",
                      color: liveSync ? "#86efac" : "#94a3b8",
                      borderColor: liveSync ? "rgba(34,197,94,0.35)" : "rgba(148,163,184,0.25)",
                    }}
                    onClick={() => setLiveSync((v) => !v)}
                  >
                    <span className={liveSync ? "liveDot" : ""} />
                    <span>{liveSync ? "LIVE 5s" : "PAUSED"}</span>
                  </button>
                </div>
              </div>

              {liveChartSeries.length < 2 ? <p>Loading activity…</p> : (() => {
                const W = 620;
                const H = 205;
                const padX = 42;
                const padY = 22;
                const maxRev = Math.max(...liveChartSeries.map((d) => d.revenue), 10);
                const maxOrd = Math.max(...liveChartSeries.map((d) => d.orders), 5);
                const pts = liveChartSeries.map((d, i) => {
                  const x = padX + (i * (W - padX * 2)) / (liveChartSeries.length - 1);
                  const y = H - padY - (d.revenue / maxRev) * (H - padY * 2);
                  const barH = (d.orders / maxOrd) * (H - padY * 2) * 0.72;
                  const barY = H - padY - barH;
                  return { x, y, barH, barY, ...d };
                });
                const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
                const areaPath = `${linePath} L ${pts[pts.length - 1].x} ${H - padY} L ${pts[0].x} ${H - padY} Z`;

                return (
                  <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", overflow: "visible" }}>
                    <defs>
                      <linearGradient id="egoChartGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#f5c451" stopOpacity="0.42" />
                        <stop offset="100%" stopColor="#f5c451" stopOpacity="0.02" />
                      </linearGradient>
                      <linearGradient id="egoBarGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#e11d48" stopOpacity="0.85" />
                        <stop offset="100%" stopColor="#e11d48" stopOpacity="0.22" />
                      </linearGradient>
                    </defs>

                    {[0, 0.25, 0.5, 0.75, 1].map((r) => {
                      const gy = H - padY - r * (H - padY * 2);
                      const val = (maxRev * r).toFixed(0);
                      return (
                        <g key={r}>
                          <line
                            x1={padX}
                            y1={gy}
                            x2={W - padX}
                            y2={gy}
                            stroke="rgba(148,163,184,0.12)"
                            strokeDasharray="4 4"
                          />
                          <text x={padX - 8} y={gy + 4} textAnchor="end" fontSize="10" fill="#64748b">
                            ${val}
                          </text>
                        </g>
                      );
                    })}

                    {(chartType === "combo" || chartType === "bar") ? (
                      pts.map((p, i) => (
                        <rect
                          key={`bar-${p.label}`}
                          x={p.x - 14}
                          y={p.barY}
                          width={28}
                          height={Math.max(4, p.barH)}
                          rx={6}
                          fill={hoverIdx === i ? "#fb7185" : "url(#egoBarGrad)"}
                          onMouseEnter={() => setHoverIdx(i)}
                          onMouseLeave={() => setHoverIdx(null)}
                          style={{ cursor: "pointer", transition: "all 0.2s ease" }}
                        />
                      ))
                    ) : null}

                    {(chartType === "combo" || chartType === "line") ? (
                      <>
                        <path d={areaPath} fill="url(#egoChartGrad)" />
                        <path d={linePath} fill="none" stroke="#f5c451" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" />
                      </>
                    ) : null}

                    {pts.map((p, i) => (
                      <g
                        key={p.label}
                        onMouseEnter={() => setHoverIdx(i)}
                        onMouseLeave={() => setHoverIdx(null)}
                        style={{ cursor: "pointer" }}
                      >
                        {(chartType === "combo" || chartType === "line") ? (
                          <circle
                            cx={p.x}
                            cy={p.y}
                            r={hoverIdx === i ? 6 : 4}
                            fill={hoverIdx === i ? "#e11d48" : "#f5c451"}
                            stroke="#07090f"
                            strokeWidth="2"
                          />
                        ) : null}
                        <text
                          x={p.x}
                          y={H - 3}
                          textAnchor="middle"
                          fontSize="11"
                          fill="#94a3b8"
                          fontWeight="600"
                        >
                          {p.label}
                        </text>
                      </g>
                    ))}
                  </svg>
                );
              })()}
            </div>

            <div className="cinema-panel" style={{ padding: "20px" }}>
              <h2 style={{ margin: "0 0 14px", fontSize: "1.08rem" }}>Top games by completed sales</h2>
              <div style={{ display: "grid", gap: "14px" }}>
                {(() => {
                  if (!topGamesSeries.length) return <p>{dash ? "No completed sales yet." : "Loading sales?"}</p>;
                  const maxGameRev = Math.max(...topGamesSeries.map((g) => g.revenue), 0.01);
                  return topGamesSeries.map((g) => {
                    const pct = Math.round((g.revenue / maxGameRev) * 100);
                    return (
                      <div key={g.name}>
                        <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.84rem", marginBottom: "5px" }}>
                          <span style={{ fontWeight: 700 }}>{g.name}</span>
                          <span style={{ color: "var(--color-cinema-gold)", fontWeight: 800 }}>
                            ${g.revenue.toFixed(2)} ({g.count})
                          </span>
                        </div>
                        <div style={{ height: 8, borderRadius: 999, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                          <div
                            style={{
                              width: `${pct}%`,
                              height: "100%",
                              borderRadius: 999,
                              background: "linear-gradient(90deg, var(--color-cinema-gold), var(--color-cinema-crimson))",
                              transition: "width 0.35s ease",
                            }}
                          />
                        </div>
                      </div>
                    );
                  });
                })()}
              </div>
            </div>
          </section>
        ) : null}

        {/* TAB 1: ORDERS */}
        {activeTab === "orders" ? (
          <section className="cinema-panel" style={{ padding: "20px" }}>
            <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "12px", marginBottom: "14px" }}>
              <h2 style={{ margin: 0, fontSize: "1.15rem" }}>Orders Management</h2>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "8px" }}>
                <button type="button" className="btn btn-ghost" style={{ padding: "8px 12px" }} onClick={exportOrdersCsv}>
                  <FileSpreadsheet size={15} />
                  <span>Export CSV</span>
                </button>
                <button type="button" className="btn btn-ghost" style={{ padding: "8px 12px" }} onClick={() => window.print()}>
                  <Printer size={15} />
                  <span>Print</span>
                </button>
              </div>
            </div>

            <div className="orderToolbar">
              <div className="search-input-wrap" style={{ flex: "1 1 240px" }}>
                <Search size={16} style={{ position: "absolute", left: "14px", color: "var(--color-muted-text)" }} />
                <input
                  type="text"
                  className="search-input"
                  placeholder="Search order ID, game, or player ID..."
                  value={orderSearch}
                  onChange={(e) => setOrderSearch(e.target.value)}
                />
              </div>
              <select
                className="field-input"
                style={{ width: "auto", minWidth: "160px" }}
                value={orderStatus}
                onChange={(e) => setOrderStatus(e.target.value)}
              >
                <option value="all">All Statuses</option>
                <option value="completed">Completed</option>
                <option value="pending_payment">Pending Payment</option>
                <option value="pending_fulfillment">Pending Fulfillment</option>
                <option value="failed">Failed</option>
              </select>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Order ID</th>
                    <th>Game &amp; Package</th>
                    <th>Player ID</th>
                    <th>Total</th>
                    <th>Status</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && !dash ? (
                    <tr><td colSpan={6}>Loading orders...</td></tr>
                  ) : filteredOrders.length === 0 ? (
                    <tr><td colSpan={6} style={{ color: "var(--color-muted-text)" }}>No orders found.</td></tr>
                  ) : (
                    filteredOrders.map((o) => (
                      <tr key={o.orderId}>
                        <td style={{ fontWeight: 700 }}>{o.orderId}</td>
                        <td>
                          <div>{o.gameName}</div>
                          <small style={{ color: "var(--color-muted-text)" }}>{o.packageName}</small>
                        </td>
                        <td>{o.userId}</td>
                        <td style={{ fontWeight: 800, color: "var(--color-cinema-gold)" }}>${o.totalUsd.toFixed(2)}</td>
                        <td>
                          <span className="pill-badge" style={{ textTransform: "capitalize" }}>
                            {o.status.replaceAll("_", " ")}
                          </span>
                          {o.fulfillmentIssue && (
                            <div>{o.fulfillmentIssue.replaceAll("_", " ")}</div>
                          )}
                          {o.paymentIssue && <div>{o.paymentIssue.replaceAll("_", " ")}</div>}
                        </td>
                        <td>
                          {o.managedByWebBuilder && o.status === "pending_payment" && o.paymentProvider !== "khqrpay" ? (
                            <button type="button" className="btn btn-gold" onClick={() => confirmBankPayment(o)}>
                              Record verified payment
                            </button>
                          ) : !o.managedByWebBuilder && o.status !== "completed" ? (
                            <button
                              type="button"
                              className="btn btn-gold"
                              style={{ padding: "6px 10px", fontSize: "0.78rem" }}
                              onClick={() => updateOrderStatus(o.orderId, "completed")}
                            >
                              <CheckCircle2 size={14} />
                              <span>Deliver</span>
                            </button>
                          ) : o.status === "completed" ? (
                            <span style={{ color: "#86efac", fontWeight: 700, fontSize: "0.82rem" }}>Delivered</span>
                          ) : null}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {/* TAB 2: PROFIT & WALLET */}
        {activeTab === "profit" ? (
          <section className="cinema-panel" style={{ padding: "22px" }}>
            <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Sales, Wallet &amp; Suppliers</h2>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(220px, 1fr))", gap: "14px" }}>
              <div className="cinema-panel" style={{ padding: "16px", background: "rgba(9,12,20,0.7)" }}>
                <div style={{ fontSize: "0.8rem", color: "var(--color-muted-text)" }}>Completed sales</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 900, color: "var(--color-cinema-gold)" }}>
                  {dash ? `$${dash.stats.totalRevenueUsd.toFixed(2)}` : "—"}
                </div>
              </div>
              <SupplierBalanceCard name="WebBuilder Supplier" supplier="webbuilder" live={liveSync} />
              <SupplierBalanceCard name="G2Bulk Supplier" supplier="g2bulk" live={liveSync} />
            </div>
          </section>
        ) : null}

        {/* TAB 3: GAMES */}
        {activeTab === "games" ? (
          <section className="cinema-panel" style={{ padding: "20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <h2 style={{ margin: 0, fontSize: "1.15rem" }}>Games Catalog ({dash?.games.length || 0})</h2>
              <button type="button" className="btn btn-gold" onClick={() => setGameModal(true)}>
                <Plus size={16} />
                <span>Add Game</span>
              </button>
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Currency</th>
                    <th>Packages</th>
                    <th>Min Price</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(dash?.games || []).map((g) => (
                    <tr key={g.slug}>
                      <td style={{ fontWeight: 700 }}>{g.name}</td>
                      <td>{g.category}</td>
                      <td>{g.currencyLabel}</td>
                      <td>{g.packageCount}</td>
                      <td style={{ color: "var(--color-cinema-gold)", fontWeight: 700 }}>${g.lowestPrice.toFixed(2)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ padding: "5px 10px", fontSize: "0.78rem" }}
                          onClick={() => toggleGameActive(g)}
                        >
                          {(g as any).active !== false ? "Active" : "Hidden"}
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {/* TAB 4: PACKAGES */}
        {activeTab === "packages" ? (
          <section className="cinema-panel" style={{ padding: "20px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
              <h2 style={{ margin: 0, fontSize: "1.15rem" }}>Packages Manager</h2>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <button type="button" className="btn btn-ghost" onClick={guessG2BulkPackages} disabled={syncingG2Bulk}>
                  <RefreshCw size={16} className={syncingG2Bulk ? "spin" : ""} />
                  <span>{syncingG2Bulk ? "Checking G2Bulk…" : "Guess G2Bulk packages"}</span>
                </button>
                <button type="button" className="btn btn-gold" onClick={() => setPkgModal(true)}>
                  <Plus size={16} />
                  <span>Add Package</span>
                </button>
              </div>
            </div>
            {!dash?.packages.length ? <p>{dash ? "No packages yet." : "Loading packages…"}</p> : (
              <div style={{ overflowX: "auto" }}>
                <table className="adminTable">
                  <thead><tr><th>Package</th><th>Game</th><th>Price</th><th>Status</th><th>Actions</th></tr></thead>
                  <tbody>{dash.packages.map((pkg) => (
                    <tr key={pkg._id}>
                      <td>{pkg.name}</td><td>{dash.games.find((game) => game.slug === pkg.gameSlug)?.name ?? pkg.gameSlug}</td>
                      <td>${pkg.priceUsd.toFixed(2)}</td>
                      <td>{pkg.active === false ? "Hidden" : pkg.inStock === false ? "Out of stock" : "Active"}</td>
                      <td><button type="button" className="btn btn-ghost" aria-label={`Edit ${pkg.name}`}
                        onClick={() => setEditingPackageId(pkg._id)}>Edit</button></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            )}
          </section>
        ) : null}

        {editingPackageId && (
          <PackageEditor key={editingPackageId} id={editingPackageId} onClose={() => setEditingPackageId(null)}
            onSaved={() => {
              setEditingPackageId(null);
              setNotice("Package saved.");
              loadDash();
            }} />
        )}

        {/* TAB 5: SLIDES (DYNAMIC BANNER UPLOAD) */}
        {activeTab === "slides" ? (
          <section className="cinema-panel" style={{ padding: "20px" }}>
            <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Hero Slides &amp; Dynamic Banner Upload</h2>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!slideImageUrl) {
                  setError("Please upload or enter a banner image URL first.");
                  return;
                }
                await apiFetch("/api/admin/slides", {
                  method: "POST",
                  body: JSON.stringify({
                    title: slideTitle || "EGO TOPUP Promo",
                    gameSlug: slideGameSlug || dash?.games[0]?.slug,
                    imageUrl: slideImageUrl,
                    active: true,
                  }),
                });
                setSlideTitle("");
                setSlideImageUrl("");
                setNotice("Banner slide published to Home Page!");
                loadDash();
              }}
              style={{
                display: "grid",
                gap: "12px",
                padding: "16px",
                borderRadius: "16px",
                background: "rgba(9,12,20,0.65)",
                border: "1px solid var(--color-border-subtle)",
                marginBottom: "18px",
              }}
            >
              <div className="formRowTwoCol">
                <div>
                  <label className="field-label">Banner Title</label>
                  <input
                    className="field-input"
                    placeholder="e.g. MLBB Season Promo"
                    value={slideTitle}
                    onChange={(e) => setSlideTitle(e.target.value)}
                  />
                </div>
                <div>
                  <label className="field-label">Target Game Slug (Optional)</label>
                  <input
                    className="field-input"
                    placeholder="mobile-legends"
                    value={slideGameSlug || dash?.games[0]?.slug || ""}
                    onChange={(e) => setSlideGameSlug(e.target.value)}
                  />
                </div>
              </div>

              <div style={{ display: "flex", flexWrap: "wrap", gap: "10px", alignItems: "center" }}>
                <label className="btn btn-ghost" style={{ cursor: "pointer" }}>
                  <Upload size={15} />
                  <span>{uploadingBanner ? "Uploading..." : "Upload Banner Image (JPG/PNG/WebP)"}</span>
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    hidden
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      e.target.value = "";
                      if (!file) return;
                      setUploadingBanner(true);
                      try {
                        const fd = new FormData();
                        fd.append("file", file);
                        const tok = getStoredToken();
                        const res = await fetch("/api/admin/uploads/banner", {
                          method: "POST",
                          headers: tok ? { Authorization: `Bearer ${tok}` } : {},
                          body: fd,
                        });
                        const data = await res.json();
                        if (!res.ok) throw new Error(data.detail || "Upload failed");
                        setSlideImageUrl(data.url);
                        setNotice("Banner uploaded! Click 'Publish Slide' to add it to the storefront.");
                      } catch (err: any) {
                        setError(err.message);
                      } finally {
                        setUploadingBanner(false);
                      }
                    }}
                  />
                </label>

                <input
                  className="field-input"
                  style={{ flex: "1 1 240px" }}
                  placeholder="Or paste banner URL (/uploads/banners/...)"
                  value={slideImageUrl}
                  onChange={(e) => setSlideImageUrl(e.target.value)}
                />

                <button type="submit" className="btn btn-gold" disabled={uploadingBanner || !slideImageUrl}>
                  <Plus size={15} />
                  <span>Publish Slide</span>
                </button>
              </div>

              {slideImageUrl ? (
                <div style={{ borderRadius: "14px", overflow: "hidden", border: "1px solid var(--color-border)", maxHeight: "180px" }}>
                  <img src={slideImageUrl} alt="Banner preview" style={{ width: "100%", height: "180px", objectFit: "cover", display: "block" }} />
                </div>
              ) : null}
            </form>

            <div style={{ display: "grid", gap: "10px" }}>
              {(dash?.slides || []).map((s) => (
                <div
                  key={s.id}
                  className="paymentChoice"
                  style={{ display: "flex", flexWrap: "wrap", justifyContent: "space-between", alignItems: "center", gap: "12px" }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                    {s.imageUrl ? (
                      <img src={s.imageUrl} alt={s.title} style={{ width: 96, height: 42, objectFit: "cover", borderRadius: 8 }} />
                    ) : null}
                    <div>
                      <strong>{s.title || "Storefront Banner"}</strong>
                      <div style={{ fontSize: "0.75rem", color: "var(--color-muted-text)" }}>{s.imageUrl}</div>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                      onClick={async () => {
                        await apiFetch(`/api/admin/slides/${s.id}`, {
                          method: "PATCH",
                          body: JSON.stringify({ active: !(s as any).active }),
                        });
                        loadDash();
                      }}
                    >
                      {(s as any).active !== false ? "Active" : "Disabled"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-crimson"
                      style={{ padding: "6px 10px" }}
                      onClick={async () => {
                        await apiFetch(`/api/admin/slides/${s.id}`, { method: "DELETE" });
                        loadDash();
                      }}
                      title="Delete slide"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* TAB 6: EVENTS */}
        {activeTab === "events" ? (
          <section className="cinema-panel" style={{ padding: "20px" }}>
            <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Promotional Events &amp; Codes</h2>
            <div style={{ display: "grid", gap: "10px" }}>
              {dash?.promos.length === 0 && <p>No promo codes yet.</p>}
              {dash?.promos.map((ev) => (
                <div key={ev.code} className="paymentChoice" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div>
                    <strong>{ev.description || ev.code}</strong>
                    <div style={{ fontSize: "0.78rem", color: "var(--color-cinema-gold)" }}>{ev.code} · {ev.discountPercent}% off</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-ghost"
                    style={{ padding: "6px 12px", fontSize: "0.8rem" }}
                    disabled={saving}
                    onClick={() => void saveDashboardChange(
                      `/api/admin/promos/${encodeURIComponent(ev.code)}`, { active: !ev.active }, "Promo status saved.",
                    )}
                  >
                    {ev.active ? "Live" : "Paused"}
                  </button>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* TAB 7: USERS */}
        {activeTab === "users" ? (
          <section className="cinema-panel" style={{ padding: "20px" }}>
            <h2 style={{ margin: 0, fontSize: "1.15rem", marginBottom: "12px" }}>Recent admin and customer accounts</h2>
            <div style={{ overflowX: "auto" }}>
              <table className="adminTable">
                <thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
                <tbody>{dash?.users.map((account) => (
                  <tr key={account._id}><td>{account.name}</td><td>{account.email}</td><td>{account.role}</td></tr>
                ))}</tbody>
              </table>
              {dash?.users.length === 0 && <p>No accounts yet.</p>}
            </div>
          </section>
        ) : null}

        {/* TAB 8: TELEGRAM */}
        {activeTab === "telegram" ? (
          <section className="cinema-panel" style={{ padding: "20px", maxWidth: "560px" }}>
            <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Telegram support</h2>
            <div style={{ display: "grid", gap: "14px" }}>
              <div>
                <label className="field-label">Support Telegram link</label>
                <input
                  type="text"
                  className="field-input"
                  value={settingsDraft.telegramUrl ?? dash?.settings.telegramUrl ?? ""}
                  onChange={(e) => setSettingsDraft((draft) => ({ ...draft, telegramUrl: e.target.value }))}
                />
              </div>
              <button type="button" className="btn btn-gold" disabled={saving || settingsDraft.telegramUrl === undefined}
                onClick={() => void saveDashboardChange("/api/admin/storefront/settings", { telegramUrl: settingsDraft.telegramUrl },
                  "Telegram link saved.", () => setSettingsDraft(({ telegramUrl: _, ...rest }) => rest))}>
                <Save size={16} />
                <span>Save Telegram link</span>
              </button>
            </div>
          </section>
        ) : null}

        {/* TAB 9: SETTINGS */}
        {activeTab === "settings" ? (
          <section className="cinema-panel" style={{ padding: "20px", maxWidth: "560px" }}>
            <h2 style={{ margin: "0 0 14px", fontSize: "1.15rem" }}>Storefront Settings</h2>
            <div style={{ display: "grid", gap: "12px", marginBottom: "16px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.9rem" }}>
                <input type="checkbox" disabled={!dash || saving} checked={settingsDraft.khqrEnabled ?? dash?.settings.khqrEnabled ?? false}
                  onChange={(e) => setSettingsDraft((draft) => ({ ...draft, khqrEnabled: e.target.checked }))} />
                <span>Accept new ABA KHQR orders</span>
              </label>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "0.9rem" }}>
                <input type="checkbox" disabled={!dash || saving} checked={settingsDraft.maintenanceMode ?? dash?.settings.maintenanceMode ?? false}
                  onChange={(e) => setSettingsDraft((draft) => ({ ...draft, maintenanceMode: e.target.checked }))} />
                <span>Maintenance Mode</span>
              </label>
            </div>
            <button type="button" className="btn btn-gold" disabled={saving || (settingsDraft.maintenanceMode === undefined && settingsDraft.khqrEnabled === undefined)}
              onClick={() => void saveDashboardChange("/api/admin/storefront/settings",
                { maintenanceMode: settingsDraft.maintenanceMode, khqrEnabled: settingsDraft.khqrEnabled },
                "Storefront settings saved.", () => setSettingsDraft(({ telegramUrl }) => ({ telegramUrl })))}>
              <Save size={16} />
              <span>Save Settings</span>
            </button>
          </section>
        ) : null}
        {activeTab === "settings" && dash?.canManageAdmins && <AdminSecuritySettings />}
      </main>

      {/* Add Game Modal */}
      {gameModal ? (
        <div className="modal-backdrop" onClick={() => setGameModal(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleCreateGame} style={{ display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0 }}>Add New Game</h3>
            <div>
              <label className="field-label">Game Name</label>
              <input className="field-input" required value={newGameName} onChange={(e) => setNewGameName(e.target.value)} />
            </div>
            <div>
              <label className="field-label">Slug</label>
              <input className="field-input" placeholder="auto-generated" value={newGameSlug} onChange={(e) => setNewGameSlug(e.target.value)} />
            </div>
            <div className="formRowTwoCol">
              <div>
                <label className="field-label">Category</label>
                <input className="field-input" value={newGameCategory} onChange={(e) => setNewGameCategory(e.target.value)} />
              </div>
              <div>
                <label className="field-label">Currency</label>
                <input className="field-input" value={newGameCurrency} onChange={(e) => setNewGameCurrency(e.target.value)} />
              </div>
            </div>
            <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setGameModal(false)}>Cancel</button>
              <button type="submit" className="btn btn-gold">Create Game</button>
            </div>
          </form>
        </div>
      ) : null}

      {/* Add Package Modal */}
      {pkgModal ? (
        <div className="modal-backdrop" onClick={() => setPkgModal(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleCreatePackage} style={{ display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0 }}>Add New Package</h3>
            <div>
              <label className="field-label">Game</label>
              <select className="field-input" value={pkgGameSlug || dash?.games[0]?.slug || ""} onChange={(e) => setPkgGameSlug(e.target.value)}>
                {(dash?.games || []).map((g) => (
                  <option key={g.slug} value={g.slug}>{g.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="field-label">Package Name</label>
              <input className="field-input" required value={pkgName} onChange={(e) => setPkgName(e.target.value)} />
            </div>
            <div className="formRowTwoCol">
              <div>
                <label className="field-label">Amount Label</label>
                <input className="field-input" value={pkgAmount} onChange={(e) => setPkgAmount(e.target.value)} />
              </div>
              <div>
                <label className="field-label">Price (USD)</label>
                <input type="number" step="0.01" className="field-input" required value={pkgPrice} onChange={(e) => setPkgPrice(e.target.value)} />
              </div>
            </div>
            <div style={{ display: "flex", gap: "10px", justifyContent: "flex-end" }}>
              <button type="button" className="btn btn-ghost" onClick={() => setPkgModal(false)}>Cancel</button>
              <button type="submit" className="btn btn-gold">Save Package</button>
            </div>
          </form>
        </div>
      ) : null}
    </div>
  );
}
