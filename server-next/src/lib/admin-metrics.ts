import type { Db } from "mongodb";

export type OrderMetricRange = "today" | "7d" | "1m" | "all";

const BANGKOK_OFFSET_MS = 7 * 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

function bangkokMidnight(now: Date, daysBack = 0) {
  const local = new Date(now.getTime() + BANGKOK_OFFSET_MS);
  return new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - daysBack) - BANGKOK_OFFSET_MS);
}

function startOfBangkokYear(year: number) {
  return new Date(Date.UTC(year, 0, 1) - BANGKOK_OFFSET_MS);
}

function localParts(value: Date) {
  const local = new Date(value.getTime() + BANGKOK_OFFSET_MS);
  return { year: local.getUTCFullYear(), month: local.getUTCMonth(), day: local.getUTCDate(), hour: local.getUTCHours() };
}

function formatLabel(value: Date, range: OrderMetricRange) {
  const p = localParts(value);
  if (range === "today") return `${String(p.hour).padStart(2, "0")}:00`;
  if (range === "all") return String(p.year);
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Bangkok", day: "2-digit", month: "short" }).format(value);
}

export async function getOrderMetrics(db: Db, range: OrderMetricRange = "today") {
  const now = new Date();
  const todayStart = bangkokMidnight(now);
  const from = range === "today" ? todayStart : range === "7d" ? bangkokMidnight(now, 6) : range === "1m" ? bangkokMidnight(now, 29) : undefined;
  const unit = range === "today" ? "hour" : range === "all" ? "year" : "day";
  const createdMatch = from ? { metricCreatedAt: { $gte: from, $lte: now } } : { metricCreatedAt: { $ne: null, $lte: now } };
  const paidMatch = from ? { metricPaidAt: { $gte: from, $lte: now } } : { metricPaidAt: { $ne: null, $lte: now } };
  const completedMatch = { status: "completed", ...paidMatch };
  const orders = db.collection("orders");

  const [openOrders, facets] = await Promise.all([
    orders.countDocuments({ status: { $in: ["pending_payment", "pending_fulfillment", "processing", "manual_review"] } }),
    orders.aggregate<{
      created: { _id: Date; count: number }[];
      paid: { _id: Date; revenue: number; count: number }[];
      salesSummary: { revenue: number; count: number }[];
      topGames: { _id: string | null; revenue: number; count: number }[];
    }>([
      { $addFields: {
        metricCreatedAt: { $convert: { input: "$createdAt", to: "date", onError: null, onNull: null } },
        metricPaidAt: { $convert: { input: { $ifNull: ["$paidAt", "$createdAt"] }, to: "date", onError: null, onNull: null } },
        metricAmount: { $convert: { input: "$totalUsd", to: "double", onError: 0, onNull: 0 } },
      } },
      { $facet: {
        created: [
          { $match: createdMatch },
          { $group: { _id: { $dateTrunc: { date: "$metricCreatedAt", unit, timezone: "Asia/Bangkok" } }, count: { $sum: 1 } } },
        ],
        paid: [
          { $match: completedMatch },
          { $group: { _id: { $dateTrunc: { date: "$metricPaidAt", unit, timezone: "Asia/Bangkok" } },
            revenue: { $sum: "$metricAmount" }, count: { $sum: 1 } } },
        ],
        salesSummary: [
          { $match: completedMatch },
          { $group: { _id: null, revenue: { $sum: "$metricAmount" }, count: { $sum: 1 } } },
        ],
        topGames: [
          { $match: completedMatch },
          { $group: { _id: "$gameName", revenue: { $sum: "$metricAmount" }, count: { $sum: 1 } } },
          { $sort: { revenue: -1, _id: 1 } },
          { $limit: 4 },
        ],
      } },
    ]).toArray(),
  ]);

  const grouped = facets[0] ?? { created: [], paid: [], salesSummary: [], topGames: [] };
  const created = new Map(grouped.created.map((point) => [point._id.getTime(), point.count]));
  const paid = new Map(grouped.paid.map((point) => [point._id.getTime(), point]));

  let bucketStarts: Date[];
  if (range === "today") {
    bucketStarts = Array.from({ length: 24 }, (_, hour) => new Date(todayStart.getTime() + hour * 60 * 60_000));
  } else if (range === "7d" || range === "1m") {
    const count = range === "7d" ? 7 : 30;
    bucketStarts = Array.from({ length: count }, (_, i) => new Date(from!.getTime() + i * DAY_MS));
  } else {
    const first = grouped.created.reduce<Date | undefined>((earliest, point) =>
      !earliest || point._id < earliest ? point._id : earliest, undefined);
    const currentYear = localParts(now).year;
    const firstYear = first ? localParts(first).year : currentYear;
    bucketStarts = Array.from({ length: currentYear - firstYear + 1 }, (_, i) => startOfBangkokYear(firstYear + i));
  }

  const activity = bucketStarts.map((start) => {
    const summary = paid.get(start.getTime());
    return {
      label: formatLabel(start, range),
      revenue: Number((summary?.revenue ?? 0).toFixed(2)),
      orders: created.get(start.getTime()) ?? 0,
    };
  });
  const totalRevenueUsd = grouped.salesSummary[0]?.revenue ?? 0;
  const completedOrders = grouped.salesSummary[0]?.count ?? 0;
  const totalOrders = activity.reduce((sum, point) => sum + point.orders, 0);

  return {
    range,
    totalOrders,
    openOrders,
    completedOrders,
    totalRevenueUsd: Number(totalRevenueUsd.toFixed(2)),
    activity,
    topGames: grouped.topGames.map((game) => ({
      name: game._id || "Unknown game",
      revenue: Number(game.revenue.toFixed(2)),
      count: game.count,
    })),
  };
}
