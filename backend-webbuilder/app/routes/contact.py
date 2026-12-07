import uuid
from datetime import datetime, timezone

from fastapi import APIRouter
from pydantic import BaseModel

from ..db import get_db

router = APIRouter(prefix="/api", tags=["contact"])


class ContactRequest(BaseModel):
    name: str
    contact: str
    topic: str = "Order Support"
    orderId: str = ""
    message: str


@router.post("/contact")
async def submit_contact(payload: ContactRequest):
    db = get_db()
    ticket_id = f"TKT-{uuid.uuid4().hex[:6].upper()}"
    doc = {
        "ticketId": ticket_id,
        "name": payload.name.strip(),
        "contact": payload.contact.strip(),
        "topic": payload.topic.strip(),
        "orderId": payload.orderId.strip(),
        "message": payload.message.strip(),
        "status": "open",
        "createdAt": datetime.now(timezone.utc).isoformat(),
    }
    await db["tickets"].insert_one(doc)
    return {"ticketId": ticket_id, "status": "open", "message": "Support ticket received. We will reply shortly."}
