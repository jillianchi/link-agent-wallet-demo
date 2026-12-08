# Link Agent Wallet demo: Shared Payment Token flow

A local walkthrough of agent payments with Link Agent Wallet. It runs both sides of one purchase:

- **Buyer side:** an agent creates a SpendRequest, the buyer approves it in Link, and Link returns a Shared Payment Token (SPT).
- **Seller side:** the seller's backend redeems the token into a PaymentIntent on a Stripe sandbox.

Each step in the UI shows the exact `link-cli` command or API call and the raw response. Test mode only.

For internal use. Link Agent Wallet requires a Link account that supports agent payments (see [Enable agents to spend](https://docs.stripe.com/agentic-commerce/link-agent-wallet/use-link-wallet-pay-online)).

## Prerequisites

- Node.js 22.9 or later
- A Link account, logged in to `link-cli`
- A Stripe sandbox with a [Stripe profile](https://docs.stripe.com/get-started/account/profile)

## Set up

1. Install dependencies.

   ```bash
   npm install
   ```

2. Log in to Link. The app runs `link-cli` through `npx`, so no global install is needed.

   ```bash
   npx @stripe/link-cli auth login
   npx @stripe/link-cli payment-methods list
   ```

   The second command confirms that your Link account has a payment method.

3. Copy `.env.example` to `.env` and fill in two values from your own sandbox:

   | Variable | Where to find it |
   |---|---|
   | `STRIPE_SECRET_KEY` | Your sandbox in the Dashboard, under Developers, API keys. Must start with `sk_test_`. |
   | `NETWORK_ID` | Your sandbox's [Stripe profile](https://dashboard.stripe.com/profiles). Must start with `profile_test_`. This is the profile ID, not your `acct_…` ID. |

4. Start the app and open http://localhost:4321.

   ```bash
   npm start
   ```

   The banner at the top of the page reports whether the key, profile ID and Link login are valid.

## Run the demo

1. **Create a SpendRequest.** The agent asks for an SPT scoped to your profile. Link also requests buyer approval and returns an approval link.
2. **Buyer approves via Link app.** Approve in the app. If you don't have the app, use the approval link from step 1.
3. **Check status and retrieve the token.** Once approved, Link returns the SPT.
4. **Create PaymentIntent.** The server confirms a PaymentIntent with the token. Open the result in the test Dashboard.

The Dashboard shows a Visa ending 4242. In test mode, the token is backed by a Stripe test card. In live mode, it is backed by the buyer's own payment method.

## What the seller does

Step 4 is the seller's integration. In your own backend, the same call looks like this:

```bash
curl https://api.stripe.com/v1/payment_intents \
  -u "$STRIPE_SECRET_KEY:" \
  -H "Stripe-Version: 2026-09-30.preview" \
  -d amount=500 \
  -d currency=usd \
  -d "payment_method_data[shared_payment_granted_token]=spt_..." \
  -d confirm=true
```

Stripe clones a new PaymentMethod from the buyer's original one, so refunds and reporting behave as usual. See [Shared payment tokens: seller view](https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens?agent-seller=seller) for usage limits, the token object, webhooks and the Resolve API for third-party processors.

## Limits of this demo

- **Test mode only.** Link Pay Token has no test mode in `link-cli`, and test virtual cards are not accepted by Stripe test mode.
- **Regions.** SPTs are available in the countries listed on the [seller page](https://docs.stripe.com/agentic-commerce/concepts/shared-payment-tokens?agent-seller=seller). 
