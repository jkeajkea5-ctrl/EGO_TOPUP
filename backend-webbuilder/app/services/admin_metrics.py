from datetime import datetime, timedelta, timezone

from ..db import InMemoryCollection


async def order_metrics(orders, now: datetime) -> dict:
    completed = {"status": "completed"}
    if isinstance(orders, InMemoryCollection):
        groups = {}
        for order in await orders.find(completed).to_list(length=None):
            key = order.get("gameName") or "Unknown game"
            group = groups.setdefault(key, {"_id": key, "revenue": 0, "count": 0})
            group["revenue"] += order.get("totalUsd", 0)
            group["count"] += 1
        sales = list(groups.values())
    else:
        sales = await orders.aggregate([
            {"$match": completed},
            {"$group": {"_id": "$gameName", "revenue": {"$sum": "$totalUsd"}, "count": {"$sum": 1}}},
        ]).to_list(length=None)

    local_tz = timezone(timedelta(hours=7))
    hour = now.astimezone(local_tz).replace(minute=0, second=0, microsecond=0)
    start = hour - timedelta(hours=23)
    series = [{"label": (start + timedelta(hours=4 * i)).strftime("%H:%M"), "revenue": 0.0, "orders": 0}
              for i in range(6)]
    lower = start.astimezone(timezone.utc).isoformat()
    recent = await orders.find({"$or": [
        {"createdAt": {"$gte": lower}},
        {"status": "completed", "paidAt": {"$gte": lower}},
    ]}, {"createdAt": 1, "paidAt": 1, "status": 1, "totalUsd": 1}).to_list(length=None)

    def bucket(value):
        try:
            timestamp = datetime.fromisoformat(value)
            if timestamp.tzinfo is None:
                timestamp = timestamp.replace(tzinfo=timezone.utc)
        except (TypeError, ValueError):
            return None
        if not start <= timestamp <= now:
            return None
        return series[int((timestamp - start).total_seconds() // 14400)]

    for order in recent:
        created = bucket(order.get("createdAt"))
        if created is not None:
            created["orders"] += 1
        if order.get("status") == "completed":
            paid = bucket(order.get("paidAt") or order.get("createdAt"))
            if paid is not None:
                paid["revenue"] += order.get("totalUsd", 0)
    for point in series:
        point["revenue"] = round(point["revenue"], 2)

    total = round(sum(group["revenue"] for group in sales), 2)
    top = sorted(sales, key=lambda row: (-row["revenue"], row["_id"] or ""))[:4]
    return {
        "totalOrders": await orders.count_documents({}),
        "openOrders": await orders.count_documents({"status": {"$in": ["pending_payment", "pending_fulfillment"]}}),
        "completedOrders": sum(group["count"] for group in sales),
        "totalRevenueUsd": total,
        "activity": series,
        "topGames": [{"name": row["_id"] or "Unknown game", "revenue": round(row["revenue"], 2),
                      "count": row["count"]} for row in top],
    }
