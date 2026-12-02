# Payments system design: one provider, easy to replace

**Status: proposal, 30 November 2026, rewritten 1 December 2026. Step 0 (§11) was built on 2 December 2026. The adapters and later steps haven't been started. The owner is leaning towards Cashfree, but the final choice depends on approval, test results and total cost.**
It covers taking payments, refunds, seller payouts, disputes and matching records. The legal points are an engineer's reading of published rules, not legal advice. A lawyer and a CA must confirm them before anything in §11 that depends on them.

## 1. Summary

1. **CropBid uses one payment provider at a time.** Buyers, sellers and admins never choose one, and there is no automatic routing.
2. **All provider code sits behind one adapter.** Deals, baskets, wallets, refunds and payout rules use the adapter. They never use Razorpay or Cashfree directly.
3. **Changing provider is a developer job.** Build the Razorpay and Cashfree adapters now, but **turn on only one**. To change provider, retest the other adapter, set up its keys, webhook and approvals, then change the setting. Deal, basket, wallet and payout rules stay the same.
4. **The adapter can't move old payments.** Refunds and disputes stay with the account that took the money. Each payment saves that account's name, so the old adapter stays for **old payments only** until they are finished.
5. **Use one CropBid payment page for the website and app.** After one app update, changing provider shouldn't need another. The provider must approve this, and it must work on real phones.
6. **Allow bank transfer for wholesale** in the same provider's checkout, if it approves. At public prices, a 2% online fee uses up our whole 2%.
7. **Keep our own record of the money.** Today `paymentStatus` stores a decision ("release", "refund") but reads as if the money moved. Keep it as the decision. Add records of what was captured, what is owed, and each attempt to send it.
8. **Split payouts are probably not available to CropBid yet.** Razorpay Route requires domestic turnover above ₹40 lakh (or exports above ₹5 lakh). That mirrors an RBI condition (§3), so Cashfree may apply it too.

| If we change provider | What happens |
|---|---|
| Deal, basket, wallet, refund and payout rules | No changes |
| Server adapter and payment page's checkout file | Already there for Razorpay and Cashfree, but retest them. Add new ones for any other provider |
| Keys, webhook, security policy, and provider names in legal and help text | Update |
| App | No new release after the payment page ships, if the new provider allows it |
| Old payments | Stay with the old account |

**First question for a lawyer, before taking more payments:** may CropBid receive buyers' money into its own account and pay sellers from it? This also applies to manual transfers. **Changing provider or using a payout API doesn't answer it.**

## 2. Requirements

### What it must do

- Use one provider for all new payments, and let developers replace it without changing business rules.
- Show who is owed what, why, since when, and whether it has been sent.
- Pay each seller the right amount once, including after a crash, timeout or double click.
- Refund the right payment, normally to the original payment method. Include the buyer's share of delivery, and shop-order fees once.
- Cover trade deals, baskets across several shops, wallet top-ups, wholesale bank transfers, duplicate payments and payments for cancelled orders.
- Handle failed and returned payouts, refunds that fail later, and chargebacks.
- Match our records to provider settlements and the bank statement.
- Keep refunds and records working for old payments after a provider change.

### How well it must do it

| Need | Target |
|---|---|
| Correctness | No duplicate transfers. If a result is unknown, stop and check; never guess |
| Easy to replace | A new provider doesn't change deal, basket, wallet, refund or payout rules |
| Simple | No provider choice, routing rules or admin switch |
| Scale | Built for low volume on one API server. Plan for 1,000 captures a day; this is a design ceiling, not a forecast |
| Speed | Webhook saved and answered within 5 seconds. Refund sent to the provider within 15 minutes of approval. No payout time promised to sellers yet |
| Provider outage | Show "Payments are unavailable right now". Existing orders stay as they are, and unfinished work waits. **There is no automatic backup** |
| Cost | No new infrastructure: Postgres and the existing API process |
| Privacy | Account details encrypted, every full read audited, none in logs or webhook copies |

### Out of scope

Using two providers for new payments, automatic backup, spending wallet credits, paying one deal with several transfers, inspected-quality settlement (CLAUDE.md §2b), paying carriers, business credit and non-rupee payouts. Inspection will need partial refunds, so the records allow them (§5).

## 3. What limits the design

### Rules

From the [RBI Payment Aggregator Directions](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896), as updated 11 November 2026:

| Rule | Effect on CropBid |
|---|---|
| A marketplace counts as a "merchant" (4(f)). A payment aggregator cannot run a marketplace (10(b)) | CropBid should use a licensed aggregator, not become one. Collecting for sellers and paying them from our own account may itself count as aggregation. **This is our inference, so ask the lawyer** |
| An aggregator may pay a third party on a merchant's instruction only if the merchant has turnover above ₹40 lakh (or exports above ₹5 lakh), **and** the third party deals with the payer over the purchase or delivery (Table 1) | Both conditions need written confirmation. The second may clash with our names-only model (§2d), where CropBid is the only contact and delivers the goods. The buyer does see the seller's name; only the provider and lawyer can say if that is enough |
| Merchants need due diligence, with a simpler route for smaller ones (13) | Ask whether each seller must be onboarded, and who does it. Our manual PAN check may not be enough |
| Refunds go to the original payment method unless the payer asks for another method of their own (10(f)) | **A manual bank refund is an exception.** It needs the payer's instruction on record |
| Settlement timing is set by contract (Table 1) | We found nothing that ties settlement to delivery. The hold has to be in the provider's contract |

"Escrow" in our UI means "held until delivery is confirmed". It is not proof of a legal escrow account. Ask the lawyer whether we may keep using the word.

**Tax (for the CA).** TDS on marketplace sales (the old s.194O) appears to have moved to s.393 of the Income-tax Act 2025. Secondary sources mostly say 0.1%. They disagree on the individual and HUF threshold, and none covers farm produce. Also ask about GST TCS, and whether GST on our 2% fee is added on top or included. **Don't hardcode any rate.** Tax may be due when the amount is credited to the seller rather than when it is paid, so the CA also needs to confirm the trigger.

### Providers

We compared both to write their adapters and choose which **one** to turn on. Documentation read on 30 November and 1 December 2026. "Not found" means it wasn't on the pages we read, not that the feature doesn't exist. **Confirm every row in the sandbox before relying on it.**

#### Taking payments

