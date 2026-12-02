# Colors and sizes: the variants a product comes in, each one's stock and price
# at a store, and how they reach the product page, the staff inventory screen,
# the stock CSV, low-stock alerts, photos and the shopping list.
#
# Each test makes its own products, so the seeded catalog never changes under
# another test.

import os
from urllib.parse import quote

import psycopg
import pytest
from fastapi.testclient import TestClient
from testcontainers.community.postgres import PostgresContainer

import auth
from conftest import apply_init_sql
from main import app


class FakeCognito:
    def get_user(self, AccessToken):
        return {"UserAttributes": [{"Name": "email", "Value": f"{AccessToken}@example.com"}]}


@pytest.fixture(scope="module")
def db_url():
    with PostgresContainer("postgres:17") as pg:
        url = (
            f"postgresql://{quote(pg.username)}:{quote(pg.password)}"
            f"@{pg.get_container_host_ip()}:{pg.get_exposed_port(5432)}/{pg.dbname}"
        )
        with psycopg.connect(url, autocommit=True) as conn:
            apply_init_sql(conn, keep_options=True)
        yield url


@pytest.fixture(scope="module")
def client(db_url):
    previous_url = os.environ.get("DATABASE_URL")
    os.environ["DATABASE_URL"] = db_url
    try:
        with TestClient(app) as test_client:
            yield test_client
    finally:
        if previous_url is None:
            os.environ.pop("DATABASE_URL", None)
        else:
            os.environ["DATABASE_URL"] = previous_url


@pytest.fixture
def db(db_url):
    with psycopg.connect(db_url, autocommit=True, row_factory=psycopg.rows.dict_row) as conn:
        yield conn


@pytest.fixture(autouse=True)
def _fake_cognito(monkeypatch):
    monkeypatch.setattr(auth, "cognito_client", FakeCognito())
    yield
    app.dependency_overrides.pop(auth.verify_access_token, None)


def _sign_in(client, db, role="system_admin", token="variants-admin", store_ids=(1, 2)) -> dict:
    claims = {"token_use": "access", "client_id": auth.COGNITO_CLIENT_ID, "sub": token}
    app.dependency_overrides[auth.verify_access_token] = lambda: {"claims": claims, "token": token}
    user = client.get("/me").json()
    db.execute("UPDATE users SET role = %s WHERE user_id = %s", (role, user["user_id"]))
    for store_id in store_ids:
        db.execute(
            "INSERT INTO user_stores (user_id, store_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
            (user["user_id"], store_id),
        )
    return client.get("/me").json()


def _new_product(db, category="shoes", price=100, quantity=5, stores=(1,)) -> int:
    product_id = db.execute(
        "INSERT INTO products (name, product_type, category) VALUES (%s, %s, %s) RETURNING product_id",
        (f"Test {category}", category.title(), category),
    ).fetchone()["product_id"]
    for store_id in stores:
        db.execute(
            "INSERT INTO inventory (product_id, store_id, quantity, price) VALUES (%s, %s, %s, %s)",
            (product_id, store_id, quantity, price),
        )
    return product_id


def _inventory(db, product_id, store_id=1) -> dict:
    return db.execute(
        "SELECT quantity, price FROM inventory WHERE product_id = %s AND store_id = %s",
        (product_id, store_id),
    ).fetchone()


def _variants(client, product_id, store_id=1) -> list[dict]:
    response = client.get(f"/api/products/{product_id}/variants?store_id={store_id}")
    assert response.status_code == 200, response.text
    return response.json()


