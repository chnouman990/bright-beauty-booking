# Bright Beauty: simple booking page (books straight into Phorest)

A fast, mobile-first booking page for the ads funnel. The client picks a treatment, then a time, then enters their name, mobile and email, and confirms. It takes under a minute, needs no login, and doesn't show any Phorest screens. The booking goes straight into the Phorest diary through the Phorest API.

```
Client's phone ──> Booking page (public/index.html)
                        │  /api/config, /api/availability, /api/book
                        ▼
                  Small backend (api/*.js on Vercel) ── Phorest login kept here as secret settings
                        │
                        ├──> Phorest API: free times, find or create client, create booking
                        └──> GoHighLevel API: contact + lead source + UTM tags + booking note
```

## What it does

- **Treatments:** shows the services that are switched on for online booking in Phorest, using their online name and price. You can limit it to the ad offer only, with `ALLOWED_SERVICE_IDS`.
- **Times:** shows real free times from Phorest, which already account for rotas, breaks, existing appointments and rooms. It jumps to the next day that has free times. It also offers a choice of "Anyone available" or a named team member, but only when more than one person can do the treatment.
- **Booking:** checks the time is still free, finds the client in Phorest by email or mobile (or creates them), and then books. If someone else took the time a second earlier, the client is asked to pick another time.
- **No duplicates:** existing Phorest clients are matched by email first, then by mobile.
- **Consent:** reminder consent is switched on so Phorest can send confirmations. Marketing consent is only switched on if the client ticks the box.
- **Tracking:** the `utm_*`, `fbclid` and `gclid` values from the ad link are saved in the Phorest booking note and sent to GHL as the contact's source, tags and a note. The page fires the Meta Pixel `Schedule` event, either itself (if `metaPixelId` is set) or through the funnel page that holds it in a frame.
- **Safety:** the Phorest login only exists on the server. There is a spam trap field, a limit on attempts per visitor, and no Phorest error details are shown to the visitor.
- **Confirmation screen:** shows a summary and an "Add to my calendar" button.

## 1. Put it online (Vercel, free, about 10 minutes)

1. Make a free account at vercel.com. Sign in with GitHub, because it's easiest.
2. Put this folder in a new **private** GitHub repository. On github.com, click New repository, then "uploading an existing file", and drag in the contents of this folder. Upload the files and folders inside it, not a folder called `simple-booking`.
3. In Vercel, click **Add New > Project**, choose that repository, leave every setting as it is, and before you click Deploy, open **Environment Variables** and add:

| Name | Value |
|---|---|
| `PHOREST_USERNAME` | `global/info@brightbeautyclinic.co.uk` |
| `PHOREST_PASSWORD` | the Phorest API password. Copy and paste it from Phorest's email, the same one that now works in Make. Never paste it in chat or code. |
| `PHOREST_BUSINESS_ID` | `-vl2rxOAaNcTdrW_aKYlOA` (the letter before `OA` is a lowercase L) |
| `PHOREST_BRANCH_ID` | `EJmmOlnjAmngCgAKcwfEhQ` |
| `PHOREST_API_BASE` | `https://platform.phorest.com/third-party-api-server` |
| `GHL_API_KEY` | the GHL Private Integration token (`pit-...`), the same one as the working Make key. It needs the Contacts read and write scopes. |
| `GHL_LOCATION_ID` | the GHL sub-account ID. It's the code after `/location/` in the GHL address bar. |
| `SETUP_KEY` | any long random text, e.g. `bb-setup-8f3k2q9x` |
| `ALLOWED_SERVICE_IDS` | optional: only show these Phorest service IDs, e.g. the BIAB offer only |
| `MIN_NOTICE_HOURS` / `MAX_DAYS_AHEAD` | optional, defaults `2` and `42` |

4. Click **Deploy**. You get an address like `https://bright-beauty-booking.vercel.app`. If you change a setting later, go to Deployments, click "...", and choose Redeploy.

You can add her own domain later, e.g. `book.brightbeautyclinic.co.uk`, under Project > Settings > Domains.

## 2. Check the connection

Open `https://YOUR-SITE.vercel.app/api/setup?key=YOUR_SETUP_KEY`. It lists the branch, every service with `onlineBookable` and `shownOnBookingPage`, and the staff. If it shows an `error` instead, the Phorest password or IDs are wrong.

A service appears on the booking page only when **"Available for online bookings"** is switched on for it in Phorest (Manager > Services > the service > Online & App). Staff appear only when they aren't hidden from online booking.

Then open `https://YOUR-SITE.vercel.app/?utm_source=facebook&utm_medium=paid&utm_campaign=test` and make one real test booking with your own details. Check three things:
- **Phorest:** the appointment is in the diary.
- **GHL, straight away:** the contact exists with Source "Meta Ads", tags `booked online`, `source - meta ads` and `campaign - test`, and a note that has the booking time and every UTM value.
- **GHL, within 15 minutes:** the Make sync adds the appointment and the `phorest booked` tag to the same contact.

