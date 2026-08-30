// Security response headers.
//
// Applies a conservative set of HTTP security headers to every
// Worker response. Headers that target browser-side enforcement
// (CSP, frame-ancestors, Permissions-Policy) are only set on HTML
// responses — JSON API responses don't need them, and including a
// strict CSP on JSON would be ignored anyway.

interface HeaderBag {
  set: (name: string, value: string) => void;
}

// Strict CSP compatible with the Vite-built frontend.
//
// Resources the built app actually loads:
//   - scripts: /assets/*.js (same-origin)
//   - styles:  /assets/*.css (same-origin) and
//              https://fonts.googleapis.com
//   - fonts:   https://fonts.gstatic.com
//   - images:  same-origin + data: (favicons)
//   - frames:  https://js.stripe.com (Stripe Elements) and
//              https://hooks.stripe.com (3DS / Checkout)
//   - form:    https://checkout.stripe.com (Stripe Checkout redirect)
//   - connect: same-origin + https://api.stripe.com (Stripe API)
//
// Notes:
//   - 'unsafe-inline' for styles is required by some Tailwind v4
//     utility patterns that emit inline style attributes.
//   - Stripe's hosted Checkout posts to checkout.stripe.com via a
//     top-level form redirect, so form-action must allow that host.
//   - frame-ancestors 'none' denies any embedding of the admin UI.
const CSP = [
  "default-src 'self'",
  // No inline scripts in the build, but 'unsafe-inline' is kept
  // disabled so any future regression is loud rather than silent.
  "script-src 'self'",
  // Tailwind + Preact occasionally inject inline styles.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: blob:",
  "connect-src 'self' https://api.stripe.com",
  "frame-src https://js.stripe.com https://hooks.stripe.com https://checkout.stripe.com",
  "form-action 'self' https://checkout.stripe.com",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

// Conservative permissions policy: deny powerful features the app
// doesn't use. Cameras, mics, geolocation etc. should never be
// needed by a salon booking app.
const PERMISSIONS_POLICY = [
  "camera=()",
  "microphone=()",
  "geolocation=()",
  "payment=()",
  "usb=()",
  "magnetometer=()",
  "gyroscope=()",
  "accelerometer=()",
].join(", ");

function setIfHtml(headers: HeaderBag, contentType: string | undefined): boolean {
  if (!contentType) return false;
  return contentType.toLowerCase().includes("text/html");
}

export function applySecurityHeaders(
  response: Response,
  contentType: string | undefined,
): Response {
  // Always-on headers.
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("Permissions-Policy", PERMISSIONS_POLICY);
  response.headers.set("Cross-Origin-Opener-Policy", "same-origin");

  // CSP / HSTS only on HTML responses.
  if (setIfHtml(response.headers, contentType)) {
    response.headers.set("Content-Security-Policy", CSP);

    // HSTS: only meaningful when served over HTTPS, which Workers
    // always are in production. One year, include subdomains.
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=31536000; includeSubDomains",
    );
  }

  return response;
}