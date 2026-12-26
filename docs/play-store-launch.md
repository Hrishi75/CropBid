# Launching the app on Google Play

Checked against Google's and Expo's pages on 1 December 2026. Google changes
these rules often, so where Play Console asks something different, follow Play
Console.

- App: CropBid, package `in.cropbid.app` (it can never change once uploaded)
- Account: an **organization** account for CROPBID PRIVATE LIMITED, owned by
  `hrishikesh.borkar@cropbid.in`, opened with the company's D-U-N-S number and
  paid for on 22 December 2026 (organization verification was then pending)
- Expo: account `cropbid`, project `@cropbid/cropbid`, linked in `app.json`
- Builds: Expo EAS. Config is in `mobile/app.json` and `mobile/eas.json`

## Before it goes public

Testers can have it sooner. The public release waits for all of these:

| What | Why | Who |
|---|---|---|
| Report and block | Google wants in-app ways to report content and users, and to block users, in apps that show what users post. Not built. | Code |
| Fresh prices in Nagpur and Wardha | A city with no prices shows an empty list. Type them in Admin → Fresh, one city at a time; "Copy prices from" fills one in from the other. | Ops |
| The delivery areas confirmed | The PIN codes at Admin → Delivery areas decide who can order. Go through them and take off any CropBid will not really drive to. | Founder |
| Remove or fix the test-looking onion lot | It was the only live lot: 400 kg at ₹700 a kg. | Ops |
| Razorpay connected on the API | Until then the app says "Ordering opens soon" and nobody can order or pay. It opens by itself once both keys are set. Restart the app to see it. | Founder |
| A real payment tested on a phone | The payment window is a web view, and its code says UPI cannot open the person's UPI app. Most shoppers pay by UPI, so fix that and test a real payment first. | Code, founder |
| Company details in the app checked | Live on the website since #220. Check the app's About screen names CROPBID PRIVATE LIMITED too, so it matches the Play developer name. | Founder |
| The wallet question settled | See "Wallet" below. | Founder |
| Expo SDK 57 or later | `expo-doctor` reports a known memory bug in SDK 56's Hermes. SDK 57.0.9 has the fix. | Code |
| The website and API deployed | `/delete-account` must be live, and the app reads `paymentsEnabled` and `canTopUp` from the API. An older API sends neither, and the app then treats payments as on. | Code |

## Steps

1. **Get a D-U-N-S number** for the company from Dun & Bradstreet India:
   <https://www.dnb.co.in/duns/get-a-duns>, reason **Google Developer**. Done:
   it was issued in December 2026 and shows on D&B's public lookup. D&B's record
   must match the certificate of incorporation exactly, because Google compares
   them.
2. **Open an organization Play Console account** (US$25, one time) with the
   D-U-N-S number. Done on 22 December 2026, signed up as `CropBid`, private
   contact `info@cropbid.in`, public contact `info@cropbid.in` and
   +91 63629 53105, declared a trader, and the app type "Any other financial
   products or services" ticked because of the wallet. Google verifies the
   company from the Certificate of Incorporation and a director's photo ID:
   <https://support.google.com/googleplay/android-developer/answer/15633622>.
   An organization account is not held to the 12-testers-for-14-days rule that
   personal accounts are. The app is created as CropBid, English (India), free,
   package `in.cropbid.app`.
