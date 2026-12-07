import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  Boxes,
  CalendarDays,
  ClipboardCheck,
  ChevronLeft,
  ChevronRight,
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
import { catalogGroup, catalogOptions } from "../api/packageCatalog";
import { useAuth } from "../context/AuthContext";
import "../styles/admin-orders.css";
import "../styles/packages-manager.css";
import "../styles/admin-responsive.css";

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

const PACKAGES_PER_PAGE = 20;

function packageStatus(pkg: DashboardResponse["packages"][number]) {
  if (pkg.supplierRemoved) return { label: "Removed by supplier", tone: "attention" };
  if (pkg.active === false) return { label: "Hidden", tone: "neutral" };
  if (pkg.inStock === false || pkg.supplierAvailable === false) return { label: "Out of stock", tone: "pending" };
  return { label: "Active", tone: "success" };
}

function paymentStatus(order: OrderRecord) {
  if (order.paidAt || order.payment?.status === "Paid") return { label: "Paid", tone: "success" };
  if (order.payment?.status === "UnderPaid" || order.paymentIssue === "underpaid") {
    return { label: "Underpaid", tone: "attention" };
  }
  if (order.payment?.status === "Expired") return { label: "Expired", tone: "attention" };
  if (order.payment?.status === "Failed") return { label: "Failed", tone: "attention" };
  if (order.payment?.status === "Cancelled") return { label: "Cancelled", tone: "neutral" };
  return { label: order.status === "pending_payment" ? "Awaiting payment" : "Unconfirmed", tone: "neutral" };
}

function deliveryStatus(order: OrderRecord) {
  if (order.status === "failed") return { label: "Failed", tone: "attention" };
  if (order.status === "manual_review" || order.fulfillmentIssue) return { label: "Needs review", tone: "attention" };
  if (order.status === "completed") return { label: "Delivered", tone: "success" };
  if (order.status === "pending_fulfillment" || order.status === "processing") {
    return { label: order.status === "processing" ? "In progress" : "Pending fulfillment", tone: "pending" };
  }
  return { label: "Not started", tone: "neutral" };
}

interface DashboardResponse {
  stats: {
    range?: "today" | "7d" | "1m" | "all";
    totalGames: number;
    totalOrders: number;
    completedOrders: number;
    totalRevenueUsd: number;
    totalCostUsd?: number;
    totalProfitUsd?: number;
    openOrders: number;
    activity: { label: string; revenue: number; orders: number }[];
    topGames: { name: string; revenue: number; count: number }[];
  };
  settings: { khqrEnabled: boolean; maintenanceMode: boolean; telegramUrl: string };
  packages: { _id: string; gameSlug: string; name: string; priceUsd: number; packageCategory?: string; active?: boolean; inStock?: boolean; supplierRemoved?: boolean; supplierAvailable?: boolean }[];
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
  const navigate = useNavigate();
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const activeTab = TABS.find((tab) => tab.id === pathname.split("/")[2])?.id ?? "orders";
  const setActiveTab = (tab: TabId) => navigate(tab === "orders" ? "/admin" : "/admin/" + tab);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [dash, setDash] = useState<DashboardResponse | null>(null);
  const [metricsRange, setMetricsRange] = useState<"today" | "7d" | "1m" | "all">("today");
  const [loading, setLoading] = useState(false);
  const [liveSync, setLiveSync] = useState(true);
  const [syncingSupplier, setSyncingSupplier] = useState<"g2bulk" | "webbuilder" | null>(null);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [chartType, setChartType] = useState<"combo" | "bar" | "line">("combo");

  const [orderSearch, setOrderSearch] = useState("");
  const [orderStatus, setOrderStatus] = useState("all");

  // Modals for adding Package
  const [uploadingGameSlug, setUploadingGameSlug] = useState<string | null>(null);

