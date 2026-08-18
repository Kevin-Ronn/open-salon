import Stripe from "stripe";

let stripeClient: Stripe | null = null;

export function getStripeClient(secretKey: string): Stripe {
  if (!stripeClient) {
    stripeClient = new Stripe(secretKey, {
      httpClient: Stripe.createFetchHttpClient(fetch),
    });
  }

  return stripeClient;
}

export function getStripeCryptoProvider() {
  return Stripe.createSubtleCryptoProvider();
}
