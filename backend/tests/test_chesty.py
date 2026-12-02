"""Ask Chesty: small talk, off-topic messages, finding and refining searches."""

# The database, client and Cognito fixtures are shared with the variants tests
from test_variants import _fake_cognito, client, db, db_url  # noqa: F401


def _ask(client, message, context=None, rerun=False, store_id=1):
    body = {"message": message, "rerun": rerun}
    if context is not None:
        body["context"] = context
    response = client.post("/api/chesty/message", json=body, params={"store_id": store_id})
    assert response.status_code == 200, response.text
    return response.json()


def test_small_talk_gets_a_reply_and_starters(client, db):
    for message, intent in [("hi", "greeting"), ("thanks!", "thanks"), ("what can you do?", "help"),
                            ("who are you", "about")]:
        answer = _ask(client, message)
        assert answer["intent"] == intent
        assert answer["reply"] and answer["suggestions"]
        assert answer["best_matches"] == []


def test_off_topic_questions_are_redirected(client, db):
    for message in ["what is 1+1?", "who won the game last night"]:
        answer = _ask(client, message)
        assert answer["intent"] == "off_topic"
        assert "shop" in answer["reply"]
        assert answer["best_matches"] == []


def test_a_greeting_with_a_search_is_a_search(client, db):
    answer = _ask(client, "hi, I need running shoes")
    assert answer["intent"] == "find"
    assert answer["best_matches"]


def test_find_then_refine_with_a_color(client, db):
    first = _ask(client, "headphones")
    assert first["intent"] == "find" and first["best_matches"] and first["can_rank"]

    refined = _ask(client, "in lavender", first["context"])

    assert refined["intent"] == "refine"
    assert refined["context"]["search"]["colors"] == ["lavender"]
    assert all(card["color"] == "Lavender" for card in refined["best_matches"])


def test_cheaper_stays_under_what_was_shown(client, db):
    first = _ask(client, "sneakers")
    cheapest = first["context"]["cheapest"]

    cheaper = _ask(client, "cheaper", first["context"])

    assert cheaper["intent"] == "cheaper"
    for card in cheaper["best_matches"]:
        assert float(card["product"]["store_inventory"]["price"]) < cheapest


def test_show_more_brings_new_products(client, db):
    first = _ask(client, "sneakers")
    shown = {card["product"]["product_id"] for card in first["best_matches"]}

    more = _ask(client, "show more", first["context"])

    assert more["intent"] == "more"
    assert shown.isdisjoint({card["product"]["product_id"] for card in more["best_matches"]})
    assert set(more["context"]["shown_ids"]) >= shown


def test_any_color_loosens_the_search(client, db):
    first = _ask(client, "lavender headphones")
    assert first["context"]["search"]["colors"] == ["lavender"]

    loosened = _ask(client, "any color", first["context"])

    assert loosened["intent"] == "refine"
    assert loosened["context"]["search"]["colors"] == []


def test_a_new_kind_of_product_starts_a_new_search(client, db):
    first = _ask(client, "black sneakers")

    second = _ask(client, "coffee", first["context"])

    assert second["intent"] == "find"
    assert second["context"]["search"]["colors"] == []


def test_start_over_clears_the_search_but_keeps_the_ranking(client, db):
    first = _ask(client, "sneakers")
    context = {**first["context"], "ranking": {**first["context"]["ranking"], "price": 1}}

    reset = _ask(client, "start over", context)

    assert reset["intent"] == "reset"
    assert reset["context"]["search"]["text"] == ""
    assert reset["context"]["ranking"]["price"] == 1


def test_rerun_uses_the_new_ranking(client, db):
    first = _ask(client, "sneakers")
    context = {**first["context"], "ranking": {**first["context"]["ranking"], "price": 1}}

    rerun = _ask(client, "", context, rerun=True)

    assert rerun["intent"] == "rerun"
    assert rerun["best_matches"]


