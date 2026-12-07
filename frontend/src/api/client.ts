export interface GameItem {
  _id: string;
  slug: string;
  name: string;
  category: string;
  currencyLabel: string;
  featured: boolean;
  popular?: boolean;
  badge?: string;
  sortOrder: number;
  region?: string;
  requiresZone?: boolean;
  userIdLabel?: string;
  zoneIdLabel?: string;
  accentFrom?: string;
  accentTo?: string;
  shortCode?: string;
  imageUrl?: string;
  description?: string;
  packageCount: number;
  lowestPrice: number;
}

export interface PackageItem {
  _id: string;
  gameSlug: string;
  name: string;
  amountLabel: string;
  bonusLabel?: string;
  packageCategory: string;
  iconUrl?: string;
  priceUsd: number;
  inStock: boolean;
  requiresZone?: boolean;
  sortOrder: number;
}

export interface SlideItem {
  id: string;
  eyebrow?: string;
  title: string;
  subtitle: string;
  ctaLabel: string;
  gameSlug?: string;
  accent?: string;
  imageUrl?: string;
}

export interface PaymentMethod {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  sortOrder: number;
}

export interface OrderRecord {
  orderId: string;
  gameSlug: string;
  gameName: string;
  packageName: string;
  amountLabel: string;
  userId: string;
  zoneId?: string;
  nickname: string;
  region?: string;
  paymentMethod: string;
  promoCode?: string;
  basePriceUsd: number;
  discountUsd: number;
  totalUsd: number;
  supplierCostUsd?: number;
  profitUsd?: number;
  status: string;
  khqrString?: string;
  paymentProvider?: "khqrpay";
  paymentIssue?: string;
  payment?: {
    status: "Creating" | "Pending" | "Paid" | "Expired" | "Failed" | "UnderPaid" | "Cancelled";
    generation: number;
    expiresAt?: string;
    qrImage?: string | null;
    checkoutUrl?: string | null;
    abaDeepLink?: string;
    abaAndroidDeepLink?: string;
    retrying?: boolean;
  } | null;
  createdAt: string;
  paidAt?: string;
  deliveredAt?: string;
  managedByWebBuilder?: boolean;
  supplierProvider?: "webbuilder" | "g2bulk";
  supplierStatus?: string;
  g2bulkOrderId?: number;
  deliverySource?: "webhook";
  webbuilderOrderId?: string | number;
  webbuilderStatus?: string;
  fulfillmentIssue?: string;
}

export interface UserProfile {
  email: string;
  name: string;
  phone?: string;
  role: string;
  walletBalance: number;
}

const TOKEN_KEY = "ego_topup_token";

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_KEY);
  }
}

export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = getStoredToken();
  const headers: Record<string, string> = {
    ...(options.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token && !headers["Authorization"]) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  const res = await fetch(path, { credentials: "include", ...options, headers });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const issueText = Array.isArray(data.issues)
      ? data.issues.map((issue: { path?: unknown; message?: unknown }) => {
          const path = Array.isArray(issue.path) ? issue.path.join(".") : "request";
          return `${path}: ${String(issue.message || "invalid")}`;
        }).join("; ")
      : "";
    const detail = data.detail || data.message || `Request failed (${res.status})`;
    throw new Error(issueText ? `${detail} (${issueText})` : detail);
  }
  return data as T;
}
