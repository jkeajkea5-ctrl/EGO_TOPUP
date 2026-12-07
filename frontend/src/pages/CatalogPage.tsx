import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import {
  ArrowDownUp,
  ArrowRight,
  BadgeCheck,
  Search,
  TrendingUp,
  Zap,
} from "lucide-react";
import type { GameItem } from "../api/client";
import { GameCoverArt } from "../components/GameCoverArt";

const SORT_MODES = [
  { value: "popular", label: "Most Popular" },
  { value: "price-asc", label: "Price Low" },
  { value: "price-desc", label: "Price High" },
  { value: "az", label: "A-Z" },
] as const;

export function CatalogPage({ games }: { games: GameItem[] }) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("All");
  const [sortIdx, setSortIdx] = useState(0);

  const currentSort = SORT_MODES[sortIdx];

  const categories = useMemo(
    () => ["All", ...Array.from(new Set(games.map((g) => g.category)))],
    [games]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = games.filter((g) => {
      const catOk = category === "All" || g.category === category;
      const qOk =
        !q ||
        g.name.toLowerCase().includes(q) ||
        g.category.toLowerCase().includes(q) ||
        g.currencyLabel.toLowerCase().includes(q);
      return catOk && qOk;
    });

    return [...list].sort((a, b) => {
      if (currentSort.value === "price-asc") return a.lowestPrice - b.lowestPrice;
      if (currentSort.value === "price-desc") return b.lowestPrice - a.lowestPrice;
      if (currentSort.value === "az") return a.name.localeCompare(b.name);
      return a.sortOrder - b.sortOrder;
    });
  }, [games, category, search, currentSort.value]);

  const spotlight = filtered[0] || games[0];

  return (
    <main className="container" style={{ paddingTop: "18px", paddingBottom: "56px" }}>
      {/* Cloned catalogIntro */}
      <section
        style={{
          display: "flex",
          flexWrap: "wrap",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "14px",
          marginBottom: "14px",
        }}
      >
        <div>
          <h2 style={{ margin: "0 0 4px", fontSize: "1.6rem" }}>Game Market</h2>
          <p style={{ margin: 0, color: "var(--color-muted-text)", fontSize: "0.92rem" }}>
            Pick a game to top up instantly.
          </p>
        </div>

        <label className="search-input-wrap" style={{ minWidth: "260px", flex: "0 1 340px" }}>
          <Search size={18} style={{ position: "absolute", left: "14px", color: "var(--color-muted-text)" }} />
          <input
            type="text"
            className="search-input"
            placeholder="Search games..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </label>
      </section>

      {/* Cloned marketHeroStage + marketSpotlight + marketCommandPanel */}
      {spotlight ? (
        <section className="marketHeroStage marketHeroStageGrid">
          <div className="marketSpotlight">
            <div className="marketSpotlightImage">
              <GameCoverArt game={spotlight} height={195} clean />
            </div>
            <div>
              <small style={{ color: "var(--color-cinema-gold)", fontWeight: 800, textTransform: "uppercase", letterSpacing: "0.06em" }}>
                Featured top up
              </small>
              <h3 style={{ margin: "4px 0 8px", fontSize: "1.75rem" }}>{spotlight.name}</h3>
              <p style={{ margin: "0 0 14px", color: "var(--color-muted-text)", fontSize: "0.92rem", maxWidth: "560px" }}>
                {spotlight.description || `Fast ${spotlight.currencyLabel || "credit"} top-ups with KHQR checkout.`}
              </p>
              <Link to={`/games/${spotlight.slug}`} className="btn btn-gold">
                <span>Top Up Now</span>
                <ArrowRight size={16} />
              </Link>
            </div>
          </div>

          <aside
            className="cinema-panel"
            aria-label="Market benefits"
            style={{
              padding: "14px 18px",
              display: "grid",
              gap: "12px",
              minWidth: "210px",
              background: "var(--color-panel-soft)",
            }}
          >
            <span style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "0.88rem", fontWeight: 700 }}>
              <Zap size={18} color="var(--color-cinema-gold)" />
              Live catalog
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "0.88rem", fontWeight: 700 }}>
              <BadgeCheck size={18} color="var(--color-cinema-cyan)" />
              Real packages
            </span>
            <span style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "0.88rem", fontWeight: 700 }}>
              <TrendingUp size={18} color="var(--color-cinema-emerald)" />
              Best seller first
            </span>
          </aside>
        </section>
      ) : null}

      {/* Cloned marketCatalogTools */}
      <div
        className="cinema-panel"
        style={{
          padding: "12px 16px",
          marginBottom: "14px",
          display: "flex",
          flexWrap: "wrap",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "12px",
        }}
      >
        <div className="category-tabs">
          {categories.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setCategory(cat)}
              className={`category-tab ${category === cat ? "active" : ""}`}
            >
              {cat}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", alignItems: "center", gap: "12px", fontSize: "0.86rem" }}>
          <span style={{ color: "var(--color-muted-text)" }}>
            Sort by: <strong style={{ color: "var(--color-cinema-gold)" }}>{currentSort.label}</strong>
          </span>
          <span style={{ color: "var(--color-muted-text)" }}>{filtered.length} games</span>
          <button
            type="button"
            className="btn btn-ghost"
            style={{ padding: "7px 10px" }}
            onClick={() => setSortIdx((prev) => (prev + 1) % SORT_MODES.length)}
            aria-label={`Change sort, currently ${currentSort.label}`}
            title="Cycle sort order"
          >
            <ArrowDownUp size={16} />
          </button>
        </div>
      </div>

      {/* Cloned catalogSectionTitle */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: "12px",
        }}
      >
        <strong style={{ fontSize: "1.05rem" }}>All games</strong>
        <small style={{ color: "var(--color-muted-text)", fontWeight: 600 }}>
          {filtered.length} shown
        </small>
      </div>

      {/* Cloned 5-Column marketGameGrid */}
      <div className="marketGameGrid">
        {filtered.map((g) => (
          <Link key={g.slug} to={`/games/${g.slug}`} className="marketGameCard">
            <GameCoverArt game={g} height={152} clean />
            <div className="game-card-body">
              <div className="game-card-title">{g.name}</div>
              <div style={{ fontSize: "0.76rem", color: "var(--color-muted-text)" }}>
                {g.category} • {g.currencyLabel}
              </div>
              <div className="game-card-meta">
                <span>{g.packageCount} packs</span>
                <span className="game-price-tag">From ${g.lowestPrice.toFixed(2)}</span>
              </div>
            </div>
          </Link>
        ))}
      </div>
    </main>
  );
}
