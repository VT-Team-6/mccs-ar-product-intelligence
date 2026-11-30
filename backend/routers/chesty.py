"""POST /api/chesty/message: one message to Ask Chesty and its answer.

The app sends the message and the conversation's context (from the previous
answer); Chesty replies with text, any products, suggestions to tap, and the
new context to send next time. See chesty.py for how messages are read.
"""

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, ConfigDict, Field, model_validator

from psycopg import sql

import auth
import chesty
import shopping_lists
import store_selection
import user_products
import variants
from database import get_connection
from ranking import get_engine
from routers.products import product_select
from routers.recommendations import build_recommendations
from schemas import Preferences, Recommendation, UnderstoodRequest
from services.product_analysis_cache import get_saved_analysis
from text_parsing import color_matches, size_matches

router = APIRouter(prefix="/api/chesty", tags=["chesty"])


class ChestySearch(BaseModel):
    """The search so far, built up over the conversation."""

    text: str = Field(default="", max_length=300)
    colors: list[str] = Field(default_factory=list, max_length=10)
    size: str | None = Field(default=None, max_length=20)
    fit: str | None = Field(default=None, max_length=10)
    brands: list[str] = Field(default_factory=list, max_length=10)
    min_price: float | None = None
    max_price: float | None = None


class ChestyContext(BaseModel):
    """What the app sends back each time, from the previous answer."""

    search: ChestySearch = Field(default_factory=ChestySearch)
    # Products shown for this search, so "show more" brings new ones
    shown_ids: list[int] = Field(default_factory=list, max_length=200)
    # Lowest and highest price shown, for "cheaper" and "pricier"
    cheapest: float | None = None
    priciest: float | None = None
    # The latest answer's products in order, for "the second one"
    last_ids: list[int] = Field(default_factory=list, max_length=10)
    # The product last asked about, for "it" / "this one"
    focus_id: int | None = None
    # "What matters most?", kept until changed or a new chat
    ranking: Preferences = Field(default_factory=Preferences)


class ChestyMessage(BaseModel):
    model_config = ConfigDict(extra="forbid")

    message: str = Field(default="", max_length=300)
    context: ChestyContext = Field(default_factory=ChestyContext)
    # Run the last search again (e.g. after changing "What matters most?")
    rerun: bool = False

    @model_validator(mode="after")
    def needs_a_message(self):
        if not self.rerun and not self.message.strip():
            raise ValueError("Send a message")
        return self


class ChestyRating(BaseModel):
    """A product's rating breakdown, for the stars-and-bars diagram."""

    average: float | None
    total: int
    # Reviews per star, "5" to "1"
    distribution: dict[str, int]


class ChestyLink(BaseModel):
    """A button under an answer that opens a screen: "View list", "See full comparison".
    href "sign-in" means show the sign-in prompt."""

    label: str
    href: str


class ChestyComparison(BaseModel):
    """One product in a comparison answer, drawn as a name with pros and cons."""

    product_id: int
    name: str
    best: bool = False
    pros: list[str] = Field(default_factory=list)
    cons: list[str] = Field(default_factory=list)


class ChestyAnswer(BaseModel):
    intent: str
    reply: str
    best_matches: list[Recommendation] = Field(default_factory=list)
    for_you: Recommendation | None = None
    understood: UnderstoodRequest | None = None
    suggestions: list[str] = Field(default_factory=list)
    # Whether "What matters most?" applies to this answer (it has products)
    can_rank: bool = False
    # Rating and review answers: the breakdown to draw
    rating: ChestyRating | None = None
    links: list[ChestyLink] = Field(default_factory=list)
    # Compare answers: each product's pros and cons, the best pick first
    comparison: list[ChestyComparison] = Field(default_factory=list)
    # Stock answers: the product whose stock at the shopper's store and the
    # nearest other store to show
    stock_product_id: int | None = None
    context: ChestyContext


def _store_name(store_id: int | None, user_id: int | None) -> str | None:
    """The shopper's store: the one asked about, else their saved one."""
    with get_connection() as conn:
        resolved = store_selection.resolve_store_id(conn, user_id, store_id)
        if resolved is None:
            return None
        row = conn.execute("SELECT name FROM stores WHERE store_id = %s", (resolved,)).fetchone()
    return row["name"] if row else None


