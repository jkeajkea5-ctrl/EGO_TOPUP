import { useState } from "react";
import type { GameItem } from "../api/client";

export function GameCoverArt({
  game,
  height = 148,
  clean = false,
}: {
  game: GameItem;
  height?: number | string;
  clean?: boolean;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  const from = game.accentFrom || "#f5c451";
  const to = game.accentTo || "#e11d48";
  const code = game.shortCode || game.name.slice(0, 4).toUpperCase();
  const hasImage = Boolean(game.imageUrl) && !imgFailed;

  return (
    <div
      style={{
        position: "relative",
        height,
        width: "100%",
        overflow: "hidden",
        background: `radial-gradient(circle at 22% 20%, ${from}55, transparent 58%), radial-gradient(circle at 82% 85%, ${to}66, transparent 60%), linear-gradient(145deg, #0b0f1b 0%, #161b2e 100%)`,
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: "10px",
        borderBottom: "1px solid rgba(255,255,255,0.06)",
      }}
    >
      {hasImage ? (
        <img
          src={game.imageUrl}
          alt={game.name}
          loading="lazy"
          onError={() => setImgFailed(true)}
          style={{
            position: "absolute",
            inset: 0,
            width: "100%",
            height: "100%",
            objectFit: "cover",
            objectPosition: "center",
          }}
        />
      ) : null}

      {/* Cinematic vignette overlay */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: hasImage
            ? "linear-gradient(180deg, rgba(7,9,15,0.28) 0%, transparent 45%, rgba(7,9,15,0.82) 100%)"
            : "linear-gradient(180deg, rgba(255,255,255,0.06) 0%, transparent 40%, rgba(7,9,15,0.75) 100%)",
          pointerEvents: "none",
        }}
      />

      {!clean ? (
        <div style={{ position: "relative", zIndex: 1, display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span
            style={{
              fontSize: "0.66rem",
              fontWeight: 800,
              letterSpacing: "0.05em",
              textTransform: "uppercase",
              padding: "3px 8px",
              borderRadius: "999px",
              background: "rgba(7, 9, 15, 0.78)",
              border: "1px solid rgba(255,255,255,0.16)",
              color: "#e2e8f0",
            }}
          >
            {game.category}
          </span>

          {game.badge ? (
            <span
              style={{
                fontSize: "0.66rem",
                fontWeight: 900,
                padding: "3px 8px",
                borderRadius: "999px",
                background: `linear-gradient(135deg, ${from}, ${to})`,
                color: "#07090f",
              }}
            >
              {game.badge}
            </span>
          ) : null}
        </div>
      ) : null}

      <div
        style={{
          position: "relative",
          zIndex: 1,
          display: "flex",
          alignItems: "flex-end",
          justifyContent: "space-between",
        }}
      >
        {!hasImage ? (
          <div
            style={{
              fontFamily: '"Fredoka", "Inter", sans-serif',
              fontSize: "1.55rem",
              fontWeight: 700,
              letterSpacing: "0.04em",
              lineHeight: 1,
              background: `linear-gradient(135deg, #ffffff 30%, ${from})`,
              WebkitBackgroundClip: "text",
              WebkitTextFillColor: "transparent",
            }}
          >
            {code}
          </div>
        ) : (
          <span />
        )}
        {!clean ? (
          <span
            style={{
              fontSize: "0.7rem",
              fontWeight: 700,
              color: "#fde68a",
              background: "rgba(7, 9, 15, 0.75)",
              padding: "2px 7px",
              borderRadius: "6px",
            }}
          >
            {game.currencyLabel}
          </span>
        ) : null}
      </div>
    </div>
  );
}
