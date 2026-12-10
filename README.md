# Koodai SaaS

Billing, stock, online store and WhatsApp group orders for fruit, vegetable and grocery shops. Many shops use one app; each shop sees only its own data.

- **Web app**: works in any browser and can be installed on phones ("Add to Home screen").
- **Android app (APK)**: built automatically from the same code by GitHub.
- **Database**: Supabase project `koodai-saas` (Mumbai). This is separate from your live Koodai store project, which is not touched.

## What's inside

| Page | Who uses it | Link |
| --- | --- | --- |
| Staff app | Shop owners and billing staff | `index.html` |
| Online store | Customers of each shop | `store.html?s=<shop-link>` |
| Group order | Customers in a WhatsApp group | `campaign.html?c=<code>` |
| Super admin | You (Koodai) | `admin.html` |

**Staff app features:** shop sign-up with a 30-day free trial; weigh-and-bill POS (continuous basket, practice scale, USB scale in Chrome on a PC, or typed weight); customer mobile on every bill; hold bills; print or WhatsApp receipts; products with photos and CSV import; stock per branch (opening, inward with vendor, wastage; counter and online sales share one stock); customers with history; reports with date, branch and customer filters; online orders with UTR checking; group orders with MOQ and CSV/Excel export; branches with map location and delivery radius; team with admin and billing roles.

**Plans** (set by you in Super admin): `billing`, `online` (billing + online store + group orders), `full` (for the delivery app later). Status `trial`, `active`, `paused` (billing works, online stops) or `cancelled`.

## Folder layout

```
web/                  the app (plain HTML, CSS and JavaScript, no build step)
  config.js           Supabase address and key, public web address
  js/pages/           staff app screens
supabase/migrations/  database tables, security rules and functions (already applied)
tests/                scale and weighing tests (npm test)
.github/workflows/    website publishing and Android APK build
```

## Step-by-step setup

### 1. Put the code on GitHub
1. Create a new repository called `koodai-saas` on GitHub (private is fine).
2. Upload all these files into it (or Claude pushes them for you once GitHub is connected).

### 2. Turn on the website (GitHub Pages)
1. In the repository, open **Settings → Pages**.
2. Under **Build and deployment → Source**, choose **GitHub Actions**.
3. Open the **Actions** tab. Wait for **Publish website** to finish (green tick).
4. Your app is now live at `https://<your-github-name>.github.io/koodai-saas/`.
5. `web/config.js` already has `PUBLIC_WEB_URL` set to `https://arjunsuresh9616-collab.github.io/koodai-saas/`. If your address is different, change it there.

### 3. Tell Supabase your website address
1. Open the Supabase dashboard → project **koodai-saas** → **Authentication → URL Configuration**.
2. Set **Site URL** to your website address from step 2.
3. Under **Redirect URLs**, add the same address followed by `**` (for example `https://<your-github-name>.github.io/koodai-saas/**`).

This makes the "confirm your email" and "reset password" links open your app.

### 4. Make yourself the Koodai super admin
1. Open your website, choose **New account**, and sign up with your own email. Confirm the email.
2. In Supabase → **SQL Editor**, run:
   ```sql
   insert into platform_admins (user_id)
   select id from auth.users where email = 'YOUR-EMAIL@gmail.com';
   ```
3. Open `admin.html` on your website and log in. You can now see every shop and change plans.

### 5. Get the Android app
1. In **Actions**, wait for **Build Android app** to finish (about 5–8 minutes).
2. Open the repo's **Releases → Koodai Android app (latest)** and download `Koodai.apk`.
3. On the phone, open the file and allow "Install unknown apps" when asked.

Every push builds a new APK. To publish on the Play Store later, you will need a signed release build (ask Claude when you're ready).

## Onboarding a new shop
1. The owner opens the website or the Android app, taps **New account**, confirms their email, and fills in **Set up your shop**.
2. In **Products**, they add items (or **Import CSV**: download the sample file, fill it in Excel, save as CSV).
3. In **Stock**, they enter **Opening stock**.
4. In **Settings**, they add the UPI ID, set each branch's map location ("Use my current location" while standing in the shop) and delivery radius, and add staff emails.
5. They share the store link from **Settings** in WhatsApp.

## How updates work
- Change the code, then push to GitHub. The website updates for every shop in 1–2 minutes, and a new APK is built.
- The Android app loads its screens from the APK. Shops get web-only changes immediately on the website; for the APK, they install the new file (or you switch the APK to load the live website later).
- **Database changes** go in a new file in `supabase/migrations/` (for example `003_add_x.sql`) and are applied to the `koodai-saas` project. Only ever *add* columns or tables, and test them on a Supabase branch first.

## Weighing scale
- **Practice scale**: buttons simulate putting items in the basket. Good for training.
- **USB scale**: works in Chrome or Edge on a Windows or Linux PC (Web Serial). Most scales that send lines like `ST,GS,+  1.250kg` work at 9600 baud.
- **Type weight**: for phones and the Android app, or when there is no scale.
- One continuous basket: put the first item, wait for **Stable**, tap the product; add the next item on top, tap it; and so on. Each item's weight = new stable reading − previous reading. **Reset basket** if items were taken out.
- A Bluetooth scale for the Android app can be added later as another scale type in `web/js/scale.js`.

## Payments
Customers pay by UPI link (GPay, PhonePe and others) to the shop's own UPI ID, then type the 12-digit UTR. Staff check it in their bank or UPI app and tap **Payment received**. There's no payment gateway yet; the code keeps this in one place so a gateway or bank webhook can be added later.

## Running the tests
```
npm test
```
The database was tested with two test shops: billing totals, stock changes, shop data isolation, plan protection, online orders, shared stock, and group-order MOQ (which never changes stock). The test data was rolled back.
