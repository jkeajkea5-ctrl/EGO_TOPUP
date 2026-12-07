import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import {
  Home,
  Menu,
  Search,
  Send,
  X,
} from "lucide-react";
import type { GameItem } from "../api/client";

export function Navbar({ games = [], telegramUrl = "https://t.me/egotopup_support" }: {
  announcement?: string;
  games?: GameItem[];
  telegramUrl?: string;
}) {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const filteredGames = games
    .filter((g) => g.name.toLowerCase().includes(searchQuery.trim().toLowerCase()))
    .slice(0, 8);

  return (
    <>
      <header className="vigoHeader">
        <div className="vigoHeaderInner">
          <Link to="/" className="vigoBrand">
            <div className="vigoBrandLogoMotion">
              <img src="/branding/ego-logo.png" alt="EGO TOPUP Logo" />
            </div>
            <div className="vigoBrandWords">
              <span className="vigoBrandGenzy">EGO</span>
              <span className="vigoBrandTopup">TOPUP</span>
            </div>
          </Link>

          <div className="vigoHeaderActions">
            <button
              type="button"
              className="vigoSearchTrigger"
              onClick={() => setSearchOpen(true)}
              aria-label="Search games"
            >
              <Search size={15} style={{ flexShrink: 0 }} />
              <span className="hide-xs">Search games...</span>
            </button>

            <a
              href={telegramUrl}
              target="_blank"
              rel="noreferrer"
              className="vigoTelegramButton"
              aria-label="Telegram"
            >
              <Send size={15} style={{ flexShrink: 0 }} />
              <span className="hide-xs">Telegram</span>
            </a>

            <button
              type="button"
              className="vigoMenuButton"
              onClick={() => setMenuOpen(true)}
              aria-label="Open menu"
            >
              <Menu size={18} />
            </button>
          </div>
        </div>
      </header>

      {/* Right-Edge Vertical Dock Menu (Cloned from genzytopup.store) */}
      {menuOpen ? (
        <>
          <div className="vigoMenuBackdrop" onClick={() => setMenuOpen(false)} />
          <aside className="vigoSideMenu" aria-label="Side Menu">
            <button type="button" onClick={() => setMenuOpen(false)} title="Close">
              <X size={18} />
            </button>

            <div className="vigoSideMenuLogo">
              <div className="vigoBrandLogoMotion" style={{ width: 54, height: 54 }}>
                <img src="/branding/ego-logo.png" alt="EGO TOPUP Logo" />
              </div>
              <span>EGO TOPUP</span>
            </div>

            <div className="vigoSideMenuDivider" />

            <Link
              to="/"
              title="Home"
              className={pathname === "/" ? "active" : ""}
              onClick={() => setMenuOpen(false)}
            >
              <Home size={18} />
            </Link>

            <a
              href={telegramUrl}
              target="_blank"
              rel="noreferrer"
              title="Telegram"
              className="vigoSideMenuTelegram"
            >
              <Send size={18} />
            </a>
          </aside>
        </>
      ) : null}

      {/* Quick Search Modal (Cloned from genzytopup.store) */}
      {searchOpen ? (
        <div className="vigoModalBackdrop" onClick={() => setSearchOpen(false)}>
          <div className="vigoSearchModal" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <span style={{ fontWeight: 800, fontSize: "1rem" }}>Search Games</span>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: "6px" }}
                onClick={() => setSearchOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <div className="search-input-wrap" style={{ marginBottom: "14px" }}>
              <Search size={16} style={{ position: "absolute", left: "14px", color: "var(--color-muted-text)" }} />
              <input
                type="text"
                autoFocus
                className="search-input"
                placeholder="Type Mobile Legends, Free Fire, PUBG, Valorant..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div style={{ display: "grid", gap: "8px", maxHeight: "320px", overflowY: "auto" }}>
              {filteredGames.map((g) => (
                <button
                  key={g.slug}
                  type="button"
                  className="paymentChoice"
                  style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}
                  onClick={() => {
                    setSearchOpen(false);
                    navigate(`/games/${g.slug}`);
                  }}
                >
                  <span style={{ fontWeight: 700 }}>{g.name}</span>
                  <span style={{ fontSize: "0.78rem", color: "var(--color-cinema-gold)" }}>
                    From ${g.lowestPrice.toFixed(2)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}