def _brand_names(search: dict) -> str:
    """"SheaMoisture", or "Nike and Adidas"."""
    return " and ".join(search.get("brands") or []) or "that"


def _store_colors() -> list[str]:
    with get_connection() as conn:
        return [
            row["color"]
            for row in conn.execute(
                "SELECT DISTINCT color FROM product_variants WHERE color IS NOT NULL"
            ).fetchall()
        ]


def _price(card: dict) -> float | None:
    stock = card["product"].get("store_inventory") or {}
    return float(stock["price"]) if stock.get("price") is not None else None


@router.post("/message", response_model=ChestyAnswer)
def message(
    body: ChestyMessage,
    store_id: int | None = Query(default=None, description="The shopper's store, as for recommendations."),
    user=Depends(auth.optional_user),
) -> dict:
    """Ask Chesty something. Small talk and off-topic messages get a reply and
    suggestions; shopping messages get recommendations from the engine."""
    user_id = user["user_id"] if user is not None else None
    context = body.context.model_dump()
    ranking = context["ranking"]

    if body.rerun:
        intent, search = "rerun", context["search"]
    else:
        intent, search = chesty.understand_message(body.message, context, _store_colors())
    # "Does this store sell SheaMoisture?" is answered yes or no, then with its products
    asks_carry = bool(search.pop("_asks_carry", False))

    if intent.startswith("action:"):
        return _do_action(intent.removeprefix("action:"), search, context, user_id, store_id)

    if intent.startswith("info:"):
        return _answer_question(intent.removeprefix("info:"), search, context, user_id, store_id)

    if intent in chesty._SMALL_TALK_REPLIES or intent in ("off_topic", "not_carried"):
        if intent == "reset":
            context = {**ChestyContext().model_dump(), "ranking": ranking}
        reply = chesty._SMALL_TALK_REPLIES.get(intent) or (
            chesty._OFF_TOPIC if intent == "off_topic" else chesty._NOT_CARRIED
        )
        has_search = bool(chesty.compose(context["search"]))
        return {
            "intent": intent,
            "reply": reply,
            "suggestions": chesty.AFTER_RESULTS if has_search and intent == "thanks" else chesty.STARTERS,
            "context": context,
        }

    if not chesty.compose(search):
        return {
            "intent": intent,
            "reply": "What are you looking for? Tell me a product, a brand or what it's for.",
            "suggestions": chesty.STARTERS,
            "context": context,
        }

    exclude: list[int] = []
    tried = dict(search)
    if intent == "cheaper":
        if context["cheapest"] is None:
            return {
                "intent": intent,
                "reply": "Pick a store first, so I can compare prices there.",
                "context": context,
            }
        tried["max_price"] = round(context["cheapest"] - 0.01, 2)
        tried["min_price"] = None
    elif intent == "pricier":
        if context["priciest"] is None:
            return {
                "intent": intent,
                "reply": "Pick a store first, so I can compare prices there.",
                "context": context,
            }
        tried["min_price"] = round(context["priciest"] + 0.01, 2)
        tried["max_price"] = None
    elif intent == "more":
        exclude = context["shown_ids"]

    try:
        result = build_recommendations(
            product_id=None,
            text=chesty.compose(tried),
            ranking=ranking,
            user_id=user_id,
            store_id=store_id,
            exclude_ids=exclude,
        )
    except RuntimeError as error:  # no products in the catalog yet
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(error))

    best = result["best_matches"]
    if not best:
        # Nothing new: keep the last search and say why
        reply = {
            "more": f"That's everything I found for {chesty._describe(search)}.",
            "cheaper": f"Those are the cheapest {chesty._describe(search)} I could find.",
            "pricier": f"Those are the priciest {chesty._describe(search)} I could find.",
        }.get(intent, f"I couldn't find any {chesty._describe(tried)}. Try fewer details?")
        if asks_carry:
            reply = f"Sorry, {_store_name(store_id, user_id) or 'this store'} doesn't carry {_brand_names(tried)} right now."
        loosen = [
            label for label, on in (
                ("Any color", tried.get("colors")),
                ("Any size", tried.get("size")),
                ("Any price", tried.get("max_price") is not None or tried.get("min_price") is not None),
                ("Any brand", tried.get("brands")),
            ) if on
        ]
        if intent in ("find", "refine", "rerun"):
            context["search"] = tried
        return {
            "intent": intent,
            "reply": reply,
            "suggestions": (loosen + ["Start over"]) if intent in ("find", "refine") else ["Start over"],
            "understood": result.get("understood"),
            "context": context,
        }

    ids = [card["product"]["product_id"] for card in best]
    prices = [p for p in (_price(card) for card in best) if p is not None]
    context["search"] = tried
    for_you = result.get("for_you") if intent != "more" else None
    context["last_ids"] = ids + ([for_you["product"]["product_id"]] if for_you else [])
    context["focus_id"] = None
    context["shown_ids"] = (context["shown_ids"] + ids) if intent == "more" else ids
    if prices:
        context["cheapest"], context["priciest"] = min(prices), max(prices)

    picks = "my top pick" if len(best) == 1 else "my top picks"
    reply = {
        "more": "Here are a few more.",
        "cheaper": f"Here are some cheaper ones, under ${tried['max_price']:g}." if tried.get("max_price") else "",
        "pricier": "Here are some higher-end ones.",
        "rerun": "Here they are, ranked by what matters most to you.",
    }.get(intent) or f"Here are {picks} for {chesty._describe(tried)}."
    if intent == "refine":
        reply = f"Here are {picks} for {chesty._describe(tried)}."
    if asks_carry:
        reply = (f"Yes, {_store_name(store_id, user_id) or 'this store'} carries {_brand_names(tried)}. "
                 f"Here are {picks}.")

    return {
        "intent": intent,
        "reply": reply,
        "best_matches": best,
        "for_you": for_you,
        "understood": result.get("understood"),
        "suggestions": _after_results(len(best)),
        "can_rank": True,
        "context": context,
    }