3. **Merge and deploy** this branch. Check <https://cropbid.in/delete-account>.
4. **Link the Expo project** once, from `mobile/`. Done: `init` wrote the
   project id and owner into `app.json`. For a new machine:

   ```bash
   npx eas-cli@latest login
   ```

   ```bash
   npx eas-cli@latest init
   ```

   EAS packs the whole repository and reads `.easignore` at its root instead of
   every `.gitignore` (the root one and those in `client/`, `mobile/` and
   `server/`), so their rules are copied into it and must stay in step. Without it the upload took in the
   session worktrees under `.claude/` and was 890 MB, which EAS refused. The
   "Compressed project files" line should read a few MB.

   **Turn on Continue with Google** once. Without this the button is not shown.

   - In the Expo dashboard, open the project's Environment variables and add
     `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` for **preview** and **production**. Its
     value is the "Web application" client ID the website already uses, not a
     new one. It is public, not a secret.
   - In Google Cloud Console, in the **same project** as that client, create an
     OAuth client of type **Android** with package `in.cropbid.app` and a SHA-1
     fingerprint. **Four are needed, one for each signing key.** Keep all four:

     | Key | SHA-1 starts with | Used by |
     |---|---|---|
     | EAS key | `19:33:18` | The test APK. Play Console calls it the upload key |
     | Play, older phones | `33:1B:59` | Play installs on Android 16 and older |
     | Play, classical | `D5:53:4A` | Play installs on Android 17 and newer |
     | Play, post-quantum | `7D:75:90` | Play installs on Android 17 and newer |

     `npx eas-cli@latest credentials --platform android` shows the EAS key.
     **Play Console does not show all three Play keys.** On 2026-12-23 its page
     (Protected with Play, Play Store protection, Manage Play app signing)
     listed one classical key, the post-quantum key and the upload key. The key
     for older phones was missing from Google Cloud, so the app said "Could not
     sign you in with Google just now" on an Android 11 phone. Adding it fixed
     that with no new build.

     To see the key a phone really uses, read it from the app Play hands out:
     Play Console, Test and release, Latest releases and bundles, pick the
     version, Downloads, **Signed, universal APK**. Then run
     `apksigner verify --print-certs <file>.apk` (Android SDK build tools).
     Google can take a few minutes, sometimes hours, to accept a new key.

   **Turn on phone notifications** once. Without this the app builds and runs,
   but never asks about notifications and has no switches for them.

   - In [Firebase](https://console.firebase.google.com) (free), create a project
     and add an **Android** app with package `in.cropbid.app`. Skip the SHA-1.
     Download `google-services.json`. Google Analytics is not needed: say no.
   - In the Expo dashboard, open the project's Environment variables and add
     `GOOGLE_SERVICES_JSON`, type **File**, for **preview** and **production**,
     and upload that file. **Never put it in the repository**: it holds a Google
     key and the repository is public.
   - In Firebase, Project settings, Service accounts, **Generate new private
     key**. In the Expo dashboard, Credentials, Android, `in.cropbid.app`, FCM V1
     service account key, upload that second file, then delete it from the
     computer. It is a real secret: never in the repo, an email or a chat.

   Notifications then work from the next build. The API needs no new setting.
   Offers are sent from Admin, App offers, and reach only people who turned on
   "Offers and new shops".

5. **Build an APK and try it on a real Android phone**, ideally also one on
   Android 9 or older:

   ```bash
   npx eas-cli@latest build --platform android --profile preview
   ```

   Check sign-up, log in, Continue with Google (a new and an existing account),
   log out, taking and choosing a photo, the rates, the
   schemes, Hindi and Marathi, deleting an account, and the checkout. For
   notifications: the card after the first login, one arriving with the app
   closed, tapping it, and none arriving after logging out.
6. **Build the Play Store file.** Let EAS create and keep the signing key. Do
   not put a key file in the repo:

   ```bash
   npx eas-cli@latest build --platform android --profile production
   ```

7. **Create the app in Play Console** and upload the `.aab` file to
   **Internal testing** by hand. `eas submit` can do later uploads, but it needs a
   Google service account key. Keep that key in EAS, never in the repo.
8. **Fill in the store listing and forms** with the answers below.
9. **Test, then go public.** Work through the table above, then move the build
   to Production and roll it out in stages.

## Store listing

**App name** (30 max): CropBid

**Short description** (80 max): Buy and sell crops at mandi rates. Fresh food in Nagpur and Wardha.

**Category:** Shopping

**Email:** info@cropbid.in

**Website:** https://cropbid.in

**Privacy policy:** https://cropbid.in/privacy

**Full description** (4,000 max). Publish it only once people can order in both cities:

> CropBid connects Indian farmers, shops and businesses directly, with the day's
> mandi rates in view.
>
> FOR HOMES IN NAGPUR AND WARDHA
> Order vegetables, fruit and milk from CropBid Fresh before midnight and they
> are at your door the next morning. Delivery is free on ₹200 or more, and ₹30
> below that. A ₹10 handling fee applies to each order. Local shops, with
> same-day delivery, open as they join.
>
> FOR FARMERS AND SELLERS
> List your harvest or stock, receive offers and negotiate. Creating an account
> and listing are free. CropBid charges 2% when a deal settles. Sellers apply
> and are reviewed before they can sell.
>
> FOR BUSINESS BUYERS
> Buy by the lot, make offers, or post what you need and let sellers come to you.
> CropBid books the transport. Who pays for it is agreed with each deal. Business
> buyers apply and are reviewed first.
>
> MANDI RATES AND FORECASTS
> Check wholesale prices by crop and state, and see a forecast to help you
> decide. Forecasts are estimates, not guarantees.
>
> GOVERNMENT SCHEMES
> Read short summaries of farming schemes, with links to their official sites.
>
> The app is in English, Hindi and Marathi. Some screens are in English only.
>
> NOT A GOVERNMENT APP
> CropBid is a private service. It is not affiliated with or endorsed by any
> government body. Mandi prices come from the Government of India's AGMARKNET
> data: https://agmarknet.gov.in and https://data.gov.in. You can check any
> scheme at https://www.myscheme.gov.in.

Do not add "quality checked", "verified produce", "instant payment", "official",
or anything about loans or credit. None of it is true of the app today.

**Graphics**, in `mobile/store/`:

- `play-icon-512.png` is the app icon
- `play-feature-1024x500.png` is the feature graphic
- **Phone screenshots are still needed.** Google asks for 2 to 8 and recommends
  at least four at 1080 x 1920. Take them from the real app once real shops are
  live. Do not use the demo shops, because they do not exist.

To redraw the graphics and app icons, run `npm ci` in `server/`, then run
`node scripts/build-store-assets.mjs` from `mobile/`.

## Play Console forms

**App access:** some features need a login. Make three accounts on production
for Google's reviewer: a shopper, an approved seller and an approved business
buyer. Put their logins only in Play Console. Explain that household delivery is in
Nagpur and Wardha only, so on the home screen they should pick Nagpur from the
list, or type 440010, instead of pressing "Use my location".

| Form | Answer |
|---|---|
| Ads | No |
| Target age | 18 and over only |
| Government app | No |
| News app | No |
| Health features | None |
| Content rating | Answer as a marketplace: users post listings and can send messages with bids and offers, and the app sells physical goods. No gambling. Auctions are for produce. |
| Financial features | No loans, and no loan facilitator: business credit is a "coming soon" card that takes no applications. The wallet is still visible, so choose "Mobile payments and digital wallets" unless Google support says otherwise. |

**Photo permissions:** the app uses Android's own photo picker and does not ask
to read the photo library. It asks for the camera only to take a profile photo.
It does not ask for the microphone. On Android 9 and older, taking a photo also
needs the old storage permission, so do not block `WRITE_EXTERNAL_STORAGE`.

**Location:** asked for only after the person presses a button, only while the
app is open, and nothing breaks if they say no. Two buttons, two questions:

- **"Use my location"** on the city screen asks for **approximate** location, to
  find the PIN code they are near and say whether CropBid delivers there.
- **"I'm at this address now, save the exact spot"** at checkout and in saved
  addresses asks for **precise** location (since build 8). It is read once and
  kept with that address, so the delivery person can find the door.

There is no background location, so Google's background location form does not
apply. **The precise location form does:** see below.

### Precise location declaration

Google now wants every app that asks for precise location
(`ACCESS_FINE_LOCATION`) to fill in a form in Play Console saying why. Its help
page says the form arrives in December 2026 and is compulsory from **27 January
2027**, with a 60-day extension on request. Look for it under App content after
uploading build 8.

| Question | Answer |
|---|---|
| Use case | **One time location sharing**. Google's own example is an address picker that fills in where somebody is. |
| What it is for | "A shopper standing at their delivery address can press a button to save its exact spot, so the delivery person can find the door. It is read once, only when pressed, and is optional. The app does not track location." |
| Why approximate is not enough | "Approximate location can be a kilometre or two out, which is the wrong street." |
| Video, if asked | Record the phone: open checkout, press the button, allow, "Exact spot saved". |

**When the app moves to Android 17 (API 37)** Google wants one-time uses like
this to go through Android's own location button. That button is still an early
test version and this build targets API 36, so it is not used. Moving up means
changing `mobile/src/components/DoorSpotField.tsx` in the same release.

**Notifications:** Android 13 and newer ask the person first, after our own card.
Offers are a separate switch that starts off.

### Data safety

Check these answers against `/privacy` each time the app changes. They are a
draft for whoever signs the form.

- Is data encrypted in transit? **Yes**
- Can people ask for their data to be deleted? **Yes**, at
  `https://cropbid.in/delete-account`
- Is data sold or used for other companies' ads? **No**
- Is any data used for **Advertising or marketing**? **Yes**, once offers are
  sent. Google's own example of that purpose is "sending push notifications to
  promote other products or services". Tick it for the rows marked below.
- Sharing: check Google's definitions before answering. Razorpay, image hosting
  and email work for CropBid as service providers. Other users see a person's
  name, and a seller's listings, business details and photos.

If the form asks how accounts are made: username and password, and OAuth
(Continue with Google).

| Data collected | Why | Required? |
|---|---|---|
| Name, phone number | Account, orders, support | Yes |
| Email | Account, password reset, Continue with Google | No |
| Address | Delivery, seller applications. The city also picks who gets an offer: Advertising or marketing, for people who turned offers on | Only for those features |
| User ID, including the Google account id if they continue with Google | Account, security | Yes |
| Device or other IDs: the phone's notification address | Order and deal alerts. Advertising or marketing, only for people who turned offers on | No |
| Other personal information: PAN, licence numbers, optional Farmer ID | Reviewing sellers and business buyers | Only to apply |
| Payment information: seller's UPI ID or bank account | Paying sellers | No, but needed to be paid |
| Purchase history and wallet history | Orders, deals, wallet | Only when used |
| Photos | Listings, profile photo | No |
| Messages sent with bids, offers and contracts | Making deals | No |
| Other content people write: listings and requests | The marketplace | Only when used |
| Approximate location | App functionality: to say whether we deliver there | No |
| Precise location | App functionality: the exact spot of a delivery address, saved by pressing a button there | No |

**Tick both Approximate and Precise location** from build 8 on. (Until then it was
approximate only.) Purpose: App functionality only, for both. Neither is
required: the city can be picked by hand, and the typed address is enough to
order. Do not claim either is "processed ephemerally". CropBid keeps the exact
spot with the address and its orders. It never gets the approximate one, but
Google counts data as collected when it leaves the phone, and Android's own PIN
code lookup sends it to Google, whose keeping of it we cannot promise.

The app does not use contacts or the microphone, and has no analytics or crash
reporting tool. Card and UPI details go to Razorpay, not to
CropBid's servers. Adding any of those means changing this form and `/privacy`.

## Wallet

The wallet stays in the app, but people cannot add money until Razorpay is
connected. **Connecting Razorpay turns top-ups on too.** Credits still cannot
pay for anything, so settle these before connecting it:

- **Google Play billing.** Google requires its own billing for virtual currency
  sold in an app, and bars it when someone is buying physical goods. Its pages
  do not cover prepaid credits for physical goods, so ask Play support.
- **RBI prepaid rules.** Ask a lawyer whether holding people's money as credits
  needs a licence or a licensed partner.

If either is unresolved, change the server so top-ups stay off while checkout
is on (`canTopUp` in `wallet.controller.ts`).

## Business credit

The app shows "Coming soon", with no form, amounts or terms. The website still
takes applications. Before opening it in the app, get a signed lender and legal
advice, check Google's loan rules for India, and update the Financial features
form. Google's personal-loan rules describe loans to individual consumers and
do not say whether business loans count.

## The AI helper

The app shows it locked: "Coming soon as a paid plan", with no price and no
"Subscribe" button, only "Tell me when it's ready". Keep it that way until a
plan can really be bought, because a purchase button that leads nowhere reads as
broken to Google's reviewers. Do not mention it in the store text or
screenshots.

Before selling it inside the app:

- **Google Play billing.** A subscription to a feature used inside the app is a
  digital purchase, which Google's payments policy wants bought through its own
  billing, for a cut. It has run a programme for other payment methods in India;
  check whether it still does. Razorpay inside the app is not the default choice
  here, although it is for vegetables and crops.
- **Google's forms.** Declare in-app purchases, and redo Data safety for whatever
  the helper sends to its AI provider.
- **Make it work first.** Nothing in the app or on the website can start a
  negotiation today (CLAUDE.md §9).

## Google's pages

- [Precise location](https://support.google.com/googleplay/android-developer/answer/17033915): the declaration, its use cases and its dates
- [Location button](https://developer.android.com/guide/topics/permissions/private-alternatives/location-button): what replaces the precise question at API 37
- [Target Android version](https://developer.android.com/google/play/requirements/target-sdk): new apps must target Android 16 (API 36), and this build does
- [Choosing an account type](https://support.google.com/googleplay/android-developer/answer/13634885)
- [The 12-tester rule](https://support.google.com/googleplay/android-developer/answer/14151465)
- [User-generated content](https://support.google.com/googleplay/android-developer/answer/9876937)
- [Account deletion](https://support.google.com/googleplay/android-developer/answer/13327111)
- [Financial services](https://support.google.com/googleplay/android-developer/answer/9876821), [loans in India](https://support.google.com/googleplay/android-developer/answer/16604194) and the [financial features form](https://support.google.com/googleplay/android-developer/answer/13849271)
- [Payments](https://support.google.com/googleplay/android-developer/answer/9858738)
- [Misleading claims](https://support.google.com/googleplay/android-developer/answer/9888077)
- [Photo and video permissions](https://support.google.com/googleplay/android-developer/answer/14115180)
- [Store graphics](https://support.google.com/googleplay/android-developer/answer/9866151)
- [Uploading with Expo](https://docs.expo.dev/submit/android/)