| | Razorpay | Cashfree |
|---|---|---|
| Company has a new PAN | [Needs a new account](https://razorpay.com/docs/payments/change-business-information.md). Old payment history stays there. The page doesn't mention refunds from the old account | Not found |
| Order creation | [`receipt` must be unique](https://razorpay.com/docs/api/orders/create.md), up to 40 characters. A repeat is rejected, but [orders can be filtered by it](https://razorpay.com/docs/api/orders/fetch-all.md) | We choose a unique `order_id` (3 to 45 characters). [Safe retry key must be a UUID](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create.md). The same key with a different body is [rejected](https://www.cashfree.com/docs/api-reference/api-best-practices.md) |
| Buyer details | We can prefill them | Customer ID and phone appear to be required. Phone format isn't clear, so test it |
| Close an unpaid order | **No way found** in the [Orders API](https://razorpay.com/docs/api/orders/). A [checkout timeout](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/integration-steps.md) closes the window, not the order | [Terminate Order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/terminate.md), but it may not succeed, so check the result. Any pending payment must finish first |
| Late success | A failed payment can still go through. Razorpay [checks with the bank for 3 days](https://razorpay.com/docs/payments/payments/late-authorisation.md) | A payment started before the order expired can still succeed until [its time limit ends](https://www.cashfree.com/docs/payments/online/resources/payment-lifecycle.md). After that, it is reversed. A late success after termination isn't explained |
| Capture | [Dashboard setting or set on the order](https://razorpay.com/docs/payments/payments/capture-settings.md). Payments not captured in time are refunded | [Captured straight away](https://www.cashfree.com/docs/payments/features/pre-authorisation.md) unless pre-authorisation is enabled. Leave it off |
| App checkout | The docs say its React Native plugin [doesn't support Expo](https://razorpay.com/docs/payments/payment-gateway/react-native-integration/standard/troubleshooting-faqs.md), and the result [`handler` isn't supported in a WebView](https://razorpay.com/docs/payments/payment-gateway/callback-url.md). **Our app uses that handler in a WebView** | [The React Native kit supports Expo](https://www.cashfree.com/docs/payments/online/mobile/react-native.md), but needs a native build. [Package approval](https://www.cashfree.com/docs/payments/online/go-live/whitelist.md) and [app store install](https://www.cashfree.com/docs/payments/online/mobile/misc/cashfree_integrity.md) rules apply. Opening web checkout from an app isn't covered |
| List everything by date | [Payments](https://razorpay.com/docs/api/payments/fetch-all-payments.md), [refunds](https://razorpay.com/docs/api/refunds/fetch-all.md) and [settlements](https://razorpay.com/docs/api/settlements/fetch-recon.md) | [Payments, refunds and disputes](https://www.cashfree.com/docs/api-reference/payments/latest/pg-reconciliation/pg-reconciliation.md), plus [settlements](https://www.cashfree.com/docs/api-reference/payments/latest/settlement-reconciliation/settlement-reconciliation.md) |
| Chargebacks | [3 business days for a first chargeback](https://razorpay.com/docs/payments/disputes/chargeback-fees-and-penalties.md), then 2, then 1 at later stages. Money is taken when it opens. [Evidence can be sent by API](https://razorpay.com/docs/api/disputes/contest.md). Refunds are blocked while it is open | [3 calendar days, or 1 for some fraud cases](https://www.cashfree.com/docs/payments/manage/disputes/disputes-faqs.md), then 2, then 1. Money is taken when it opens. [Evidence can be sent by API](https://www.cashfree.com/docs/payments/manage/disputes/disputes-apis.md), except for arbitration |

#### Bank transfers from buyers

The buyer sends NEFT, RTGS or IMPS to a **virtual account**: an account number used to identify their payment. It can be part of the provider's checkout or a separate product.

| | Razorpay | Cashfree |
|---|---|---|
| Public virtual account price, before GST | Smart Collect: [1%, up to ₹10](https://razorpay.com/pricing/). The same page also lists it as included at no extra cost, **so ask which is right** | [From ₹20 each](https://www.cashfree.com/docs/help/account/pricing). The [price list](https://www.cashfree.com/payment-gateway-charges/) says ₹20 |
| Public online price, before GST | [2%, or 2.15% for business credit cards](https://razorpay.com/pricing/). UPI is included in the 2% | [About 1.95%, or 2.25% for business credit cards](https://www.cashfree.com/payment-gateway-charges/). Other methods may differ, and the new-merchant offer's dates aren't clear |
| Inside checkout | [Yes, if support turns it on](https://razorpay.com/docs/payments/payment-methods/bank-transfer.md). Each payment needs an order. Payments are captured automatically. **We didn't find whether the virtual account price applies here** | [Yes](https://www.cashfree.com/docs/payments/manage/payment-methods/bank-transfers.md), with one account number per order. Confirm how to turn it on. **We didn't find whether the virtual account price applies here** |
| Separate product | [Smart Collect](https://razorpay.com/docs/payments/smart-collect.md). Version 1 is for [selected industries](https://razorpay.com/smart-collect/), decided case by case | [Virtual bank accounts](https://www.cashfree.com/docs/payments/vba/managing-vba.md), turned on by support |
| UPI | Smart Collect 1: no. Version 2: yes | No |
| Result in the browser | **None.** The checkout page says to use the `virtual_account.credited` webhook | Webhooks and statuses for transfers weren't found |
| Finding the deal | Checkout uses an order. In the [Smart Collect webhook example](https://razorpay.com/docs/webhooks/smart-collect.md), **the order ID is empty**, so separate accounts must be matched by virtual account ID | Order's account number. A fixed account for each customer matches orders **by amount**, so don't use it |
| Wrong amount | Not found. The separate product's [create request](https://razorpay.com/docs/api/payments/smart-collect/create-cust-id-bank-account.md) has no expected amount | In checkout, rejected and refunded. Separate accounts can have a minimum and maximum |
| Sent twice | Not found | Not found |
| Expiry and closing | Separate accounts can have an end date or be [closed by API](https://razorpay.com/docs/api/payments/smart-collect/). Transfers sent after closing are [returned automatically](https://razorpay.com/docs/payments/smart-collect/faqs.md), usually within 1 business day. **Not confirmed for checkout** | Checkout accounts last 5 days by default, and support can change this. How this works with order expiry wasn't found |
| Limit checkout to bank transfer | Methods can be [shown or hidden](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/configure-payment-methods.md), but no bank transfer value was listed | `banktransfer` appears in a summary of the [create order page](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create.md), not its full text. Test it |
| Where the money goes | Smart Collect 1: Razorpay settles it, usually in 2 working days. **Version 2: straight to a current or escrow account.** One page says escrow is needed [if the money is for a third party](https://razorpay.com/docs/payments/smart-collect/faqs.md); another says it is [always needed](https://razorpay.com/docs/x/account-types/escrow.md) | Cashfree settles it to the business. Timing wasn't found |
| Refunds and split payouts | Not found for these payments | Not found for these payments |

Both price lists say GST is 18%. For example, on a ₹1,00,000 payment the fee with GST would be ₹2,360 for Razorpay online or ₹11.80 for Smart Collect. It would be ₹2,301 for Cashfree online at 1.95%, or ₹23.60 for its ₹20 virtual account price. Our fee on ₹1,00,000 of goods is ₹2,000. Whether the fee's GST can be claimed back is for the CA. **These are public prices, not quotes.**

**A trustee escrow account is a separate option.** A bank and trustee hold money until agreed conditions are met. [Razorpay](https://razorpay.com/docs/x/account-types/escrow.md) and [Cashfree](https://www.cashfree.com/escrow-account) both offer one, but we found no public price or eligibility rules.

#### Split payouts and refunds

| | Razorpay | Cashfree |
|---|---|---|
| Split product | Route | Easy Split |
| Turnover requirement | [Above ₹40 lakh domestic or ₹5 lakh exports](https://razorpay.com/docs/payments/route/faqs/), in either of the two listed financial years (FY25, FY26), plus a use-case review | Not found. The RBI condition still needs an answer |
| When to create the split | After capture; no deadline found | [FAQ](https://www.cashfree.com/docs/payments/split/faq): off by default, up to 48 hours. [Features page](https://www.cashfree.com/docs/payments/split/features): on by default, 2 days, extendable. **These conflict** |
| Longest hold | [No limit if no end date is set](https://razorpay.com/docs/api/payments/route/modify-settlement-hold/). The seller's settlement schedule still applies | 45 days from the transaction. If no split is made in time, **the money goes to the merchant (CropBid)** |
| Sellers per payment | No limit found | [5](https://www.cashfree.com/docs/payments/split/faq). Our baskets allow up to 20 shop orders |
| Pay to a UPI ID | [Yes, if enabled](https://razorpay.com/docs/payments/route/linked-account/vpa-settlements.md). ₹1 lakh per transfer and per day. A seller account has UPI or a bank account, not both | Yes for seller setup. On-demand payouts list only RTGS/IMPS |
| Refund after a split | [`reverse_all`](https://razorpay.com/docs/api/payments/route/refund-payments-and-reverse-transfer.md) for a full refund, or a partial one with a single seller. Partial with several sellers: reverse each transfer. Fails if the seller's balance is too low | [Can set each seller's share](https://www.cashfree.com/docs/payments/split/refund/scenarios). After settlement, it is put on hold if a balance is too low |
| Safe retry of a refund | [`X-Refund-Idempotency`](https://razorpay.com/docs/api/refunds/create-normal/) | [`x-idempotency-key`](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create) and our own `refund_id` |
| Safe retry of a split | **Not found for transfers or reversals** | [`x-idempotency-key`](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/split-after-payment.md) |
| Refund time limit | Normal refund: 6 months | 6 months |
| Browser result | Signed, but still check capture on the server | No signature found on the return URL. [Check the order and payment on the server](https://www.cashfree.com/docs/payments/online/web/redirect.md) |
| Amounts | Paise | Rupees, to 2 decimals |
| Split fee | Get a quote | [0.2% per split](https://www.cashfree.com/docs/payments/split/faq), plus gateway and payout charges. If that is 0.2% of the goods value, it is a tenth of our 2% fee |

#### Bank payouts (separate from split payouts)

| | RazorpayX | Cashfree Payouts |
|---|---|---|
| Who can use it | [After activation and KYC](https://razorpay.com/docs/x/payouts.md). RazorpayX Lite isn't open to new merchants, so this needs a supported current account | [Registered businesses only](https://www.cashfree.com/docs/payouts/payouts/general-faqs.md), with money added in advance |
| Safe retry | [`X-Payout-Idempotency` is required](https://razorpay.com/docs/api/x/payout-idempotency/make-request.md). How long a key lasts wasn't found | We found no rule for repeated `transfer_id`s. Test before retrying |
| Find one later | [By our `reference_id`](https://razorpay.com/docs/api/x/payouts/fetch-all.md) | [By our `transfer_id`](https://www.cashfree.com/docs/api-reference/payouts/v2/transfers-v2/get-transfer-status-v2.md) |
| UPI and IMPS | UPI: below ₹1 lakh, only from RBL or Yes Bank current accounts. IMPS: up to ₹5 lakh | [UPI: up to ₹1 lakh, sometimes less by bank, not from the Cashfree Wallet. IMPS: up to ₹5 lakh](https://www.cashfree.com/docs/payouts/payouts/make-payouts/payout-methods.md) |
| Returned money | [A payout can be reversed](https://razorpay.com/docs/x/payouts/states-life-cycle.md) | [Even a successful payout can be reversed](https://www.cashfree.com/docs/payouts/payouts/make-payouts/lifecycle.md). Money from a failed one may take up to 24 hours to come back |
| Server access | Confirm | [Approved IPv4 address or signed requests](https://www.cashfree.com/docs/payouts/payouts/integrations/payouts-2fa.md) |

**What this means**

- **An old checkout might still take a payment.** Razorpay doesn't offer a way to close an unpaid order in the pages we read. Some late-payment cases with Cashfree aren't explained. When changing provider, check the old payment before opening a new checkout (§6).
- **A shared payment page keeps provider code out of the app.** Razorpay's React Native plugin doesn't support Expo, and each provider needs different app code.
- **Use bank transfer inside checkout for wholesale, if approved.** It uses the same order and payment page. Confirm the price first. If the low price only applies to separate virtual accounts, decide if the saving is worth the extra work.
- **Don't use Smart Collect 2.0 with a normal current account** until Razorpay and the lawyer confirm it in writing. Our sellers may count as the third party.
- **Neither provider is clearly better for split payouts.** Razorpay's hold rules fit better, while Cashfree's safe retries fit better. Cashfree also allows only 5 sellers per payment. That could break today's one-payment basket (§3b and §3c of CLAUDE.md).
- **A hold that reaches its limit isn't a payout.** If a Cashfree split isn't made in time, the money comes to us.

## 4. Today's gaps

Found by reading the code, not by testing against a live provider. **P0 items could lose money or pay the wrong amount once live payments are on**, with either provider.

**All six P0 items were fixed on 2 December 2026** (CLAUDE.md §6), so this table describes the old code. Of the P1 items, the webhook limit, amount checks and refund notice are fixed too. `Float` amounts remain. Seller payments can now be recorded, but refund attempts can't be yet.

**The project notes from 1 December 2026 say the payment gateway isn't connected yet.** Check production and every Razorpay account that may have been used. If there have been no real payments or open checkouts, there are no old payments to support. **We can then start with either provider.** If any exist, record which account took them. Don't assume there are none.

| | Gap | Where |
|---|---|---|
| **P0** | **A valid signature counts as capture.** `verifyPayment` marks the deal ESCROW without asking Razorpay if the payment was captured. The order doesn't request auto-capture either, so this relies on the dashboard setting. If that is off, goods could ship against money that was only authorised. Wallet top-ups already check | `payment.service.ts`, `verifyPayment` |
| **P0** | **A top-up can be paid for but never credited.** The webhook checks only deals and shop payments, so if the browser closes before `/topup/verify`, the money arrives without credits | `handleWebhook` |
| **P0** | **Some captured money leaves no record.** Webhooks for unknown orders are acknowledged and dropped. A second payment on a trade deal, or one on a deal that is no longer awaiting payment, is also ignored. Basket overpayments are recorded, but only in the audit log | `handleWebhook`, `markCaptured` |
| **P0** | **A seller can delete their account while we owe them money.** Deletion is blocked for AWAITING_PAYMENT and ESCROW, but not RELEASED. It then erases their payout details | `auth.service.ts`, `deleteAccount` |
| **P0** | **The amount due can change after release.** Delivery can be confirmed before freight is priced, and a carrier can be booked after release. Either changes what the seller should get | `releasePayment`, `bookShipment` |
| **P0** | **A shop can be charged for household delivery.** Household lots appear in the transport queue. Booking one sets `paidBy: FARMER`, and the seller's total then subtracts the carrier cost, although the shopper's fee is meant to cover delivery | `AWAITING_TRANSPORT`, `bookShipment`, `freightSummary` |
| P1 | The payment webhook shares the general 100-requests-a-minute limit per IP, so a burst of webhooks could be refused | `app.ts` |
| P1 | Captured amount and currency aren't compared with what we asked for on deals and baskets | `payment.service.ts` |
| P1 | An admin refund doesn't notify the buyer. Its audit entry records the goods value, not the full refund owed | `refundTransaction` service and controller |
| P1 | Money is stored as `Float`. Rounding each lot separately may not add up to the shop order's total | Schema, `retailOrder.service.ts` |
| P1 | There is no record of past manual payouts or refunds, so `RELEASED` doesn't tell us whether the seller was paid | Whole system |

### Where Razorpay is built into our code

Only two server files import Razorpay's library (`payment.service.ts` and `wallet.service.ts`), but other code relies on its IDs and response formats. **Fix these once, when we add the adapters.** Otherwise, changing provider could break them.

**Already fixed in step 0:**

- Each deal now uses a new Razorpay receipt.
- A payment without an order ID is saved for an admin to check.
- Every new payment saves its account name, currently always `razorpay`.
- Its unique payment ID also stops a top-up being credited twice.
- The demo cleanup refuses data with saved payments.

The other problems are still there.

| Problem | What could go wrong | Where |
|---|---|---|
| **Payments don't record which account took them** | After the keys change, open checkouts can't be verified, and refunds could use the wrong account. This also applies if we only move to a new Razorpay account | `config`, payment and wallet services |
| **The freight quote locks when `razorpayOrderId` is set** | With another provider, ops could change the quote while the buyer is paying | `setFreightQuote` and `quoteLocked` in `logistics.service.ts` |
| **The demo cleanup uses `razorpayPaymentId` to tell if a deal or top-up was paid** | With another provider, real payments could look unpaid and be deleted. Shop orders are partly protected by `paidAt` | `admin.service.ts` |
| **A unique `razorpayPaymentId` prevents duplicate wallet credit** | Another provider would leave it blank, and Postgres allows many blank values. The same payment could be credited twice | `WalletEntry`, `wallet.service.ts` |
| **Only `razorpayOrderId` shows that a checkout is already open** | After changing provider, we could open a second checkout without checking the first | `payment.service.ts` |
| **Every Razorpay order for a deal uses the deal ID as its receipt** | Razorpay says receipts can't be reused. If it creates an order but we fail to save it, **every retry may be rejected and the buyer can't pay**. This affects today's Razorpay code, so treat it as P1 and test it | `createOrder` in `payment.service.ts` |
| **The webhook needs an order ID** | A payment to a separate Smart Collect account may not have one, so it could be ignored | `handleWebhook` |
| **Today's checkout doesn't limit payment methods** | If bank transfer is turned on, it might appear for households, whose screens can't show a payment that arrives later | Website checkout, `RazorpayCheckout.tsx` |
| **Amounts use different units** | Deal and basket orders return paise. Wallet top-ups return rupees, and the app multiplies them by 100. Reusing the wrong one could charge 100 times too much or too little | `createTopupOrder`, `WalletScreen.tsx` |
| **The app relies on a feature Razorpay doesn't support** | It uses the `handler` result in a WebView. A buyer might pay without the app knowing, and UPI apps may not open. Treat it as P1 and **test it on real phones** | `RazorpayCheckout.tsx` |
| **The website and app open Razorpay themselves** | Changing provider would mean changing every payment screen and releasing a new app | `client/src/lib/razorpay.ts`, `RazorpayCheckout.tsx` and payment screens |
| **The API can't tell which app version is calling** | The app sends only `X-Client: mobile`, so we can't spot or block old builds | `mobile/src/api/client.ts` |
| **Razorpay is named in text and API fields** | Buyers could see the wrong provider name | Payment labels, terms, privacy, FAQ, `llms.txt`, home page and translations |

## 5. Design

```
 Website / app
      |  Pay
      v
 CropBid payment page (cropbid.in/pay)
      |
      v
 CropBid payment rules          deals, baskets, top-ups, refunds
      |                         (no Razorpay or Cashfree code)
      v
 Payment adapter                the only server code that knows the provider
      |
      v
 ONE provider                   Razorpay OR Cashfree

 Webhook or result --> adapter checks it --> payment saved --> order marked paid

 Buyer confirms delivery --> Payable --> payout
 Cancelled, admin refund or extra money --> Refund --> same account that took it
```

### Two separate facts

| Question | Stored in |
|---|---|
| What was decided? | `Transaction.paymentStatus`. `RELEASED` means the seller is due. `REFUNDED` means a refund was decided |
| What happened to the money? | Payout and refund records |

The enum doesn't change, which keeps old app builds working. Screens show the money's status beside it: "Payment due", "Sent on 4 Dec, ref …4821", "Refund started". The enum comments, the "Released" label and any "payment released" message must stop implying that money has arrived.

### One adapter

```
server/src/payments/
  types.ts               shared interface
  index.ts               chooses the adapter from config
  razorpay.adapter.ts    Razorpay API calls, signatures, amounts and statuses
  cashfree.adapter.ts    the same for Cashfree
  fake.adapter.ts        tests only
  adapter.contract.ts    tests every adapter must pass

client/src/payments/
  openCheckout.ts        opens the provider's checkout
  razorpay.ts            Razorpay checkout code and domains
  cashfree.ts            Cashfree checkout code and domains; load only the one needed
```

**We have both adapters, but only one takes new payments.** The other does nothing unless it has old payments to finish. Without its keys, it can't take payments. **Adding its keys doesn't turn it on.**

One setting names the account used for new payments:

```ts
// server/src/payments/index.ts: one of the few places that names a provider
const accounts: Record<string, () => PaymentAdapter> = {
  razorpay: () => createRazorpayAdapter('razorpay', config.razorpay),
  cashfree: () => createCashfreeAdapter('cashfree', config.cashfree),
};

// New payments. Developers set this, not buyers or admins.
// Uses config.paymentAccount (the PAYMENT_ACCOUNT environment variable).
export function activePayments() { return paymentsFor(config.paymentAccount); }

// Refunds, webhooks and checks use the account saved on the payment.
export function paymentsFor(account: string): PaymentAdapter {
  const create = accounts[account];
  if (!create) throw new ApiError(503, 'This payment account is not available');
  return create(); // the real version reuses one adapter per account
}
```

**Rules for developers**

1. Server code that names a provider belongs only in `server/src/payments`, its key settings in `config`, webhook URLs, and old fields still needed by old apps. **A test fails if other server code imports a provider's library.** Website checkout code belongs only in `client/src/payments`. Legal and help pages may name the provider.
2. Business rules never check the provider's name. If providers differ in something the rules need to know, add it to the adapter's `features`.
3. Every payment saves its `paymentAccount`, such as `razorpay`. The current Razorpay account kept the name step 0 had already saved, so no data had to move. **This is for our records, not a choice on screen.** Use an account name instead of just a provider name, because moving to a new Razorpay account creates the same problem. Never reuse a name for a different merchant account.
4. Use `activePayments()` only for new payments. For everything else, use `paymentsFor(payment.paymentAccount)`. Never use the active account to refund an old payment.
5. Only the adapter changes amount formats, statuses, signatures, IDs and retry headers. The rest of the server uses whole paise and shared statuses.
6. Keys stay in the server's environment. If no account is chosen, or its keys are missing, the API still starts and new payments return 503. **It never uses the other provider instead.** If the keys for old payments are missing, alert ops. If `PAYMENT_ACCOUNT` has an unknown name, the API doesn't start, so a typo is found during deployment. Production accepts only live accounts.
7. A server setting can pause new payments, except for a short list of test buyer IDs. Webhooks, refunds and checks of existing payments keep working. Outgoing refunds and payouts have their own off switches. Use the pause for outages and provider changes (§6). **It never chooses a provider.**

### One payment page for the website and app

Use `https://cropbid.in/pay` for deals, baskets and top-ups on both the website and app.

1. The website or app calls `POST /payments/checkout`. The server checks what is owed, works out the amount, saves an attempt and asks the adapter to create a checkout. It returns an attempt ID and a one-time link that must be opened within 10 minutes. **The response doesn't name a provider.**
2. The token is after `#` in the link (`/pay#...`), so it isn't sent in the page request. The database stores only its hash. The page removes it from the address bar, then exchanges it for short-lived access to that attempt. **It isn't a login.** Another tab needs a new link from CropBid.
3. The page shows the amount and what it is for. When the buyer taps Continue, `openCheckout()` opens the provider's checkout.
4. After payment, the provider may send the buyer to `/payments/return/:attemptId`. This works without sign-in and accepts GET and POST. It checks the real result with the provider, then goes only to a fixed page on our site. **The address and submitted details never prove payment.** Limit how often it can be called. Bank transfers may not use it.
5. The page shows **Paid**, **Waiting for your transfer**, **Still checking** or **Not paid yet**. "Not paid yet" doesn't promise that a payment can't succeed later.
6. The website returns to the order. The app closes the browser and checks the result with our API. It also checks when it reopens, in case the link back to the app fails.

**In the app, use the phone's secure browser, not a WebView.** This needs one app build with a browser package and app links; neither is set up today. Test card and UPI payments on real iPhones and Android phones, including low memory, no UPI app and returning from a UPI app. Ask the provider to approve this in writing. If it doesn't, use its native code and expect an app release when changing provider.

Keep the payment page separate from sign-in, phone prompts, analytics, the WhatsApp button and the cookie notice. Don't cache or index it, send its address as a referrer, or include its token in Sentry. Allow only the provider's required domains, and test the security policy before enforcing it. Don't save cards or payment mandates with the provider.

**Old apps:** launch the payment page before the public app launch, if possible. Otherwise, the old endpoints keep working while Razorpay is in use. If we change provider, they return 409 `APP_UPDATE_REQUIRED`: "Update the app or pay on our website." Send a version number from the new app so we can measure old-version use.

### How buyers pay

The server decides which payment methods are allowed. The buyer chooses one inside the **same provider's checkout**.

| Payment | Allowed methods |
|---|---|
| Wholesale deal | `ONLINE`, plus `BANK_TRANSFER` once approved |
| Household basket or wallet top-up | `ONLINE` only |

`ONLINE` means UPI, cards, netbanking and wallets, if available. `BANK_TRANSFER` means NEFT, RTGS or IMPS to an account number made for that order. **Don't turn on bank transfers until tests prove they can't appear for households or in old apps.**

If someone pays with a method that wasn't allowed, still save the payment and use the normal rules. Save the method they actually used.

**Bank transfer rules**

1. A deal stays unpaid until the provider confirms the money. **A screenshot or bank reference never counts as payment.**
2. Match the payment by its order, or by its virtual account ID if it has one. Never match by amount, payer name or a customer's fixed account number.
3. Show account details only in the provider's checkout. Never send them by WhatsApp, email or phone. Say this on the deal page, because criminals may send fake details.
4. The buyer can return from the deal page to see the same details. Confirm that the provider supports this.
5. Our pay-by time must be earlier than the provider's and allow for bank delays. It doesn't cancel the deal. Late transfers are still checked.
6. Webhooks, regular checks and daily reports can all record a transfer. Payment never depends on the page staying open.

| What arrives | What CropBid does |
|---|---|
| Exact amount, payment still due | Save it, then mark the deal paid |
| Wrong amount, rejected by the provider | No money reached us. Tell the buyer and keep the deal unpaid. **Don't send a refund** |
| Too little, and the provider keeps it | Save it as `UNAPPLIED`, keep the deal unpaid and alert ops. Don't combine transfers in the first version. Normally, refund it |
| Too much, and the provider keeps it | If partial refunds work for bank transfers, mark the deal paid and refund the `EXCESS`. Otherwise, save all of it as `UNAPPLIED` for review |
| A second payment, by any method | Save it as `EXCESS` and refund it |
| A late transfer | If the amount is right and the deal still needs payment, mark it paid. If the deal is paid or cancelled, save it as `EXCESS`. If the provider has already returned it, don't refund it again |
| Money from someone else's account | Follow the provider's and lawyer's rule. If it needs review, save it as `UNAPPLIED`. Refund only the original payer |
| A transfer we can't identify | Save it as `UNMATCHED` and review it. Never guess |

Don't launch bank transfers until refunds have been tested. **If the low price only applies to separate virtual accounts**, design that as a later addition. The adapter would return account details instead of a checkout. It needs an end date or a way to close each account, plus normal settlement. Matching and refund rules can stay the same.

### Adapter interface

Keep it small. Add something only when CropBid needs it, not because a provider offers it.

```ts
type Paise = bigint;
type PaymentMethod = 'ONLINE' | 'BANK_TRANSFER';

interface PaymentAdapter {
  features: {
    methods: readonly PaymentMethod[];
    canLimitMethods: boolean;
    canCloseCheckout: boolean;
    canPartRefundTransfers: boolean;
    requiredCustomerFields: readonly ('name' | 'phone' | 'email')[];
  };

  createCheckout(i: CheckoutRequest): Promise<CheckoutResult>; // amount, currency, our reference, allowed methods
  findCheckout(ourRef: string): Promise<CheckoutLookup>;       // after a timeout
  getPayments(i: CheckoutRef): Promise<ProviderPayment[]>;     // may include several payments
  closeCheckout?(i: CheckoutRef): Promise<CloseResult>;        // always check the result

  createRefund(i: RefundRequest): Promise<MoneyResult>;
  findRefund(i: RefundRef): Promise<MoneyLookup>;

  readWebhook(raw: Buffer, headers: Headers): VerifiedEvent;   // throws if the signature is invalid
  listRecords(day: string, cursor?: string): Promise<RecordPage>; // payments, refunds, disputes, fees, settlements
}

type CheckoutResult =
  | { kind: 'READY'; providerOrderId: string; checkout: { type: string; data: Record<string, string> } }
  | { kind: 'REJECTED'; code: string }
  | { kind: 'UNKNOWN' };

type MoneyResult =
  | { kind: 'ACCEPTED'; ref: string }                  // received, not yet complete
  | { kind: 'SUCCEEDED'; ref: string }
  | { kind: 'ON_HOLD'; ref: string; code: string }     // still open; don't send another
  | { kind: 'REJECTED'; code: string }                 // definitely did not happen
  | { kind: 'FAILED'; ref: string; code: string; moneyBack: 'YES' | 'PENDING' | 'UNKNOWN' }
  | { kind: 'RETURNED'; ref: string; code: string }    // payout succeeded, then came back
  | { kind: 'UNKNOWN' };                               // timeout or 5xx: may have happened

// NOT_FOUND does not prove that nothing happened.
type MoneyLookup = MoneyResult | { kind: 'NOT_FOUND' };
```

`checkout.type` is only for `openCheckout.ts`, which uses it to open the right checkout. `data` contains only what that checkout needs and never a secret. The website and app payment screens don't use either one.

- **Amounts:** use whole paise inside CropBid. The adapter changes them to the provider's format. For rupees, use exact decimal text, never floating-point maths.
- **Buyer details:** send only what is required. Format the phone number for the request without changing the saved one. If a required phone number is missing, ask for it before payment.
- **Disputes:** webhooks and reports create dispute records. At first, ops send evidence from the provider's dashboard.
- **Bank payouts:** if approved, add a small `PayoutAdapter` with `checkBalance`, `sendPayout`, `findPayout`, webhook and report functions. It has its own single active account. Save the account name on every payout.
- **Split payouts or escrow:** design their adapter only after a provider approves them. Their rules differ, so don't guess the interface now.

**The tests must prove that the adapter can be replaced.** `fake.adapter.ts` uses rupees, different statuses and no signature in the browser result. Run the same deal, basket, top-up and refund tests with it, Razorpay and Cashfree. First, test both real adapters with saved example responses. Then use each provider's sandbox. **Until an adapter passes its sandbox tests, treat it as unfinished and don't select it in production.** If any adapter needs a business-rule change, fix the shared interface.

**Status mapping.** Use these starting points, and confirm each one in the sandbox. Keep the provider's original status too. **If a status is new, treat it as unresolved and alert ops. Never treat it as paid or failed.**

| | Meaning in CropBid | Razorpay | Cashfree |
|---|---|---|---|
| **Payment** | Not final | `created`, `authorized` | `NOT_ATTEMPTED`, `PENDING`, `FLAGGED` |
| | Captured | `captured`, or `refunded` if it was captured first (also save the refund) | `SUCCESS` with `is_captured: true` |
| | This try wasn't paid, but **the checkout may still be payable** | `failed` (may succeed later) | `FAILED`, `USER_DROPPED`, `VOID`, `CANCELLED` |
| **Bank transfer** | Captured | Get the payment linked to `virtual_account.credited`. It must be `captured`; the event alone isn't enough | Not found for transfers. Confirm before launch |
| | Account closed. **Not proof that no money was sent** | `virtual_account.closed` (separate accounts) | Confirm in sandbox |
| **Refund** | Accepted | `pending` | `PENDING`, `PENDING_APPROVAL` |
| | On hold | Confirm in sandbox | `ONHOLD` |
| | Succeeded | `processed` | `SUCCESS` |
| | Failed | `failed` | `CANCELLED`, `REJECTED` |
| **Bank payout** | Accepted | `pending`, `queued`, `scheduled`, `processing` | `RECEIVED`, `APPROVAL_PENDING`, `PENDING` |
| | Paid, but can still be returned | `processed` | `SUCCESS` |
| | Failed. **Check that the money is back** | `failed`, `rejected`, `cancelled` | `FAILED`, `REJECTED` |
| | Returned | `reversed`. Check if it was ever paid, as the docs also use this for failed payouts | `REVERSED`. Make the same check |

### Data model

Use shared names in new records, so a new provider doesn't need new columns. New amounts are whole paise in `BigInt`. A 32-bit integer stops near ₹2.1 crore, too low for a large trade deal. The API sends amounts as strings. Keep the old `Float` columns, and convert each amount once when its record is created.

| Table | Purpose | Main rules |
|---|---|---|
| `PaymentAttempt` + `PaymentAttemptItem` | One checkout and the deals, shop orders or top-up it pays for | Account, amount and allowed methods can't change. Unique `ourRef`. Unique `(paymentAccount, providerOrderId)` once known. Stores the status, pay-by time, hashed link token and page access. Unique `(buyer, requestId)` for top-ups. An item can appear on more than one attempt |
| `ProviderEvent` | Saved webhooks | Unique `(paymentAccount, eventKey)`. Personal data removed; the rest is deleted after a set period |
| `Capture` | One actual payment, **including unexpected or duplicate ones** | Unique `(paymentAccount, providerPaymentId)`. The amount and actual method come from the provider. Add the bank reference, fee and fee tax when known. A bank reference doesn't identify a payment. Keep only the payer details needed, and encrypt names and account numbers |
| `CaptureAllocation` | What each part of the payment was for: `GOODS`, `BUYER_FREIGHT`, `DELIVERY_FEE`, `HANDLING_FEE`, `WALLET_TOPUP`, `EXCESS`, `UNAPPLIED` (known payment that needs review) or `UNMATCHED` (unknown payment) | Current allocations add up to the capture. Each amount we ask for can be paid only once (partial unique indexes). Corrections close old lines and add new ones in the same transaction, with a reason. Lines linked to a refund can't be replaced |
| `Refund` + `RefundLine` | What we owe the buyer and which allocations it reverses | Refund lines can't exceed their allocation. Checked with the capture row locked |
| `RefundAttempt` | One try at that refund | Uses the capture's account. Saved before sending |
| `Payable` | What one released deal owes its seller, with a saved breakdown | Unique `transactionId`. Can't change once ready to pay |
| `PayableAdjustment` | A signed correction, with a reason and the person who approved it | Append-only |
| `Payout` + `PayoutItem` | One transfer and the payables it covers. Manual transfers can combine lots for one seller | Each payable has at most one live payout item. Returned items are closed, not deleted |
| `PayoutAttempt` | One try at that transfer | Account fixed. Saved before sending. Encrypted destination, masked label and bank reference |
| `Dispute` | A chargeback and its deadline | Unique `(paymentAccount, providerDisputeId)`. Holds any unsent payout |
| `SettlementRecord` | A line from the provider's report or bank statement | Unique `(source account, source reference)`; importing it twice has no effect |

If split payouts are approved, add seller account and hold records then.

There are deliberately **no routing tables, provider settings screen or provider choice**. The account name on a payment is enough.

Each wallet top-up entry links to one capture, with a unique index. **Keep the old Razorpay columns for old clients, but use them only for Razorpay payments.** Never put another provider's ID in them. New checks use the new records:

| Check | New rule |
|---|---|
| Is the freight quote locked? | Yes, if any attempt isn't `ABANDONED`, or a carrier is booked |
| Can demo data be deleted? | No, if there is any capture, refund, payout or real top-up, or a checkout that could still be paid. Check again while the records are locked |
| Is a checkout already open? | Check its attempts, not a Razorpay ID |
| Has this top-up already been credited? | Check its linked capture, which can be credited only once |

Add and fill the new records before changing these checks. Keep the old checks too until both give the same result. **Once another provider takes its first payment, never go back to code from before these changes.**

**No double-entry ledger for now.** The records of money moving are append-only, so balances can be worked out from them. Add a ledger when the accountant needs journals, credits can be spent, or CropBid runs several bank accounts.

### Starting a payment

1. Lock each deal, shop order or top-up in the same order. Check that it is still owed, and work out the amount on the server.
2. Check every live attempt. If one covers the same items and amount and can still be paid, use it. Create a new link if needed. If one uses an old account, follow §6. Different baskets can still overlap, as they do today. The first successful payment pays each order, and anything paid twice is `EXCESS`. A repeated top-up request uses its existing attempt. A new request is a new top-up.
3. Save a `CREATING` attempt with its account and a new `ourRef`: a UUID without hyphens (32 characters). Commit before contacting the provider. Use the full UUID if the provider needs one for retries.
4. Ask the adapter to create the checkout. Lock the items again. If they are still owed at the same amount and the attempt is still `CREATING`, save it as `OPEN` and return the link. Otherwise, save it as `ABANDONED`, close the provider's checkout if possible, and return an error. **Never send the buyer an abandoned checkout.**
5. If creation times out, look it up by `ourRef`. If we still don't know what happened, mark the attempt `ABANDONED` while it is still `CREATING`. This is safe because the buyer never received its payment details. A retry uses a new `ourRef`, which also avoids Razorpay's repeated receipt problem. Keep checking for a leftover checkout, and close it if possible.

Creating, opening or abandoning an attempt, changing the freight quote and cancelling the order all lock the same items. This stops the amount changing while payment starts. The provider is never called inside a database transaction. Change an attempt's status only if it still has the expected value.

### Amounts

```
Trade payable     = goods − platform fee − seller's freight share − tax ± adjustments
Household payable = lot's goods allocation − platform fee − tax ± adjustments
```

- **Household lots never include freight**, even if a shipment exists.
- **Shop-order rounding:** convert `itemsTotal` to paise. Round each lot down, then give the spare paise to the lots with the largest remainders (lowest lot ID breaks a tie). The lots then add up exactly to the amount paid.
- **Gateway fees come out of CropBid's share**, not the seller's, unless that policy changes. Store the actual fee and its tax. Online fees apply to **everything the buyer pays, including delivery**, but our 2% applies only to the goods. In the first example below, a 2% fee is ₹2,080, or ₹2,454.40 with GST. That is more than our ₹2,000. At the public virtual account prices, the cost with GST would be ₹11.80 or ₹23.60. Get a written quote for each method.
- **A zero or negative result goes to review.** Freight can exceed the value of a small lot. Never send a negative payout, and never take it from another deal without a policy the seller has accepted.
- **Each tax deduction saves** its rule version, base, rate and amount. If the CA says tax is due when credited, this happens as the payable is created.

| Example | Buyer pays | Seller gets | CropBid keeps | For carrier |
|---|---:|---:|---:|---:|
| Trade: ₹1,00,000 goods, ₹8,000 freight, split | ₹1,04,000 | ₹94,000 | ₹2,000 | ₹8,000 |
| Same deal, seller pays freight | ₹1,00,000 | ₹90,000 | ₹2,000 | ₹8,000 |
| Basket: shop A ₹240, shop B ₹120 | ₹410 | A ₹235.20, B ₹117.60 | ₹57.20 | ₹0 |

In the basket, A pays a ₹10 handling fee. B pays ₹30 delivery and ₹10 handling. CropBid's ₹57.20 is ₹7.20 in platform fees, ₹30 delivery and ₹20 handling. All examples are before tax and gateway fees. The trade examples don't count any margin on freight.

### Captures

1. The browser result (if there is one), webhook and regular check run the same function, which gets the payment from the provider.
2. First, check that the payment was **captured** and that it belongs to this account. Also check that it is a live payment in production. Match it to an attempt by its order or virtual account ID. Then check the currency and amount before marking anything paid.
3. In one database transaction, save the capture, its allocations and the order's new state. The provider payment ID is unique, so doing this twice changes nothing.
4. If the order is already paid or cancelled, save the money as `EXCESS` and create a refund. An unknown payment is saved as `UNMATCHED` for a person to check, because other products may use the same merchant account. If a known payment has the wrong amount or currency, save it as `UNAPPLIED` and don't mark the order paid. The only exception is extra money from a bank transfer, as explained above. Save a foreign payment in its original currency; never add it to a rupee total.
5. Every few minutes, check open online checkouts in case a webhook never arrived. Check open bank transfers less often, within each provider's request limits. Keep checking until the account closes and any transfers already sent have had time to arrive. Also compare the provider's full payment list each day, because checking known orders can't find unknown payments.

A failed payment never closes the checkout, because the buyer may try again or the bank may confirm it late. Credits, the capture and its allocation are saved together. If a captured payment no longer matches what is owed, keep the money record and ask a person to review it. Don't ignore it.

**Providers may refund a payment themselves**, for example after a duplicate or late payment. If the money was captured, save both records and link that refund to ours. If it was rejected before capture, there is nothing for us to refund. Check for one just before sending a refund, and wait if the provider hasn't decided yet. **Don't refund the buyer again.**

### Refunds

```
NEEDS_REVIEW -> READY -> SENDING -> PENDING -> SUCCEEDED
                  ^         |          |
                  |         +-> UNKNOWN (look it up)
                  |         |          |
                  +---------+-- FAILED / ON_HOLD (a person decides)
```

A looked-up `UNKNOWN` becomes the provider's actual result. A later failure can also move `SUCCEEDED` back to review, with its history kept. A retry is a new attempt on the same refund, and only once the previous one is known to have failed.

| Case | Refund lines |
|---|---|
| Full trade refund | Goods and the buyer's freight share. Whether freight is still refunded after the truck has left is a policy decision (§10) |
| Shop order cancelled before dispatch | All goods and fee allocations for that order |
| One household lot refunded | That lot's goods. **The last lot refunded also includes the fees** |
| Duplicate payment, payment after cancellation, or extra money in a bank transfer | The `EXCESS` allocation |
| Payment for a known checkout that can't be applied | The `UNAPPLIED` allocation, after review |
| Unknown payment that needs to be returned | The `UNMATCHED` allocation, after its payer is confirmed |
| Wallet top-up | Only if the credits are unspent. The wallet debit is saved with the refund, and returned if the refund finally fails |
| Partial refund, such as a future inspection | Part of one or more allocations |

**Fees can't be refunded twice.** Refunding a lot locks the shop order and capture, then checks which lots remain. Each refund line points to its allocation and can't exceed it.

**The decision and the refund are saved together.** The transaction that marks a deal `REFUNDED` also creates its refund and lines. The provider is called after it commits. Existing guards still ensure that release and refund can't both win.

**Refunds after release stay blocked.** They need a seller recovery policy. A refund for an excess payment is still allowed because it never belonged to the seller.

**Don't launch bank transfers until refunds to the original account work.** Test full refunds, and partial refunds if we need them. If the provider can't refund a transfer, don't use that account for bank transfers. Every refund must go to the actual payer, who might not be the buyer.

**Manual refunds are for exceptions**, such as a payment older than six months. Record the payer's instruction, proof that the destination is theirs, the approver and the bank reference. First confirm that no provider attempt is still open.

**If the refund balance is too low**, show "On hold" and alert ops. Pre-funding the provider may be needed if earlier payments have already settled to our bank. Don't send a second refund.

### Seller payouts

```
NEEDS_REVIEW -> READY -> CLAIMED -> SENDING -> PENDING -> PAID
      ^                    |           |          |        |
      |                    +-> READY   +-> UNKNOWN |        v
      +--------------------------- FAILED <-------+     RETURNED
                     (a person reviews it before a new attempt)
```

This diagram shows the payout attempt. Manual payouts use all the steps. A bank payout API follows the same path, but the worker claims and sends it. Split payouts would need their own steps once approved.

**Creating the payable.** Delivery confirmation saves `RELEASED` and the payable together. If the freight on a trade deal isn't final, the buyer can still confirm, but the payable waits in `NEEDS_REVIEW`. Ops then enter the cost, or record why there is none. After that, the freight can't change through a booking or quote. Later corrections need an approved adjustment; if the payout has already been sent, they go through the recovery process. These checks lock the deal row, as freight quotes do now.

**Other reasons to hold a payable:** no payout details, a recent change of payout details, an open dispute, a failed account check, a missing tax rule, a non-rupee deal, or a zero or negative amount.

**Manual payouts (build first, only with legal approval):**

1. Ops see the queue, oldest first, with masked account details.
2. One admin claims a payout. The claim saves the amount and encrypted destination, so later profile edits can't change the transfer.
3. Full details appear only to that admin, and the audit entry is written first.
4. The admin presses **Start transfer** *before* opening the bank. From then on, the claim never expires. Before then, they can cancel the claim.
5. They enter the bank reference. References must be unique for that sending account and payment method. A second person should approve larger payouts; the limit is still to be decided.
6. If they are unsure, it becomes `UNKNOWN`. Someone checks the bank statement before anyone tries again.

No software can stop someone sending two transfers from the bank's own website. These steps lower the risk, and daily matching finds mistakes.

**Bank payout API (later, if approved):** use one payout provider through its adapter.

1. Check that the account has enough money, supports the payment method and amount, and belongs to the correct legal owner.
2. Save the account, recipient, method and amount before sending. Seller recipient IDs belong to one provider. If we change it, set them up again.
3. `FAILED` doesn't always mean the money is back. Retry only when the first attempt has a confirmed final result, `moneyBack` is `YES`, and nothing is still in progress.
4. Returned money goes to review first. If we change payout provider, unfinished payouts stay with the old account, and only unsent ones use the new account.

**Split payouts (later, if approved):** use these rules to design the adapter and hold records. Save each hold action before sending it.

1. **At capture:** place a hold for each seller. Cashfree sellers must be onboarded before payment, because its split window is short.
2. **While held:** if the final seller-paid freight isn't known, hold the goods value minus our fee. Reduce it once freight and tax are final. Before relying on this with Cashfree, test how a held split is reduced.
3. **At release:** release the hold only after every reduction has succeeded, the seller's account has been checked, and the payable is ready.
4. **On refund before release:** cancel or reverse the seller's hold first, then refund the buyer. Some providers combine these steps, but we record both results. Keep other sellers' shares of the basket unchanged.

Don't mark a split `PAID` when the release call succeeds. Wait for settlement confirmation. A split transfer may show as processed while its settlement is still on hold.

### Sending money once

1. Save an attempt with its own ID, then commit.
2. A worker claims it with a conditional update (or `FOR UPDATE SKIP LOCKED`) and a time limit. An expired claim on an attempt in `SENDING` means **look it up**, never send it again.
3. Call the provider outside any database transaction. Always use the saved attempt ID and the same request body.
4. Save the result conditionally, so a late reply can't replace a newer final result.

| After a timeout or crash | What to do |
|---|---|
| Provider supports safe retries | Look it up. If needed, retry with the same account, key and body, but only within the key's confirmed lifetime. **Never retry through a different account** |
| It doesn't (Razorpay transfers, from the pages we read) | Put our attempt ID in `notes`, then look for the transfer. **If it isn't found, don't resend automatically; a person decides** |
| Manual transfer | Check the bank statement, never a timer |

A provider may need time to show a new transfer, so "not found" isn't proof that it didn't happen. Cashfree's key lifetime wasn't documented on the pages we read, so old keys also go to a person. Razorpay says failed refunds older than six months can't be retried as normal refunds.

### Webhooks

- Use `/api/payments/webhook/:account`. The account's adapter checks the signature with that account's secret. Reject an event if it names a different account. If the current URL is already in use, keep it only for the Razorpay account that uses it. After changing provider, keep the old webhook until old work is finished.
- Register the raw-body route before JSON parsing. Give it its own rate limit instead of the shared 100 a minute.
- Each webhook has a path name that identifies its account, not the active one. If that account's keys are missing, return 503 so the provider retries, and alert ops.
- **Check the signature, save the event, send 200, then process it.** If saving fails, return 5xx so the provider retries. Razorpay expects a reply within 5 seconds and disables the webhook after 24 hours of failures.
- **Detect duplicates:** Razorpay sends `x-razorpay-event-id`. For Cashfree, combine the event type, payment or refund ID, and status. Don't use only the payment ID, or a later status would be dropped. Duplicate captures and refunds are still blocked by their own unique IDs.
- **If we choose Cashfree, test its signature before launch.** It signs the timestamp and original message, but its [signature page](https://www.cashfree.com/docs/payments/online/webhooks/signature-verification.md) shows two ways to join them. Save a real sandbox event, with personal data removed, as a test.
- **If we choose Razorpay bank transfers:** subscribe to `virtual_account.credited` and, for separate accounts, `virtual_account.closed`. Match separate accounts by virtual account ID, because the order ID may be empty. One payment can also send `payment.captured`, but its unique payment ID means we save only one capture.
- **If we choose Cashfree bank transfers:** we didn't find their webhooks or statuses. Don't launch them until real sandbox events have been saved as tests, with personal data removed.
- **Expect events out of order.** Get the current status from the provider before changing anything. Don't reject a signed retry because it is old.
- A saved event that fails processing is retried and shown to ops.

### Endpoints

| Endpoint | Who | Purpose |
|---|---|---|
| `POST /payments/checkout` | Buyer | Starts payment for a deal, shop orders or a top-up. For example: `{ kind: 'TRADE', transactionId }`, `{ kind: 'RETAIL', retailOrderIds }` or `{ kind: 'TOPUP', amountPaise, requestId }`. Returns an attempt ID, link and expiry. **There is no provider field.** `requestId` prevents duplicate top-ups |
| `POST /payments/page-session` | Payment page | Exchanges the one-time token for access to one attempt and what is needed to open its checkout |
| `GET /payments/attempts/:id` | Buyer or payment page | Shows the result. A buyer must own the attempt; the page can see only its own |
| `GET` or `POST /payments/return/:attemptId` | Returning buyer | Checks with the provider, then sends the buyer to the result page |
| `POST /payments/webhook/:account` | Provider | Saves an event after checking its signature |
| `POST /payments/order`, `/verify`; `/wallet/topup/order`, `/verify` | Old clients | Razorpay only. Keep the current fields and units until old clients can be retired. They also save an attempt and use the same payment rules |
| `GET /transactions`, `GET /transactions/:id` | Either side | Adds the money status that person may see. The seller sees the payout and the buyer sees the refund. Neither sees the other's account |
| `GET /admin/money` | Admin | Payouts, refunds, unknown results, unmatched payments and deadlines |
| `POST /admin/captures/:id/resolve` | Admin | Link unapplied or unmatched money using provider evidence, or approve its refund. Needs a reason. Can't mark a short payment as fully paid |
| `POST /admin/refunds/:id/approve`, `/retry` | Admin | Retry only after a known failure |
| `POST /admin/payouts`, `/:id/claim`, `/start`, `/complete`, `/unknown` | Admin | Prepare and record manual payouts |
| `POST /admin/payables/:id/resolve`, `/adjust` | Admin | Set the final freight, or add a correction. A reason is required |

**No endpoint changes the provider.** Admin changes need the expected version; if it's out of date, return 409. Sending the same request again returns the first result. Add a separate finance permission before several people use these screens.

### Security

- Save encrypted destination details for each payout attempt. Use the existing payout encryption, with a key ID so keys can be rotated. Delete the full details after a set return and dispute period; keep the masked account and bank reference for as long as the law requires.
- **Changing payout details holds payouts for 48 hours and notifies the seller.** This limits the damage if someone takes over an account. Claimed payouts keep their saved destination; ops check with the seller before starting any claimed before the change. The 48 hours is a proposed default.
- **Block account deletion** while any payable, payout, refund, dispute or return period is open. Show the reason. Keep only the records the law requires.
- Store payment and payout keys separately, including any old keys still needed. Limit each key to what it needs, where the provider allows it. If the provider allows it, accept both old and new webhook secrets for a short time when changing them.
- **Changing the payment account can redirect money.** Only developers with server access can do it. It isn't in the admin panel. Review the change, and have a second person check it when possible. Keep a record of who changed it and when.
- Payment links are short-lived and work once. Page access covers one attempt and can't be used for anything else. Never log their tokens.
- **Fake bank details could send buyers' money to a criminal.** Show them only in the provider's checkout. If we add separate virtual accounts later, get the details only from the provider's API, encrypt them, and check that they haven't changed before showing them. Never take them from a client, webhook or admin form.
- **Check the privacy rules before sending data to a new provider.** Send only what it needs. Update the privacy page, `POLICY_VERSION` and processor agreement before launch.
- Require recent sign-in before viewing account details or sending money. Use two-person approval above a set amount.
- Keep account numbers, customer details and raw provider responses out of logs, Sentry and audit entries. Remove personal data from saved webhooks.

### Matching records and alerts

The daily check covers the active account and **any old account with unfinished work**. It compares each account's payments, refunds, payouts, disputes, fees and settlements with our records and the correct bank statement. Never combine accounts with different legal owners. **It reports differences but never fixes them automatically.** Reports and bank dates can differ, so recent items have a set waiting period.

- For each capture: `current allocations = captured amount`.
- For each allocation: `reserved + completed refunds ≤ allocated amount`. Final failures release their reserved amount.
- For each payable: there is at most one live payout item, and the payout equals the total of its items.
- For each provider settlement: `captures − refunds − transfers − fees ± other adjustments = bank deposit`.
- Every payment belongs to an attempt or is `UNMATCHED`. An abandoned attempt has no payment. If it does, save the money and alert ops.
- `UNAPPLIED` and `UNMATCHED` money isn't included in sales, seller payouts or our fees.
- For funds under CropBid's control, opening balances and all recorded movements match the bank. Money owed to sellers and buyers is shown separately from fees and carrier costs.

Alert ops about:

- an `UNKNOWN` result older than 15 minutes
- an unmatched or unapplied payment
- a returned payout, a refund on hold, or a missing webhook or report
- a dispute, as soon as it opens and before each deadline, because some Cashfree cases allow only one day to reply
- a held payment nearing the provider's refund limit, starting 30 days before
- any failed check above

If split payouts are added, alert ops as soon as placing a hold fails and before every hold deadline.

## 6. How to change provider later

**Developers do this. Buyers, sellers and admins never choose a provider.**

### What changes

| Part | Work |
|---|---|
| Server | For Razorpay or Cashfree, update and retest its adapter. For another provider, write `<new>.adapter.ts`. Then add the live account and keys, and turn on its webhook |
| Payment page | Retest its checkout file, or write one for another provider. Allow its required domains |
| Text | Update the provider's name on the terms, privacy, FAQ, `llms.txt` and other pages. Update `POLICY_VERSION` if the policies change |
| Bank payouts, if used | Replace the payout adapter separately. Set up sellers again and fund the new account |
| **Deals, baskets, wallets, refunds and payout rules** | **No changes.** If they need any, fix the shared interface instead of adding a check for one provider |
| Database | No new provider columns. Use the same tables |
| App | No release once the payment page is live, if the new provider allows it |

### Steps

1. Get the company's account, website, app flow and marketplace use approved. Get legal and tax advice, and written answers to the relevant questions in §10.
2. Update the adapter and checkout file, or build them for another provider. **An unused adapter may be out of date, so check the provider's latest docs.** Run the shared adapter tests and all payment tests, then test the new provider in its sandbox.
3. Add the live keys and webhook. **Keep the old account in the code and keep its keys and webhook working.** Update security settings and text.
4. At a quiet time, pause new payments for everyone, including test buyers. Deploy the new adapter and text. Set `PAYMENT_ACCOUNT` to the new account and restart the API. Make sure every running API process uses it.
5. Allow only the named test buyers to pay. Make small card and UPI payments. Also test bank transfer if it will be used. Test full and partial refunds, then open payments to everyone. Check that the first settlement matches our records.
6. Watch payment failures, webhooks, refunds and settlements closely.

**To undo the change, pause new payments and set the old account again**, if it is still approved and owned by the right legal entity. Payments already taken by the new account stay there, so keep both adapters.

A change from an old Razorpay account to the company's Razorpay account uses the same steps and adapter. Give it a new account name and keys. Never give two accounts the same name.

### Unpaid checkouts from the old provider

If a buyer opened checkout before the change, the old provider might still take the payment. **Check with it before opening a new checkout:**

| What the old adapter finds | What to do |
|---|---|
| Paid | Save the payment. Don't open a new checkout |
| Still processing, or failed but could still succeed | Ask the buyer to wait. For Razorpay, use at least the 3 days its docs give for late bank results |
| Can't check, unknown status or a provider outage | Don't open a new checkout. Alert ops |
| **Bank transfer details may have been shown** | Wait until the provider confirms that the account number no longer accepts money, and any transfers already sent have arrived or been returned. If it can't confirm, ask a person to review it. Our pay-by time isn't enough |
| No payment, and no bank transfer is possible | Close the old checkout if possible, check again, and tell the buyer not to use the old page. Then open a new checkout |

Two open requests must not both create a new checkout. Lock the items again and confirm nothing has changed after the check. For a basket, check every unfinished attempt, including overlapping ones.

**A small risk remains if an old checkout can't be closed.** Its buyer could still use the old page. If both payments succeed, save both. One becomes `EXCESS` and is refunded by the account that took it.

### When to remove the old adapter

Remove the old adapter, keys and webhook only when:

- No old checkout or account number can still take money. The provider has confirmed this in writing.
- Every old payment, refund, dispute, payout and settlement has finished and matches our records.
- No deal might still need a refund from that account. If it might, there is an approved plan.
- The provider has confirmed what happens to late payments, refunds and disputes after the account closes.
- Any records we must keep have been saved securely.

Removing the code doesn't delete any payment records.

### If the provider has an outage or freezes the account

**Don't rush to change provider.** Pause new payments, keep checking existing ones and tell buyers there is a delay. Changing takes account approval, setup and testing, so it isn't an instant backup. **This is the main downside of using one provider.** If the account is frozen, save the reports and contact the provider, bank and lawyer. Don't use other money to replace refunds or payouts that are still held.

## 7. When things go wrong

| Event | Result |
|---|---|
| Browser closes after payment | Webhook or payment check records it |
| Webhook and browser result arrive together | Unique payment ID means one capture |
| Two Pay requests arrive together | Both lock the same items. The same request gets the same checkout. Different baskets may overlap, with duplicate payments saved as `EXCESS` |
| Server stops after the provider creates checkout | Look it up, or abandon it because the buyer never received its details |
| Payment arrives after cancellation | Saved as `EXCESS` and refunded |
| A bank transfer arrives days later | The webhook, regular check or daily report records it |
| A transfer has the wrong amount | Follow the rules in "How buyers pay" |
| The buyer sends a screenshot | It can help ops find the payment, but never marks the deal paid |
| Someone sends the buyer fake bank details | Tell them not to pay and follow the incident process. If they already paid, tell them to contact their bank and report it straight away |
| Crash before calling the provider for a refund or payout | The attempt may say `SENDING`, so look it up before any retry |
| Crash after the provider accepts it | Look up the saved attempt; don't send another |
| Provider refunds a payment before we do | Link it to our refund and don't send another |
| Refund fails after `SUCCEEDED` | Reopen it, notify ops and the buyer, and keep the original attempt |
| Two admins start one payout | Only one claim succeeds; the other gets 409 |
| Seller changes bank details after the claim | The saved destination stays the same, and ops check it before starting |
| Buyer confirms as an admin refunds | The existing ESCROW check lets only one succeed. Its payable or refund is saved with it |
| Payout returns after `PAID` | Mark it `RETURNED`, notify the seller, confirm the money is back, then review the details before a new attempt |
| Chargeback before payout | Hold the payable. Don't refund a disputed payment without checking with the provider |
| Chargeback after payout | Open a dispute and ask ops to decide. Recover from the seller only under an agreed policy |
| Provider goes down | New payments show as unavailable. Existing work waits, and there is no automatic backup |
| Provider adds a new status | Leave it unresolved and alert ops. Don't guess |
| A buyer uses an old checkout after the provider changes | Save the payment to its original account. If the order was already paid, refund the extra payment |
| A refund is needed after the provider changes | Use the account saved on the payment |
| A test or wrong-account event arrives | Reject it if the signature is invalid. Otherwise, record and alert, but don't change an order |
| Phone doesn't return to the app after payment | The app checks the payment when reopened. Webhooks also work without it |

## 8. Options considered

| Decision | Chosen | Not chosen, and why |
|---|---|---|
| **Number of providers** | **One at a time (owner's decision, 1 December 2026)** | Use two, or let people choose: more code, approvals and support. An automatic backup also risks duplicate payments. **The cost is no instant backup during an outage** |
| How to change provider | Developers add an adapter, then change one setting and deploy | Admin switch or routing rules: not needed for a rare change. Provider checks throughout the code: hard to replace |
| When to write both adapters | **Now (owner's preference, 1 December 2026), with only one turned on.** We already have Razorpay code to move. Building Cashfree too tests the shared interface and lets us wait for approvals before choosing. **The cost is keeping the unused adapter up to date** | Only the first provider's adapter: less code, but more work if we choose the other one. Turn on both: not needed and adds risk |
| What to save on each payment | Its account name | Only the provider's name: not enough when moving to a new account with the same provider. Nothing: old refunds could use the wrong account |
| App and website checkout | One page on our site, opened in the phone's secure browser | Native code for each provider: needs an app release for every change. A WebView: Razorpay doesn't support its result handler there |
| Wholesale payments | Online, plus bank transfer inside checkout if approved | Online only: the public fee is as large as our 2%. Our own bank account with screenshots: relies on manual matching, makes fraud easier and doesn't avoid the legal question |
| Payment records | Separate decisions, amounts owed and attempts | More `paymentStatus` values: can't record retries, partial refunds or returned payouts |
| Background work | Postgres and the current API process | Redis or a queue service: another system to run, and it still can't make provider calls happen exactly once |
| Payouts now | Manual queue, if legally approved | Payout API: needs funding and adds automatic sending risk without settling the legal question |
| Payouts later | Provider split, if approved | Become a payment aggregator: needs authorisation and can't run a marketplace |
| Other legal routes | Ask about a bank or trustee escrow for large trade deals, or direct payment to sellers | Buying and reselling the produce: changes the marketplace, tax and liability. Direct payment also changes the delivery hold |
| Accounting | Append-only money records | Double-entry ledger now: useful later, but duplicates records at this size |

## 9. Scale and what to revisit

At 1,000 captures a day, the average is under one a minute. Even with several events per capture, Postgres can handle this comfortably. Provider limits and work for ops are likely to be bigger constraints. Process payments in small batches. Claims in Postgres also work during a deploy, when two API processes overlap.

**Database backups must cover these records.** Before launch, agree how much data could be lost and how quickly service must return. Test restoring a backup. After a restore, **keep outgoing payments off** until provider reports and bank statements have been checked. Otherwise, a restored backup may forget a payment that was already sent.

Revisit the design when:

- Background work slows API requests: move the worker to its own process. Use a queue only when the database becomes a measured bottleneck.
- Ops spend over an hour a day on payouts: review automation again.
- Wallet credits can be spent, or the accountant needs journals: add double-entry accounting.
- Inspection changes the final price: add an agreed price-adjustment step before creating the payable.
- Provider outages cost more than using two providers would: review this decision. Don't add routing before then.
- Saved cards, subscriptions or payment mandates are needed: decide how they could move to another provider **before** saving the first one.
- Wholesale buyers need to pay one deal with several transfers: design part payments, refunds and when goods can ship.
- A trustee escrow or split payouts are approved: design their adapter and records then.

## 10. Decisions needed

### Choose one provider

Ask Razorpay and Cashfree these questions in writing, then turn on **one**. We are building both adapters, so today's Razorpay code is no longer a strong reason to choose Razorpay. **Start with Cashfree if it approves CropBid, passes every required test and its total cost works.** The docs show that it can try to close unpaid orders, supports safe retries for orders and refunds, and checks the amount for bank transfers in checkout. If it doesn't work for CropBid, use Razorpay if it passes the same checks. Choose based on approval and testing, not a small price difference.

1. Can CropBid use split payouts before and after incorporation? Which turnover years and evidence count? Is there a route below ₹40 lakh?
2. Does our names-only model, with CropBid handling contact and delivery, meet the RBI third-party rule?
3. Who checks and onboards farmers, shops and wholesalers? Which documents are needed, and can a seller without GST join? Is UPI supported?
4. How long can money be held until delivery? What happens at the limit, and where is it held?
5. When must a split be created? Can it be reduced before release? What is the maximum number of sellers per payment?
6. Can refunds reverse only one seller's share? What happens after settlement or when a balance is too low?
7. How do we safely retry each call? How long do keys last, and can we look up an attempt by our own ID?
8. What are the fees by payment method, split, payout and refund, including GST? Are gateway fees returned on refund? What are the limits for large trade payments?
9. If we move to a new merchant account, even with the same provider, how long can we refund payments from the old one?
10. Can we test holds, changes, late failures, returns and chargebacks in the sandbox? Which settlement reports are available by API?
11. Can we close an unpaid order? When can it definitely no longer be paid? What happens if payment succeeds after expiry, termination or cancellation?
12. Can the app open our payment page in the phone's secure browser for cards and UPI? Do app package or store rules apply, and what must we approve?
13. Which customer details are required, in what format, and for how long are they kept?
14. Are there lock-in, minimum use, setup, closure or data export rules? Can we keep the old account only for refunds and disputes after changing provider?
15. How long do webhooks, refunds, disputes, reports and API access continue after we stop taking payments or close the account?
16. If a payout fails or is reversed, when is the money available again? How can we confirm it before sending another payout?
17. Can our marketplace take wholesale payments by NEFT, RTGS and IMPS **inside checkout**? What is the full price for each, including GST, setup and minimum fees? **Does the virtual account price apply in checkout?** If not, can we use the separate product with normal settlement to our account?
18. Can we choose for each order whether bank transfer appears, and hide it from households and old apps? Can a buyer see the same details again later?
19. What happens when a bank transfer is too small, too large, sent twice, late, or from someone else's account? Can both the order and account number be closed, and what happens to money already sent? Does closing one close the other? How long can a transfer take to arrive or be returned?
20. Which transfer statuses, webhook events, bank references and payer details do we receive? Can we list all transfers, including rejected and unmatched ones? Can we test each case?
21. Can bank transfers be refunded in full or in part to the account that paid? What are the fees and time limits? When are these payments settled, and can they use split payouts and holds?
22. If we choose Razorpay: does Smart Collect 2.0 always need escrow, and do our sellers count as the third party? For either provider: is a trustee escrow available for wholesale? What are the eligibility rules, minimums, costs, release process and buyer agreements?

First, rule out a provider if it doesn't approve CropBid's business or can't handle payments, refunds, the app flow and reports. Compare the total cost for our expected mix of online payments and bank transfers. **Payments must work for launch; split payouts can come later.** If split payouts are important, ask about them before choosing, because changing provider later means setting sellers up again.

### Ask the lawyer

- May we keep taking payments into our account and sending manual payouts? If not, what must stop now?
- Can we use the word "escrow"? Which contract, hold and refund terms are required?
- Is a bank or trustee escrow suitable for large deals? Would Smart Collect 2.0 need one for our model?
- Can wholesale payments be collected through virtual accounts? Are payments from someone else's account allowed, and what checks are needed?
- How long must we keep payment and account records?
- If there are any payments from before the company took over, who is responsible for their orders, held money, refunds, seller payouts and disputes?
- If we change provider, what must customers be told, and how long must old payment records and access be kept?

### Ask the CA

- Which TDS and GST TCS rules apply to each seller and product? What is the base, rate, threshold and trigger?
- **Could a wholesale buyer have to deduct tax before paying?** If so, what amount should we request, how do we record the deduction, and what does the seller get? Until this is settled, send those buyers for review and don't accept a short transfer as full payment.
- Can CropBid claim back GST on provider fees?
- Is GST on our 2% fee included or added? How are delivery, handling and gateway fees treated?

### CropBid decides

| Question | Suggested starting point |
|---|---|
| Which one provider should we turn on? | Cashfree, if it approves CropBid, passes testing and its total cost works. Otherwise, Razorpay if it passes the same checks |
| When would we change provider? | Only for a clear reason, such as lost approval, poor service, high fees or a feature we need. Don't change because of a short outage |
| Which payment methods can each payment type use? | Wholesale: online, plus bank transfer once approved. Households and top-ups: online only |
| How long does a buyer have to send a transfer? | 3 days, or less if the provider needs it. Allow time for bank delays, and don't cancel the deal automatically |
| Can a buyer pay with several transfers? | Not at first |
| Who pays gateway fees? | CropBid. Decide whether to keep online payments for large deals after getting quotes. Don't charge buyers extra for a payment method without legal and provider approval |
| Who pays freight if a trade deal is refunded after dispatch? | Decide from the cause and publish it. Until then, require review; don't assume the buyer gets it back |
| What if the buyer never confirms delivery? | Ops review after a set period. Don't release automatically without proof, notice and a dispute process |
| Can we recover a chargeback from later payouts? | No, unless the seller has agreed to clear terms and the lawyer approves |
| When are payouts sent? | Once each working day, with no public promise until it works reliably |
| Is there a minimum payout? | No minimum. Combine a seller's manual payouts for that day |
| Which payouts need a second person? | All payouts at first if two people are available; otherwise set a low limit and compare with the bank daily |

## 11. Delivery plan

No dates until the approvals above are clear. These are separate releases, and none is approved by this document. **Check for past payments before step 1. We don't need to choose the provider until we set up live payments.** If past Razorpay payments exist and we choose Cashfree, keep Razorpay's old account available for those payments.

| Step | Includes | Ready when |
|---|---|---|
| **0. Fix current problems (built 2 December 2026, except the app problem)** | P0 fixes in §4. Fix the Razorpay receipt and app problems if tests confirm them and that code will launch. Until records exist, block deletion for sellers with any released deal and send capture exceptions to a saved ops queue | Tests cover each failure. Support has a process for blocked deletions |
| **1. Adapters and payment records (adapters built 3 December 2026, records not started)** | Move today's Razorpay calls into its adapter, then write the Cashfree adapter. Create a checkout, check payments and read webhooks with both. Add the account setting, saved account names, payment attempts, captures, allocations, webhooks and read-only matching. Replace checks that use Razorpay IDs. Create payables and refund records, but don't send any money | Existing deals, baskets and top-ups still work. The same payment tests pass with the Razorpay, Cashfree and fake adapters. Sandbox tests pass for each provider whose test keys we have; **an untested adapter can't be turned on**. **No provider library is imported outside the adapter.** Reports match, or every difference is explained |
| **2. Refunds** | Add refunds to both adapters. Refund the original payment through its saved account, starting with admin approval | Tested for timeouts, duplicate requests, partial refunds, late failures, provider refunds and low balance |
| **3. One payment page** | Use one page for the website and app, with one checkout file for each provider. Update the app once | Deals, baskets and top-ups work with both in the sandbox. Card and UPI tests pass on real phones. The provider we turn on approves the app flow |
| **4. Wholesale bank transfers (if approved)** | Use the same provider's checkout. Add transfer checks, wrong-amount rules, refunds and fraud warnings | Written answers to questions 17 to 22 that apply. The lawyer approves, and the CA settles the tax deduction rule. Sandbox and small live payments and refunds match. Households and old apps can't see the option |
| **5. Manual payouts** | Queue, claims, bank references, returns and statement matching | **Lawyer approves.** Tax rules are settled, opening records reviewed, and one supervised payout is checked end to end |
| **6. Bank payout API (only if approved)** | One payout adapter, recipient setup, balance checks, returns and matching | Lawyer approves. Small live payouts and returns match |
| **7. Split payouts (only if approved)** | One provider's seller setup, holds, releases, reversals and matching | Provider and lawyer approve in writing. Hold and reversal tests pass. Start with a few sellers |

- Steps 0 and 1 come first. Steps 2 and 3 can then happen in either order, but **test a live refund before taking public payments**. Step 4 needs both.
- Step 5 needs step 1 and legal approval. It doesn't need the payment page. **If manual payouts aren't allowed, use another approved option; don't work around it.**
- Steps 6 and 7 are optional. Both need the money records and matching checks.
- **Before launch, choose one account, add its live keys and webhook, and get its approvals.** Complete the small live payment, refund and settlement checks before opening payments to everyone. Don't turn on the other provider.
- **To change provider or add another one later, follow §6.**

**What the adapters added (3 December 2026), the first part of step 1:**

- `server/src/payments/` holds the interface, both adapters, the fake adapter, the shared contract tests and the account setting. Today's payment, basket and top-up code calls only the adapter. A test fails if other server code imports a provider's library.
- The interface is smaller than the sketch above: `createCheckout`, `reopenCheckout` (hand back an open order), `findCheckout`, `getPayment`, `getPayments`, `readBrowserResult` and `readWebhook`. Refunds and record lists join it in steps 2 and 1's matching work. `CheckoutResult` is a plain result; a timeout throws 503 rather than returning `UNKNOWN`, which is right while a retry always uses a new reference.
- Cashfree has no "refunded" payment status: a refunded payment stays `SUCCESS` and the refund is read separately. Step 2 has to read Cashfree refunds from its refunds API.
- Not done yet: payment attempts and allocations, saved webhook events, the freight-quote lock and checkout reuse read from attempts, and sandbox runs for both adapters. Until attempts exist, the old endpoints work only with the Razorpay account, and money through another account is recorded as unknown for review.

**What step 0 added for later steps:**

- `PaymentCapture` is the start of `Capture`. It saves the account and payment IDs, amount, what the payment was for, and any problem. Step 1 adds attempts and allocations, then moves each problem amount to its allocation.
- `SellerPayment` records payments made by hand. Step 5 moves these records into payouts and must never treat them as unpaid.
- `/admin/money` will become the place for refunds and payouts.
- The app problem will be fixed by the shared payment page in step 3. Until then, test payments on real phones before launch.

**Moving existing data**

1. Save new tables without sending money. Start recording new activity, then backfill older records. A job compares both during deploys, so no payment is missed while old and new code overlap.
2. Get each captured amount from its provider. **Use `RetailPayment` for baskets**, because their lots share one payment ID. Don't guess from `Transaction.totalAmount`.
3. **Never assume an old `RELEASED` or `REFUNDED` deal is still owed.** It may already have been paid by hand. Keep it in `NEEDS_REVIEW` until someone checks the bank or provider records. Mark it as already paid, with the reference, or as still owed. Demo data and unmatched rows also need review.
4. Compare old and new totals. Find the cause of any difference before enabling a step. Don't change old payment statuses to make totals match.
5. **Link each old payment to the Razorpay account that took it.** Don't assume it used today's keys. If the account is unclear, keep the payment in review. If no past payments or open checkouts exist, record that this was checked and skip this step.
6. Turn on refunds and payouts separately, for a small group first. The off switch stops new sends but **keeps webhooks, lookups and record matching on**. Going back to older code must not turn those off or lose new records, so keep database changes compatible until each rollout is complete.

**Required tests**

- **Business rules:** run deal, basket, top-up, cancellation and refund tests with the Razorpay, Cashfree and fake adapters. Business code must be the same for all three. Test each real adapter in its sandbox before using it. Check that adding the unused provider's keys doesn't turn it on.
- **Keeping provider code separate:** fail if server code outside the adapter imports a provider's library, or if website payment screens use provider fields.
- **Race tests:** use a real Postgres database, repeat each test and show it fails without the guard. Cover double capture, duplicate top-up, refund against release, last-lot fee refunds, payout claims, account deletion, demo cleanup, cancellation, and freight changes while checkout opens.
- **Crashes and timeouts:** stop the process before and after each provider call. Include checkouts created but not saved and rejected repeat receipts.
- **Events:** test late, duplicate, unknown, wrong-account, test-mode and out-of-order events. One payment in two events is saved once.
- **Amounts:** test exact paise and rupees, including ₹0.01, ₹10.15, the largest allowed amount and shop-order totals.
- **Payment page:** test expired or reused links, another buyer's attempt, fake return details, old apps, old website tabs and real phones.
- **Bank transfers:** test exact, short, excess, second, late, returned and other-person payments. Include two deals with the same amount and missing order IDs. Check that households can't see the option.
- **Changing provider:** use a test adapter as the new provider. New payments use it, while old refunds, late payments and webhooks use the original account. Test every row in §6's unpaid checkout table, including two requests at once. Also test going back, overlapping API processes during a deploy, two accounts with the same provider, missing keys and an unknown account name.
- **Payouts and recovery:** test failed payouts where the money isn't back, manual claims, and restoring a backup with outgoing payments off.

When a step ships, update CLAUDE.md (§3b to 3d, §4a, §5, §6, §9 and §12 as needed), terms, privacy, FAQ, app text and translations in the same PR. **Never promise automatic payouts or a payment date until that step is live and tested.**

## Sources

**RBI:** [Payment Aggregator Directions](https://www.rbi.org.in/Scripts/BS_ViewMasDirections.aspx?id=12896)

**Razorpay:** [Route](https://razorpay.com/docs/payments/route/) · [Route FAQs](https://razorpay.com/docs/payments/route/faqs/) · [Create transfers](https://razorpay.com/docs/api/payments/route/create-transfers-payments/) · [Change a hold](https://razorpay.com/docs/api/payments/route/modify-settlement-hold/) · [Reverse a transfer](https://razorpay.com/docs/api/payments/route/reverse-a-transfer.md) · [Refund and reverse](https://razorpay.com/docs/api/payments/route/refund-payments-and-reverse-transfer.md) · [UPI settlement](https://razorpay.com/docs/payments/route/linked-account/vpa-settlements.md) · [Refunds](https://razorpay.com/docs/api/refunds/create-normal/) · [Create order](https://razorpay.com/docs/api/orders/create.md) · [Find orders](https://razorpay.com/docs/api/orders/fetch-all.md) · [Orders](https://razorpay.com/docs/payments/orders/) · [Late payments](https://razorpay.com/docs/payments/payments/late-authorisation.md) · [Return URL and WebView](https://razorpay.com/docs/payments/payment-gateway/callback-url.md) · [Business changes](https://razorpay.com/docs/payments/change-business-information.md) · [Disputes](https://razorpay.com/docs/payments/disputes/apis.md) · [RazorpayX payouts](https://razorpay.com/docs/x/payouts.md) · [Webhooks](https://razorpay.com/docs/webhooks/best-practices/) · [Pricing](https://razorpay.com/pricing/) · [Bank transfer in checkout](https://razorpay.com/docs/payments/payment-methods/bank-transfer.md) · [Smart Collect](https://razorpay.com/docs/payments/smart-collect.md) · [Smart Collect FAQ](https://razorpay.com/docs/payments/smart-collect/faqs.md) · [Smart Collect webhooks](https://razorpay.com/docs/webhooks/smart-collect.md) · [Smart Collect API](https://razorpay.com/docs/api/payments/smart-collect/) · [Choose payment methods](https://razorpay.com/docs/payments/payment-gateway/web-integration/standard/configure-payment-methods.md) · [Escrow](https://razorpay.com/docs/x/account-types/escrow.md)

**Cashfree:** [Easy Split features](https://www.cashfree.com/docs/payments/split/features) · [FAQ](https://www.cashfree.com/docs/payments/split/faq) · [Split refunds](https://www.cashfree.com/docs/payments/split/refund/scenarios) · [On-demand settlement](https://www.cashfree.com/docs/payments/split/settlements/on-demand) · [Split after payment](https://www.cashfree.com/docs/api-reference/payments/latest/easy-split/split-after-payment.md) · [Create order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/create) · [Get order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/get-order.md) · [Create refund](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/create) · [Webhook signatures](https://www.cashfree.com/docs/api-reference/webhooks/payloads-and-signatures.md) · [Webhook duplicates](https://www.cashfree.com/docs/api-reference/payments/latest/webhooks/idempotency.md) · [Payouts FAQ](https://www.cashfree.com/docs/payouts/payouts/general-faqs.md) · [Terminate order](https://www.cashfree.com/docs/api-reference/payments/latest/orders/terminate.md) · [Payment lifecycle](https://www.cashfree.com/docs/payments/online/resources/payment-lifecycle.md) · [Payments for an order](https://www.cashfree.com/docs/api-reference/payments/latest/payments/get-payments-for-order.md) · [Refund status](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/get-refund.md) · [Automatic refunds](https://www.cashfree.com/docs/api-reference/payments/latest/refunds/webhooks.md) · [Safe API retries](https://www.cashfree.com/docs/api-reference/api-best-practices.md) · [Domain and app approval](https://www.cashfree.com/docs/payments/online/go-live/whitelist.md) · [Disputes](https://www.cashfree.com/docs/payments/manage/disputes/disputes-faqs.md) · [Account activation](https://www.cashfree.com/docs/help/account/account-activation.md) · [Pricing](https://www.cashfree.com/payment-gateway-charges/) · [Pricing FAQ](https://www.cashfree.com/docs/help/account/pricing) · [Bank transfer in checkout](https://www.cashfree.com/docs/payments/manage/payment-methods/bank-transfers.md) · [Virtual accounts](https://www.cashfree.com/docs/payments/vba/overview.md) · [Managing virtual accounts](https://www.cashfree.com/docs/payments/vba/managing-vba.md) · [Escrow](https://www.cashfree.com/escrow-account)

**Tax (secondary sources that disagree; ask the CA):** [TaxGarden](https://taxgarden.in/blog/tds-on-ecommerce-payments-section-194o-393-guide-india-fy-2026-27) · [FiscalZenith](https://fiscalzenith.com/tds-on-e-commerce-sales-section-194o-under-the-income-tax-act-2025/)
