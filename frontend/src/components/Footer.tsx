export function Footer({ telegramUrl }: { telegramUrl?: string }) {
  return (
    <>
      <footer className="vigoFooter">
        <div className="vigoFooterBottom">
          <p>© {new Date().getFullYear()} EGO TOPUP. All rights reserved.</p>
          <span className="vigoFooterPayments">
            We accept:{" "}
            <img
              src="/payments/aba-khqr-we-accept.svg"
              alt="ABA and KHQR"
              loading="lazy"
            />
          </span>
          <p className="vigoFooterBuiltBy">
            Credit: <a href="https://t.me/webserviceup" target="_blank" rel="noopener noreferrer">Web Builder Service</a>
          </p>
        </div>
      </footer>

      <a
        href={telegramUrl || "https://t.me/egotopup_support"}
        target="_blank"
        rel="noreferrer"
        className="vigoFloatingSupport"
        aria-label="ត្រូវការជំនួយ?"
        title="24/7 Telegram Support"
      >
        <img src="/branding/ego-logo.png" alt="EGO TOPUP Support" />
        <span className="vigoFloatingSupportLabel">ត្រូវការជំនួយ?</span>
      </a>
    </>
  );
}