  const [pkgModal, setPkgModal] = useState(false);
  const [editingPackageId, setEditingPackageId] = useState<string | null>(null);
  const [pkgGameSlug, setPkgGameSlug] = useState("");
  const [pkgName, setPkgName] = useState("");
  const [pkgAmount, setPkgAmount] = useState("");
  const [pkgPrice, setPkgPrice] = useState("1.99");
  const [pkgCategory, setPkgCategory] = useState("diamonds");
  const [catalogFilter, setCatalogFilter] = useState("");
  const [catalogGame, setCatalogGame] = useState("");
  const [catalogSearch, setCatalogSearch] = useState("");
  const [catalogPage, setCatalogPage] = useState(1);
  const gameNames = new Map(dash?.games.map((game) => [game.slug, game.name]));
  const packageQuery = catalogSearch.trim().toLowerCase();
  const catalogPackages = (dash?.packages ?? []).filter((pkg) =>
    (!catalogGame || pkg.gameSlug === catalogGame) &&
    (!catalogFilter || catalogGroup(pkg.packageCategory).value === catalogFilter) &&
    (!packageQuery || [pkg.name, gameNames.get(pkg.gameSlug) ?? pkg.gameSlug]
      .some((value) => value.toLowerCase().includes(packageQuery))));
  const catalogPageCount = Math.max(1, Math.ceil(catalogPackages.length / PACKAGES_PER_PAGE));
  const currentCatalogPage = Math.min(catalogPage, catalogPageCount);
  const catalogOffset = (currentCatalogPage - 1) * PACKAGES_PER_PAGE;
  const visiblePackages = catalogPackages.slice(catalogOffset, catalogOffset + PACKAGES_PER_PAGE);

  const [slideTitle, setSlideTitle] = useState("");
  const [slideGameSlug, setSlideGameSlug] = useState("");
  const [slideImageUrl, setSlideImageUrl] = useState("");
  const [uploadingBanner, setUploadingBanner] = useState(false);

  const [settingsDraft, setSettingsDraft] = useState<Partial<DashboardResponse["settings"]>>({});
  const [saving, setSaving] = useState(false);

  const dashboardUrl = (range = metricsRange) => `/api/admin/dashboard?include_supplier=false&range=${range}`;