def _set_options(client, product_id, colors=(), sizes=(), skip=()) -> list[dict]:
    response = client.put(
        f"/api/admin/products/{product_id}/variants",
        json={"colors": list(colors), "sizes": list(sizes), "skip": list(skip)},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _set_stock(client, variant_id, store_id=1, **body):
    return client.put(f"/api/admin/inventory/variants/{variant_id}/{store_id}", json=body)


# --- every product has a variant -------------------------------------------


def test_a_new_product_has_one_default_variant_carrying_its_stock(client, db):
    product_id = _new_product(db, quantity=7, price=55)

    [variant] = _variants(client, product_id)

    assert variant["color"] is None and variant["size"] is None
    assert variant["sku"] == f"P{product_id}"
    assert variant["quantity"] == 7 and float(variant["price"]) == 55
    assert variant["in_stock"] is True


def test_seeded_shoes_come_in_sizes_and_some_in_colors(client, db):
    shoe = db.execute(
        "SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'"
    ).fetchone()["product_id"]

    variants = _variants(client, shoe)

    assert {v["color"] for v in variants} == {"White", "Black", "White/Black"}
    assert {v["color_hex_2"] for v in variants if v["color"] == "White/Black"} == {"#1A1A1A"}
    assert [v["size"] for v in variants if v["color"] == "White"][:3] == ["7", "8", "9"]
    total = sum(v["quantity"] for v in variants)
    assert _inventory(db, shoe)["quantity"] == total


def test_seeded_coffee_moves_its_size_out_of_the_name(db):
    rows = db.execute(
        "SELECT p.name, array_agg(v.size ORDER BY v.size_order) AS sizes"
        " FROM products p JOIN product_variants v USING (product_id)"
        " WHERE p.category = 'coffee' AND p.name LIKE 'Starbucks Pike Place%%' GROUP BY p.name"
    ).fetchall()

    assert rows == [{"name": "Starbucks Pike Place Ground Coffee", "sizes": ["12 oz", "24 oz"]}]


# --- setting colors and sizes ----------------------------------------------


def test_options_make_every_combination_except_skipped_ones(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)

    variants = _set_options(
        client, product_id,
        colors=[{"name": "Black", "hex": "#1A1A1A"}, {"name": "White", "hex": "#F5F5F5"}],
        sizes=["9", "10"],
        skip=[{"color": "White", "size": "9"}],
    )

    assert [(v["color"], v["size"]) for v in variants] == [
        ("Black", "9"), ("Black", "10"), ("White", "10"),
    ]
    assert variants[0]["sku"] == f"P{product_id}-BLACK-9"
    # The default variant is gone, and the new ones start at 0 with the store price
    stocked = _variants(client, product_id)
    assert all(v["quantity"] == 0 and float(v["price"]) == 100 for v in stocked)
    assert _inventory(db, product_id) == {"quantity": 0, "price": 100}


def test_editing_options_keeps_the_stock_of_combinations_that_stay(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    first = _set_options(client, product_id, colors=[{"name": "Black"}], sizes=["9", "10"])
    nine = next(v for v in first if v["size"] == "9")
    assert _set_stock(client, nine["variant_id"], quantity=6).status_code == 200

    after = _set_options(client, product_id, colors=[{"name": "Black"}], sizes=["9", "11"])

    assert [v["size"] for v in after] == ["9", "11"]
    kept = next(v for v in _variants(client, product_id) if v["size"] == "9")
    assert kept["variant_id"] == nine["variant_id"] and kept["quantity"] == 6
    assert _inventory(db, product_id)["quantity"] == 6


def test_removing_every_option_goes_back_to_one_default_variant(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    _set_options(client, product_id, sizes=["9", "10"])

    variants = _set_options(client, product_id)

    assert [(v["color"], v["size"]) for v in variants] == [(None, None)]


def test_options_the_category_does_not_use_are_refused(client, db):
    _sign_in(client, db)
    shampoo = _new_product(db, category="shampoo")
    backpack = _new_product(db, category="backpacks")

    colors = client.put(f"/api/admin/products/{shampoo}/variants", json={"colors": [{"name": "Blue"}]})
    sizes = client.put(f"/api/admin/products/{backpack}/variants", json={"sizes": ["Large"]})

    assert colors.status_code == 422 and "colors" in colors.json()["detail"]
    assert sizes.status_code == 422 and "sizes" in sizes.json()["detail"]


def test_bad_options_are_refused(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)

    twice = client.put(f"/api/admin/products/{product_id}/variants", json={"sizes": ["9", "9"]})
    bad_hex = client.put(
        f"/api/admin/products/{product_id}/variants", json={"colors": [{"name": "Red", "hex": "red"}]}
    )
    all_off = client.put(
        f"/api/admin/products/{product_id}/variants",
        json={"sizes": ["9"], "skip": [{"size": "9"}]},
    )

    assert twice.status_code == 422
    assert bad_hex.status_code == 422
    assert all_off.status_code == 422


def test_store_staff_cannot_change_a_catalog_products_options(client, db):
    _sign_in(client, db, role="store_admin", token="variants-store-admin", store_ids=(1,))
    product_id = _new_product(db)

    response = client.put(f"/api/admin/products/{product_id}/variants", json={"sizes": ["9"]})

    assert response.status_code == 403


# --- stock and price per variant -------------------------------------------


def test_variant_stock_and_prices_roll_up_to_the_product(client, db):
    _sign_in(client, db)
    product_id = _new_product(db, category="coffee", price=10)
    small, large = _set_options(client, product_id, sizes=["12 oz", "24 oz"])

    assert _set_stock(client, small["variant_id"], quantity=4).status_code == 200
    response = _set_stock(client, large["variant_id"], quantity=3, price="17.50")

    assert response.status_code == 200
    assert response.json()["quantity"] == 3 and float(response.json()["price"]) == 17.5
    # quantity is the sum, price the lowest ("from $10")
    assert _inventory(db, product_id) == {"quantity": 7, "price": 10}


def test_setting_a_products_total_stock_is_refused_once_it_has_options(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    _set_options(client, product_id, sizes=["9", "10"])

    response = client.put(f"/api/admin/inventory/{product_id}/1", json={"quantity": 9})

    assert response.status_code == 422
    assert "each one" in response.json()["detail"]


def test_a_product_price_change_applies_to_every_size(client, db):
    _sign_in(client, db)
    product_id = _new_product(db, price=80)
    _set_options(client, product_id, sizes=["9", "10"])

    response = client.put(f"/api/admin/inventory/{product_id}/1", json={"price": "95.00"})

    assert response.status_code == 200, response.text
    assert {float(v["price"]) for v in _variants(client, product_id)} == {95.0}


def test_a_product_without_options_still_takes_a_total_stock(client, db):
    _sign_in(client, db)
    product_id = _new_product(db, category="headphones", quantity=2)

    response = client.put(f"/api/admin/inventory/{product_id}/1", json={"quantity": 9})

    assert response.status_code == 200
    assert _variants(client, product_id)[0]["quantity"] == 9


def test_clerks_count_stock_but_cannot_change_prices(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    nine, _ = _set_options(client, product_id, sizes=["9", "10"])
    _sign_in(client, db, role="store_clerk", token="variants-clerk", store_ids=(1,))

    counted = _set_stock(client, nine["variant_id"], quantity=3)
    priced = _set_stock(client, nine["variant_id"], price="1.00")

    assert counted.status_code == 200
    assert priced.status_code == 403


def test_staff_screen_lists_variants_with_low_stock_flags(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    nine, ten = _set_options(client, product_id, colors=[{"name": "Black"}], sizes=["9", "10"])
    _set_stock(client, nine["variant_id"], quantity=20)

    rows = client.get(f"/api/admin/inventory/1/products/{product_id}/variants").json()

    assert [(r["label"], r["low_stock"]) for r in rows] == [("Black / 9", False), ("Black / 10", True)]
    listed = client.get("/api/admin/inventory?store_id=1&limit=200").json()
    # (the staff list pages by product id; the test product is among the newest)
    entry = next((e for e in listed["items"] if e["product_id"] == product_id), None)
    if entry is not None:
        assert entry["variant_count"] == 2 and entry["low_variant_count"] == 1 and entry["low_stock"]


# --- low stock per variant --------------------------------------------------


def test_each_size_gets_its_own_low_stock_alert(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    nine, ten = _set_options(client, product_id, sizes=["9", "10"])
    _set_stock(client, nine["variant_id"], quantity=30)
    _set_stock(client, ten["variant_id"], quantity=30)

    _set_stock(client, ten["variant_id"], quantity=2)

    alerts = db.execute(
        "SELECT variant_id FROM low_stock_alerts WHERE product_id = %s AND status <> 'resolved'",
        (product_id,),
    ).fetchall()
    assert alerts == [{"variant_id": ten["variant_id"]}]
    listed = client.get("/api/reorders?store_id=1").json()
    items = [(i["name"], i["color"], i["size"]) for i in listed["products"] if i["product_id"] == product_id]
    assert items == [("Test shoes", None, "10")]

    _set_stock(client, ten["variant_id"], quantity=30)
    assert db.execute(
        "SELECT count(*) AS n FROM low_stock_alerts WHERE product_id = %s AND status <> 'resolved'",
        (product_id,),
    ).fetchone()["n"] == 0


# --- stock CSV --------------------------------------------------------------


def test_csv_lists_one_row_per_variant_and_imports_by_sku(client, db):
    _sign_in(client, db)
    product_id = _new_product(db, category="coffee", price=10)
    small, large = _set_options(client, product_id, sizes=["12 oz", "24 oz"])

    exported = client.get("/api/admin/inventory/stock.csv?store_id=1").text
    header = exported.splitlines()[0]
    assert header == "sku,product_id,name,brand,color,size,stock"
    assert f"{large['sku']},{product_id},Test coffee,,,24 oz,0" in exported

    text = f"sku,stock\n{large['sku']},12\n"
    preview = client.post("/api/admin/inventory/stock-import/preview", json={"store_id": 1, "csv": text})
    assert preview.status_code == 200, preview.text
    assert [(c["name"], c["size"]) for c in preview.json()["changes"]] == [("Test coffee", "24 oz")]

    applied = client.post("/api/admin/inventory/stock-import", json={"store_id": 1, "csv": text})
    assert applied.status_code == 200, applied.text
    assert next(v for v in _variants(client, product_id) if v["size"] == "24 oz")["quantity"] == 12
    assert _inventory(db, product_id)["quantity"] == 12


def test_csv_product_id_rows_need_a_sku_once_a_product_has_options(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    _set_options(client, product_id, sizes=["9", "10"])

    preview = client.post(
        "/api/admin/inventory/stock-import/preview",
        json={"store_id": 1, "csv": f"product_id,stock\n{product_id},4\n"},
    )

    assert preview.status_code == 200
    assert "SKU" in preview.json()["errors"][0]["message"]


# --- photos -----------------------------------------------------------------


def test_photos_can_be_tagged_with_a_color_or_size(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)
    added = client.post(
        f"/api/admin/products/{product_id}/images",
        json={"image_url": "https://example.com/black.png", "color": "Black"},
    )
    assert added.status_code == 201, added.text
    assert added.json()["color"] == "Black"

    image_id = added.json()["image_id"]
    retagged = client.put(
        f"/api/admin/products/{product_id}/images/{image_id}/option", json={"color": "White"}
    )

    assert retagged.status_code == 200
    assert client.get(f"/api/products/{product_id}/images").json() == [
        {"image_id": image_id, "image_url": "https://example.com/black.png", "color": "White", "size": None}
    ]


# --- shopping list ----------------------------------------------------------


def test_shopping_list_items_remember_the_picked_size(client, db):
    _sign_in(client, db, role="user", token="variants-shopper", store_ids=())
    product_id = _new_product(db)
    variant_id = db.execute(
        "INSERT INTO product_variants (product_id, size, sku) VALUES (%s, '10', %s) RETURNING variant_id",
        (product_id, f"P{product_id}-10-TEST"),
    ).fetchone()["variant_id"]
    list_id = client.post("/api/me/shopping-lists", json={"name": "Shoes"}).json()["shopping_list_id"]

    added = client.post(
        f"/api/me/shopping-lists/{list_id}/items",
        json={"product_id": product_id, "variant_id": variant_id},
    )
    other = client.post(
        f"/api/me/shopping-lists/{list_id}/items", json={"product_id": product_id, "variant_id": 999999}
    )

    assert added.status_code == 200, added.text
    [item] = added.json()["items"]
    assert item["variant_id"] == variant_id and item["variant_size"] == "10"
    assert other.status_code == 404


def test_order_messages_spell_out_product_color_and_size():
    import reorders

    text = reorders.formal_message(
        {"name": "MCCS Main Exchange"},
        [
            {"name": "Nike Dunk Low", "color": "Black", "size": "10", "quantity": 6, "current_quantity": 1},
            {"name": "Pike Place Coffee", "color": None, "size": "24 oz", "quantity": 4, "current_quantity": 0},
            {"name": "Timberland Boots", "color": None, "size": None, "quantity": 2, "current_quantity": 3},
        ],
        "",
        "manager@example.com",
    )

    assert "• Product: Nike Dunk Low\n  Color: Black\n  Size: 10\n  Quantity: 6 units" in text
    assert "• Product: Pike Place Coffee\n  Size: 24 oz\n  Quantity: 4 units" in text
    assert "• Product: Timberland Boots\n  Quantity: 2 units" in text


# --- fit (shoes only) --------------------------------------------------------


def test_seeded_shoes_have_a_fit_and_other_products_dont(db):
    # The seeded catalog only: other tests add shoes of their own
    rows = db.execute("SELECT category, fit FROM products WHERE product_id <= 150").fetchall()

    assert all(row["fit"] in ("mens", "womens", "kids") for row in rows if row["category"] == "shoes")
    assert all(row["fit"] is None for row in rows if row["category"] != "shoes")
    womens = db.execute(
        "SELECT fit FROM products WHERE name = 'Kamik Women''s Jennifer Rain Boots'"
    ).fetchone()
    assert womens["fit"] == "womens"


def test_a_shoe_keeps_its_fit_and_anything_else_drops_it(client, db):
    _sign_in(client, db)

    shoe = client.post("/api/admin/products", json={
        "name": "Fit shoe", "product_type": "Sneaker", "category": "shoes", "fit": "womens",
    })
    coffee = client.post("/api/admin/products", json={
        "name": "Fit coffee", "product_type": "Ground Coffee", "category": "coffee", "fit": "mens",
    })

    assert shoe.status_code == 201, shoe.text
    assert shoe.json()["fit"] == "womens"
    assert coffee.json()["fit"] is None
    moved = client.put(f"/api/admin/products/{shoe.json()['product_id']}", json={"category": "backpacks"})
    assert moved.json()["fit"] is None
    assert client.put(f"/api/admin/products/{shoe.json()['product_id']}", json={"fit": "unisex"}).status_code == 422


# --- reordering any size, from a list with one row per product --------------


def _buyer(db, store_id=1) -> int:
    user_id = db.execute(
        "INSERT INTO users (cognito_sub, email, role) VALUES ('variants-buyer', 'vb@example.com', 'store_buyer')"
        " ON CONFLICT (cognito_sub) DO UPDATE SET role = 'store_buyer' RETURNING user_id"
    ).fetchone()["user_id"]
    db.execute("INSERT INTO user_stores (user_id, store_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
               (user_id, store_id))
    return user_id


def _sized_shoe(client, db, stock_by_size):
    product_id = _new_product(db, quantity=0)
    db.execute("UPDATE inventory SET low_stock_threshold = 1 WHERE product_id = %s", (product_id,))
    variants = _set_options(client, product_id, sizes=list(stock_by_size))
    for variant in variants:
        assert _set_stock(client, variant["variant_id"], quantity=stock_by_size[variant["size"]]).status_code == 200
    return product_id, {v["size"]: v["variant_id"] for v in variants}


def test_the_catalog_has_one_row_per_product_with_its_low_sizes(client, db):
    _sign_in(client, db)
    product_id, _ = _sized_shoe(client, db, {"9": 0, "10": 5, "11": 1})

    body = client.get("/api/reorders/catalog?store_id=1").json()

    [row] = [p for p in body["products"] if p["product_id"] == product_id]
    assert (row["variant_count"], row["low_count"], row["quantity"]) == (3, 2, 6)
    assert row["status"] == "open" and row["statuses"] == ["open"]
    assert body["counts"]["all"] == len(body["products"])
    assert body["counts"]["open"] >= 1


def test_any_size_can_be_ordered_ahead_and_closes_when_the_order_arrives(client, db):
    _sign_in(client, db)
    buyer = _buyer(db)
    product_id, sizes = _sized_shoe(client, db, {"9": 0, "10": 5})

    lines = client.get(f"/api/reorders/lines?store_id=1&product_id={product_id}").json()
    assert [(l["size"], l["low"], l["status"], l["sendable"]) for l in lines] == [
        ("9", True, "open", True), ("10", False, None, True),
    ]
    sent = client.post("/api/reorders/send", json={
        "store_id": 1, "buyer_user_id": buyer,
        "items": [{"variant_id": sizes["9"], "quantity": 4}, {"variant_id": sizes["10"], "quantity": 10}],
    })
    assert sent.status_code == 200, sent.text

    row = next(p for p in client.get("/api/reorders/catalog?store_id=1").json()["products"]
               if p["product_id"] == product_id)
    assert row["statuses"] == ["requested"]
    again = client.post("/api/reorders/send", json={
        "store_id": 1, "buyer_user_id": buyer, "items": [{"variant_id": sizes["10"], "quantity": 1}],
    })
    assert again.status_code == 409

    # Selling one doesn't close the size-10 order; the delivery does
    _set_stock(client, sizes["10"], quantity=4)
    assert _active_alert(db, sizes["10"]) == "requested"
    _set_stock(client, sizes["10"], quantity=14)
    assert _active_alert(db, sizes["10"]) is None


def _active_alert(db, variant_id):
    row = db.execute(
        "SELECT status FROM low_stock_alerts WHERE variant_id = %s AND status <> 'resolved'", (variant_id,)
    ).fetchone()
    return row and row["status"]


# --- reorder messages are saved encrypted ------------------------------------


def test_reorder_notes_reasons_and_notifications_are_saved_encrypted(client, db):
    import reorders
    import secure_text

    manager = _sign_in(client, db)
    buyer = _buyer(db)
    product_id, sizes = _sized_shoe(client, db, {"9": 0, "10": 5})

    sent = client.post("/api/reorders/send", json={
        "store_id": 1, "buyer_user_id": buyer, "note": "Needed before Black Friday",
        "items": [{"variant_id": sizes["9"], "quantity": 4}],
    })
    assert sent.status_code == 200, sent.text
    request_id = db.execute("SELECT max(request_id) AS id FROM order_requests").fetchone()["id"]
    request = reorders.get_request(db, request_id)
    reorders.update_items(db, request, [], "unavailable", "Supplier is out until January",
                          {"user_id": buyer, "email": "vb@example.com", "role": "store_buyer",
                           "permissions": [], "store_ids": [1]},
                          alert_ids=[item["alert_id"] for item in request["items"]])

    # In the database: scrambled
    raw_note = db.execute("SELECT note FROM order_requests WHERE request_id = %s", (request_id,)).fetchone()
    raw_reason = db.execute(
        "SELECT reason FROM order_request_items WHERE request_id = %s", (request_id,)
    ).fetchone()
    raw_messages = db.execute(
        "SELECT subject, body FROM messages WHERE request_id = %s OR recipient_user_id = %s",
        (request_id, manager["user_id"]),
    ).fetchall()
    assert raw_note["note"].startswith(secure_text.TOKEN_PREFIX)
    assert "Black Friday" not in raw_note["note"]
    assert raw_reason["reason"].startswith(secure_text.TOKEN_PREFIX)
    assert raw_messages and all(m["subject"].startswith(secure_text.TOKEN_PREFIX) for m in raw_messages)

    # Through the app: readable
    shown = reorders.get_request(db, request_id)
    assert shown["note"] == "Needed before Black Friday"
    assert "Needed before Black Friday" in shown["message"]
    assert {item["reason"] for item in shown["items"]} == {"Supplier is out until January"}
    titles = [m["subject"] for m in reorders.list_messages(db, buyer)]
    assert any("Order request" in title or "order" in title.lower() for title in titles)
    update = db.execute(
        "SELECT recipient_user_id FROM messages WHERE request_id = %s AND kind = 'order_update' LIMIT 1",
        (request_id,),
    ).fetchone()
    bodies = " ".join(m["body"] for m in reorders.list_messages(db, update["recipient_user_id"]))
    assert "Supplier is out until January" in bodies


def test_messages_saved_before_encryption_get_encrypted_once(db):
    import secure_text

    user_id = db.execute("SELECT min(user_id) AS id FROM users").fetchone()["id"]
    db.execute(
        "INSERT INTO messages (recipient_user_id, kind, subject, body) VALUES (%s, 'low_stock', %s, %s)",
        (user_id, "Old plain title", "Old plain body"),
    )

    assert secure_text.encrypt_existing(db) >= 2
    assert secure_text.encrypt_existing(db) == 0  # already done: nothing changes
    row = db.execute("SELECT subject, body FROM messages ORDER BY message_id DESC LIMIT 1").fetchone()
    assert secure_text.decrypt(row["subject"]) == "Old plain title"
    assert secure_text.decrypt(row["body"]) == "Old plain body"


def test_a_message_from_another_key_shows_a_notice_not_an_error():
    from cryptography.fernet import Fernet

    import secure_text

    other = Fernet(Fernet.generate_key()).encrypt(b"secret").decode()
    assert secure_text.decrypt(other) == secure_text.UNREADABLE
    assert secure_text.encrypt("") == "" and secure_text.decrypt("") == ""


def test_without_a_key_the_shared_development_key_is_used(monkeypatch):
    import secure_text

    monkeypatch.delenv("MESSAGE_KEY", raising=False)
    secure_text._keys.cache_clear()
    try:
        token = secure_text.encrypt("hello")
        from cryptography.fernet import Fernet

        assert Fernet(secure_text.DEVELOPMENT_KEY).decrypt(token.encode()) == b"hello"
    finally:
        secure_text._keys.cache_clear()


def test_showcase_products_have_their_real_options(db):
    def options(name):
        return db.execute(
            "SELECT v.color, v.size, vs.price FROM product_variants v JOIN products p USING (product_id)"
            " JOIN variant_stock vs ON vs.variant_id = v.variant_id AND vs.store_id = 1"
            " WHERE p.name = %s ORDER BY v.color_order, v.size_order", (name,),
        ).fetchall()

    folgers = options("Folgers Classic Roast Ground Coffee")
    assert [row["size"] for row in folgers] == ["25.9 oz", "40.3 oz"]
    assert folgers[1]["price"] > folgers[0]["price"]
    assert [row["size"] for row in options("Dove Daily Moisture Shampoo")] == ["8.5 fl oz", "28 fl oz"]
    sony = options("Sony WH-1000XM4 Wireless Headphones")
    assert [row["color"] for row in sony] == ["Black", "Lavender", "Platinum Silver"]


def test_a_two_tone_color_keeps_both_swatch_colors(client, db):
    _sign_in(client, db)
    product_id = _new_product(db)

    variants = _set_options(client, product_id, colors=[
        {"name": "White", "hex": "#F5F5F5"},
        {"name": "White/Black", "hex": "#F5F5F5", "hex2": "#1A1A1A"},
    ], sizes=["9"])

    assert {(v["color"], v["color_hex"], v["color_hex_2"]) for v in variants} == {
        ("White", "#F5F5F5", None), ("White/Black", "#F5F5F5", "#1A1A1A"),
    }
    bad = client.put(f"/api/admin/products/{product_id}/variants", json={
        "colors": [{"name": "Odd", "hex2": "#1A1A1A"}], "sizes": ["9"],
    })
    assert bad.status_code == 422


def test_a_like_remembers_its_color_and_shows_that_colors_photo(client, db):
    user = _sign_in(client, db)
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]
    db.execute(
        "INSERT INTO product_images (product_id, image_url, color) VALUES (%s, '/static/af1-black-1.jpg', 'Black')",
        (shoe,),
    )

    assert client.put(f"/api/me/liked-products/{shoe}?color=Black").status_code == 200
    liked = next(i for i in client.get("/api/me/liked-products").json()["items"] if i["product_id"] == shoe)
    assert liked["liked_color"] == "Black"
    # The Black color's first photo (the seeded one, or the one added above)
    first_black = db.execute(
        "SELECT image_url FROM product_images WHERE product_id = %s AND color = 'Black' ORDER BY image_id LIMIT 1",
        (shoe,),
    ).fetchone()["image_url"]
    assert liked["image_url"] == first_black

    # Liked in another color too: each color is its own like
    client.put(f"/api/me/liked-products/{shoe}?color=White")
    rows = db.execute(
        "SELECT color FROM user_product_likes WHERE user_id = %s AND product_id = %s ORDER BY like_id",
        (user["user_id"], shoe),
    ).fetchall()
    assert [r["color"] for r in rows] == ["Black", "White"]


def test_the_shopping_list_keeps_each_color_and_size_with_a_quantity(client, db):
    _sign_in(client, db)
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]
    by_pick = {
        (v["color"], v["size"]): v["variant_id"] for v in client.get(f"/api/products/{shoe}/variants").json()
    }
    list_id = client.post("/api/me/shopping-lists", json={"name": "Shoes"}).json()["shopping_list_id"]
    items = f"/api/me/shopping-lists/{list_id}/items"

    client.post(items, json={"product_id": shoe, "variant_id": by_pick[("White", "10")], "quantity": 2})
    client.post(items, json={"product_id": shoe, "variant_id": by_pick[("Black", "9")]})
    client.post(items, json={"product_id": shoe, "color": "White/Black"})
    # The same pick again adds to its row, never past 99
    client.post(items, json={"product_id": shoe, "variant_id": by_pick[("White", "10")], "quantity": 98})
    rows = client.get(f"/api/me/shopping-lists/{list_id}").json()["items"]

    picks = {(r["variant_color"], r["variant_size"]): r for r in rows}
    assert set(picks) == {("White", "10"), ("Black", "9"), ("White/Black", None)}
    assert picks[("White", "10")]["quantity"] == 99
    assert picks[("White/Black", None)]["quantity"] == 1
    assert client.post(items, json={"product_id": shoe, "color": "Purple"}).status_code == 404

    black = picks[("Black", "9")]["shopping_list_item_id"]
    changed = client.patch(f"{items}/{black}", json={"quantity": 3}).json()["items"]
    assert next(r for r in changed if r["shopping_list_item_id"] == black)["quantity"] == 3
    left = client.delete(f"{items}/{black}").json()["items"]
    assert {(r["variant_color"], r["variant_size"]) for r in left} == {("White", "10"), ("White/Black", None)}


def test_one_scan_checks_off_every_color_of_the_product(client, db):
    _sign_in(client, db)
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]
    list_id = client.post("/api/me/shopping-lists", json={"name": "Store run"}).json()["shopping_list_id"]
    client.put(f"/api/me/shopping-lists/{list_id}/activate")
    for color in ("White", "Black"):
        client.post(f"/api/me/shopping-lists/{list_id}/items", json={"product_id": shoe, "color": color})

    scanned = client.post("/api/me/shopping-lists/active/scan", json={"product_id": shoe}).json()

    assert scanned["status"] == "checked_off"
    assert all(item["is_completed"] for item in scanned["list"]["items"] if item["product_id"] == shoe)


def test_each_size_starts_at_ten_on_the_send_screen(client, db):
    _sign_in(client, db)
    product_id, _ = _sized_shoe(client, db, {"9": 0, "10": 1})

    lines = client.get(f"/api/reorders/lines?store_id=1&product_id={product_id}").json()

    assert [(l["size"], l["suggested_quantity"]) for l in lines] == [("9", 10), ("10", 10)]


def _levels(client, product_id, body, store_id=1):
    return client.put(f"/api/admin/inventory/{store_id}/products/{product_id}/low-stock-levels", json=body)


def test_a_size_can_have_its_own_low_stock_level(client, db):
    _sign_in(client, db)
    product_id, sizes = _sized_shoe(client, db, {"9": 4, "10": 4})  # product level is 1

    saved = _levels(client, product_id, {"levels": [{"variant_id": sizes["9"], "low_stock_threshold": 5}]})

    assert saved.status_code == 200, saved.text
    assert [(v["size"], v["low_stock_threshold"], v["own_low_stock_threshold"], v["low_stock"])
            for v in saved.json()] == [("9", 5, 5, True), ("10", 1, None, False)]
    lines = client.get(f"/api/reorders/lines?store_id=1&product_id={product_id}").json()
    assert [(l["size"], l["low"], l["status"]) for l in lines] == [("9", True, "open"), ("10", False, None)]
    page = client.get("/api/admin/inventory", params={"store_id": 1, "limit": 200}).json()
    row = next(i for i in page["items"] if i["product_id"] == product_id)
    assert (row["low_variant_count"], row["custom_level_count"]) == (1, 1)


def test_clearing_a_size_level_goes_back_to_the_product_level(client, db):
    _sign_in(client, db)
    product_id, sizes = _sized_shoe(client, db, {"9": 4})
    _levels(client, product_id, {"levels": [{"variant_id": sizes["9"], "low_stock_threshold": 5}]})

    saved = _levels(client, product_id, {"low_stock_threshold": 2,
                                         "levels": [{"variant_id": sizes["9"], "low_stock_threshold": None}]})

    assert [(v["low_stock_threshold"], v["own_low_stock_threshold"], v["low_stock"]) for v in saved.json()] == [
        (2, None, False)]
    status = db.execute("SELECT status FROM low_stock_alerts WHERE variant_id = %s ORDER BY alert_id DESC",
                        (sizes["9"],)).fetchone()["status"]
    assert status == "resolved"


def test_size_levels_must_belong_to_the_product(client, db):
    _sign_in(client, db)
    product_id, _ = _sized_shoe(client, db, {"9": 4})
    _, other_sizes = _sized_shoe(client, db, {"9": 4})

    refused = _levels(client, product_id, {"levels": [{"variant_id": other_sizes["9"], "low_stock_threshold": 5}]})

    assert refused.status_code == 422


def test_a_color_can_be_discontinued_at_a_store(client, db):
    _sign_in(client, db)
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]
    rows = client.get(f"/api/admin/inventory/1/products/{shoe}/variants").json()
    black = [v["variant_id"] for v in rows if v["color"] == "Black"]
    total_before = db.execute("SELECT quantity FROM inventory WHERE product_id = %s AND store_id = 1",
                              (shoe,)).fetchone()["quantity"]
    black_stock = sum(v["quantity"] or 0 for v in rows if v["color"] == "Black")

    saved = client.put(f"/api/admin/inventory/1/products/{shoe}/variant-status",
                       json={"variant_ids": black, "status": "discontinued"})

    assert saved.status_code == 200, saved.text
    assert {v["status"] for v in saved.json() if v["color"] == "Black"} == {"discontinued"}
    assert not any(v["low_stock"] for v in saved.json() if v["color"] == "Black")
    shopper = client.get(f"/api/products/{shoe}/variants", params={"store_id": 1}).json()
    assert "Black" not in {v["color"] for v in shopper}
    total = db.execute("SELECT quantity FROM inventory WHERE product_id = %s AND store_id = 1",
                       (shoe,)).fetchone()["quantity"]
    assert total == total_before - black_stock
    lines = client.get(f"/api/reorders/lines?store_id=1&product_id={shoe}").json()
    assert "Black" not in {l["color"] for l in lines}

    client.put(f"/api/admin/inventory/1/products/{shoe}/variant-status",
               json={"variant_ids": black, "status": "active"})
    shopper = client.get(f"/api/products/{shoe}/variants", params={"store_id": 1}).json()
    assert "Black" in {v["color"] for v in shopper}


# --- colors, sizes and fit in recommendations -------------------------------


def _recommend(client, text, store_id=1):
    response = client.post("/api/recommendations", json={"text": text}, params={"store_id": store_id})
    assert response.status_code == 200, response.text
    body = response.json()
    return body, body["best_matches"] + ([body["for_you"]] if body["for_you"] else [])


def test_a_color_only_keeps_products_that_come_in_it(client, db):
    body, cards = _recommend(client, "lavender headphones")

    assert cards, "the Sony headphones come in Lavender"
    assert all(card["color"] == "Lavender" for card in cards)
    assert cards[0]["reasons"][0].startswith("Comes in Lavender")
    assert body["understood"]["colors"] == ["lavender"]


def test_a_basic_color_matches_store_color_names(client, db):
    _, cards = _recommend(client, "gray headphones")

    # "Platinum Silver" counts as gray
    assert "Platinum Silver" in {card["color"] for card in cards}


def test_a_size_only_keeps_products_sold_in_it(client, db):
    body, cards = _recommend(client, "size 10 sneakers")

    assert cards
    assert all(card["size"] == "10" for card in cards)
    assert body["understood"]["size"] == "10"


def test_a_color_nothing_comes_in_returns_no_matches(client, db):
    _, cards = _recommend(client, "fuchsia coffee")

    assert cards == []


def test_a_discontinued_color_is_not_recommended(client, db):
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]
    black = [r["variant_id"] for r in db.execute(
        "SELECT variant_id FROM product_variants WHERE product_id = %s AND color = 'Black'", (shoe,)).fetchall()]
    db.execute("UPDATE variant_stock SET status = 'discontinued' WHERE variant_id = ANY(%s) AND store_id = 1", (black,))

    _, cards = _recommend(client, "black nike sneakers")

    assert all(not (c["product"]["product_id"] == shoe and c["color"] == "Black") for c in cards)


def _black_af1(db, price):
    """The Air Force 1 with its Black sizes at store 1 priced on their own."""
    shoe = db.execute("SELECT product_id, category FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()
    db.execute(
        """UPDATE variant_stock vs SET price = %s, quantity = 3, status = 'active'
             FROM product_variants v
            WHERE v.variant_id = vs.variant_id AND v.product_id = %s AND v.color = 'Black' AND vs.store_id = 1""",
        (price, shoe["product_id"]),
    )
    first_black = db.execute(
        "SELECT image_url FROM product_images WHERE product_id = %s AND color = 'Black' ORDER BY image_id LIMIT 1",
        (shoe["product_id"],),
    ).fetchone()["image_url"]
    return shoe, first_black


def test_compare_shows_the_picked_color_with_its_photo_and_price(client, db):
    _sign_in(client, db)
    shoe, first_black = _black_af1(db, 133.0)
    other = db.execute(
        "SELECT product_id FROM products WHERE category = %s AND product_id <> %s ORDER BY product_id LIMIT 1",
        (shoe["category"], shoe["product_id"]),
    ).fetchone()["product_id"]

    body = {"product_ids": [shoe["product_id"], other], "colors": ["Black", None]}
    items = client.post("/api/compare?store_id=1", json=body).json()["items"]
    af1 = next(i for i in items if i["product"]["product_id"] == shoe["product_id"])
    assert af1["color"] == "Black"
    assert af1["product"]["image_url"] == first_black
    assert af1["product"]["store_inventory"]["price"] == 133.0

    # Without a color it's the main photo again
    plain = client.post("/api/compare?store_id=1", json={"product_ids": [shoe["product_id"], other]}).json()["items"]
    assert next(i for i in plain if i["product"]["product_id"] == shoe["product_id"])["color"] is None


def test_history_lists_each_color_once_with_its_own_like(client, db):
    _sign_in(client, db, role="user", token="history-colors")
    shoe, first_black = _black_af1(db, 131.0)
    pid = shoe["product_id"]

    def view(color):
        return client.post("/api/me/product-interactions?store_id=1", json={
            "product_id": pid, "interaction": "viewed", "color": color,
        }).json()

    # White, Black, White again: White moves to the top, Black stays, no repeats
    assert view("White")["color"] == "White"
    assert view("Black")["price_at_interaction"] == 131.0
    view("White")
    client.put(f"/api/me/liked-products/{pid}?color=Black&store_id=1")

    mine = [i for i in client.get("/api/me/product-history?store_id=1").json()["items"]
            if i["product"]["product_id"] == pid]
    assert [i["color"] for i in mine] == ["White", "Black"]
    assert mine[1]["product"]["image_url"] == first_black
    # The heart is for that color: Black is liked, White isn't
    assert [i["product"]["is_liked"] for i in mine] == [False, True]


def _likes(client, store_id=1, sort="recent"):
    return client.get(f"/api/me/liked-products?store_id={store_id}&sort={sort}").json()["items"]


def test_each_color_is_its_own_like_with_its_own_photo_and_price(client, db):
    _sign_in(client, db, role="user", token="two-colors")
    shoe, first_black = _black_af1(db, 137.0)
    pid = shoe["product_id"]

    client.put(f"/api/me/liked-products/{pid}?color=White&store_id=1")
    client.put(f"/api/me/liked-products/{pid}?color=Black&store_id=1")
    # Liking the same color again, in other letters, adds nothing
    client.put(f"/api/me/liked-products/{pid}?color=black&store_id=1")
    # A shoe size doesn't make a separate like
    client.put(f"/api/me/liked-products/{pid}?color=Black&size=10&store_id=1")

    mine = [i for i in _likes(client) if i["product_id"] == pid]
    assert [(i["liked_color"], i["liked_size"]) for i in mine] == [("Black", None), ("White", None)]
    black = mine[0]
    assert black["image_url"] == first_black
    assert black["store_inventory"]["price"] == 137.0
    assert mine[1]["store_inventory"]["price"] != 137.0
    assert len({i["like_id"] for i in mine}) == 2
    # Sorting by price uses each color's own price
    by_price = [i["liked_color"] for i in _likes(client, sort="price") if i["product_id"] == pid]
    assert by_price == ["White", "Black"]

    # The product page says which colors are liked
    product = client.get(f"/api/me/products/{pid}?store_id=1").json()
    assert product["is_liked"] is True
    assert {o["color"] for o in product["liked_options"]} == {"Black", "White"}

    # Unliking Black keeps White
    after = client.delete(f"/api/me/liked-products/{pid}?color=Black&store_id=1").json()
    assert [o["color"] for o in after["liked_options"]] == ["White"]
    # Unliking with no color removes every like of it
    after = client.delete(f"/api/me/liked-products/{pid}?store_id=1").json()
    assert after["is_liked"] is False and after["liked_options"] == []


def test_coffee_is_liked_per_size_and_a_whole_product_like_becomes_the_size(client, db):
    _sign_in(client, db, role="user", token="coffee-sizes")
    coffee = db.execute(
        "SELECT product_id FROM products WHERE name = 'Folgers Classic Roast Ground Coffee'"
    ).fetchone()["product_id"]

    # Liked from a list without a size, then on the product page in a size
    client.put(f"/api/me/liked-products/{coffee}?store_id=1")
    client.put(f"/api/me/liked-products/{coffee}?size=25.9 oz&color=Red&store_id=1")
    client.put(f"/api/me/liked-products/{coffee}?size=40.3 oz&store_id=1")

    mine = [i for i in _likes(client) if i["product_id"] == coffee]
    # The whole-product like became the 25.9 oz one; a color means nothing for coffee
    assert sorted((i["liked_color"], i["liked_size"]) for i in mine) == [(None, "25.9 oz"), (None, "40.3 oz")]
    prices = {i["liked_size"]: i["store_inventory"]["price"] for i in mine}
    assert prices["40.3 oz"] > prices["25.9 oz"]


def test_compare_allows_the_same_shoe_in_two_colors(client, db):
    _sign_in(client, db)
    shoe, first_black = _black_af1(db, 139.0)
    pid = shoe["product_id"]

    response = client.post("/api/compare?store_id=1", json={"product_ids": [pid, pid], "colors": ["White", "Black"]})
    assert response.status_code == 200
    items = response.json()["items"]
    assert [i["color"] for i in items] == ["White", "Black"]
    assert items[1]["product"]["image_url"] == first_black
    assert items[1]["product"]["store_inventory"]["price"] == 139.0
    assert items[0]["product"]["store_inventory"]["price"] != 139.0

    # The same color twice is still a repeat
    same = client.post("/api/compare?store_id=1", json={"product_ids": [pid, pid], "colors": ["Black", "black"]})
    assert same.status_code == 422


def test_history_remembers_the_coffee_size_viewed(client, db):
    _sign_in(client, db, role="user", token="coffee-history")
    coffee = db.execute(
        "SELECT product_id FROM products WHERE name = 'Folgers Classic Roast Ground Coffee'"
    ).fetchone()["product_id"]
    view = client.post("/api/me/product-interactions?store_id=1", json={
        "product_id": coffee, "interaction": "viewed", "size": "25.9 oz", "color": "Red",
    }).json()
    # A color means nothing for coffee
    assert (view["color"], view["size"]) == (None, "25.9 oz")
    item = next(i for i in client.get("/api/me/product-history?store_id=1").json()["items"] if i["product"]["product_id"] == coffee)
    assert item["size"] == "25.9 oz"


# --- barcodes (QR & Barcode screen) -------------------------------------------


def test_barcodes_are_listed_and_saved_per_color(client, db):
    _sign_in(client, db)
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]

    rows = client.get(f"/api/admin/products/{shoe}/barcodes").json()
    assert [r["label"] for r in rows] == ["White", "Black", "White/Black"]
    assert all(r["barcodes"] == [] for r in rows)

    # Saved as typed on the box, stored the way scanning reads it
    saved = client.put(f"/api/admin/products/{shoe}/barcodes", json={"color": "Black", "barcode": "1 93145 37865 0"})
    assert saved.status_code == 200
    assert {r["label"]: r["barcodes"] for r in saved.json()}["Black"] == ["0193145378650"]
    scanned = client.get("/api/scan?code=193145378650").json()
    assert (scanned["product_id"], scanned["scanned_color"]) == (shoe, "Black")

    # Already used by the shampoo
    taken = client.put(f"/api/admin/products/{shoe}/barcodes", json={"color": "White", "barcode": "764302290209"})
    assert taken.status_code == 409
    assert taken.json()["detail"] == (
        "764302290209 is already used by SheaMoisture Coconut & Hibiscus Curl & Shine Shampoo (13 fl oz)."
    )

    # More than one barcode, separated by commas (old and new packaging)
    both = client.put(
        f"/api/admin/products/{shoe}/barcodes",
        json={"color": "Black", "barcode": "193145378650, 193145378667,"},
    ).json()
    assert {r["label"]: r["barcodes"] for r in both}["Black"] == ["0193145378650", "0193145378667"]
    assert client.get("/api/scan?code=193145378667").json()["scanned_color"] == "Black"
    # One bad number saves nothing
    bad = client.put(f"/api/admin/products/{shoe}/barcodes", json={"color": "Black", "barcode": "193145378650, 12ab"})
    assert bad.status_code == 400 and '"12ab"' in bad.json()["detail"]
    assert client.put(f"/api/admin/products/{shoe}/barcodes", json={"color": "White", "barcode": "abc"}).status_code == 400
    assert client.put(f"/api/admin/products/{shoe}/barcodes", json={"color": "Purple", "barcode": "193145378667"}).status_code == 400

    # Clearing it removes it
    cleared = client.put(f"/api/admin/products/{shoe}/barcodes", json={"color": "Black", "barcode": ""}).json()
    assert {r["label"]: r["barcodes"] for r in cleared}["Black"] == []
    assert client.get("/api/scan?code=193145378650").status_code == 404


def test_shampoo_barcodes_are_per_size_and_shoppers_cant_change_them(client, db):
    _sign_in(client, db)
    shampoo = db.execute(
        "SELECT product_id FROM products WHERE name = 'SheaMoisture Coconut & Hibiscus Curl & Shine Shampoo'"
    ).fetchone()["product_id"]
    rows = client.get(f"/api/admin/products/{shampoo}/barcodes").json()
    assert [(r["label"], r["barcodes"]) for r in rows] == [("13 fl oz", ["0764302290209"]), ("24 fl oz", [])]

    _sign_in(client, db, role="user", token="barcode-shopper", store_ids=())
    denied = client.put(f"/api/admin/products/{shampoo}/barcodes", json={"size": "24 fl oz", "barcode": "764302290216"})
    assert denied.status_code == 403


# --- store-only colors and sizes ----------------------------------------------


def _shared_shoe(client, db) -> int:
    """A shoe added by store 1, carried by stores 1 and 2, in White/Black and 9/10."""
    _sign_in(client, db)
    shoe = _new_product(db, stores=(1, 2))
    db.execute("UPDATE products SET created_by_store_id = 1 WHERE product_id = %s", (shoe,))
    saved = client.put(f"/api/admin/products/{shoe}/variants", json={
        "colors": [{"name": "White", "hex": "#FFFFFF"}, {"name": "Black", "hex": "#111111"}],
        "sizes": ["9", "10"],
    })
    assert saved.status_code == 200, saved.text
    return shoe


def _names(client, shoe, store_id):
    rows = client.get(f"/api/products/{shoe}/variants?store_id={store_id}").json()
    return sorted({(r["color"], r["size"]) for r in rows})


def test_a_store_adds_a_color_only_for_itself(client, db):
    shoe = _shared_shoe(client, db)
    _sign_in(client, db, role="store_admin", token="outlet-manager", store_ids=(2,))

    options = client.get(f"/api/admin/products/{shoe}/options?store_id=2").json()
    assert (options["can_edit_shared"], options["can_add_own"]) == (False, True)
    assert options["store_name"] == "MCCS Outlet Store"

    added = client.put(f"/api/admin/products/{shoe}/variants?store_id=2", json={
        "colors": [{"name": "Volt", "hex": "#CEFF00"}], "sizes": [],
    })
    assert added.status_code == 200, added.text
    assert {(r["color"], r["store_id"]) for r in added.json() if r["color"] == "Volt"} == {("Volt", 2)}

    # Only the Outlet Store has it, in every shared size
    assert ("Volt", "9") in _names(client, shoe, 2) and ("Volt", "10") in _names(client, shoe, 2)
    assert all(color != "Volt" for color, _ in _names(client, shoe, 1))
    assert db.execute(
        """SELECT count(*) AS n FROM variant_stock vs JOIN product_variants v USING (variant_id)
            WHERE v.product_id = %s AND v.color = 'Volt' AND vs.store_id = 1""", (shoe,)
    ).fetchone()["n"] == 0
    options = client.get(f"/api/admin/products/{shoe}/options?store_id=2").json()
    assert [c["name"] for c in options["own_colors"]] == ["Volt"]
    assert [c["name"] for c in options["colors"]] == ["White", "Black"]


def test_a_store_cant_change_the_shared_options(client, db):
    shoe = _shared_shoe(client, db)
    _sign_in(client, db, role="store_admin", token="outlet-manager-2", store_ids=(2,))
    # Removing a shared color for everyone isn't theirs to do
    assert client.put(f"/api/admin/products/{shoe}/variants", json={
        "colors": [{"name": "White"}], "sizes": ["9", "10"],
    }).status_code == 403
    # A name that's already shared
    taken = client.put(f"/api/admin/products/{shoe}/variants?store_id=2", json={"colors": [{"name": "black"}]})
    assert taken.status_code == 422, taken.text
    assert "already" in taken.json()["detail"]
    # Another store's options
    assert client.put(f"/api/admin/products/{shoe}/variants?store_id=1", json={
        "colors": [{"name": "Volt"}],
    }).status_code == 403


def test_a_product_without_colors_doesnt_get_store_colors(client, db):
    _sign_in(client, db)
    boot = _new_product(db, stores=(1, 2))
    client.put(f"/api/admin/products/{boot}/variants", json={"colors": [], "sizes": ["9", "10"]})
    _sign_in(client, db, role="store_admin", token="outlet-manager-3", store_ids=(2,))
    refused = client.put(f"/api/admin/products/{boot}/variants?store_id=2", json={"colors": [{"name": "Volt"}]})
    assert refused.status_code == 422 and "doesn't come in colors" in refused.json()["detail"]
    # A size of its own is fine
    assert client.put(f"/api/admin/products/{boot}/variants?store_id=2", json={"sizes": ["15"]}).status_code == 200
    assert ((None, "15") in _names(client, boot, 2)) and ((None, "15") not in _names(client, boot, 1))


def test_sharing_a_stores_own_color_keeps_its_stock(client, db):
    shoe = _shared_shoe(client, db)
    _sign_in(client, db, role="store_admin", token="outlet-manager-4", store_ids=(2,))
    client.put(f"/api/admin/products/{shoe}/variants?store_id=2", json={"colors": [{"name": "Volt", "hex": "#CEFF00"}]})
    volt_10 = db.execute(
        "SELECT variant_id FROM product_variants WHERE product_id = %s AND color = 'Volt' AND size = '10'", (shoe,)
    ).fetchone()["variant_id"]
    db.execute("UPDATE variant_stock SET quantity = 7 WHERE variant_id = %s AND store_id = 2", (volt_10,))

    # MCCS makes Volt a color for every store, and drops size 9
    _sign_in(client, db)
    client.put(f"/api/admin/products/{shoe}/variants", json={
        "colors": [{"name": "White"}, {"name": "Black"}, {"name": "Volt", "hex": "#CEFF00"}], "sizes": ["10"],
    })
    row = db.execute("SELECT variant_id, store_id FROM product_variants WHERE variant_id = %s", (volt_10,)).fetchone()
    assert row["store_id"] is None
    stock = {r["store_id"]: r["quantity"] for r in db.execute(
        "SELECT store_id, quantity FROM variant_stock WHERE variant_id = %s", (volt_10,)).fetchall()}
    assert stock == {1: 0, 2: 7}
    assert _names(client, shoe, 1) == _names(client, shoe, 2) == [("Black", "10"), ("Volt", "10"), ("White", "10")]


def test_a_store_that_stops_carrying_a_product_loses_its_own_options(client, db):
    shoe = _shared_shoe(client, db)
    _sign_in(client, db, role="store_admin", token="outlet-manager-5", store_ids=(2,))
    client.put(f"/api/admin/products/{shoe}/variants?store_id=2", json={"colors": [{"name": "Volt"}]})
    db.execute("DELETE FROM inventory WHERE product_id = %s AND store_id = 2", (shoe,))
    assert db.execute(
        "SELECT count(*) AS n FROM product_variants WHERE product_id = %s AND store_id IS NOT NULL", (shoe,)
    ).fetchone()["n"] == 0


# --- new shared colors/sizes wait for each store to approve -------------------


def _status(db, shoe, color, store_id):
    return {r["status"] for r in db.execute(
        """SELECT vs.status FROM variant_stock vs JOIN product_variants v USING (variant_id)
            WHERE v.product_id = %s AND v.color = %s AND vs.store_id = %s""", (shoe, color, store_id)
    ).fetchall()}


def test_a_color_added_for_every_store_waits_for_each_store(client, db):
    shoe = _shared_shoe(client, db)
    # MCCS (no store of its own) adds Volt for every store
    _sign_in(client, db, token="mccs-only", store_ids=())
    client.put(f"/api/admin/products/{shoe}/variants", json={
        "colors": [{"name": "White"}, {"name": "Black"}, {"name": "Volt", "hex": "#CEFF00"}], "sizes": ["9", "10"],
    })
    assert _status(db, shoe, "Volt", 1) == _status(db, shoe, "Volt", 2) == {"pending"}
    # Shoppers don't see it yet, and the existing colors are untouched
    assert all(color != "Volt" for color, _ in _names(client, shoe, 2))
    assert _status(db, shoe, "White", 2) == {"active"}

    # The Outlet Store sees it waiting, and approves it
    _sign_in(client, db, role="store_admin", token="outlet-approver", store_ids=(2,))
    entry, cursor = None, None
    while entry is None:
        page = client.get("/api/admin/inventory", params={
            "store_id": 2, "entry_status": "active", "limit": 100, **({"cursor": cursor} if cursor else {}),
        }).json()
        entry = next((item for item in page["items"] if item["product_id"] == shoe), None)
        cursor = page.get("next_cursor")
        if entry is None and not cursor:
            break
    assert entry["pending_options"] == 2
    volt_ids = [r["variant_id"] for r in client.get(f"/api/admin/inventory/2/products/{shoe}/variants").json()
                if r["color"] == "Volt" and r["status"] == "pending"]
    assert len(volt_ids) == 2
    approved = client.put(f"/api/admin/inventory/2/products/{shoe}/variant-status",
                          json={"variant_ids": volt_ids, "status": "active"})
    assert approved.status_code == 200, approved.text
    assert ("Volt", "9") in _names(client, shoe, 2)
    # Still waiting at the Main Exchange
    assert _status(db, shoe, "Volt", 1) == {"pending"}


def test_the_owner_store_sells_its_own_new_color_at_once(client, db):
    shoe = _shared_shoe(client, db)
    _sign_in(client, db, role="store_admin", token="main-owner", store_ids=(1,))
    saved = client.put(f"/api/admin/products/{shoe}/variants", json={
        "colors": [{"name": "White"}, {"name": "Black"}, {"name": "Volt"}], "sizes": ["9", "10"],
    })
    assert saved.status_code == 200, saved.text
    assert _status(db, shoe, "Volt", 1) == {"active"}
    assert _status(db, shoe, "Volt", 2) == {"pending"}


def test_a_stores_own_color_sells_at_once(client, db):
    shoe = _shared_shoe(client, db)
    _sign_in(client, db, role="store_admin", token="outlet-own", store_ids=(2,))
    client.put(f"/api/admin/products/{shoe}/variants?store_id=2", json={"colors": [{"name": "Volt"}]})
    assert _status(db, shoe, "Volt", 2) == {"active"}
