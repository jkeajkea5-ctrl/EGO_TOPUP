import asyncio
import unittest

import httpx

from app.services.g2bulk import G2BulkAccount, valid_base_url


class G2BulkTests(unittest.IsolatedAsyncioTestCase):
    async def test_account_check_returns_balance_only(self):
        def provider(request):
            self.assertEqual(request.method, "GET")
            self.assertEqual(str(request.url), "https://api.g2bulk.com/v1/getMe")
            self.assertEqual(request.headers["X-API-Key"], "test-key")
            return httpx.Response(200, json={
                "success": True, "balance": 8.74, "email": "private@example.test",
            })

        account = G2BulkAccount("test-key", transport=httpx.MockTransport(provider))
        self.addAsyncCleanup(account.close)
        self.assertEqual(await account.check(), {"connected": True, "availableUsd": 8.74, "currency": "USD"})

    async def test_rejected_key_does_not_retry(self):
        calls = []

        def provider(request):
            calls.append(request)
            return httpx.Response(401, json={"success": False, "message": "sensitive upstream detail"})

        account = G2BulkAccount("test-key", transport=httpx.MockTransport(provider))
        self.addAsyncCleanup(account.close)
        results = await asyncio.gather(account.check(), account.check())
        self.assertEqual(len(calls), 1)
        self.assertEqual(results, [{"connected": False, "reason": "invalid_credentials"}] * 2)

    def test_key_can_only_be_sent_to_the_official_origin(self):
        self.assertTrue(valid_base_url("https://api.g2bulk.com/v1/"))
        self.assertFalse(valid_base_url("https://api.g2bulk.com.example.test"))
        self.assertFalse(valid_base_url("http://api.g2bulk.com"))
