import unittest
from datetime import datetime, timedelta, timezone

from app.services.admin_metrics import order_metrics
from test_webbuilder import TestDatabase


class AdminMetricsTests(unittest.IsolatedAsyncioTestCase):
    async def test_totals_include_old_orders_and_chart_uses_real_payment_times(self):
        db = TestDatabase()
        now = datetime(2026, 12, 7, 0, 30, tzinfo=timezone.utc)
        older = (now - timedelta(days=2)).isoformat()
        db.mongo.orders.insert_many([
            {"gameName": "Free Fire", "status": "completed", "totalUsd": 1.25, "createdAt": older}
            for _ in range(55)
        ])
        db.mongo.orders.insert_many([
            {"gameName": "Free Fire", "status": "pending_payment", "totalUsd": 100, "createdAt": now.isoformat()},
            {"gameName": "Free Fire", "status": "completed", "totalUsd": 2.5,
             "createdAt": older, "paidAt": now.isoformat()},
        ])
        metrics = await order_metrics(db["orders"], now)
        self.assertEqual(metrics["totalOrders"], 57)
        self.assertEqual(metrics["completedOrders"], 56)
        self.assertEqual(metrics["totalRevenueUsd"], 71.25)
        self.assertEqual(metrics["openOrders"], 1)
        self.assertEqual(sum(row["orders"] for row in metrics["activity"]), 1)
        self.assertEqual(sum(row["revenue"] for row in metrics["activity"]), 2.5)
        self.assertEqual(metrics["topGames"], [{"name": "Free Fire", "revenue": 71.25, "count": 56}])

    async def test_empty_dashboard_has_zero_activity(self):
        db = TestDatabase()
        metrics = await order_metrics(db["orders"], datetime.now(timezone.utc))
        self.assertEqual(metrics["topGames"], [])
        self.assertEqual(metrics["totalRevenueUsd"], 0)
        self.assertTrue(all(point["orders"] == point["revenue"] == 0 for point in metrics["activity"]))