def test_nothing_found_offers_to_loosen(client, db):
    answer = _ask(client, "fuchsia sneakers")
    assert answer["best_matches"] == []
    assert "Any color" in answer["suggestions"]


def test_math_and_trivia_are_never_searches(client, db):
    for message in ["2 + 2", "tell me a joke", "what's the weather tomorrow", "capital of France"]:
        assert _ask(client, message)["intent"] == "off_topic"


# --- tweaks and product questions ---------------------------------------------


def test_off_topic_reply_is_polite(client, db):
    reply = _ask(client, "what is 1+1?")["reply"]
    assert reply.startswith("Sorry, I can only help with shopping")
    assert "!" not in reply


def test_white_and_black_means_the_two_tone_color(client, db):
    first = _ask(client, "nike sneakers")

    two_tone = _ask(client, "white and black", first["context"])

    assert two_tone["context"]["search"]["colors"] == ["black+white"]
    assert two_tone["best_matches"]
    assert all(card["color"] == "White/Black" for card in two_tone["best_matches"])


def test_asking_about_the_second_one(client, db):
    first = _ask(client, "sneakers")
    second_id = first["context"]["last_ids"][1]

    rating = _ask(client, "what's the rating on the second one?", first["context"])

    assert rating["intent"] == "info_rating"
    assert rating["best_matches"][0]["product"]["product_id"] == second_id
    assert "out of 5" in rating["reply"] or "no reviews" in rating["reply"] or "doesn't have" in rating["reply"]
    assert rating["context"]["focus_id"] == second_id

    # "it" now means that product
    stock = _ask(client, "is it in stock?", rating["context"])
    assert stock["intent"] == "info_stock"
    assert stock["best_matches"][0]["product"]["product_id"] == second_id


def test_sizes_of_a_named_product(client, db):
    answer = _ask(client, "what sizes does the Nike Air Force 1 Low come in?")

    assert answer["intent"] == "info_sizes"
    assert answer["best_matches"][0]["product"]["name"] == "Nike Air Force 1 Low"
    assert "White" in answer["reply"] and "Sizes" in answer["reply"]


def test_stock_of_a_color_and_size(client, db):
    answer = _ask(client, "is the Nike Air Force 1 Low in stock in black size 10?")

    assert answer["intent"] == "info_stock"
    assert "black size 10" in answer["reply"]


def test_price_and_reviews_questions(client, db):
    price = _ask(client, "how much is the Nike Air Force 1 Low?")
    assert price["intent"] == "info_price" and "$" in price["reply"]

    reviews = _ask(client, "what do reviews say about it?", price["context"])
    assert reviews["intent"] == "info_reviews" and reviews["reply"]


def test_a_question_with_no_product_asks_which_one(client, db):
    answer = _ask(client, "what's the rating?")
    assert answer["intent"] == "info_rating"
    assert answer["reply"].startswith("Which product")


def test_a_rating_answer_has_the_breakdown(client, db):
    shoe = db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]
    reviews = db.execute("SELECT count(*) AS n FROM reviews WHERE product_id = %s", (shoe,)).fetchone()["n"]

    answer = _ask(client, "what's the rating of the Nike Air Force 1 Low?")

    if reviews:
        assert answer["rating"]["total"] == reviews
        assert set(answer["rating"]["distribution"]) == {"1", "2", "3", "4", "5"}
        assert sum(answer["rating"]["distribution"].values()) == reviews
    else:
        assert answer["rating"] is None


def test_suggestions_never_repeat_what_was_just_answered(client, db):
    first = _ask(client, "sneakers")
    for question, covered in [
        ("what do reviews say about the second one?", {"What do reviews say?", "What's the rating?"}),
        ("what's the rating on the first one?", {"What do reviews say?", "What's the rating?"}),
        ("is it in stock?", {"Is it in stock?"}),
        ("what sizes do you have?", {"What sizes do you have?"}),
        ("how much is it?", {"How much is it?"}),
    ]:
        answer = _ask(client, question, first["context"])
        assert answer["suggestions"], question
        assert not covered & set(answer["suggestions"]), question
        first = {**first, "context": answer["context"]}