# --- questions about one product ---------------------------------------------

# One follow-up per feature, so the 3 chips under an answer are different
# things to try. A reviews answer shows the rating too, so they're one feature.
_FEATURE_CHIPS = {
    "reviews": "What do reviews say?",
    "stock": "Is it in stock?",
    "sizes": "What sizes do you have?",
    "price": "How much is it?",
    "list": "Add it to my shopping list",
    "like": "Save it to my Likes",
}
# What each answer already covers, and the features to suggest next, best first
_NEXT = {
    "info_stock": (["stock"], ["reviews", "sizes", "compare", "list", "like"]),
    "info_rating": (["reviews"], ["compare", "list", "stock", "like"]),
    "info_reviews": (["reviews"], ["compare", "list", "stock", "like"]),
    "info_sizes": (["sizes"], ["stock", "reviews", "list", "compare"]),
    "info_price": (["price"], ["reviews", "compare", "list", "stock"]),
    "info_details": (["reviews", "price"], ["stock", "sizes", "compare", "list"]),
    "like": (["like"], ["list", "reviews", "compare", "stock"]),
    "add_to_list": (["list"], ["like", "reviews", "compare", "stock"]),
}
_ORDINAL_WORDS = ["first", "second", "third"]


def _compare_chip(context: dict, product_id: int | None) -> str | None:
    """ "Compare it with the first one", when another product from the search is there."""
    last = list(dict.fromkeys(context.get("last_ids") or []))[:3]
    others = [n for n, pid in enumerate(last) if pid != product_id]
    if product_id is None or not others or len(last) < 2:
        return None
    return f"Compare it with the {_ORDINAL_WORDS[others[0]]} one"


def _follow_ups(answer: str, context: dict, product_id: int | None, has_options: bool) -> list[str]:
    """3 different next steps for an answer about one product, showing off other
    features: reviews, stock, sizes, compare, shopping list, Likes."""
    covered, order = _NEXT.get(answer, ([], ["reviews", "stock", "list"]))
    chips = []
    for feature in order:
        if feature in covered or (feature == "sizes" and not has_options):
            continue
        chip = _compare_chip(context, product_id) if feature == "compare" else _FEATURE_CHIPS[feature]
        if chip:
            chips.append(chip)
        if len(chips) == 3:
            break
    return chips


