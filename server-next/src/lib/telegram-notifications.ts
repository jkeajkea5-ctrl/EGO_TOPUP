import { randomUUID } from "node:crypto";
import type { Document } from "mongodb";
import { getDb } from "./db";

const state = globalThis as typeof globalThis & { egoTelegramWorkerStarted?: boolean };

export function startTelegramNotifications() {
  const token = process.env.TELEGRAM_BOT_TOKEN_NOTIFICATION?.trim() ?? "";
  const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID?.trim() ?? "";
  const since = new Date(process.env.TELEGRAM_NOTIFICATIONS_FROM ?? "");
  const topics: { key: keyof typeof alertLabels; thread: number; filter: Document }[] = [
    { key: "paid", thread: Number(process.env.TELEGRAM_PAID_THREAD_ID), filter: { paidAt: { $exists: true, $nin: [null, ""] } } },
    { key: "delivery", thread: Number(process.env.TELEGRAM_SUCCESS_THREAD_ID), filter: { status: "completed", deliveredAt: { $exists: true, $nin: [null, ""] } } },
    { key: "error", thread: Number(process.env.TELEGRAM_ERROR_THREAD_ID), filter: {
      $or: [{ status: { $in: ["failed", "manual_review"] } },
        { paymentIssue: "underpaid" },
        { status: "pending_fulfillment", fulfillmentIssue: { $exists: true, $nin: [null, "", "supplier_submission_started"] } }],
    } },
  ];
  if (state.egoTelegramWorkerStarted || !/^\d+:[A-Za-z0-9_-]+$/.test(token) ||
      !/^-?\d+$/.test(chatId) || !Number.isFinite(since.getTime()) ||
      topics.some(({ thread }) => !Number.isSafeInteger(thread) || thread < 1)) return;
  state.egoTelegramWorkerStarted = true;

  async function run() {
    try {
      const orders = (await getDb()).collection("orders");
      for (const topic of topics) {
        const field = `telegramNotifications.${topic.key}`;
        const due = {
          createdAt: { $gte: since.toISOString() },
          [field + ".sentAt"]: { $exists: false },
          $or: [{ [field + ".dueAt"]: { $exists: false } }, { [field + ".dueAt"]: { $lte: new Date() } }],
        };
        // Both the order condition and retry window must match.
        const eligible = { $and: [topic.filter, due] };
        const rows = await orders.find(eligible).sort({ createdAt: 1 }).limit(10).toArray();
        for (const row of rows) {
          const claim = randomUUID();
          const claimed = await orders.updateOne({ _id: row._id, ...eligible }, {
            $set: { [field + ".claim"]: claim, [field + ".dueAt"]: new Date(Date.now() + 60_000) },
            $inc: { [field + ".attempts"]: 1 },
          });
          if (!claimed.modifiedCount) continue;
          const match = { _id: row._id, [field + ".claim"]: claim };
          try {
            const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
              method: "POST", headers: { "Content-Type": "application/json" }, redirect: "error",
              signal: AbortSignal.timeout(8000),
              body: JSON.stringify({
                chat_id: chatId, message_thread_id: topic.thread, text: message(topic.key, row),
                parse_mode: "HTML",
              }),
            });
            const data = await response.json().catch(() => null);
            if (!response.ok || data?.ok !== true) {
              const retry = Number(data?.parameters?.retry_after);
              await orders.updateOne(match, { $set: { [field + ".dueAt"]: new Date(Date.now() + Math.max(60, retry || 0) * 1000) } });
              console.warn(`[telegram] ${topic.key} notification rejected (HTTP ${response.status}).`);
              continue;
            }
            await orders.updateOne(match, { $set: { [field + ".sentAt"]: new Date() },
              $unset: { [field + ".claim"]: "", [field + ".dueAt"]: "" } });
          } catch {
            console.warn(`[telegram] ${topic.key} notification could not be confirmed.`);
          }
        }
      }
    } catch {
      console.warn("[telegram] Could not process order notifications.");
    } finally {
      setTimeout(run, 10_000).unref();
    }
  }
  setTimeout(run, 5000).unref();
}

function escapeHtml(value: unknown): string {
  return String(value ?? "").replace(/[\r\n]+/g, " ").slice(0, 200)
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
}

export async function sendTelegramSecurityAlert(title: string, details: string[]): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN_NOTIFICATION?.trim() ?? "";
  const chatId = process.env.TELEGRAM_ADMIN_CHAT_ID?.trim() ?? "";
  if (!/^\d+:[A-Za-z0-9_-]+$/.test(token) || !/^-?\d+$/.test(chatId)) return;
  const thread = Number(process.env.TELEGRAM_ERROR_THREAD_ID);
  const text = [
    `<b>${escapeHtml(title)}</b>`,
    "━━━━━━━━━━━━━━━━",
    ...details.map((line) => escapeHtml(line)),
  ].join("\n");
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(5000),
      body: JSON.stringify({
        chat_id: chatId,
        ...(Number.isSafeInteger(thread) && thread >= 1 ? { message_thread_id: thread } : {}),
        text,
        parse_mode: "HTML",
      }),
    });
  } catch {
    // Non-blocking security notification
  }
}

