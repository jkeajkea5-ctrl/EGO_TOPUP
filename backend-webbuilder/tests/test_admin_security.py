import asyncio
import unittest
from unittest.mock import patch

import httpx
from fastapi import FastAPI

from app import admin_access, auth
from app.config import Settings
from app.db import db_manager
from app.routes import admin, admin_security, auth_wallet
from test_webbuilder import TestDatabase

OWNER = "owner@example.com"
MEMBER = "member@example.com"
PASSWORD = "unit-test-admin-password"


class AdminSecurityTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.db = TestDatabase()
        self.db.mongo.users.create_index("email", unique=True)
        self.db.mongo.users.insert_one({
            "email": OWNER, "name": "Owner", "role": "admin", "passwordHash": auth.hash_password(PASSWORD),
        })
        await admin_access.migrate(self.db)
        settings = Settings(_env_file=None, admin_owner_email=OWNER,
                            admin_allowed_ips="192.0.2.10/32", admin_trusted_proxies="127.0.0.1/32")
        self.enterContext(patch.object(db_manager, "db", self.db))
        self.enterContext(patch.object(admin_access, "get_settings", return_value=settings))
        self.enterContext(patch.object(auth, "get_settings", return_value=settings))

        app = FastAPI()
        app.include_router(admin.router)
        app.include_router(admin_security.owner_router)
        app.include_router(admin_security.invite_router)
        app.include_router(auth_wallet.router)
        self.app = app

    def from_ip(self, ip):
        transport = httpx.ASGITransport(app=self.app, client=(ip, 12345))
        client = httpx.AsyncClient(transport=transport, base_url="http://test")
        self.addAsyncCleanup(client.aclose)
        return client

    async def login(self, client, email=OWNER):
        return await client.post("/api/admin/login", json={"email": email, "password": PASSWORD})

    async def test_blocks_unapproved_ip_and_spoofed_forwarding(self):
        client = self.from_ip("198.51.100.99")
        for path in ("/api/admin/access", "/api/admin/dashboard", "/api/admin/security"):
            response = await client.get(path, headers={"X-Forwarded-For": "192.0.2.10"})
            self.assertEqual(response.status_code, 403)
        self.assertEqual((await self.login(client)).status_code, 403)
        trusted = self.from_ip("127.0.0.1")
        self.assertEqual((await trusted.get("/api/admin/access", headers={"X-Forwarded-For":"192.0.2.10"})).status_code, 204)
        self.assertEqual((await trusted.get("/api/admin/access", headers={"X-Forwarded-For":"192.0.2.10, 198.51.100.99"})).status_code, 403)
        self.assertEqual((await trusted.get("/api/admin/access", headers=[
            ("X-Forwarded-For","192.0.2.10"), ("X-Forwarded-For","198.51.100.99"),
        ])).status_code, 403)

    async def test_owner_invite_is_bound_to_recipient_and_first_ip(self):
        owner = self.from_ip("192.0.2.10")
        other = self.from_ip("198.51.100.26")
        approved = self.from_ip("198.51.100.25")
        login = await self.login(owner)
        self.assertEqual(login.status_code, 200)
        headers = {"Authorization": "Bearer " + login.json()["accessToken"]}
        create = await owner.post("/api/admin/security/admins", headers=headers,
                                  json={"email":MEMBER, "name":"Member", "password":PASSWORD})
        self.assertEqual(create.status_code, 201)
        invite = await owner.post("/api/admin/security/invites", headers=headers, json={"email":MEMBER})
        self.assertEqual(invite.status_code, 201)
        self.assertEqual(invite.headers["Cache-Control"], "no-store")
        token = invite.json()["token"]
        self.assertIsNone(self.db.mongo.admin_ip_invites.find_one({"_id":token}))
        self.assertEqual((await approved.get("/api/admin/access")).status_code, 403)

        response = await approved.post("/api/admin-invites/redeem", json={"token":token, "ip":"192.0.2.2"})
        self.assertEqual(response.status_code, 204)
        self.assertEqual((await approved.get("/api/admin/access")).status_code, 204)
        self.assertEqual((await other.post("/api/admin-invites/redeem", json={"token":token})).status_code, 409)
        self.assertEqual((await other.get("/api/admin/access")).status_code, 403)
        self.assertEqual((await self.login(approved, OWNER)).status_code, 403)
        member_login = await self.login(approved, MEMBER)
        self.assertEqual(member_login.status_code, 200)
        member = {"Authorization":"Bearer " + member_login.json()["accessToken"]}
        self.assertEqual((await approved.get("/api/auth/me", headers=member)).status_code, 200)
        self.assertEqual((await owner.get("/api/auth/me", headers=member)).status_code, 401)
        self.assertEqual((await approved.get("/api/admin/security", headers=member)).status_code, 403)
        self.assertEqual((await approved.post("/api/auth/login", json={"email":MEMBER,"password":PASSWORD})).status_code, 401)

    async def test_two_ips_cannot_claim_same_invite_and_expired_invites_fail(self):
        owner = self.from_ip("192.0.2.10")
        login = await self.login(owner)
        headers = {"Authorization": "Bearer " + login.json()["accessToken"]}
        invite = await owner.post("/api/admin/security/invites", headers=headers, json={"email":OWNER})
        token = invite.json()["token"]
        first = self.from_ip("198.51.100.25")
        second = self.from_ip("198.51.100.26")
        claims = await asyncio.gather(
            first.post("/api/admin-invites/redeem", json={"token":token}),
            second.post("/api/admin-invites/redeem", json={"token":token}),
        )
        self.assertEqual(sorted(r.status_code for r in claims), [204, 409])
        expired = await owner.post("/api/admin/security/invites", headers=headers, json={"email":OWNER})
        expired_token = expired.json()["token"]
        self.db.mongo.admin_ip_invites.update_one({"_id":admin_security.digest(expired_token)}, {"$set":{"expiresAt":0}})
        self.assertEqual((await first.post("/api/admin-invites/redeem", json={"token":expired_token})).status_code, 404)