# --- actions ------------------------------------------------------------------

import pytest  # noqa: E402

import auth  # noqa: E402
from main import app  # noqa: E402
from test_variants import _sign_in  # noqa: E402


@pytest.fixture
def signed_in(client, db):
    user = _sign_in(client, db, role="user", token="chesty-shopper", store_ids=())
    app.dependency_overrides[auth.optional_user] = lambda: {"user_id": user["user_id"]}
    yield user
    app.dependency_overrides.pop(auth.optional_user, None)
    app.dependency_overrides.pop(auth.verify_access_token, None)


def _shoe(db):
    return db.execute("SELECT product_id FROM products WHERE name = 'Nike Air Force 1 Low'").fetchone()["product_id"]


def test_actions_need_sign_in(client, db):
    answer = _ask(client, "add the Nike Air Force 1 Low to my list")
    assert answer["intent"] == "add_to_list"
    assert answer["links"] == [{"label": "Sign in", "href": "sign-in"}]


def test_add_a_color_and_size_to_the_list(client, db, signed_in):
    answer = _ask(client, "add 2 of the Nike Air Force 1 Low in black size 10 to my list")

    assert answer["intent"] == "add_to_list", answer["reply"]
    assert answer["reply"].startswith("Added 2 × Nike Air Force 1 Low (Black, size 10)")
    row = db.execute(
        "SELECT i.quantity, v.color, v.size FROM shopping_list_items i JOIN shopping_lists l USING (shopping_list_id)"
        " JOIN product_variants v ON v.variant_id = i.variant_id WHERE l.user_id = %s AND i.product_id = %s",
        (signed_in["user_id"], _shoe(db)),
    ).fetchone()
    assert (row["quantity"], row["color"], row["size"]) == (2, "Black", "10")


def test_a_size_with_several_colors_asks_which_color(client, db, signed_in):
    answer = _ask(client, "add the Nike Air Force 1 Low in size 10 to my list")
    assert answer["reply"].startswith("Which color would you like in size 10?")
    assert answer["suggestions"]


def test_add_it_after_asking_about_it(client, db, signed_in):
    asked = _ask(client, "how much is the Nike Air Force 1 Low?")
    added = _ask(client, "add it to my list", asked["context"])
    assert added["intent"] == "add_to_list"
    assert "Nike Air Force 1 Low (any color and size)" in added["reply"]


def test_save_the_second_one_to_likes(client, db, signed_in):
    first = _ask(client, "sneakers")
    second = first["context"]["last_ids"][1]

    saved = _ask(client, "save the second one", first["context"])

    assert saved["intent"] == "like"
    assert db.execute("SELECT 1 FROM user_product_likes WHERE user_id = %s AND product_id = %s",
                      (signed_in["user_id"], second)).fetchone()


def test_compare_the_first_two(client, db):
    first = _ask(client, "sneakers")
    ids = first["context"]["last_ids"][:2]

    compared = _ask(client, "compare the first two", first["context"])

    assert compared["intent"] == "compare"
    assert {c["product"]["product_id"] for c in compared["best_matches"]} == set(ids)
    assert compared["links"][0]["href"] == f"/compare?ids={ids[0]},{ids[1]}"
    assert compared["reply"]
    assert {item["product_id"] for item in compared["comparison"]} == set(ids)
    assert all(len(item["pros"]) <= 2 and len(item["cons"]) <= 2 for item in compared["comparison"])


def test_compare_by_list_number(client, db):
    first = _ask(client, "sneakers")
    ids = first["context"]["last_ids"]

    for message, expected in (("compare 1 and 2", ids[:2]), ("compare #1 vs #3", [ids[0], ids[2]])):
        compared = _ask(client, message, first["context"])
        assert compared["intent"] == "compare"
        assert {item["product_id"] for item in compared["comparison"]} == set(expected)