def _after_results(count: int) -> list[str]:
    """Under a set of results: compare them, look closer at the top one, or narrow the search."""
    if count >= 2:
        return ["Compare the first two", "What do reviews say about the first one?", "Show cheaper ones"]
    return ["What do reviews say about it?", "Add it to my shopping list", "Show more"]



def _money(value) -> str:
    return f"${float(value):.2f}"


def _answer_question(kind: str, asked: dict, context: dict, user_id: int | None, store_id: int | None) -> dict:
    """Answers "what's the rating?", "is it in stock?", "what sizes?", "what do
    reviews say?", "how much?" or "tell me about it" for one product, with its card."""
    product_id = asked.get("_product_id")
    if product_id is None:
        return {
            "intent": f"info_{kind}",
            "reply": "Which product do you mean? Ask me to find something first, or say its name, "
                     "like \"the rating of the Nike Air Force 1\".",
            "suggestions": chesty.STARTERS if not context["last_ids"] else [],
            "context": context,
        }

    with get_connection() as conn:
        resolved = store_selection.resolve_store_id(conn, user_id, store_id)
        product = conn.execute(
            product_select(resolved) + sql.SQL(" WHERE p.product_id = %s AND p.deleted_at IS NULL"),
            (product_id,),
        ).fetchone()
        if product is None:
            return {"intent": f"info_{kind}", "reply": "Sorry, I can't find that product anymore.", "context": context}
        rows = [
            v for v in variants.list_variants(conn, product_id, resolved)
            if v.get("store_status", "active") == "active"
        ]
        stats = conn.execute(
            "SELECT average_rating, review_count FROM product_review_stats WHERE product_id = %s", (product_id,)
        ).fetchone()
        # Reviews per star, straight from the reviews (no AI needed)
        per_star = {
            str(row["star"]): row["n"]
            for row in conn.execute(
                "SELECT round(rating)::int AS star, count(*)::int AS n FROM reviews"
                " WHERE product_id = %s AND rating IS NOT NULL GROUP BY 1",
                (product_id,),
            ).fetchall()
        }

    name = product["name"]
    stock = product.get("store_inventory")
    wanted_colors = set(asked.get("_color") or [])
    wanted_size = asked.get("_size")
    matching = [
        v for v in rows
        if (not wanted_colors or color_matches(v.get("color"), wanted_colors))
        and (not wanted_size or size_matches(v.get("size"), wanted_size))
    ]
    in_stock = [v for v in matching if v.get("in_stock")]
    option_text = " ".join(
        p for p in [", ".join(c.replace("+", "/") for c in sorted(wanted_colors)),
                    f"size {wanted_size}" if wanted_size else ""] if p
    )

    if kind == "rating":
        if stats and stats["review_count"]:
            reply = f"{name} is rated {float(stats['average_rating']):.1f} out of 5 from {stats['review_count']} reviews."
        else:
            reply = f"{name} doesn't have any reviews yet."
    elif kind == "reviews":
        analysis = get_saved_analysis(product_id)
        if analysis.get("summary"):
            reply = analysis["summary"]
            pros, cons = analysis.get("pros") or [], analysis.get("cons") or []
            if pros:
                reply += f" People like: {', '.join(pros[:3])}."
            if cons:
                reply += f" Some mention: {', '.join(cons[:2])}."
        else:
            engine = get_engine()
            stars = engine.aspect_stars[engine.index[product_id]] if product_id in engine.index else []
            aspects = [f"{label} {value:.1f}/5" for label, value in zip(("quality", "durability", "comfort"), stars)
                       if value == value]  # skips missing (NaN) aspects
            if aspects:
                reply = f"Reviewers rate {name} on {', '.join(aspects)}."
            elif stats and stats["review_count"]:
                reply = f"{name} is rated {float(stats['average_rating']):.1f} out of 5 from {stats['review_count']} reviews."
            else:
                reply = f"{name} doesn't have any reviews yet."
    elif kind == "stock":
        with get_connection() as conn:
            here = conn.execute("SELECT name FROM stores WHERE store_id = %s", (resolved,)).fetchone() if resolved else None
            elsewhere = conn.execute(
                "SELECT count(*)::int AS n FROM inventory WHERE product_id = %s AND status = 'active'"
                " AND quantity > 0 AND store_id IS DISTINCT FROM %s",
                (product_id, resolved),
            ).fetchone()["n"]
        at = f"at {here['name']}" if here else "at your store"
        others = (f" It's in stock at {elsewhere} other store{'s' if elsewhere != 1 else ''}, shown below."
                  if elsewhere else " No other stores have it in stock right now.")
        if resolved is None:
            reply = "Pick a store first, so I can check what's in stock there."
        elif not stock:
            reply = f"{name} isn't sold {at}." + others
        elif option_text and not matching:
            reply = f"{name} doesn't come in {option_text}."
        elif option_text:
            reply = (f"Yes, {name} in {option_text} is in stock {at}." if in_stock
                     else f"{name} in {option_text} is out of stock {at} right now." + others)
        else:
            reply = (f"Yes, {name} is in stock {at}." if stock.get("in_stock")
                     else f"{name} is out of stock {at} right now." + others)
    elif kind == "sizes":
        colors = list(dict.fromkeys(v["color"] for v in rows if v.get("color")))
        sizes = list(dict.fromkeys(v["size"] for v in (matching or rows) if v.get("size")))
        sizes_in = list(dict.fromkeys(v["size"] for v in (matching or rows) if v.get("size") and v.get("in_stock")))
        parts = []
        if colors:
            parts.append(f"It comes in {', '.join(colors)}.")
        if sizes:
            which = f" in {', '.join(c.replace('+', '/') for c in sorted(wanted_colors))}" if wanted_colors else ""
            if resolved is not None:
                parts.append(f"Sizes in stock{which}: {', '.join(sizes_in)}." if sizes_in
                             else f"No sizes{which} are in stock at your store right now.")
            else:
                parts.append(f"Sizes{which}: {', '.join(sizes)}.")
        reply = " ".join(parts) or f"{name} only comes in one option."
    elif kind == "price":
        prices = sorted({float(v["price"]) for v in (matching or rows) if v.get("price") is not None})
        if not stock or not prices:
            reply = "Pick a store first, so I can check prices there." if resolved is None else f"{name} isn't sold at your store."
        elif len(prices) == 1:
            reply = f"{name}{' in ' + option_text if option_text else ''} is {_money(prices[0])} at your store."
        else:
            reply = f"{name} is {_money(prices[0])} to {_money(prices[-1])} at your store, depending on the option."
    else:  # details
        bits = [product.get("description") or ""]
        if stats and stats["review_count"]:
            bits.append(f"It's rated {float(stats['average_rating']):.1f} out of 5.")
        if stock and stock.get("price") is not None:
            bits.append(f"It's {_money(stock['price'])} at your store.")
        reply = " ".join(b for b in bits if b).strip() or f"Here's {name}."

    context["focus_id"] = product_id
    card = {
        "product": product,
        "score": 0.0,
        "reasons": [],
        "color": (in_stock or matching or [{}])[0].get("color") if wanted_colors else None,
        "size": wanted_size,
    }
    has_options = any(v.get("color") or v.get("size") for v in rows)
    follow_ups = _follow_ups(f"info_{kind}", context, product_id, has_options)
    rating = None
    if kind in ("rating", "reviews") and stats and stats["review_count"]:
        rating = {
            "average": float(stats["average_rating"]),
            "total": stats["review_count"],
            "distribution": {str(star): per_star.get(str(star), 0) for star in range(5, 0, -1)},
        }
    return {
        "intent": f"info_{kind}",
        "reply": reply,
        "rating": rating,
        "stock_product_id": product_id if kind == "stock" else None,
        "best_matches": [card],
        "suggestions": follow_ups,
        "context": context,
    }


