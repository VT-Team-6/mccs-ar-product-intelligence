# UI and workflow audit (final sprint, tasks 4 and 5)

Every shopper and staff screen checked against `UI_STANDARDS.md` on the latest
develop (Dec 1, 2026), on web with a shopper account. Staff screens were checked
in the code, since the Manage tab only shows for staff accounts.

Severity: **High** = first impression or blocks a task, **Medium** = clearly
inconsistent, **Low** = small polish.

## Task 4: issues found

### Shopper screens

| # | Screen | Issue | Severity |
|---|---|---|---|
| 1 | Sign in, create account, reset password, verify email | Old grey style. A "LOGO" placeholder box, black main button, grey inputs, tiny 10-11px text. No MCCS colors at all. This is the first screen anyone sees. | High |
| 2 | Home | On a new account the area under Chesty is an empty white gap until something has been viewed. | Medium |
| 3 | Home | The Chesty card is a grey box, while every other card in the app is white with a thin border. | Low |
| 4 | Home | Guests get no shopping list prompt, and nothing else fills that space. | Low |
| 5 | Scan (web) | The bottom sheet text sits flush against the left edge with no padding, and the Allow camera button is small on a wide window. | Medium |
| 6 | Ask Chesty | No navy band or title, so it looks like a different app from the rest. | Medium |
| 7 | Shopping List | Picker, new list form and search results are grey boxes (8 of them) instead of white cards. | Low |
| 8 | History | Hardcoded `#FF8A8A` and `#777777` instead of brand colors. | Low |
| 9 | Notification banner | Still uses the old blue `#3c87f7`. | Medium |
| 10 | Keyboard Done bar | Cursor color is the old blue `#3c87f7`. | Low |

### Staff screens (Manage tab)

| # | Screen | Issue | Severity |
|---|---|---|---|
| 11 | Staff | Uses `#D93443` for errors instead of `Brand.danger`, and 10 grey boxes. | Low |
| 12 | Low stock, Reorders, Admin products, Inventory | Grey boxes (2 to 5 per screen) instead of white cards. | Low |

All staff screens already use the navy header band and the shared Back button.

### Workflow

| # | Flow | Issue | Severity |
|---|---|---|---|
| 13 | First launch | A new user lands on an empty Home with no hint of what to try first beyond the Chesty line. | Medium |
| 14 | Guest | Checked: History, Compare and Preferences already show a "Sign in" prompt for guests (`SignInRequired`). Only needs a click-through to confirm Likes and Shopping List do too. | OK |
| 15 | Scan on web | The camera prompt is the only way forward. There is no "type the code instead" option if the camera is blocked. | Low |

## Task 5: improvements to make

In priority order. Items 1 to 5 are planned for task 6.

1. **Restyle sign in, create account, reset password and verify email** with one
   shared style: white bordered card, Chesty instead of the LOGO box, navy title and
   labels, red Sign in button, navy outline buttons. (Fixes 1)
2. **Home:** white Chesty card, and a short "try this" row (Scan, Ask Chesty, Shopping
   list) so a new user is never looking at a blank page. (Fixes 2, 3, 4, 13)
3. **Scan sheet on web:** padding, centered at the same width as the rest of the app,
   and a full-size Allow camera button. (Fixes 5)
4. **Colors:** the old blue and off-brand reds and greys become `Brand.navy`,
   `Brand.danger` and `theme.textSecondary`. (Fixes 8, 9, 10, 11)
5. **Grey boxes to white cards** on Shopping List and the staff screens.
   (Fixes 7, 11, 12)
6. **Ask Chesty:** a slim navy band with the title and Back. Check with the team first,
   since it is shared work. (Fixes 6)
7. **Guest screens:** click through Likes and Shopping List as a guest to confirm the
   Sign in prompt. (Checks 14)
8. **Scan fallback:** a "type the code" link when the camera is blocked. (Fixes 15)

## Status (Dec 2, 2026, after #339 and the barcode PR)

Cards and colors follow light and dark mode, so "white card" above means the
theme's card color (white in light mode, dark grey in dark mode).

| # | Status |
|---|---|
| 1 | Done (#339). Shared card style, Chesty, red Sign in button. Also follows dark mode, keeps the field being typed in above the keyboard, and fits on screen without scrolling. |
| 2, 13 | Done. New accounts see Explore shoes until they view something, and guests see Explore rows. The Scan / Ask Chesty / My list tiles were tried and taken out, since Scan and Ask are already in the search bar and My list repeats the Shopping List card. |
| 3 | Done (#339). |
| 4 | Done. Guests see Explore rows in that space. |
| 5 | Done (#339). |
| 6 | Already fixed before #339: Ask Chesty has the navy band, title and Back. |
| 7, 8, 11 | Done (#339). |
| 9 | Done (#339). The unread dot is brand red. |
| 10 | Done (#339). The cursor is navy. |
| 12 | Open. Low stock, Reorders, Admin products and Inventory still have some grey boxes. |
| 14 | Open. Still needs a guest click-through of Likes and Shopping List. |
| 15 | Open. No "type the code" option yet when the camera is blocked. |

Also fixed while reviewing: Edit Staff Access has the navy header and Back, a
blue Save Access button, and follows light/dark mode. Save Changes on the
inventory product screen is blue.
