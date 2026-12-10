# mccs-ar-product-intelligence

In-store shopping assistant: AR-enabled product intelligence and comparison.

A FastAPI + PostgreSQL backend (`backend/`) and an Expo/React Native app (`mobile/`).

## Contents

- [Prerequisites](#prerequisites)
- [Quick start](#quick-start)
- [The Amazon review dataset](#the-amazon-review-dataset)
- [Running the backend](#running-the-backend)
- [Running the mobile app](#running-the-mobile-app)
- [Running the tests](#running-the-tests)
- [Roles and permissions](#roles-and-permissions)
- [Project layout](#project-layout)
- [Troubleshooting](#troubleshooting)

## Prerequisites

| Tool | Version | Notes |
|---|---|---|
| Docker Engine | any current version | Docker Desktop on Windows/macOS. Runs the database and the test containers. |
| Python | 3.12 or newer | Required by the pinned `numpy`/`scikit-learn` versions. |
| Node.js | 20.19.4+, 22.13+, or 24.3+ | Required by React Native 0.86. |
| `git` | any | |

You also need an account in the team's AWS Cognito user pool. The pool IDs are in
`backend/.env.example`, so you do not need your own AWS setup, but sign-in runs against the shared
dev pool and there is no local username/password fallback.

## Quick start

### 1. Get the code

```bash
git clone https://github.com/VT-Team-6/mccs-ar-product-intelligence.git
cd mccs-ar-product-intelligence
git switch develop
git pull
```

### 2. Start the database

From `backend/`, with the Docker Engine running:

```bash
cd backend
docker compose up -d
```

This starts PostgreSQL 17 as container `backend-db-1`, published on **port 5433**, and creates the
`mccs` database. Schema and seed data live in `backend/db/`: everything in `migrations/` runs first,
then everything in `seeds/`.

Init scripts only run while the data volume is empty. After adding or editing a `.sql` file, rebuild
the volume:

```bash
docker compose down -v
docker compose up -d
```

`down -v` deletes all local data, including anything you added through the app.

### 3. Download the review archive

The backend refuses to start without it, so do this before running the server. Download
`amazon_dataset.sqlite` from the [Google Drive
link](https://drive.google.com/file/d/1GLFKfpumRO8BMz3Zg-nDDtRfyYBgDfIM/view?usp=sharing) and save it
as `backend/data/reviews/amazon_dataset.sqlite`. Details and alternatives are in
[the Amazon review dataset](#the-amazon-review-dataset).

### 4. Configure and install the backend

```bash
cd backend
cp .env.example .env
pip install -r requirements.txt
```

Two values in `backend/.env` matter for a fresh setup:

- `USE_LOCAL_DEV_DB=1` uses the Docker database above. To point at another database (for example
  RDS), comment that out and set `DATABASE_URL=...?sslmode=require` instead. `DATABASE_URL` always
  wins when it is set.
- `AMAZON_REVIEW_DB` must point at the archive from step 3. The default,
  `data/reviews/amazon_dataset.sqlite`, already does.

The Cognito pool values and the local `MESSAGE_KEY` are already filled in and can stay as they are
for local development.

### 5. Configure the mobile app

```bash
cd mobile
cp .env.example .env
npm install
```

Set `EXPO_PUBLIC_API_URL` in `mobile/.env` to the backend as reachable **from your phone**:

```dotenv
EXPO_PUBLIC_API_URL="http://192.168.1.25:8000"
```

Find your computer's address with `ipconfig` (PowerShell), `ip a` (Linux), or `ifconfig` (macOS).
Your phone and computer must be on the same network. Leave the variable out entirely and the app
falls back to the address of the Expo dev server; use `http://10.0.2.2:8000` for an Android
emulator.

After changing `mobile/.env`, restart Expo with a cleared cache: `npx expo start -c`.

### 6. Start the backend, then the app

```bash
cd backend
uvicorn main:app --host 0.0.0.0 --reload
```

In a second terminal:

```bash
cd mobile
npm run android      # or npm run ios, or npx expo start
```

See [Running the backend](#running-the-backend) and
[Running the mobile app](#running-the-mobile-app) for details and caveats.

## The Amazon review dataset

The review-aggregation admin features read an Amazon Reviews 2023 archive from SQLite. The backend
loads it at import time, so **every backend start and every test run needs the file to exist**.

1. Download `amazon_dataset.sqlite` from
   [Google Drive](https://drive.google.com/file/d/1GLFKfpumRO8BMz3Zg-nDDtRfyYBgDfIM/view?usp=sharing)
   (roughly 2.3 GB).
2. Drop it into `backend/data/reviews/`:

   ```text
   backend/data/reviews/amazon_dataset.sqlite
   ```

3. Leave `AMAZON_REVIEW_DB=data/reviews/amazon_dataset.sqlite` in `backend/.env`. Relative paths are
   resolved from `backend/`, not from your shell's current folder.

The archive is gitignored. If the path does not resolve, startup fails with
`Amazon review archive not found: ...`.

To build an archive yourself instead of downloading it (it streams tens of GB from UCSD), see
[backend/scripts/README_amazon_sqlite.md](backend/scripts/README_amazon_sqlite.md):

```bash
python scripts/build_amazon_sqlite.py short
```

## Running the backend

From `backend/`, with the database container up:

```bash
uvicorn main:app --host 0.0.0.0 --reload
```

`--host 0.0.0.0` is what lets a phone on your network reach the API.

The server listens on <http://localhost:8000>:

- `GET /health` returns `{"status": "ok"}`.
- `GET /docs` is the generated OpenAPI UI.

On startup the backend encrypts any old reorder messages, rebuilds recommendation scores, checks for
low stock, and builds the search index. Building that index downloads a ~90 MB `fastembed` model the
first time and then loads it on every start, so start the server from `backend/` and give it a minute.
A database that is not up yet, or a failed recommendation rebuild, is printed as a warning and does
not stop the server.

## Running the mobile app

All commands run from `mobile/`.

### Development build (recommended)

The app uses native modules (`expo-location`, `expo-camera`, dev client) and Cognito sign-in with the
custom `mobile://` redirect, so a development build is the reliable path.

**Android**

1. Connect a phone over USB with USB debugging enabled, or start an Android emulator.
2. `npm run android`

The first build takes a while. Later builds reuse the native project.

**iOS**

1. `npm run ios` on macOS with Xcode installed, or
2. `npx eas-cli@latest build --profile development` and install the resulting build.

### Expo Go

```bash
npx expo start
```

Scan the QR code with Expo Go. Browsing works, but Expo Go cannot complete the Cognito redirect back
to the app, so sign-in and the staff screens need a development build.

### After changing a native module or `app.json`

`app.json` is configured for `expo-location` and other native plugins, so native changes need a
rebuild:

```bash
npx expo prebuild --clean
npm run android
```

`android/` and `ios/` are generated; do not edit them by hand.

## Running the tests

### Backend tests

The backend suite uses [testcontainers](https://testcontainers.com/): each test module that needs a
database starts its own throwaway PostgreSQL in Docker, so the suite never reads or writes your dev
database. A full run takes roughly 6-15 minutes because it starts dozens of containers.

1. Install the test-only dependencies (they are not in `requirements.txt`):

   ```bash
   cd backend
   pip install -r requirements-dev.txt
   ```

2. Make sure Docker is running **and** that `backend/data/reviews/amazon_dataset.sqlite` exists. The
   tests import `main`, which loads the review registry eagerly, so a missing archive fails
   collection with `FileNotFoundError` before any test runs.

3. Run the suite from `backend/`:

   ```bash
   pytest tests -q
   ```

   That is 835 tests. Running plain `pytest -q` also picks up `backend/scripts/test_*.py` (20 more,
   and they need no Docker):

   ```bash
   pytest -q
   ```

4. Run a single file or a single test while iterating:

   ```bash
   pytest tests/test_stores.py -q
   pytest tests/test_variants.py -q -k color
   ```

`conftest.py` marks `backend/` as the pytest root, so the application modules import correctly and
`backend/.env` is not needed for tests: a throwaway `MESSAGE_KEY` is set there.

The script tests are also plain `unittest`, so they can run on their own:

```bash
python -m unittest discover -s scripts -p "test_build_amazon_sqlite.py"
```

### Mobile tests

The mobile tests use the Node.js built-in test runner against the TypeScript helper modules; no extra
package is needed.

```bash
cd mobile
npm test
```

That runs every `*.test.cjs` under `tests/` (currently `tests/store-access.test.cjs`). Run one file
directly while iterating:

```bash
node --test tests/store-access.test.cjs
```

There is no component or screen test setup; `tests/` only covers pure helpers such as
`src/auth/store-access.ts`.

### Notes on individual backend tests

Some tests look unusual because they lock in behavior that changed late in the project:

- Product ratings come from reviews now, so `test_db` checks the 0-5 limit on `reviews.rating`, and
  `test_products_api` no longer sets a rating by hand.
- Admin product routes need a user with `create_products`, so `test_products_api` signs in as a
  system admin.
- Review sources are for the system admin only, and `test_product_ownership` checks that.
- Coffee and shampoo sizes live in variants rather than the product name, so the recommendation cases
  use the variant names.
- Catalog additions go in without a fixed row order, so `test_db` compares them as a set.
- `test_stores` deletes users instead of `TRUNCATE ... CASCADE`, which also emptied the seeded
  inventory through `inventory.buyer_user_id`.

## Roles and permissions

Access is decided by two things, and both are needed:

- **Capability**: `users.role` is one global role, mapped to permissions in `auth.ROLE_PERMISSIONS`.
- **Scope**: `user_stores` lists which stores that role applies to.

| Role | Permissions |
|---|---|
| `user` | none |
| `store_clerk` | `view_inventory`, `manage_stock` |
| `store_buyer` | `view_inventory` |
| `store_admin` | `view_inventory`, `create_products`, `manage_stock`, `manage_inventory`, `manage_store_staff` |
| `system_admin` | everything above plus `manage_products`, `aggregate_reviews`, `manage_all_stores`, `manage_store_admins` |

`manage_stock` therefore means "may change stock at my stores", not "at any store". Only
`manage_all_stores` (`system_admin`) bypasses the store list.

Staff tools live in the **Manage** tab, which is hidden for plain shoppers. Each row appears only for
roles that hold the permission:

| Row | Shown for | Screen |
|---|---|---|
| Manage Products | `create_products` | `/admin/products` |
| Manage Staff | `manage_store_staff` or `manage_store_admins` | `/admin/staff` |
| Manage Inventory / Update Stock Counts / View Inventory | `manage_inventory`, `manage_stock`, or `view_inventory` | `/admin/inventory` |
| Reorders / Order Requests | `manage_inventory`, or the `store_buyer` role | `/admin/reorders` |

The Manage tab itself appears for anyone holding at least one of `view_inventory`, `manage_stock`,
`manage_inventory`, `create_products`, `manage_store_staff`, or `manage_store_admins`. `store_clerk`
and `store_buyer` therefore see only the inventory and order rows.

### Granting `store_clerk` / `store_buyer` / `store_admin` in the app

This is the intended path and needs no SQL.

1. The person signs into the app once. The backend creates their `users` row on their first
   authenticated request, so the account must exist before it can be given a role.
2. Sign in as someone with **Manage Staff** access and open **Manage → Manage Staff**.
3. Pick the store, choose **+ Add staff**, search that person's email, pick their role, and save.
4. They sign out and back in (or reload the app) to see the new rows.

Who can grant what:

- `system_admin` can grant any staff role at any store.
- `store_admin` can grant `store_clerk` and `store_buyer` only, and only at stores assigned to them.
- Nobody can change their own access.

Removing someone from **Current staff** deletes their assignment for that store only. Their shopper
account and their access at other stores are untouched.

The seed data includes ten demo staff accounts (`alex.staff@example.com`, `jamie.staff@example.com`,
and so on) that have no Cognito accounts and cannot sign in. They only give **Manage Staff**
something to show before real users sign up.

### Granting `system_admin` (first admin, or a new one)

`system_admin` is deliberately not assignable through the API, because it is the role that can assign
everything else. Seed it directly in the database. With the local Docker database:

```bash
docker exec backend-db-1 psql -U mccs -d mccs -c "UPDATE users SET role = 'system_admin', updated_at = CURRENT_TIMESTAMP WHERE email = 'YOUR_EMAIL@email.com' RETURNING user_id, email, role;"
```

On any other database, run the same `UPDATE` with `psql` against your `DATABASE_URL`.

A `system_admin` does not need rows in `user_stores`, because `manage_all_stores` covers every store.
Assignments only matter for staff working a specific store:

```bash
docker exec backend-db-1 psql -U mccs -d mccs -c "INSERT INTO user_stores (user_id, store_id) SELECT u.user_id, s.store_id FROM users u, stores s WHERE u.email = 'STAFF@email.com' AND s.name = 'MCCS Main Exchange' ON CONFLICT DO NOTHING;"
```

Check what someone currently has:

```bash
docker exec backend-db-1 psql -U mccs -d mccs -c "SELECT u.user_id, u.email, u.role, ARRAY(SELECT store_id FROM user_stores WHERE user_id = u.user_id ORDER BY store_id) AS store_ids FROM users u WHERE u.email = 'YOUR_EMAIL@email.com';"
```

### One global role per user

`users.role` is a single value, so a person cannot be `store_admin` at one store and `store_buyer` at
another. Assigning a role in **Manage Staff** updates that global role: adding someone as
`store_buyer` at a second store also makes them `store_buyer` at the stores they already had. If
someone needs different levels at different stores, fix it in the database with the `UPDATE` above
and keep the store list as the record of where they work.

## Project layout

```text
backend/
  main.py               FastAPI app, routers, /health
  auth.py               Cognito verification, roles and permissions
  database.py           Connection handling and DATABASE_URL resolution
  routers/              HTTP routes by area (products, inventory, reviews, admin, ...)
  services/             Review providers, importers, analysis caches
  db/migrations/        Schema, applied in filename order
  db/seeds/             Seed products, stores, inventory, reviews, demo staff
  data/reviews/         Amazon SQLite archive (gitignored)
  data/approved_reviews/ Approved review and analysis JSON exports
  static/products/      Product images served at /static
  scripts/              Dataset builders and maintenance scripts
  tests/                pytest suite (testcontainers)
mobile/
  src/app/              Expo Router routes (tabs, product, admin screens)
  src/api/              Backend client and types
  src/auth/             Amplify/Cognito setup, auth context, store access checks
  tests/                node:test suite
```

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `Amazon review archive not found` at startup or during `pytest` collection | Download `amazon_dataset.sqlite` into `backend/data/reviews/` (see above) or fix `AMAZON_REVIEW_DB`. |
| `DATABASE_URL is not set` | No `.env`, or neither `USE_LOCAL_DEV_DB=1` nor `DATABASE_URL` is set. |
| Backend cannot connect to the database | The container is not running (`docker compose up -d`) or port 5433 is already in use. |
| Schema looks stale after pulling | New `.sql` files need `docker compose down -v` then `docker compose up -d`. |
| Phone cannot reach the API | `uvicorn` must run with `--host 0.0.0.0`, the phone must be on the same network, and `EXPO_PUBLIC_API_URL` must use your computer's LAN IP. On Docker Desktop, firewall prompts must allow the port. |
| Mobile app shows stale config | Restart with `npx expo start -c`. |
| Mobile install or `tsc` cannot find a module | Run `npm install` again; `node_modules` is not committed. If Expo reports an SDK mismatch, run `npx expo install --fix`. |
| Backend tests hang on Windows | Disable the Ryuk cleanup container before the run: PowerShell `$env:TESTCONTAINERS_RYUK_DISABLED="true"`, Command Prompt `set TESTCONTAINERS_RYUK_DISABLED=true`. |
| `pytest: command not found` | Install the test dependencies: `pip install -r requirements-dev.txt`. |
| Testcontainers cannot reach the Docker daemon | Docker Desktop must be running and accessible from the same shell; on Windows make sure it uses Linux containers. |
| Sign-in does not return to the app | The Cognito app client must allow the `mobile://` redirect. Expo Go cannot open it, so use `npm run android` / `npm run ios`. |

## Run all the tests

All test code is in the repository:

- `backend/tests/`: 39 files, 835 tests (pytest)
- `backend/scripts/test_build_amazon_sqlite.py`: 20 tests (unittest)
- `mobile/tests/`: 2 tests (Node test runner)

### Backend (835 tests)

From `backend/`:

```bash
pip install -r requirements-dev.txt
pytest tests -q
```

- Docker must be running. On Windows PowerShell, run `$env:TESTCONTAINERS_RYUK_DISABLED="true"` first, or the test run can hang.
- **Expected:** `835 passed`. The test run takes about 6–15 minutes because each test file starts its own temporary database. Your real data is not touched.

### Dataset script (20 tests; no Docker needed)

From `backend/`:

```bash
python -m unittest discover -s scripts -p "test_build_amazon_sqlite.py"
```

**Expected:** `Ran 20 tests ... OK`.

### Mobile (2 tests)

From `mobile/`:

```bash
npm test
```

**Expected:** `pass 2` and `fail 0`.

## Every test file: how to run it and what to expect

Run any single file from `backend/` with `pytest tests/<file> -q`. For example:

```bash
pytest tests/test_stores.py -q
```

**Expected:** `<count> passed` for each test file.

### Products and search

| Test file | Count | What it checks |
|---|---:|---|
| `test_products_api.py` | 9 | Admins can create, edit, and delete products. Bad input is rejected. |
| `test_shopper_products.py` | 9 | The product page returns all fields, with the price for the selected store. A missing product gives 404. |
| `test_search.py` | 14 | Search finds matching products, sorted by name. Deleted products are hidden. |
| `test_search_understanding.py` | 7 | Search reads price limits, brands, and everyday words from text. |
| `test_text_parsing.py` | 11 | Prices and brand names are pulled out of typed text correctly. |
| `test_variants.py` | 60 | Sizes and colors work, each with its own stock. Editing options keeps existing stock. |
| `test_product_categories.py` | 9 | Every product has a category. Unknown categories are rejected. |
| `test_product_images.py` | 8 | Product image links load. |
| `test_product_image_gallery.py` | 34 | Extra product photos are listed in order, with no duplicates. |

### Stores, scanning, and inventory

| Test file | Count | What it checks |
|---|---:|---|
| `test_stores.py` | 14 | Store list works. Scanning a QR code shows the product and that store's price. Bad codes are rejected. |
| `test_stores_api.py` | 28 | Finding nearby stores by location, including bad input and failed lookups. |
| `test_inventory_api.py` | 86 | Staff can view and change stock only at their own stores. Out-of-stock items still show as 0. |
| `test_stock_csv.py` | 18 | Exporting and importing stock as a CSV file. Bad rows are reported and nothing is saved by mistake. |
| `test_low_stock_settings.py` | 17 | Low-stock levels can be set per store. Shoppers never see them. |
| `test_reorders.py` | 46 | Low stock notifies the store's managers once, and buyers can handle reorder requests. |

### Users, sign-in, and roles

| Test file | Count | What it checks |
|---|---:|---|
| `test_auth_user_sync.py` | 14 | First sign-in creates the user, with no duplicates. Bad sign-in data is rejected. |
| `test_clock_skew.py` | 5 | Expired or wrong login tokens are rejected. Small clock differences are allowed. |
| `test_staff_api.py` | 20 | Store admins add and remove staff only at their own stores. |
| `test_product_ownership.py` | 16 | Store admins only manage products owned by their store. |
| `test_review_permissions.py` | 18 | Only the app admin can manage review sources. |

### Shopper features

| Test file | Count | What it checks |
|---|---:|---|
| `test_me_api.py` | 45 | Likes and history save correctly, and each user sees only their own. |
| `test_preferences.py` | 19 | Shopper preferences save, update, and stay within allowed values. |
| `test_recent_searches.py` | 7 | Recent searches keep the newest 10, without repeats. |
| `test_shopping_lists.py` | 18 | Shopping lists work, and scanning an item checks it off the active list. |
| `test_compare_api.py` | 4 | Compare works for up to five products from the same category. Mixed categories are refused. |

### Recommendations and AI

| Test file | Count | What it checks |
|---|---:|---|
| `test_recommendation.py` | 13 | Similar products are found from the product text. |
| `test_recommendations_api.py` | 25 | Recommendations work for guests and signed-in users. Adult and kids' items are not mixed. |
| `test_recommendation_cases.py` | 75 | A fixed set of real shopping cases still gives sensible picks. |
| `test_ranking.py` | 31 | Picks are ranked by similarity and the shopper's preferences. |
| `test_category_ranking.py` | 14 | Picks stay in the same category as the scanned product. |
| `test_embeddings.py` | 9 | The AI text model gives similar scores to similar meanings. |
| `test_for_you_model.py` | 10 | The "Recommended for You" model learns from what shoppers open. |
| `test_product_features.py` | 10 | Product scores (price, comfort, durability) are calculated correctly. |
| `test_chesty.py` | 36 | Ask Chesty answers shopping questions and politely redirects off-topic ones. |

### Reviews

| Test file | Count | What it checks |
|---|---:|---|
| `test_review_aspects.py` | 18 | Finds comfort, durability, and quality comments in reviews. |
| `test_review_reliability.py` | 17 | Scores how reliable each review is. |
| `test_review_reliability_integration.py` | 1 | The AI summary is given the most reliable reviews. |
| `test_amazon_sqlite_provider.py` | 11 | Reviews import correctly from the dataset. |

### Database

| Test file | Count | What it checks |
|---|---:|---|
| `test_db.py` | 29 | Tables, sample data, and limits (like ratings between 0 and 5) are correct. |

## Test results

All 835 backend tests, 20 dataset script tests, and 2 mobile tests pass on our machines.

If a test fails on your machine, check the setup:

- **Amazon review archive not found:** The dataset file is missing or in the wrong folder (see [Section 1](#1-what-you-need)).
- **Tests hang on Windows:** Set the Ryuk variable from [Section 3](#3-run-all-the-tests).
- **Database or container errors:** Docker is not running. Start Docker Desktop and run the tests again.

### Edge cases we handle

- Invalid or expired logins.
- Missing products and stores (404).
- Users trying to access other stores' data.
- Bad CSV rows.
- Out-of-range values like ratings and preferences.
- Empty searches.
- Off-topic questions to Chesty.
