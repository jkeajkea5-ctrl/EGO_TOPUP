import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { ChevronLeft, ChevronRight, LayoutGrid, X } from "lucide-react";
import type { GameItem, SlideItem } from "../api/client";
import { GameCoverArt } from "../components/GameCoverArt";

export function HomePage({
  games,
  slides,
}: {
  games: GameItem[];
  slides: SlideItem[];
}) {
  const [slideIdx, setSlideIdx] = useState(0);
  const [allGamesModalOpen, setAllGamesModalOpen] = useState(false);

  useEffect(() => {
    if (slides.length <= 1) return;
    const t = setInterval(() => {
      setSlideIdx((prev) => (prev + 1) % slides.length);
    }, 5500);
    return () => clearInterval(t);
  }, [slides.length]);

  const currentSlide = slides[slideIdx] || {
    id: "default",
    eyebrow: "CINEMATIC TOPUP LOUNGE",
    title: "Instant Game Top-Ups, Theater-Grade Speed",
    subtitle: "Scan ABA KHQR or use EGO Wallet for instant delivery.",
    ctaLabel: "Top Up Now",
    gameSlug: "mobile-legends",
    accent: "gold",
  };

  return (
    <div className="vigoStorefront">
      {/* 1. Hero 3:1 Banner Carousel (Clean Image Only) */}
      <section className="vigoHeroSection">
        <div className={`vigoHeroFrame accent-${currentSlide.accent || "gold"}`} style={{ padding: 0 }}>
          {currentSlide.imageUrl ? (
            <img
              src={currentSlide.imageUrl}
              alt={currentSlide.title || "EGO TOPUP Banner"}
              style={{
                width: "100%",
                height: "100%",
                objectFit: "cover",
                display: "block",
              }}
            />
          ) : null}

          {slides.length > 1 ? (
            <>
              <button
                type="button"
                className="vigoHeroPrevious"
                aria-label="Previous slide"
                onClick={() => setSlideIdx((p) => (p - 1 + slides.length) % slides.length)}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                className="vigoHeroNext"
                aria-label="Next slide"
                onClick={() => setSlideIdx((p) => (p + 1) % slides.length)}
              >
                <ChevronRight size={18} />
              </button>
              <div className="vigoHeroDots">
                {slides.map((s, idx) => (
                  <button
                    key={s.id}
                    type="button"
                    aria-label={`Slide ${idx + 1}`}
                    className={`vigoHeroDot ${idx === slideIdx ? "active" : ""}`}
                    onClick={() => setSlideIdx(idx)}
                  />
                ))}
              </div>
            </>
          ) : null}
        </div>
      </section>

      {/* 2. Pill Marquee Ticker (New Cinematic Style) */}
      <section className="vigoTicker">
        <div className="vigoTickerTrack">
          <div className="vigoTickerContent">
            <span className="tickerGold">🎬 EGO TOPUP • CINEMATIC GAME STORE</span>
            <span className="tickerCyan">⚡ Instant 24/7 ABA KHQR Auto-Delivery</span>
            <span className="tickerCrimson">🔥 MLBB, Free Fire, PUBG, Honor of Kings, Magic Chess, 8 Ball &amp; Telegram</span>
            <span className="tickerGold">🛡️ Fast Player ID Verification &amp; Live Order Receipts</span>
            <span className="tickerGold">🎬 EGO TOPUP • CINEMATIC GAME STORE</span>
            <span className="tickerCyan">⚡ Instant 24/7 ABA KHQR Auto-Delivery</span>
          </div>
        </div>
      </section>

      {/* 3. Games Grid Section (7-Column Desktop / 3-Column Mobile Square Tiles) */}
      <section className="vigoGamesSection">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "12px" }}>
          <button
            type="button"
            className="pill-badge"
            style={{ padding: "7px 14px", fontSize: "0.78rem", cursor: "pointer" }}
            onClick={() => setAllGamesModalOpen(true)}
          >
            <LayoutGrid size={13} />
            <span>ALL GAME</span>
          </button>
        </div>

        <div className="vigoGameGrid">
          {games.map((g) => (
            <Link key={g.slug} to={`/games/${g.slug}`} className="vigoGameItem">
              <div className="vigoGameCover">
                <GameCoverArt game={g} height="100%" clean />
              </div>
              <div className="vigoGameTitle">{g.name}</div>
            </Link>
          ))}
        </div>
      </section>

      {/* Cloned vigoAllGamesModal */}
      {allGamesModalOpen ? (
        <div className="vigoModalBackdrop" onClick={() => setAllGamesModalOpen(false)}>
          <div className="vigoAllGamesModal" onClick={(e) => e.stopPropagation()}>
            <header>
              <strong style={{ fontSize: "1.05rem" }}>All Supported Games ({games.length})</strong>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: "6px" }}
                onClick={() => setAllGamesModalOpen(false)}
              >
                <X size={16} />
              </button>
            </header>
            <div className="vigoAllGamesList">
              {games.map((g) => (
                <Link
                  key={g.slug}
                  to={`/games/${g.slug}`}
                  className="vigoGameItem"
                  onClick={() => setAllGamesModalOpen(false)}
                >
                  <div className="vigoGameCover">
                    <GameCoverArt game={g} height="100%" clean />
                  </div>
                  <div className="vigoGameTitle">{g.name}</div>
                </Link>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