Then cancel the test booking in Phorest.

## 3. Use it in the GHL funnel

The thank-you page (`bright-beauty-funnel/ghl-paste/2-thank-you-page.html`) already holds the booking page in a frame. In its `EDIT THESE SETTINGS` block, set:

```js
calendarUrl: "https://YOUR-SITE.vercel.app/?service=BIAB",
bookingUrl:  "https://YOUR-SITE.vercel.app/?service=BIAB",
prefill: true,
```

Then paste the updated opt-in and thank-you pages into GHL again. They now carry the ad's UTM tags through to the booking page.

What happens:
1. Someone clicks the ad and lands on the opt-in page, which saves the `utm_*` and `fbclid` values from the ad link.
2. She fills in the form. The lead goes to GHL as before, and she moves to the thank-you page.
3. The booking page opens inside the thank-you page with her name, mobile and email already filled in, plus the UTM tags.
4. She picks a time and confirms. The booking goes into Phorest. The GHL contact is updated with the source, tags and booking note. The Pixel `Schedule` event fires.

You can also link straight to the booking page from an ad, a bio link or a button. Put the UTM tags on that link, e.g. `https://YOUR-SITE.vercel.app/?service=BIAB&utm_source=instagram&utm_medium=bio`.

- `?service=BIAB` opens straight on the first service whose name contains "BIAB" (a Phorest service ID works too).
- `&staff=Carla` preselects a team member.

**Meta ads:** in Ads Manager, under the ad's **URL parameters**, add:
`utm_source=facebook&utm_medium=paid&utm_campaign={{campaign.name}}&utm_content={{ad.name}}`.
Every booking then shows the exact campaign and ad in GHL.

The page settings are at the top of the script in `public/index.html`: clinic address and phone, privacy link, cancellation note, optional `metaPixelId` and optional `defaultService`.

## 4. What GHL receives for each booking

- **Contact** (create or update, matched on email or phone): first and last name, email and phone (+44...). A **new** contact also gets a **Source**. An existing contact, such as a lead from the opt-in form, keeps the attribution GHL already captured, and the tags and note below still show where the booking came from. The Source is one of "Meta Ads", "Instagram (organic)", "Facebook (organic)", "Google Ads", "Google", "TikTok Ads", the `utm_source` name, "Website (...)" or "Booking page (direct)".
- **Tags:** `booked online` (change it with `GHL_TAGS`), `source - <source>`, `campaign - <utm_campaign>`, and `send booking confirmation` (the confirmation workflow removes it again). The Make sync adds the service and booking tags, so they aren't repeated here.
- **Note:** the treatment, price, date and time, staff member, lead source, every UTM value, marketing consent, and the Phorest client and booking IDs.

- **Custom fields:** `Booking Date` (e.g. "Tuesday 15 December 2026"), `Booking Time` ("11:00"), `Booking Service` and `Booking With`. Create these four contact fields in GHL first, under Settings > Custom Fields, with exactly these names. If they don't exist, the rest still works.

**Confirmation email and SMS:** Phorest sends its own online-booking email only for bookings made on Phorest's booking site, not for bookings made through the API. So send the confirmation from GHL with a workflow. Trigger: **Contact Tag Added = `send booking confirmation`** (the page adds this tag to every booking). Actions: Send Email and Send SMS, using `{{contact.booking_service}}`, `{{contact.booking_date}}`, `{{contact.booking_time}}` and `{{contact.booking_with}}`. Add the reminders 24 hours before in the same place if Phorest isn't sending them. End the workflow with **Remove Tag `send booking confirmation`**, so the next booking from the same client triggers it again.

Use the `booked online` tag or the `source - ...` tags as workflow and pipeline triggers. The GHL appointment itself comes from the Make sync, so nothing is created twice. If GHL is down, the booking still goes through and the error is written to the Vercel logs.

Optional: `GHL_WEBHOOK_URL` also posts the same data to an Inbound Webhook workflow, if you'd rather map it there.

## Preview and tests

- `?demo=1` shows the page with sample treatments and times, and books nothing.
- `npm run dev` runs it locally on http://localhost:3000 (put the settings in a `.env` file).
- `npm test` runs the backend against a fake Phorest. It checks the time zone and daylight saving handling, UK mobile formats, service and staff filters, booking a new client, matching an existing client, a taken slot, bad details, and that the setup page is locked.

## Things to check on the first real booking

These details aren't spelled out in Phorest's docs, so confirm them once against the live account:

1. **Time zone.** The times on the page should match the Phorest diary. The code handles times with or without an offset, and treats times without one as UK time.
2. **Confirmation messages.** Check that Phorest sends its usual confirmation for bookings made through the API. This depends on her Phorest notification settings. If it doesn't, a GHL workflow on the `booked online` tag can send the confirmation SMS and email instead.
3. **Deposits.** Not taken. Bookings are made without a deposit. Phorest's `activate` endpoint accepts a deposit amount, so deposits by Stripe can be added later if needed.