export async function recordFailedLoginAndAlert(input: {
  scope: "admin" | "user";
  email: string;
  ip: string | null;
}): Promise<void> {
  try {
    const db = await getDb();
    const col = db.collection("security_login_attempts");
    const key = `${input.scope}:${input.ip || "unknown"}:${input.email}`;
    const now = new Date();
    const windowStart = new Date(now.getTime() - 15 * 60_000);
    const existing = await col.findOne({ _id: key as never });
    const count = existing && existing.updatedAt && new Date(existing.updatedAt) > windowStart
      ? Number(existing.count || 0) + 1
      : 1;
    await col.updateOne(
      { _id: key as never },
      { $set: { scope: input.scope, email: input.email, ip: input.ip || "unknown", count, updatedAt: now } },
      { upsert: true },
    );
    const threshold = input.scope === "admin" ? 3 : 5;
    if (count >= threshold && (count === threshold || count % threshold === 0)) {
      await sendTelegramSecurityAlert(
        input.scope === "admin" ? "🚨 Repeated Failed Admin Login" : "⚠️ Repeated Failed User Login",
        [
          `Email: ${input.email}`,
          `IP: ${input.ip || "unknown"}`,
          `Failed attempts (15m): ${count}`,
        ],
      );
    }
  } catch {
    // Do not block auth flow if alert tracking fails
  }
}

const alertLabels = {
  paid: { title: "💳 ការបង់ប្រាក់បានជោគជ័យ", status: "🟢 បានបង់ប្រាក់" },
  delivery: { title: "✅ ការបញ្ចូលហ្គេមបានជោគជ័យ", status: "🟢 បានបញ្ចូលរួច" },
  error: { title: "⚠️ ការបញ្ជាទិញត្រូវការត្រួតពិនិត្យ", status: "🟠 ត្រូវការត្រួតពិនិត្យ" },
};

function message(kind: keyof typeof alertLabels, order: Document) {
  const clean = (value: unknown) => String(value ?? "").replace(/[\r\n]+/g, " ").slice(0, 150);
  const escape = (value: unknown) => (clean(value) || "?")
    .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
  const { title, status } = alertLabels[kind];
  const amount = Number(order.totalUsd);
  const largeOrderThreshold = Number(process.env.LARGE_ORDER_ALERT_USD || 50);
  const isLargeOrder = kind === "paid" && Number.isFinite(amount) && amount >= largeOrderThreshold;
  const displayTitle = isLargeOrder ? `🚨 ការបញ្ជាទិញទំហំធំ · ${title}` : title;
  const player = [order.userId, order.zoneId].filter(Boolean).map(escape).join(" / ");
  const paymentRef = order.nextKhqr?.providerId ?? order.payment?.providerId ?? order.bankPaymentReference;
  const method = order.paymentProvider === "khqrpay" ? "KHQRPAY_ABA_V2" : escape(clean(order.paymentMethod).toUpperCase());
  const timestamp = kind === "paid" ? order.paidAt : kind === "delivery" ? order.deliveredAt : undefined;
  const date = new Date(timestamp);
  const time = Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Phnom_Penh", dateStyle: "short", timeStyle: "medium",
  }).format(date) : null;
  const divider = "━━━━━━━━━━━━━━━━";
  return [
    `<b>${displayTitle}</b>`,
    divider,
    `<b>ស្ថានភាព៖</b> <b>${status}</b>`,
    `<b>លេខបញ្ជាទិញ៖</b> <code>${escape(order.orderId)}</code>`,
    `<b>ហ្គេម៖</b> ${escape(order.gameName)}`,
    `<b>កញ្ចប់៖</b> ${escape(order.packageName)}`,
    `<b>លេខសម្គាល់អ្នកលេង៖</b> <code>${player || "?"}</code>`,
    `<b>ឈ្មោះអ្នកលេង៖</b> ${escape(order.nickname)}`,
    Number.isFinite(amount) ? `<b>ចំនួនទឹកប្រាក់៖</b> <b>$${amount.toFixed(2)} USD</b>` : "",
    kind === "paid" ? `<b>ការទូទាត់៖</b> ${method}${paymentRef ? " · <code>" + escape(paymentRef) + "</code>" : ""}` : "",
    kind === "error" ? `<b>មូលហេតុ៖</b> ${escape(clean(order.paymentIssue || order.fulfillmentIssue || order.status).replaceAll("_", " "))}` : "",
    time ? divider : "",
    time ? `<b>ពេលវេលា៖</b> ${time} (កម្ពុជា)` : "",
  ].filter(Boolean).join("\n");
}
