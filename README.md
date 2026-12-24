# Koodai for Stores (SaaS)

The Koodai shop app, made multi-shop: every shop signs up, gets its own data, logo, UPI payment and online store link.
The screens are the same as the original Koodai app.

## Links
| What | Link |
|---|---|
| Shop app (billing, products, stock, orders, campaigns, reports) | https://arjunsuresh9616-collab.github.io/koodai-saas/ |
| A shop's online store | `https://arjunsuresh9616-collab.github.io/koodai-saas/store.html?s=<shop-link>` |
| Group order (campaign) | `https://arjunsuresh9616-collab.github.io/koodai-saas/order-campaign.html?c=<code>` |
| Owner page (all shops, plans, trials, payments) | https://arjunsuresh9616-collab.github.io/koodai-saas/admin.html |
| Android app | Releases → "android-latest" → `Koodai.apk` |

## How a new shop starts
1. Open the shop app → **First time? Create my password** → log in.
2. Fill **Set up your shop** (name, link, phone, first branch). The shop gets a 30-day free trial.
3. Admin → Settings → **My shop**: upload a logo, then copy or share the store link. Set the shop's UPI ID under **Online payment**.
4. Admin → More → **Staff and branches**: add staff with a username, password, branches and departments. Staff log in with the shop link + username (send them the staff login link). No email needed.

## Staff logins
- `ravi` of shop `ganesh-fruits` is stored as `ravi+ganesh-fruits@staff.koodai.invalid`, so every shop can have its own `ravi`.
- The `staff-admin` edge function adds users, sets passwords and removes users. It only works for the admin's own shop.
- Departments: billing, online, stock, campaigns. The database checks them (`has_dept`). Customer details are for the shop admin only.

## Files
- `web/index.html`: the Koodai shop app (from Koodai `pos.html`)
- `web/saas.js`: the multi-shop additions (shop setup, logo, plan banner, store link)
- `web/store.html`, `web/order-campaign.html`: customer pages (they send the shop link / campaign code to the database)
- `web/admin.html`: owner page
- `supabase/koodai/01…13*.sql`: database for project `ffxbbwjgnoxanktxlgzf` (koodai-saas). Every table has `business_id` and a row-level-security rule, so each shop sees only its own data.

The original single-shop Koodai database is not touched by this project.

Every push to `main` updates the website and builds a new Android APK.
