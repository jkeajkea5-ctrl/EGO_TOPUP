import { useEffect, useState } from "react";
import { BrowserRouter, Route, Routes, useLocation, type Location } from "react-router-dom";
import { apiFetch, type GameItem, type SlideItem } from "./api/client";
import { AuthProvider } from "./context/AuthContext";
import { Navbar } from "./components/Navbar";
import { Footer } from "./components/Footer";
import { HomePage } from "./pages/HomePage";
import { CatalogPage } from "./pages/CatalogPage";
import { GameDetailPage } from "./pages/GameDetailPage";
import { OrdersPage } from "./pages/OrdersPage";
import { ReceiptPage } from "./pages/ReceiptPage";
import { DepositPage } from "./pages/DepositPage";
import { ProfilePage } from "./pages/ProfilePage";
import { ContactPage } from "./pages/ContactPage";
import { AdminPage } from "./pages/AdminPage";
import { AdminInvitePage, AdminIpGate, AdminLoginPage, AdminSessionGate } from "./pages/AdminAccessPages";

interface BootstrapResponse {
  games: GameItem[];
  storefront: {
    announcement?: string;
    telegramUrl?: string;
    slides?: SlideItem[];
  };
}

function AppShell({
  games,
  slides,
  announcement,
  telegramUrl,
}: {
  games: GameItem[];
  slides: SlideItem[];
  announcement: string;
  telegramUrl: string;
}) {
  const location = useLocation();
  const { pathname } = location;
  const isAdminRoute = pathname === "/admin" || pathname.startsWith("/admin/") || pathname === "/admin-invite";
  const origin = (location.state as { checkoutBackground?: Location } | null)?.checkoutBackground;
  const checkoutBackground = pathname === "/receipt" && origin?.pathname.startsWith("/games/") ? origin : undefined;
  const isCheckoutModal = Boolean(checkoutBackground);

  useEffect(() => {
    if (!isCheckoutModal) return;
    const previous = document.documentElement.style.overflow;
    document.documentElement.style.overflow = "hidden";
    return () => { document.documentElement.style.overflow = previous; };
  }, [isCheckoutModal]);

  return (
    <>
      <div className="app-shell" inert={isCheckoutModal}>
        {!isAdminRoute ? <Navbar announcement={announcement} games={games} telegramUrl={telegramUrl || undefined} /> : null}
        <main style={{ flex: 1 }}>
          <Routes location={checkoutBackground ?? location}>
            <Route path="/" element={<HomePage games={games} slides={slides} />} />
            <Route path="/catalog" element={<CatalogPage games={games} />} />
            <Route path="/games" element={<CatalogPage games={games} />} />
            <Route path="/games/:slug" element={<GameDetailPage />} />
            <Route path="/orders" element={<OrdersPage />} />
            <Route path="/receipt" element={<ReceiptPage />} />
            <Route path="/deposit" element={<DepositPage games={games} />} />
            <Route path="/profile" element={<ProfilePage />} />
            <Route path="/contact" element={<ContactPage telegramUrl={telegramUrl || undefined} />} />
            <Route path="/admin" element={<AdminIpGate />}>
              <Route path="login" element={<AdminLoginPage />} />
              <Route element={<AdminSessionGate />}>
                <Route index element={<AdminPage />} />
                <Route path="*" element={<AdminPage />} />
              </Route>
            </Route>
            <Route path="/admin-invite" element={<AdminInvitePage />} />
            <Route path="*" element={<HomePage games={games} slides={slides} />} />
          </Routes>
        </main>
        {!isAdminRoute ? <Footer telegramUrl={telegramUrl} /> : null}
      </div>
      {checkoutBackground && <ReceiptPage overStorefront />}
    </>
  );
}

export default function App() {
  const cached = (() => {
    try {
      const raw = localStorage.getItem("ego_bootstrap_v1");
      return raw ? (JSON.parse(raw) as BootstrapResponse) : null;
    } catch {
      return null;
    }
  })();

  const [games, setGames] = useState<GameItem[]>(cached?.games || []);
  const [slides, setSlides] = useState<SlideItem[]>(
    (cached?.storefront?.slides || []).filter((s: any) => s.active !== false)
  );
  const [announcement, setAnnouncement] = useState(cached?.storefront?.announcement || "");
  const [telegramUrl, setTelegramUrl] = useState(cached?.storefront?.telegramUrl || "");

  useEffect(() => {
    apiFetch<BootstrapResponse>("/api/storefront/bootstrap")
      .then((res) => {
        setGames(res.games || []);
        setSlides((res.storefront?.slides || []).filter((s: any) => s.active !== false));
        setAnnouncement(res.storefront?.announcement || "");
        setTelegramUrl(res.storefront?.telegramUrl || "");
        try {
          localStorage.setItem("ego_bootstrap_v1", JSON.stringify(res));
        } catch {
          // ignore storage quota
        }
      })
      .catch(() => {});
  }, []);

  return (
    <AuthProvider>
      <BrowserRouter>
        <AppShell
          games={games}
          slides={slides}
          announcement={announcement}
          telegramUrl={telegramUrl}
        />
      </BrowserRouter>
    </AuthProvider>
  );
}
