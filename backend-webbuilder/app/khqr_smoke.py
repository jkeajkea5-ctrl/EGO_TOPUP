"""Create or inspect an isolated $0.01 ABA QR without placing a storefront order."""
import argparse
import asyncio
import hashlib

from .config import get_settings
from .services.khqrpay import KHQRPayClient, PaymentError, payment_id


async def run(reference: str | None, check: str | None) -> None:
    key = get_settings().khqrpay_api_key.get_secret_value()
    if not key:
        raise SystemExit("Set KHQRPAY_API_KEY in the backend environment.")
    client = KHQRPayClient(key)
    try:
        if check:
            payment = await client.payment(payment_id(check))
        else:
            token = "ego-smoke:" + hashlib.sha256(reference.encode()).hexdigest()
            payment = await client.create(1, token, None)
            checkout = payment.customer_details()["checkoutUrl"]
            if checkout:
                print(f"Open {checkout} to scan the QR.")
        print(f"Payment {payment.id} | USD {payment.amount:.2f} | {payment.status}")
    except ValueError:
        raise SystemExit("Enter the 12-digit payment ID.") from None
    except PaymentError as error:
        raise SystemExit(f"KHQR PAY request failed ({error.kind}).") from None
    finally:
        await client.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--create", metavar="REFERENCE", help="Use the same reference to retry a QR request.")
    command.add_argument("--check", metavar="PAYMENT_ID", help="Read the current provider status.")
    args = parser.parse_args()
    asyncio.run(run(args.create, args.check))