def test_compare_needs_two_products(client, db):
    assert _ask(client, "compare")["reply"].startswith("Which products should I compare?")


def test_wanting_something_is_not_a_like(client, db):
    assert _ask(client, "I would like running shoes")["intent"] == "find"


def test_compare_all_three_after_comparing_two(client, db):
    first = _ask(client, "sneakers")
    three = first["context"]["last_ids"][:3]
    two = _ask(client, "compare the first 2", first["context"])

    all_three = _ask(client, "actually compare all 3", two["context"])

    assert {c["product"]["product_id"] for c in all_three["best_matches"]} == set(three)


def test_stock_answers_name_the_store_and_carry_the_stock_box(client, db):
    shoe = _shoe(db)
    db.execute("UPDATE variant_stock vs SET quantity = 0 FROM product_variants v"
               " WHERE v.variant_id = vs.variant_id AND v.product_id = %s AND vs.store_id = 1", (shoe,))
    store = db.execute("SELECT name FROM stores WHERE store_id = 1").fetchone()["name"]

    answer = _ask(client, "is the Nike Air Force 1 Low in stock?")
    assert answer["intent"] == "info_stock"
    assert f"out of stock at {store}" in answer["reply"]
    assert answer["stock_product_id"] == shoe

    where = _ask(client, "where are they in stock?", answer["context"])
    assert where["intent"] == "info_stock" and where["stock_product_id"] == shoe


def test_follow_ups_are_three_different_features(client, db):
    first = _ask(client, "sneakers")
    assert "Compare the first two" in first["suggestions"]

    stock = _ask(client, "is the second one in stock?", first["context"])
    chips = stock["suggestions"]
    assert len(chips) == 3 and len(set(chips)) == 3
    assert not {"What's the rating?", "Is it in stock?"} & set(chips)
    compare_chip = next(chip for chip in chips if chip.startswith("Compare it with"))
    via_chip = _ask(client, compare_chip, stock["context"])
    assert via_chip["intent"] == "compare" and len(via_chip["best_matches"]) == 2

    compared = _ask(client, "compare the first two", first["context"])
    if compared["comparison"] and compared["comparison"][0]["best"]:
        best = compared["comparison"][0]["product_id"]
        reviews = _ask(client, "What do reviews say about the best pick?", compared["context"])
        assert reviews["best_matches"][0]["product"]["product_id"] == best


def test_does_this_store_sell_a_brand_even_misspelled(client, db):
    for message in [
        "Does this store sell SheaMoisture products?",
        "Does this store sell SheaMositure Products?",
        "Does this store sell Shea Mositure Products?",
        "do you carry shea moisture",
    ]:
        answer = _ask(client, message)
        assert answer["intent"] == "find", message
        assert answer["context"]["search"]["brands"] == ["SheaMoisture"], message
        assert answer["reply"].startswith("Yes, MCCS Main Exchange carries SheaMoisture"), message
        assert answer["best_matches"]
        assert all(card["product"]["brand"] == "SheaMoisture" for card in answer["best_matches"])


def test_misspelled_brand_in_a_search(client, db):
    answer = _ask(client, "timberlnd boots")
    assert answer["context"]["search"]["brands"] == ["Timberland"]
    assert answer["reply"].startswith("Here are")


def test_brand_question_with_nothing_in_the_store(client, db):
    # Store 2 doesn't carry every brand; asking about one it lacks says so
    lacking = db.execute(
        """SELECT p.brand FROM products p
            WHERE p.brand IS NOT NULL AND length(p.brand) >= 6
              AND NOT EXISTS (SELECT 1 FROM inventory i WHERE i.product_id = p.product_id
                                AND i.store_id = 2 AND i.status = 'active')
            LIMIT 1"""
    ).fetchone()
    if lacking is None:
        return
    answer = _ask(client, f"does this store sell {lacking['brand']}", store_id=2)
    assert answer["intent"] == "find"
