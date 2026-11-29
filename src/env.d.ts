// Settings that may be missing, so they are optional here (the generated worker-configuration.d.ts
// only knows the values written in wrangler.jsonc).
interface Env {
  /** Push private key. Local: .dev.vars. Deployed: a Secret. Without it, buzzing works but push is skipped. */
  VAPID_PRIVATE_KEY?: string;
  /** Local testing only: the phone-reachable address to put in the QR code. */
  PUBLIC_URL?: string;
  /** Signs sessions and cookies. Local: .dev.vars. Deployed: a Secret. Required. */
  BETTER_AUTH_SECRET?: string;
  /** Better Auth Infrastructure (dashboard + abuse protection). Optional: off when missing. */
  BETTER_AUTH_API_KEY?: string;
  /** Google sign-in. Both optional: the Google button is hidden when either is missing. */
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  /** Turnstile check on "Email me a code" and "Take a number". Unset: the join check is off. */
  TURNSTILE_SECRET_KEY?: string;
  /** Aqona's own people: emails, comma-separated. They pass every queue permission check. Deployed: a Secret. */
  SUPERADMIN_EMAILS?: string;
  /** Payments: "simulated" (test checkout; on the live site only for SUPERADMIN_EMAILS), "paymongo", or unset ("coming soon"). */
  PAYMENT_PROVIDER?: string;
  /** "1" = test payments for everyone (local .dev.vars only; never set on the live site). */
  PAYMENT_TEST_EVERYONE?: string;
  /** PayMongo secret key. sk_test_: test mode (super-admins only, unless PAYMENT_TEST_EVERYONE); sk_live_: real money for everyone. Deployed: a Secret. */
  PAYMONGO_SECRET_KEY?: string;
  /** PayMongo public key (pk_...): the browser sends card details straight to PayMongo with it. */
  PAYMONGO_PUBLIC_KEY?: string;
  /** Webhook signing secret (whsk_...), from scripts/paymongo-webhook.ts. Deployed: a Secret. */
  PAYMONGO_WEBHOOK_SECRET?: string;
  /** Tests only: another address for PayMongo's API. */
  PAYMONGO_API_URL?: string;
}

// Durable Objects default to Cloudflare.Env; keep the two in step.
declare namespace Cloudflare {
  interface Env {
    VAPID_PRIVATE_KEY?: string;
    PUBLIC_URL?: string;
    /** Signs sessions and cookies. Local: .dev.vars. Deployed: a Secret. Required. */
    BETTER_AUTH_SECRET?: string;
    /** Better Auth Infrastructure (dashboard + abuse protection). Optional: off when missing. */
    BETTER_AUTH_API_KEY?: string;
    /** Google sign-in. Both optional: the Google button is hidden when either is missing. */
    GOOGLE_CLIENT_ID?: string;
    GOOGLE_CLIENT_SECRET?: string;
    /** Turnstile check on "Email me a code" and "Take a number". Unset: the join check is off. */
    TURNSTILE_SECRET_KEY?: string;
    /** Aqona's own people: emails, comma-separated. They pass every queue permission check. Deployed: a Secret. */
    SUPERADMIN_EMAILS?: string;
    PAYMENT_PROVIDER?: string;
    PAYMENT_TEST_EVERYONE?: string;
    PAYMONGO_SECRET_KEY?: string;
    PAYMONGO_PUBLIC_KEY?: string;
    PAYMONGO_WEBHOOK_SECRET?: string;
    PAYMONGO_API_URL?: string;
  }
}