# --- actions -----------------------------------------------------------------

_SIGN_IN = [{"label": "Sign in", "href": "sign-in"}]


def _variant_for(rows: list[dict], colors: set[str], size: str | None) -> tuple[dict | None, list[dict]]:
    """The exact variant for a color and/or size, and the ones that match."""
    matching = [
        v for v in rows
        if (not colors or color_matches(v.get("color"), colors))
        and (not size or size_matches(v.get("size"), size))
    ]
    exact = matching[0] if len(matching) == 1 or (colors and size and matching) else None
    return exact, matching


def _do_action(kind: str, asked: dict, context: dict, user_id: int | None, store_id: int | None) -> dict:
    if kind == "compare":
        return _compare(asked.get("_product_ids") or [], context, store_id, user_id)

    product_id = asked.get("_product_id")
    verb = "save to your Likes" if kind == "like" else "add to your shopping list"
    if product_id is None:
        return {
            "intent": kind,
            "reply": f"Which product should I {verb}? Ask me to find something first, or say its name.",
            "context": context,
        }
    if user_id is None:
        return {
            "intent": kind,
            "reply": f"Sign in so I can {verb}.",
            "links": _SIGN_IN,
            "context": context,
        }

    colors = set(asked.get("_color") or [])
    size = asked.get("_size")
    with get_connection() as conn:
        resolved = store_selection.resolve_store_id(conn, user_id, store_id)
        product = conn.execute(
            product_select(resolved) + sql.SQL(" WHERE p.product_id = %s AND p.deleted_at IS NULL"), (product_id,)
        ).fetchone()
        if product is None:
            return {"intent": kind, "reply": "Sorry, I can't find that product anymore.", "context": context}
        rows = [v for v in variants.list_variants(conn, product_id, resolved)
                if v.get("store_status", "active") == "active"]
        exact, matching = _variant_for(rows, colors, size)
        name = product["name"]
        card = {"product": product, "score": 0.0, "reasons": [],
                "color": (exact or (matching[0] if matching and colors else {}) or {}).get("color"), "size": size}

        if (colors or size) and not matching:
            asked_for = " ".join(p for p in [", ".join(c.replace("+", "/") for c in sorted(colors)),
                                             f"size {size}" if size else ""] if p)
            return {"intent": kind, "reply": f"{name} doesn't come in {asked_for}.",
                    "best_matches": [card], "suggestions": ["What sizes do you have?"], "context": context}

        if kind == "like":
            color = (exact or (matching[0] if colors and matching else None) or {}).get("color")
            user_products.set_liked(conn, user_id, product_id, True, resolved, color)
            context["focus_id"] = product_id
            return {
                "intent": "like",
                "reply": f"Saved {name}{' in ' + color if color else ''} to your Likes.",
                "best_matches": [card],
                "suggestions": _follow_ups("like", context, product_id, bool(rows and (rows[0].get("color") or rows[0].get("size")))),
                "links": [{"label": "View Likes", "href": "/products"}],
                "context": context,
            }

        # Shopping list: a size with several colors needs the color first
        sizes = {v.get("size") for v in rows if v.get("size")}
        has_colors = any(v.get("color") for v in rows)
        if size and not colors and has_colors and len({v.get("color") for v in matching}) > 1:
            options = list(dict.fromkeys(v["color"] for v in matching))
            context["focus_id"] = product_id
            return {
                "intent": "add_to_list",
                "reply": f"Which color would you like in size {size}? It comes in {', '.join(options)}.",
                "best_matches": [card],
                "suggestions": [f"Add {c.lower()} size {size}" for c in options[:3]],
                "context": context,
            }
        variant_id = exact["variant_id"] if exact and (size or not sizes) else None
        color = None if variant_id else (exact or (matching[0] if colors and matching else None) or {}).get("color")
        quantity = asked.get("_quantity") or 1

        target = conn.execute(
            "SELECT shopping_list_id, name FROM shopping_lists WHERE user_id = %s"
            " ORDER BY is_active DESC, updated_at DESC LIMIT 1",
            (user_id,),
        ).fetchone()
        if target is None:
            target = shopping_lists.create_list(conn, user_id, "Shopping List")
        try:
            updated = shopping_lists.add_item(
                conn, user_id, target["shopping_list_id"], product_id, variant_id, color, quantity
            )
        except shopping_lists.ShoppingListError as error:
            return {"intent": "add_to_list", "reply": f"Sorry, I couldn't add it: {error}.", "context": context}

    what = ", ".join(p for p in [
        (exact or {}).get("color") if variant_id else color,
        f"size {size}" if size else "",
    ] if p)
    if not what and (sizes or has_colors):
        what = "any color and size" if has_colors and sizes else ("any size" if sizes else "any color")
    count = f"{quantity} × " if quantity > 1 else ""
    context["focus_id"] = product_id
    return {
        "intent": "add_to_list",
        "reply": f"Added {count}{name}{f' ({what})' if what else ''} to {updated['name']}.",
        "best_matches": [card],
        "suggestions": _follow_ups("add_to_list", context, product_id, bool(sizes or has_colors)),
        "links": [{"label": "View list", "href": "/products/shopping-list"}],
        "context": context,
    }


