from __future__ import annotations

import logging
from typing import Any, Dict, List, Optional
from bson import ObjectId
from motor.motor_asyncio import AsyncIOMotorClient, AsyncIOMotorDatabase
from pymongo.errors import PyMongoError
from pymongo.read_concern import ReadConcern
from pymongo.write_concern import WriteConcern

from .config import get_settings

logger = logging.getLogger("ego_topup.db")


class InMemoryCursor:
    def __init__(self, docs: List[Dict[str, Any]]):
        self._docs = docs

    def sort(self, key_or_list: Any, direction: int = 1) -> "InMemoryCursor":
        if isinstance(key_or_list, list):
            for k, d in reversed(key_or_list):
                self._docs.sort(key=lambda x: (x.get(k) is None, x.get(k, "")), reverse=(d < 0))
        else:
            self._docs.sort(
                key=lambda x: (x.get(key_or_list) is None, x.get(key_or_list, "")),
                reverse=(direction < 0),
            )
        return self

    def limit(self, n: int) -> "InMemoryCursor":
        self._docs = self._docs[:n]
        return self

    async def to_list(self, length: Optional[int] = None) -> List[Dict[str, Any]]:
        if length is None:
            return [dict(d) for d in self._docs]
        return [dict(d) for d in self._docs[:length]]


def _match(doc: Dict[str, Any], filt: Optional[Dict[str, Any]]) -> bool:
    if not filt:
        return True
    for k, v in filt.items():
        if k == "$or":
            if not any(_match(doc, sub) for sub in v):
                return False
            continue
        val = doc.get(k)
        if isinstance(v, dict):
            for op, target in v.items():
                if op == "$regex":
                    import re
                    flags = re.IGNORECASE if v.get("$options") == "i" else 0
                    if not re.search(target, str(val or ""), flags):
                        return False
                elif op == "$in":
                    if val not in target:
                        return False
                elif op == "$gte":
                    if val is None or val < target:
                        return False
        else:
            if val != v:
                return False
    return True


class InMemoryCollection:
    def __init__(self, name: str):
        self.name = name
        self._docs: List[Dict[str, Any]] = []

    async def count_documents(self, filt: Optional[Dict[str, Any]] = None) -> int:
        return sum(1 for d in self._docs if _match(d, filt))

    async def find_one(self, filt: Optional[Dict[str, Any]] = None) -> Optional[Dict[str, Any]]:
        for d in self._docs:
            if _match(d, filt):
                return dict(d)
        return None

    def find(self, filt: Optional[Dict[str, Any]] = None, projection: Optional[Dict[str, int]] = None) -> InMemoryCursor:
        matched = [dict(d) for d in self._docs if _match(d, filt)]
        if projection:
            matched = [{key: value for key, value in doc.items() if projection.get(key)} for doc in matched]
        return InMemoryCursor(matched)

    async def insert_one(self, doc: Dict[str, Any]) -> Any:
        copy = dict(doc)
        if "_id" not in copy:
            copy["_id"] = str(ObjectId())
        self._docs.append(copy)

        class _Res:
            inserted_id = copy["_id"]

        return _Res()

    async def insert_many(self, docs: List[Dict[str, Any]]) -> None:
        for d in docs:
            await self.insert_one(d)

    async def update_one(self, filt: Dict[str, Any], update: Dict[str, Any], upsert: bool = False) -> Any:
        for idx, d in enumerate(self._docs):
            if _match(d, filt):
                if "$set" in update:
                    d.update(update["$set"])
                if "$inc" in update:
                    for k, v in update["$inc"].items():
                        d[k] = (d.get(k) or 0) + v
                self._docs[idx] = d

                class _Res:
                    matched_count = 1
                    modified_count = 1

                return _Res()
        if upsert:
            new_doc = dict(filt)
            if "$set" in update:
                new_doc.update(update["$set"])
            await self.insert_one(new_doc)

        class _Res0:
            matched_count = 0
            modified_count = 0

        return _Res0()

    async def delete_one(self, filt: Dict[str, Any]) -> None:
        for idx, d in enumerate(self._docs):
            if _match(d, filt):
                self._docs.pop(idx)
                return

    async def create_index(self, *args: Any, **kwargs: Any) -> None:
        return None


class InMemoryDatabase:
    def __init__(self):
        self._cols: Dict[str, InMemoryCollection] = {}

    def __getitem__(self, name: str) -> InMemoryCollection:
        if name not in self._cols:
            self._cols[name] = InMemoryCollection(name)
        return self._cols[name]


class DatabaseManager:
    client: Optional[AsyncIOMotorClient] = None
    db: Any = None
    mode: str = "uninitialized"

    async def connect(self) -> None:
        settings = get_settings()
        durable = bool(
            settings.webbuilder_api_key.get_secret_value()
            or settings.webbuilder_webhook_secret.get_secret_value()
            or settings.khqrpay_api_key.get_secret_value()
        )
        uri = (settings.mongodb_uri or "").strip()
        if uri and "<username>" not in uri and "<password>" not in uri:
            try:
                client = AsyncIOMotorClient(uri, serverSelectionTimeoutMS=5000)
                await client.admin.command("ping")
                self.client = client
                self.db = client.get_database(
                    settings.mongodb_db_name,
                    read_concern=ReadConcern("majority") if durable else None,
                    write_concern=WriteConcern(w="majority", j=True) if durable else None,
                )
                self.mode = "mongodb_atlas"
                logger.info("Connected to MongoDB Atlas database '%s'", settings.mongodb_db_name)
                return
            except PyMongoError as exc:
                client.close()
                if durable:
                    raise RuntimeError("WebBuilder requires an available MongoDB database") from None
                logger.warning("MongoDB connection failed (%s); using in-memory fallback.", exc)

        if durable:
            raise RuntimeError("Set MONGODB_URI to enable the WebBuilder integration")
        self.client = None
        self.db = InMemoryDatabase()
        self.mode = "in_memory_fallback"
        logger.warning("MONGODB_URI not configured; running with in-memory fallback store.")

    async def close(self) -> None:
        if self.client is not None:
            self.client.close()
            self.client = None


db_manager = DatabaseManager()


def get_db() -> AsyncIOMotorDatabase | InMemoryDatabase:
    return db_manager.db