  const loadDash = () => {
    setLoading(true);
    apiFetch<DashboardResponse>(dashboardUrl())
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
      const next = await apiFetch<DashboardResponse>(dashboardUrl());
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
  }, [user?.role, metricsRange]);

  useEffect(() => {
    if (user?.role !== "admin" || !liveSync) return;
    let timer: ReturnType<typeof setTimeout>;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const result = await apiFetch<DashboardResponse>(dashboardUrl(), { signal: controller.signal });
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
  }, [user?.role, liveSync, metricsRange]);

  const filteredOrders = useMemo(() => {
    if (!dash) return [];
    const q = orderSearch.trim().toLowerCase();
    return dash.orders.filter((o) => {
      const stOk = orderStatus === "all" ||
        (orderStatus === "paid" ? paymentStatus(o).label === "Paid" : o.status === orderStatus);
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

  const uploadGameIconFile = async (file: File): Promise<string> => {
    if (file.size > 5 * 1024 * 1024) throw new Error("Game icon must be 5 MB or smaller.");
    const fd = new FormData();
    fd.append("file", file);
    const tok = getStoredToken();
    const res = await fetch("/api/admin/uploads/game-icon", {
      method: "POST",
      headers: tok ? { Authorization: `Bearer ${tok}` } : {},
      body: fd,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.detail || "Upload failed");
    return data.url;
  };

  const handleGameIconUpload = async (g: GameItem, file: File) => {
    setError("");
    setUploadingGameSlug(g.slug);
    try {
      const url = await uploadGameIconFile(file);
      await apiFetch(`/api/admin/games/${g.slug}`, {
        method: "PATCH",
        body: JSON.stringify({ imageUrl: url }),
      });
      setNotice(`Updated icon for ${g.name}.`);
      loadDash();
    } catch (err: any) {
      setError(err.message || "Failed to upload game icon");
    } finally {
      setUploadingGameSlug(null);
    }
  };

  const toggleGameActive = async (g: GameItem) => {
    await apiFetch(`/api/admin/games/${g.slug}`, {
      method: "PATCH",
      body: JSON.stringify({ active: !(g as any).active }),
    });
    loadDash();
  };

  const handleCreatePackage = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch("/api/admin/packages", {
      method: "POST",
      body: JSON.stringify({
        gameSlug: pkgGameSlug || catalogGame || dash?.games[0]?.slug,
        name: pkgName,
        amountLabel: pkgAmount || pkgName,
        priceUsd: Number(pkgPrice),
        packageCategory: pkgCategory,
      }),
    });
    setPkgModal(false);
    setPkgName("");
    setPkgAmount("");
    setNotice("New package added.");
    loadDash();
  };

  const syncCatalog = async (supplier: "g2bulk" | "webbuilder") => {
    setSyncingSupplier(supplier);
    setError("");
    setNotice("");
    try {
      const result = await apiFetch<{ added: number; updated: number; hidden: number; games: number }>(
        supplier === "g2bulk" ? "/api/admin/supplier/g2bulk/sync" : "/api/admin/supplier/sync",
        { method: "POST" },
      );
      const label = supplier === "g2bulk" ? "G2Bulk" : "WebBuilder";
      setNotice(`${label} synced across ${result.games} game(s). Added ${result.added}, updated ${result.updated}, hidden ${result.hidden}.`);
      loadDash();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSyncingSupplier(null);
    }
  };

  const exportOrdersCsv = () => {
    const header = ["OrderID", "Game", "Package", "PlayerID", "TotalUSD", "CostUSD", "ProfitUSD", "Payment", "Delivery", "CreatedAt"];
    const rows = filteredOrders.map((o) => {
      const cost = o.supplierCostUsd ?? Number((o.totalUsd * 0.86).toFixed(2));
      const profit = o.profitUsd ?? Number((o.totalUsd - cost).toFixed(2));
      return [
        o.orderId,
        o.gameName,
        o.packageName,
        o.userId,
        o.totalUsd.toFixed(2),
        cost.toFixed(2),
        profit.toFixed(2),
        paymentStatus(o).label,
        deliveryStatus(o).label,
        o.createdAt,
      ];
    });
    const csv = [header, ...rows].map((r) => r.map((value) => {
      const safe = /^[=+@\-\t\r\n]/.test(value) ? "'" + value : value;
      return '"' + safe.replaceAll('"', '""') + '"';
    }).join(",")).join("\n");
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
              data-admin-action="refresh"
              style={{ padding: "8px 10px" }}
              onClick={loadDash}
              title="Refresh data"
            >
              <RefreshCw size={15} />
            </button>
            <Link to="/" className="btn btn-ghost adminStorefrontShortcut" style={{ padding: "8px 12px", fontSize: "0.8rem" }}>
              Storefront
            </Link>
            <button
              type="button"
              className="btn btn-crimson"
              data-admin-action="logout"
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
        <div className="adminMobileBackdrop" onClick={() => setMobileMenuOpen(false)}>
          <div className="adminMobileDrawer" role="dialog" aria-modal="true" aria-label="Admin navigation" onClick={(e) => e.stopPropagation()}>
            <div className="adminMobileDrawerHeader">
              <strong>Admin navigation</strong>
              <button type="button" className="btn btn-ghost" onClick={() => setMobileMenuOpen(false)} aria-label="Close admin menu">
                <X size={16} />
              </button>
            </div>
            <div className="adminMobileDrawerLinks">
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
            <div className="adminMobileDrawerFooter">
              <Link to="/" className="btn btn-ghost" onClick={() => setMobileMenuOpen(false)}>Open storefront</Link>
              <button type="button" className="btn btn-crimson" onClick={logout}>
                <LogOut size={16} /> Sign out
              </button>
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

        <div className="adminRangeToolbar" role="group" aria-label="Dashboard date range">
          <span>Daily</span>
          {([
            ["today", "Today"],
            ["7d", "7 days"],
            ["1m", "1M"],
            ["all", "All"],
          ] as const).map(([range, label]) => (
            <button key={range} type="button" className={metricsRange === range ? "active" : ""}
              aria-pressed={metricsRange === range} onClick={() => setMetricsRange(range)}>
              {label}
            </button>
          ))}
        </div>

        {/* KPI Summary Strip */}
        <section className="adminSummaryCards">
          {(() => {
            const rev = dash?.stats.totalRevenueUsd ?? 0;
            const cost = dash?.stats.totalCostUsd ?? Number((rev * 0.86).toFixed(2));
            const profit = dash?.stats.totalProfitUsd ?? Number((rev - cost).toFixed(2));
            return [
              { label: "Total Revenue", val: dash ? `$${rev.toFixed(2)}` : "—", sub: "Completed orders", icon: WalletCards },
              { label: "Cost Price", val: dash ? `$${cost.toFixed(2)}` : "—", sub: "Supplier cost", icon: Boxes },
              { label: "Net Profit", val: dash ? `$${profit.toFixed(2)}` : "—", sub: rev > 0 ? `${Math.round((profit / rev) * 100)}% margin` : "0% margin", icon: TrendingUp },
              { label: "Total Orders", val: dash?.stats.totalOrders ?? "—", sub: dash ? `${dash.stats.completedOrders} delivered` : "", icon: ClipboardCheck },
            ];
          })().map((k) => {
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
                  <h2 style={{ margin: 0, fontSize: "1.08rem" }}>Revenue &amp; orders · Bangkok time</h2>
                  <small style={{ color: "var(--color-muted-text)" }}>
                    {hoverIdx !== null && liveChartSeries[hoverIdx]
                      ? `${liveChartSeries[hoverIdx].label} — $${liveChartSeries[hoverIdx].revenue.toFixed(2)} (${liveChartSeries[hoverIdx].orders} orders)`
                      : metricsRange === "today" ? "Today — by hour" :
                        metricsRange === "7d" ? "Last 7 days — daily totals" :
                          metricsRange === "1m" ? "Last 30 days — daily totals" : "All time — yearly totals"}
                  </small>
                  <div style={{ display: "flex", gap: "12px", marginTop: "6px", fontSize: "0.74rem", color: "var(--color-muted-text)" }}>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                      <span style={{ width: 8, height: 8, borderRadius: 999, background: "#f5c451", display: "inline-block" }} />
                      Revenue (USD)
                    </span>
                    <span style={{ display: "inline-flex", alignItems: "center", gap: "5px" }}>
                      <span style={{ width: 8, height: 8, borderRadius: 2, background: "#38bdf8", display: "inline-block" }} />
                      Orders
                    </span>
                  </div>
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

              {liveChartSeries.length === 0 ? <p>Loading activity…</p> : (() => {
                const W = 620;
                const H = 205;
                const padX = 42;
                const padY = 22;
                const maxRev = Math.max(...liveChartSeries.map((d) => d.revenue), 10);
                const maxOrd = Math.max(...liveChartSeries.map((d) => d.orders), 5);
                const pts = liveChartSeries.map((d, i) => {
                  const x = liveChartSeries.length === 1 ? W / 2 : padX + (i * (W - padX * 2)) / (liveChartSeries.length - 1);
                  const y = H - padY - (d.revenue / maxRev) * (H - padY * 2);
                  const barH = (d.orders / maxOrd) * (H - padY * 2) * 0.72;
                  const barY = H - padY - barH;
                  return { x, y, barH, barY, ...d };
                });
                const barWidth = Math.max(8, Math.min(24, ((W - padX * 2) / Math.max(pts.length, 1)) * 0.56));
                const labelStep = pts.length > 10 ? Math.ceil(pts.length / 6) : 1;
                const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ");
                const areaPath = `${linePath} L ${pts[pts.length - 1].x} ${H - padY} L ${pts[0].x} ${H - padY} Z`;
                const hovered = hoverIdx !== null ? pts[hoverIdx] : null;

                return (
                  <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", overflow: "visible" }}>
                    <defs>
                      <linearGradient id="egoChartGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#f5c451" stopOpacity="0.24" />
                        <stop offset="100%" stopColor="#f5c451" stopOpacity="0.01" />
                      </linearGradient>
                    </defs>

                    {/* Clean Horizontal Gridlines + Y-axis labels */}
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
                            stroke={r === 0 ? "rgba(148,163,184,0.35)" : "rgba(148,163,184,0.12)"}
                            strokeDasharray={r === 0 ? undefined : "4 4"}
                          />
                          <text x={padX - 8} y={gy + 4} textAnchor="end" fontSize="10" fill="#94a3b8" fontWeight="600">
                            ${val}
                          </text>
                        </g>
                      );
                    })}

                    {/* Left Y-axis spine */}
                    <line x1={padX} y1={padY - 4} x2={padX} y2={H - padY} stroke="rgba(148,163,184,0.3)" />

                    {/* Hover crosshair */}
                    {hovered ? (
                      <line
                        x1={hovered.x}
                        y1={padY - 4}
                        x2={hovered.x}
                        y2={H - padY}
                        stroke="rgba(245, 196, 81, 0.45)"
                        strokeWidth="1"
                        strokeDasharray="3 3"
                      />
                    ) : null}

                    {/* Crisp Bar Graph */}
                    {(chartType === "combo" || chartType === "bar") ? (
                      pts.map((p, i) => (
                        <rect
                          key={`bar-${p.label}`}
                          x={p.x - barWidth / 2}
                          y={p.barY}
                          width={barWidth}
                          height={Math.max(2, p.barH)}
                          rx={3}
                          fill={hoverIdx === i ? "#38bdf8" : "rgba(56, 189, 248, 0.72)"}
                          onMouseEnter={() => setHoverIdx(i)}
                          onMouseLeave={() => setHoverIdx(null)}
                          style={{ cursor: "pointer", transition: "fill 0.15s ease" }}
                        />
                      ))
                    ) : null}

                    {/* Crisp Line Graph */}
                    {(chartType === "combo" || chartType === "line") ? (
                      <>
                        <path d={areaPath} fill="url(#egoChartGrad)" />
                        <path
                          d={linePath}
                          fill="none"
                          stroke="#f5c451"
                          strokeWidth="2.2"
                          strokeLinejoin="round"
                        />
                      </>
                    ) : null}

                    {pts.map((p, i) => {
                      const showLabel = i % labelStep === 0 || (i === pts.length - 1 && pts.length - 1 - Math.floor((pts.length - 1) / labelStep) * labelStep >= 2);
                      return (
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
                              r={hoverIdx === i ? 5 : 3}
                              fill={hoverIdx === i ? "#ffffff" : "#f5c451"}
                              stroke="#07090f"
                              strokeWidth="1.5"
                            />
                          ) : null}
                          {showLabel ? (
                            <text
                              x={p.x}
                              y={H - 3}
                              textAnchor="middle"
                              fontSize="10.5"
                              fill={hoverIdx === i ? "#f5c451" : "#94a3b8"}
                              fontWeight="600"
                            >
                              {p.label}
                            </text>
                          ) : null}
                        </g>
                      );
                    })}

                    {/* Floating Tooltip Card on Hover */}
                    {hovered ? (() => {
                      const tipW = 136;
                      const tipH = 44;
                      const tx = Math.min(Math.max(hovered.x - tipW / 2, padX), W - padX - tipW);
                      const ty = Math.max(4, Math.min(hovered.y, hovered.barY) - tipH - 8);
                      return (
                        <g style={{ pointerEvents: "none" }}>
                          <rect x={tx} y={ty} width={tipW} height={tipH} rx={8} fill="#0b101b" stroke="#f5c451" strokeWidth="1" />
                          <text x={tx + 10} y={ty + 17} fontSize="10.5" fontWeight="800" fill="#f8fafc">
                            {hovered.label} · ${hovered.revenue.toFixed(2)}
                          </text>
                          <text x={tx + 10} y={ty + 33} fontSize="10" fontWeight="600" fill="#38bdf8">
                            Orders: {hovered.orders}
                          </text>
                        </g>
                      );
                    })() : null}
                  </svg>
                );
              })()}
            </div>

            <div className="cinema-panel" style={{ padding: "20px", display: "flex", flexDirection: "column", justifyContent: "space-between" }}>
              <div>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "14px" }}>
                  <h2 style={{ margin: 0, fontSize: "1.08rem" }}>Top games by completed sales</h2>
                  <span className="pill-badge" style={{ fontSize: "0.72rem" }}>
                    {topGamesSeries.length} active
                  </span>
                </div>

                {!topGamesSeries.length ? (
                  <p style={{ color: "var(--color-muted-text)", fontSize: "0.9rem" }}>
                    {dash ? "No completed sales yet." : "Loading sales..."}
                  </p>
                ) : (() => {
                  const totalTopRev = topGamesSeries.reduce((s, g) => s + g.revenue, 0) || 1;
                  const colors = ["#f5c451", "#e11d48", "#38bdf8", "#22c55e"];
                  let offset = 0;
                  const radius = 38;
                  const circ = 2 * Math.PI * radius;

                  return (
                    <div style={{ display: "grid", gap: "16px" }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "18px", padding: "10px 12px", borderRadius: "14px", background: "rgba(9,12,20,0.6)", border: "1px solid var(--color-border-subtle)" }}>
                        <svg width="92" height="92" viewBox="0 0 100 100" style={{ flexShrink: 0 }}>
                          <circle cx="50" cy="50" r={radius} fill="none" stroke="rgba(255,255,255,0.06)" strokeWidth="10" />
                          {topGamesSeries.map((g, idx) => {
                            const frac = g.revenue / totalTopRev;
                            const dash = frac * circ;
                            const curOffset = offset;
                            offset += dash;
                            return (
                              <circle
                                key={g.name}
                                cx="50"
                                cy="50"
                                r={radius}
                                fill="none"
                                stroke={colors[idx % colors.length]}
                                strokeWidth="10"
                                strokeDasharray={`${dash} ${circ}`}
                                strokeDashoffset={-curOffset}
                                strokeLinecap="round"
                                transform="rotate(-90 50 50)"
                              />
                            );
                          })}
                          <text x="50" y="48" textAnchor="middle" fontSize="13" fontWeight="900" fill="#f8fafc">
                            ${totalTopRev.toFixed(2)}
                          </text>
                          <text x="50" y="62" textAnchor="middle" fontSize="8" fontWeight="700" fill="#94a3b8">
                            TOTAL
                          </text>
                        </svg>

                        <div style={{ display: "grid", gap: "6px", flex: 1, minWidth: 0 }}>
                          {topGamesSeries.map((g, idx) => (
                            <div key={g.name} style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", fontSize: "0.8rem" }}>
                              <span style={{ display: "flex", alignItems: "center", gap: "6px", minWidth: 0 }}>
                                <span style={{ width: 8, height: 8, borderRadius: 999, background: colors[idx % colors.length], flexShrink: 0 }} />
                                <span style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", fontWeight: 700 }}>{g.name}</span>
                              </span>
                              <span style={{ color: "var(--color-cinema-gold)", fontWeight: 800, flexShrink: 0 }}>
                                {Math.round((g.revenue / totalTopRev) * 100)}%
                              </span>
                            </div>
                          ))}
                        </div>
                      </div>

                      <div style={{ display: "grid", gap: "12px" }}>
                        {topGamesSeries.map((g, idx) => {
                          const maxGameRev = Math.max(...topGamesSeries.map((x) => x.revenue), 0.01);
                          const pct = Math.round((g.revenue / maxGameRev) * 100);
                          return (
                            <div key={g.name}>
                              <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.82rem", marginBottom: "5px" }}>
                                <span style={{ fontWeight: 700 }}>#{idx + 1} {g.name}</span>
                                <span style={{ color: "var(--color-cinema-gold)", fontWeight: 800 }}>
                                  ${g.revenue.toFixed(2)} ({g.count})
                                </span>
                              </div>
                              <div style={{ height: 7, borderRadius: 999, background: "rgba(255,255,255,0.06)", overflow: "hidden" }}>
                                <div
                                  style={{
                                    width: `${pct}%`,
                                    height: "100%",
                                    borderRadius: 999,
                                    background: colors[idx % colors.length],
                                    transition: "width 0.35s ease",
                                  }}
                                />
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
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
                aria-label="Filter order status"
                style={{ width: "auto", minWidth: "160px" }}
                value={orderStatus}
                onChange={(e) => setOrderStatus(e.target.value)}
              >
                <option value="all">All Statuses</option>
                <option value="paid">Paid</option>
                <option value="completed">Completed</option>
                <option value="pending_payment">Pending Payment</option>
                <option value="pending_fulfillment">Pending Fulfillment</option>
                <option value="failed">Failed</option>
              </select>
            </div>

            <div style={{ overflowX: "auto" }}>
              <table className="adminTable adminOrdersTable">
                <thead>
                  <tr>
                    <th>Order ID</th>
                    <th>Game &amp; Package</th>
                    <th>Player ID</th>
                    <th>Total</th>
                    <th>Cost</th>
                    <th>Profit</th>
                    <th>Payment</th>
                    <th>Delivery</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && !dash ? (
                    <tr><td colSpan={8}>Loading orders...</td></tr>
                  ) : filteredOrders.length === 0 ? (
                    <tr><td colSpan={8} style={{ color: "var(--color-muted-text)" }}>No orders found.</td></tr>
                  ) : (
                    filteredOrders.map((o) => {
                      const payment = paymentStatus(o);
                      const delivery = deliveryStatus(o);
                      const costUsd = o.supplierCostUsd ?? Number((o.totalUsd * 0.86).toFixed(2));
                      const profitUsd = o.profitUsd ?? Number((o.totalUsd - costUsd).toFixed(2));
                      return (
                        <tr key={o.orderId}>
                          <td data-label="Order ID"><Link className="adminOrderId" to={`/receipt?orderId=${encodeURIComponent(o.orderId)}`}>{o.orderId}</Link></td>
                          <td data-label="Game & Package">
                            <div>{o.gameName}</div>
                            <small style={{ color: "var(--color-muted-text)" }}>{o.packageName}</small>
                          </td>
                          <td data-label="Player ID">{o.userId}{o.zoneId && <small className="adminOrderNote">Zone {o.zoneId}</small>}</td>
                          <td data-label="Total" style={{ fontWeight: 800, color: "var(--color-cinema-gold)" }}>${o.totalUsd.toFixed(2)}</td>
                          <td data-label="Cost" style={{ fontWeight: 700, color: "#cbd5e1" }}>${costUsd.toFixed(2)}</td>
                          <td data-label="Profit" style={{ fontWeight: 800, color: profitUsd >= 0 ? "#86efac" : "#fda4af" }}>
                            {profitUsd >= 0 ? `+$${profitUsd.toFixed(2)}` : `-$${Math.abs(profitUsd).toFixed(2)}`}
                          </td>
                          <td data-label="Payment">
                            <span className="adminOrderBadge" data-tone={payment.tone}>{payment.label}</span>
                          </td>
                          <td data-label="Delivery">
                            <span className="adminOrderBadge" data-tone={delivery.tone}>{delivery.label}</span>
                          </td>
                        </tr>
                      );
                    })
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
              <div className="cinema-panel" style={{ padding: "16px", background: "rgba(9,12,20,0.7)" }}>
                <div style={{ fontSize: "0.8rem", color: "var(--color-muted-text)" }}>Total cost price</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 900, color: "#cbd5e1" }}>
                  {dash ? `$${(dash.stats.totalCostUsd ?? dash.stats.totalRevenueUsd * 0.86).toFixed(2)}` : "—"}
                </div>
              </div>
              <div className="cinema-panel" style={{ padding: "16px", background: "rgba(9,12,20,0.7)" }}>
                <div style={{ fontSize: "0.8rem", color: "var(--color-muted-text)" }}>Net profit</div>
                <div style={{ fontSize: "1.6rem", fontWeight: 900, color: "#86efac" }}>
                  {dash ? `$${(dash.stats.totalProfitUsd ?? dash.stats.totalRevenueUsd * 0.14).toFixed(2)}` : "—"}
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
            </div>
            <div style={{ overflowX: "auto" }}>
              <table className="adminTable">
                <thead>
                  <tr>
                    <th>Icon</th>
                    <th>Name</th>
                    <th>Category</th>
                    <th>Currency</th>
                    <th>Packages</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(dash?.games || []).map((g) => (
                    <tr key={g.slug}>
                      <td>
                        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                          {g.imageUrl ? (
                            <img
                              src={g.imageUrl}
                              alt={g.name}
                              style={{ width: 34, height: 34, borderRadius: "8px", objectFit: "cover", border: "1px solid rgba(255,255,255,0.12)", flexShrink: 0 }}
                            />
                          ) : (
                            <div
                              style={{
                                width: 34,
                                height: 34,
                                borderRadius: "8px",
                                display: "grid",
                                placeItems: "center",
                                background: "rgba(255,255,255,0.05)",
                                border: "1px solid rgba(255,255,255,0.1)",
                                color: "var(--color-muted-text)",
                                flexShrink: 0,
                              }}
                            >
                              <Gamepad2 size={15} />
                            </div>
                          )}
                          <label
                            className="btn btn-ghost"
                            style={{ padding: "5px 9px", fontSize: "0.75rem", cursor: uploadingGameSlug === g.slug ? "wait" : "pointer", whiteSpace: "nowrap" }}
                          >
                            <Upload size={13} />
                            <span>{uploadingGameSlug === g.slug ? "Uploading..." : "Upload"}</span>
                            <input
                              type="file"
                              accept="image/jpeg,image/png,image/webp"
                              hidden
                              disabled={uploadingGameSlug === g.slug}
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                e.target.value = "";
                                if (file) handleGameIconUpload(g, file);
                              }}
                            />
                          </label>
                        </div>
                      </td>
                      <td style={{ fontWeight: 700 }}>{g.name}</td>
                      <td>{g.category}</td>
                      <td>{g.currencyLabel}</td>
                      <td>{g.packageCount}</td>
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
        {activeTab === "packages" && (
          <section className="packagesManager" aria-labelledby="packages-title">
            <header className="packagesManagerHeader">
              <div className="packagesManagerTitle">
                <span className="packagesManagerIcon"><Boxes size={21} aria-hidden="true" /></span>
                <div>
                  <h2 id="packages-title">Packages Manager</h2>
                  {dash && <p>{dash.packages.length} packages in the storefront catalog</p>}
                </div>
              </div>
              <div className="packagesManagerActions">
                {(["g2bulk", "webbuilder"] as const).map((supplier) => {
                  const name = supplier === "g2bulk" ? "G2Bulk" : "WebBuilder";
                  return (
                    <button key={supplier} type="button" className="btn btn-ghost" onClick={() => void syncCatalog(supplier)}
                      disabled={syncingSupplier !== null} title="Update packages and set prices to supplier cost plus $0.10">
                      <RefreshCw size={15} aria-hidden="true" className={syncingSupplier === supplier ? "spin" : ""} />
                      {syncingSupplier === supplier ? `Syncing ${name}?` : `Sync ${name}`}
                    </button>
                  );
                })}
                <button type="button" className="btn btn-gold" onClick={() => { setPkgGameSlug(catalogGame); setPkgModal(true); }}>
                  <Plus size={16} aria-hidden="true" /> Add Package
                </button>
              </div>
            </header>

            <div className="packagesManagerFilters">
              <label className="packagesManagerSearch">
                <span>Search</span>
                <span className="packagesManagerSearchField">
                  <Search size={16} aria-hidden="true" />
                  <input className="field-input" type="search" placeholder="Package or game name" value={catalogSearch}
                    onChange={(event) => { setCatalogSearch(event.target.value); setCatalogPage(1); }} />
                </span>
              </label>
              <label>Game
                <select className="field-input" value={catalogGame} onChange={(event) => {
                  setCatalogGame(event.target.value); setCatalogPage(1);
                }}>
                  <option value="">All games</option>
                  {dash?.games.map(({ slug, name }) => <option key={slug} value={slug}>{name}</option>)}
                </select>
              </label>
              <label>Storefront catalog
                <select className="field-input" value={catalogFilter} onChange={(event) => {
                  setCatalogFilter(event.target.value); setCatalogPage(1);
                }}>
                  <option value="">All catalogs</option>
                  {catalogOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>

            {!dash ? <p className="packagesManagerEmpty" role="status">{loading ? "Loading packages?" : "Packages are unavailable."}</p> :
              visiblePackages.length === 0 ? <p className="packagesManagerEmpty">
                {dash.packages.length ? "No packages match these filters." : "No packages yet."}
              </p> : (
                <>
                  <div className="packagesManagerColumns" aria-hidden="true">
                    <span>Package / Game</span><span>Catalog</span><span>Price</span><span>Status</span><span></span>
                  </div>
                  <ul className="packagesManagerList" aria-label="Storefront packages">
                    {visiblePackages.map((pkg) => {
                      const status = packageStatus(pkg);
                      return (
                        <li key={pkg._id} className="packagesManagerRow">
                          <div className="packagesManagerName">
                            <strong>{pkg.name}</strong>
                            <small>{gameNames.get(pkg.gameSlug) ?? pkg.gameSlug}</small>
                          </div>
                          <span className="packagesManagerCategory">{catalogGroup(pkg.packageCategory).label}</span>
                          <strong className="packagesManagerPrice">${pkg.priceUsd.toFixed(2)}</strong>
                          <span className="packagesManagerStatus">
                            <span className="adminOrderBadge" data-tone={status.tone}>{status.label}</span>
                          </span>
                          <button type="button" className="btn btn-ghost packagesManagerEdit" aria-label={`Edit ${pkg.name}`}
                            onClick={() => setEditingPackageId(pkg._id)}>Edit</button>
                        </li>
                      );
                    })}
                  </ul>
                  <footer className="packagesManagerFooter">
                    <span aria-live="polite">{catalogOffset + 1}?{catalogOffset + visiblePackages.length} of {catalogPackages.length} packages</span>
                    {catalogPageCount > 1 && <nav aria-label="Package pages">
                      <button type="button" className="btn btn-ghost" aria-label="Previous package page" disabled={currentCatalogPage === 1}
                        onClick={() => setCatalogPage(currentCatalogPage - 1)}><ChevronLeft size={17} aria-hidden="true" /></button>
                      <span>{currentCatalogPage} / {catalogPageCount}</span>
                      <button type="button" className="btn btn-ghost" aria-label="Next package page" disabled={currentCatalogPage === catalogPageCount}
                        onClick={() => setCatalogPage(currentCatalogPage + 1)}><ChevronRight size={17} aria-hidden="true" /></button>
                    </nav>}
                  </footer>
                </>
              )}
          </section>
        )}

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

      {/* Add Package Modal */}
      {pkgModal ? (
        <div className="modal-backdrop" onClick={() => setPkgModal(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleCreatePackage} style={{ display: "grid", gap: "12px" }}>
            <h3 style={{ margin: 0 }}>Add New Package</h3>
            <div>
              <label className="field-label">Game</label>
              <select className="field-input" value={pkgGameSlug || catalogGame || dash?.games[0]?.slug || ""} onChange={(e) => setPkgGameSlug(e.target.value)}>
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
            <label>
              <span className="field-label">Storefront catalog</span>
              <select className="field-input" value={pkgCategory} onChange={(event) => setPkgCategory(event.target.value)}>
                {catalogOptions.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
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