def _compare(product_ids: list[int], context: dict, store_id: int | None, user_id: int | None) -> dict:
    """Compares 2 to 4 products in the chat: the best pick for the shopper, and each one's top pro and con."""
    if len(product_ids) < 2:
        return {
            "intent": "compare",
            "reply": "Which products should I compare? Try \"compare the first two\" after a search.",
            "context": context,
        }
    engine = get_engine()
    product_ids = [pid for pid in product_ids if pid in engine.index][:4]
    with get_connection() as conn:
        resolved = store_selection.resolve_store_id(conn, user_id, store_id)
        rows = {
            row["product_id"]: row
            for row in conn.execute(
                product_select(resolved) + sql.SQL(" WHERE p.product_id = ANY(%s) AND p.deleted_at IS NULL"),
                (product_ids,),
            ).fetchall()
        }
    product_ids = [pid for pid in product_ids if pid in rows]
    if len({rows[pid]["category"] for pid in product_ids}) > 1:
        return {"intent": "compare", "reply": "I can only compare products of the same kind.", "context": context}
    if len(product_ids) < 2:
        return {"intent": "compare", "reply": "Sorry, I can't find those products anymore.", "context": context}

    ranking = context.get("ranking") or {}
    comparison = engine.compare(
        product_ids=product_ids,
        text=chesty.compose(context["search"]) or None,
        ranks=ranking if any(ranking.values()) else None,
    )
    best = comparison.get("best_for_you")
    ordered = ([best] if best is not None else []) + [pid for pid in product_ids if pid != best]
    by_id = {item["product_id"]: item for item in comparison["products"]}
    breakdown = [
        {
            "product_id": pid,
            "name": rows[pid]["name"],
            "best": pid == best,
            "pros": by_id.get(pid, {}).get("pros", [])[:2],
            "cons": by_id.get(pid, {}).get("cons", [])[:2],
        }
        for pid in ordered
    ]
    if best is not None:
        reply = f"For what you asked, I'd go with {rows[best]['name']}. Here's how they compare:"
    elif any(item["pros"] or item["cons"] for item in breakdown):
        reply = "Here's how they compare:"
    else:
        reply = "They're very close. Open the full comparison to see them side by side."
    cards = [{"product": rows[pid], "score": 0.0, "reasons": [], "color": None, "size": None} for pid in ordered]
    # last_ids stays the search's products, so "compare all 3" still means all 3
    # "the best pick" now means that product, for the follow-ups
    if best is not None:
        context["focus_id"] = best
    return {
        "intent": "compare",
        "reply": reply,
        "comparison": breakdown,
        "suggestions": (
            ["Add the best pick to my list", "What do reviews say about the best pick?", "Save the best pick to my Likes"]
            if best is not None else ["Show cheaper ones", "Show more"]
        ),
        "best_matches": cards,
        "links": [{"label": "See full comparison", "href": f"/compare?ids={','.join(map(str, product_ids))}"}],
        "context": context,
    }
