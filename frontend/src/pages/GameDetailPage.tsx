import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams, Link } from "react-router-dom";
import {
  ArrowLeft,
  CheckCircle2,
  Gem,
  Loader2,
  Sparkles,
  Ticket,
  UserCheck,
  X,
} from "lucide-react";
import {
  apiFetch,
  type GameItem,
  type OrderRecord,
  type PackageItem,
  type PaymentMethod,
} from "../api/client";
import { GameCoverArt } from "../components/GameCoverArt";

interface GameDetailResponse {
  game: GameItem;
  packages: PackageItem[];
  paymentMethods: PaymentMethod[];
}

interface Verification {
  verified: true;
  nickname: string;
  region: string;
  totalCents: number;
  verificationId: string;
}

export function GameDetailPage() {
  const { slug } = useParams<{ slug: string }>();
  const navigate = useNavigate();
  const location = useLocation();

  const [data, setData] = useState<GameDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const [userId, setUserId] = useState("");
  const [zoneId, setZoneId] = useState("");
  const [verification, setVerification] = useState<(Verification & { accountKey: string; packageId: string }) | null>(null);
  const [verifying, setVerifying] = useState(false);

  const [selectedPkg, setSelectedPkg] = useState<PackageItem | null>(null);
  const [termsAccepted, setTermsAccepted] = useState(true);
  const [termsModalOpen, setTermsModalOpen] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const submitLock = useRef(false);
  const verifyLock = useRef(false);

  useEffect(() => {
    let mounted = true;
    setLoading(true);
    apiFetch<GameDetailResponse>(`/api/games/${slug}`)
      .then((res) => {
        if (!mounted) return;
        setData(res);
        setSelectedPkg(null);
      })
      .catch((err) => {
        if (mounted) setError(err.message);
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });
    return () => {
      mounted = false;
    };
  }, [slug]);

  const packageGroups = useMemo(() => {
    if (!data) return [];
    const groups = new Map<string, PackageItem[]>([["Best Selling", []], ["Pass", []], ["Item Package", []]]);
    for (const p of data.packages) {
      const key = p.packageCategory === "best-selling" ? "Best Selling" : p.packageCategory === "pass" ? "Pass" : "Item Package";
      groups.get(key)?.push(p);
    }
    return Array.from(groups.entries()).filter(([, packages]) => packages.length > 0);
  }, [data]);

  const accountFields = {
    gameSlug: data?.game.slug,
    userId: userId.trim(),
    zoneId: zoneId.trim(),
  };
  const accountKey = JSON.stringify(accountFields);
  const verifiedAccount = verification?.accountKey === accountKey ? verification : null;
  const verificationPackage = selectedPkg ?? data?.packages.find((pkg) => pkg.inStock) ?? data?.packages[0];
  const requiresZone = Boolean(data?.game.requiresZone || verificationPackage?.requiresZone);

  const handleVerifyAccount = async () => {
    const pkg = verificationPackage;
    if (!data || !pkg || !accountFields.userId || verifyLock.current) return;
    if ((data.game.requiresZone || pkg.requiresZone) && !accountFields.zoneId) {
      setError("Please enter your Zone / Server ID.");
      return;
    }
    verifyLock.current = true;
    setError("");
    setVerification(null);
    setVerifying(true);
    try {
      const res = await apiFetch<Verification>("/api/verify-account", {
        method: "POST",
        body: JSON.stringify({ ...accountFields, packageId: pkg._id }),
      });
      if (res.verified !== true || !res.verificationId || !res.nickname?.trim() || !res.region?.trim()) {
        throw new Error("WebBuilder did not confirm this player. Check the player ID and try again.");
      }
      setVerification({ ...res, accountKey, packageId: pkg._id });
    } catch (err: any) {
      setError(err.message);
    } finally {
      verifyLock.current = false;
      setVerifying(false);
    }
  };

  const finalPrice = verifiedAccount && selectedPkg
    ? (verifiedAccount.packageId === selectedPkg._id ? verifiedAccount.totalCents / 100 : selectedPkg.priceUsd)
    : 0;

  const handleCreateOrder = async () => {
    if (!data || !selectedPkg?.inStock || submitLock.current || verifyLock.current) return;
    if (!userId.trim()) {
      setError("Please enter your Player / User ID first.");
      return;
    }
    if (requiresZone && !zoneId.trim()) {
      setError("Please enter your Zone / Server ID.");
      return;
    }
    if (!termsAccepted) {
      setError("Please accept the terms & conditions.");
      return;
    }
    if (!verifiedAccount) {
      setError("Check your player ID before paying.");
      return;
    }
    setError("");
    submitLock.current = true;
    setSubmitting(true);
    try {
      const order = await apiFetch<OrderRecord>("/api/orders", {
        method: "POST",
        body: JSON.stringify({
          ...accountFields,
          packageId: selectedPkg._id,
          verificationId: verifiedAccount.verificationId,
          expectedTotalCents: Math.round(finalPrice * 100),
          paymentMethod: "aba_khqr_v2",
        }),
      });
      const checkoutBackground = order.status === "pending_payment" && order.paymentProvider === "khqrpay";
      navigate(`/receipt?orderId=${encodeURIComponent(order.orderId)}`, {
        state: checkoutBackground ? { checkoutBackground: location } : undefined,
      });
    } catch (err: any) {
      setError(err.message);
    } finally {
      submitLock.current = false;
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="gameDetailPage" style={{ textAlign: "center", paddingTop: "64px" }}>
        <Loader2 size={28} />
        <p style={{ color: "var(--color-muted-text)" }}>Loading game storefront...</p>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="gameDetailPage" style={{ textAlign: "center", paddingTop: "64px" }}>
        <h2>Game not found</h2>
        <Link to="/" className="btn btn-gold">
          Back to Home
        </Link>
      </div>
    );
  }

  const { game } = data;

  return (
    <div className="gameDetailPage">
      <Link to="/" className="btn btn-gold detailBackLink" aria-label="Back to storefront">
        <ArrowLeft size={18} aria-hidden="true" />
        <span>Back</span>
      </Link>

      <header className="detailHero">
        <div className="detailHeroBanner">
          <GameCoverArt key={game.slug} game={game} height="100%" clean />
        </div>
        <div className="detailHeroCard">
          <div className="detailGameThumbnail" aria-hidden="true">
            <GameCoverArt key={game.slug} game={game} height="100%" clean />
          </div>
          <div className="detailGameTitle">
            <h1>{game.name}</h1>
            {game.region && <p>{game.region}</p>}
          </div>
        </div>
      </header>

      {error ? (
        <div
          style={{
            marginBottom: "14px",
            padding: "12px 16px",
            borderRadius: "12px",
            background: "rgba(244, 63, 94, 0.14)",
            border: "1px solid rgba(244, 63, 94, 0.4)",
            color: "var(--color-danger)",
            fontSize: "0.88rem",
            fontWeight: 600,
          }}
        >
          {error}
        </div>
      ) : null}

      {/* 2-Column Checkout Panel (1.7fr Left Main + 0.85fr Right Summary) */}
      <div className="checkoutPanel">
        <div className="checkoutMainColumn">
          {/* Step 1: Account Verification */}
          <section className="checkoutStep">
            <div className="stepBar">
              <div className="stepNumBadge">1</div>
              <h2>Enter Account Information</h2>
            </div>

            <div className="stepBody">
              <div className={`accountFieldsGrid ${requiresZone ? "hasZone" : ""}`}>
                <div>
                  <label className="field-label" htmlFor="checkout-player-id">{game.userIdLabel || "User ID"}</label>
                  <input
                    id="checkout-player-id"
                    type="text"
                    className="field-input"
                    placeholder={`Enter ${game.userIdLabel || "User ID"}`}
                    value={userId}
                    disabled={verifying || submitting}
                    onChange={(e) => {
                      setUserId(e.target.value);
                      setVerification(null);
                    }}
                  />
                </div>

                {requiresZone ? (
                  <div>
                    <label className="field-label" htmlFor="checkout-zone-id">{game.zoneIdLabel || "Zone ID"}</label>
                    <input
                      id="checkout-zone-id"
                      type="text"
                      className="field-input"
                      placeholder="e.g. 2001"
                      value={zoneId}
                      disabled={verifying || submitting}
                      onChange={(e) => {
                        setZoneId(e.target.value);
                        setVerification(null);
                      }}
                    />
                  </div>
                ) : null}

                <button
                  type="button"
                  className="btn btn-gold"
                  onClick={handleVerifyAccount}
                  disabled={verifying || submitting || !verificationPackage || !userId.trim() || (requiresZone && !zoneId.trim())}
                  style={{ height: "42px" }}
                >
                  <UserCheck size={16} />
                  <span>{verifying ? "Checking..." : "Check ID"}</span>
                </button>
              </div>

              {verifiedAccount ? (
                <div
                  style={{
                    marginTop: "12px",
                    display: "inline-flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "8px 14px",
                    borderRadius: "10px",
                    background: "rgba(34, 197, 94, 0.14)",
                    border: "1px solid rgba(34, 197, 94, 0.35)",
                    color: "var(--color-cinema-emerald)",
                    fontSize: "0.86rem",
                    fontWeight: 700,
                  }}
                >
                  <CheckCircle2 size={16} />
                  <span>{verifiedAccount.nickname}</span>
                </div>
              ) : null}
            </div>
          </section>

          {/* Step 2: Select Package (Grouped Sections + 2-Column Grid) */}
          <section className="checkoutStep packagePicker">
            <div className="stepBar packageStepHeader">
              <div className="stepNumBadge">2</div>
              <h2 lang="km">ជ្រើសរើសកញ្ចប់</h2>
              <span className="packageStepCount" lang="km">{data.packages.length} ជម្រើស</span>
            </div>

            <div className="stepBody packageStepBody">
              {!verifiedAccount && data.packages.length > 0 && (
                <p className="packageStepHint">Verify your player ID first.</p>
              )}
              <div className="packageCategoryGroups">
                {packageGroups.map(([groupName, groupItems]) => (
                  <div key={groupName} className={groupName === "Pass" ? "packageGroupPass" : undefined}>
                    <div className="packageCategoryHead">
                      <div className="packageCategoryHeadLeft">
                        <div className="packageTypeIcon packageGroupIcon" aria-hidden="true">
                          {groupName === "Pass" ? <Ticket size={16} /> : <Gem size={16} />}
                        </div>
                        <span>{groupName}</span>
                      </div>
                      <span className="packageCategoryCount">{groupItems.length}</span>
                    </div>

                    <div className="packageGrid">
                      {groupItems.map((pkg) => {
                        const isSelected = Boolean(verifiedAccount && selectedPkg?._id === pkg._id);
                        const passTier = pkg.name.startsWith("Monthly") ? "monthly"
                          : pkg.name.startsWith("Weekly Lite") ? "lite" : "weekly";
                        return (
                          <button
                            key={pkg._id || pkg.name}
                            type="button"
                            className={`packageCard ${isSelected ? "selected" : ""}`}
                            disabled={!verifiedAccount || verifying || submitting}
                            aria-pressed={isSelected}
                            onClick={() => {
                              if (!verifiedAccount || verifyLock.current || selectedPkg?._id === pkg._id) return;
                              setSelectedPkg(pkg);
                              setError("");
                            }}
                          >
                            {pkg.bonusLabel ? (
                              <span className="packageBonusPill">{pkg.bonusLabel}</span>
                            ) : null}

                            <div className="packageTypeIcon packageCardIcon"
                              data-pass-tier={groupName === "Pass" && !pkg.iconUrl ? passTier : undefined} aria-hidden="true">
                              {pkg.iconUrl ? <img className="packageCustomIcon" src={pkg.iconUrl} alt="" loading="lazy" />
                                : groupName === "Pass" ? <Ticket size={15} /> : <Gem size={15} />}
                            </div>

                            <div className="packageCardDetails">
                              <div className="packagePriceText">
                                ${pkg.priceUsd.toFixed(2)}
                              </div>
                              <div className="packageNameText">
                                {pkg.name}{pkg.inStock ? "" : " (checkout unavailable)"}
                              </div>
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </section>
        </div>

        {/* Right Column: Step 3 Payment & Checkout Summary (Cloned from genzytopup.store) */}
        <aside className="checkoutStep checkoutAsideSticky">
          <div className="stepBar">
            <div className="stepNumBadge">3</div>
            <h2>Terms &amp; Payment</h2>
          </div>

          <div className="stepBody">
            <div style={{ display: "grid", gap: "10px", marginBottom: "14px" }}>
              <div
                className="paymentChoice selected"
                style={{ display: "flex", alignItems: "center", gap: "12px" }}
              >
                <div className="abaBadgeBox">
                  <div className="abaBadgeTop">ABA&apos;</div>
                  <div className="abaBadgeBottom">KHQR</div>
                </div>

                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 800, fontSize: "0.92rem" }}>ABA KHQR</div>
                  <div style={{ fontSize: "0.76rem", color: "var(--color-muted-text)", marginTop: "2px" }}>
                    Scan to pay with any banking app
                  </div>
                </div>

                <CheckCircle2 size={20} color="var(--color-cinema-gold)" style={{ flexShrink: 0 }} />
              </div>
            </div>

            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", fontSize: "0.8rem", color: "var(--color-muted-text)", marginBottom: "14px" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer" }}>
                <input
                  type="checkbox"
                  checked={termsAccepted}
                  onChange={(e) => setTermsAccepted(e.target.checked)}
                />
                <span>I agree to the</span>
              </label>
              <button
                type="button"
                onClick={() => setTermsModalOpen(true)}
                style={{
                  background: "transparent",
                  border: 0,
                  color: "var(--color-cinema-gold)",
                  fontWeight: 700,
                  fontSize: "0.8rem",
                  cursor: "pointer",
                  textDecoration: "underline",
                  marginRight: "auto",
                  padding: 0,
                }}
              >
                Terms &amp; Conditions
              </button>
            </div>

            <div className="desktopPaymentSummary" style={{ marginBottom: "14px" }}>
              <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
                <div className="packageTypeIcon" style={{ width: 42, height: 42 }}>
                  <Gem size={18} />
                </div>
                <div>
                  <div style={{ fontSize: "0.72rem", color: "var(--color-muted-text)" }}>Order summary</div>
                  <div style={{ fontWeight: 800, fontSize: "0.94rem" }}>
                    {verifiedAccount && selectedPkg ? selectedPkg.name : "Select package"}
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "var(--color-muted-text)" }}>{game.name}</div>
                </div>
              </div>

              <div style={{ fontSize: "1.45rem", fontWeight: 900, color: "var(--color-cinema-gold)" }}>
                ${finalPrice.toFixed(2)}
              </div>
            </div>

            <button
              type="button"
              className="btn btn-gold"
              style={{ width: "100%", padding: "13px", fontSize: "0.96rem" }}
              disabled={submitting || verifying || !selectedPkg?.inStock || !verifiedAccount || (requiresZone && !zoneId.trim())}
              onClick={handleCreateOrder}
            >
              <Sparkles size={16} />
              <span>{submitting ? "Processing..." : "Buy Now"}</span>
            </button>
          </div>
        </aside>
      </div>

      {/* Mobile Sticky Checkout Bar (Cloned detailStickyBar) */}
      <div className="detailStickyBar">
        <div style={{ display: "flex", alignItems: "center", gap: "10px", minWidth: 0 }}>
          <div className="packageTypeIcon" style={{ width: 38, height: 38, gridRow: "auto", flexShrink: 0 }}>
            <Gem size={18} />
          </div>
          <div style={{ minWidth: 0 }}>
            <div
              style={{
                fontSize: "0.78rem",
                fontWeight: 700,
                color: "var(--color-global-text)",
                whiteSpace: "nowrap",
                overflow: "hidden",
                textOverflow: "ellipsis",
              }}
            >
              {verifiedAccount && selectedPkg ? selectedPkg.name : "Select package"}
            </div>
            <div style={{ fontSize: "1.08rem", fontWeight: 900, color: "var(--color-cinema-gold)" }}>
              ${finalPrice.toFixed(2)}
            </div>
          </div>
        </div>
        <button
          type="button"
          className="btn btn-gold"
          disabled={submitting || verifying || !selectedPkg?.inStock || !verifiedAccount || (requiresZone && !zoneId.trim())}
          onClick={handleCreateOrder}
          style={{ flexShrink: 0 }}
        >
          <Sparkles size={15} />
          <span>{submitting ? "Processing..." : "Buy Now"}</span>
        </button>
      </div>

      {/* Terms & Conditions Modal (Cloned termsModal) */}
      {termsModalOpen ? (
        <div className="modal-backdrop" onClick={() => setTermsModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "12px" }}>
              <span className="pill-badge">TOP-UP TERMS</span>
              <button
                type="button"
                className="btn btn-ghost"
                style={{ padding: "6px" }}
                onClick={() => setTermsModalOpen(false)}
              >
                <X size={16} />
              </button>
            </div>
            <h3 style={{ margin: "0 0 10px" }}>Instant Delivery &amp; Refund Policy</h3>
            <ul style={{ margin: "0 0 18px", paddingLeft: "18px", color: "var(--color-muted-text)", fontSize: "0.88rem", lineHeight: 1.6 }}>
              <li>Please verify your Player ID &amp; Zone ID using &ldquo;Check ID&rdquo; before paying.</li>
              <li>Fulfillment begins after we verify the bank payment.</li>
              <li>If a KHQR payment is deducted but not delivered within 5 minutes, contact 24/7 Support with your Order ID.</li>
            </ul>
            <button
              type="button"
              className="btn btn-gold"
              style={{ width: "100%" }}
              onClick={() => {
                setTermsAccepted(true);
                setTermsModalOpen(false);
              }}
            >
              Accept &amp; Continue
            </button>
          </div>
        </div>
      ) : null}

    </div>
  );
}
