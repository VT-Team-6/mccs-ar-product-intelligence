"""POST /api/recommendations: the bridge between the app and the ranking engine (8.15).

The app sends what the shopper is looking at and/or typed, plus what matters to
them right now. The backend adds their saved ranking and liked products, asks
the engine, and returns each result with the product details the screen needs.
"""

import logging

import psycopg
from fastapi import APIRouter, Depends, HTTPException, Query, status
from psycopg import sql

import auth
import preferences
import store_selection
from database import get_connection
from ranking import get_engine, types_named_in
from schemas import RecommendationRequest, RecommendationResponse
from routers.products import product_select
from search_understanding import understand

router = APIRouter(prefix="/api/recommendations", tags=["recommendations"])
logger = logging.getLogger(__name__)


def _log_impressions(user_id: int, best: list, for_you: dict | None, signals: dict) -> None:
    """Saves the cards shown, with their for-you signals, for learning to rank (task 9).

    Cards with no signals (a product they already liked, or a shopper with no
    saved ranking or likes) are skipped. Never blocks the recommendations.
    """
    shown = [("best", card["product"]["product_id"]) for card in best]
    if for_you:
        shown.append(("for_you", for_you["product"]["product_id"]))
    rows = [(user_id, pid, slot, *signals[pid]) for slot, pid in shown if pid in signals]
    if not rows:
        return
    try:
        with get_connection() as conn, conn.cursor() as cursor:
            cursor.executemany(
                """
                INSERT INTO recommendation_impressions
                    (user_id, product_id, slot, similarity, preference, likes)
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                rows,
            )
    except psycopg.Error:
        logger.exception("Could not log recommendation impressions")


@router.post("", response_model=RecommendationResponse)
def recommend(
    body: RecommendationRequest,
    store_id: int | None = Query(
        default=None,
        description="Prices each card at this store; a query parameter, not a body field.",
    ),
    user=Depends(auth.optional_user),
):
    """Recommendations for the shopper's store (task 39): only products that store
    sells (active), priced at that store, in-stock ones first. Without a store,
    the whole catalog at its average price. The store also sets the price shown
    on each card via store_inventory."""
    try:
        return build_recommendations(
            product_id=body.product_id,
            text=body.text,
            ranking=body.ranking.model_dump(),
            user_id=user["user_id"] if user is not None else None,
            store_id=store_id,
        )
    except KeyError:
        raise HTTPException(status.HTTP_404_NOT_FOUND, f"Product {body.product_id} not found")
    except RuntimeError as error:  # no products in the catalog yet
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, str(error))


def build_recommendations(
    product_id: int | None,
    text: str | None,
    ranking: dict,
    user_id: int | None,
    store_id: int | None,
    exclude_ids: list[int] | None = None,
) -> dict:
    """The recommendation response, for this route and Ask Chesty.

    exclude_ids leaves products out (Chesty's "show me more"). Raises KeyError
    for an unknown product and RuntimeError when there are no products.
    """
    saved_ranks = None
    liked_ids = []
    with get_connection() as conn:
        resolved = store_selection.resolve_store_id(conn, user_id, store_id)
        if user_id is not None:
            saved_ranks = preferences.get_preferences(conn, user_id)
            liked_ids = [
                row["product_id"]
                for row in conn.execute(
                    "SELECT DISTINCT product_id FROM user_product_likes WHERE user_id = %s",
                    (user_id,),
                ).fetchall()
            ]
        # What the shopper's store sells right now, at its own prices
        store_stock = None
        if resolved is not None:
            store_stock = {
                row["product_id"]: {"price": row["price"], "in_stock": row["in_stock"]}
                for row in conn.execute(
                    """
                    SELECT product_id, price, quantity > 0 AS in_stock
                    FROM inventory
                    WHERE store_id = %s AND status = 'active'
                    """,
                    (resolved,),
                ).fetchall()
            }

        # Each product's colors/sizes, so "blue" or "size 10" can be matched: at a
        # store, the ones it sells (not discontinued) and whether each is in stock
        options: dict[int, list[dict]] = {}
        if resolved is not None:
            option_rows = conn.execute(
                """
                SELECT v.product_id, v.color, v.size, COALESCE(vs.quantity, 0) > 0 AS in_stock
                  FROM product_variants v
                  LEFT JOIN variant_stock vs ON vs.variant_id = v.variant_id AND vs.store_id = %s
                 WHERE COALESCE(vs.status, 'active') = 'active'
                   -- Another store's own colors/sizes aren't offered here
                   AND (v.store_id IS NULL OR v.store_id = %s)
                 ORDER BY v.product_id, v.color_order, v.size_order
                """,
                (resolved, resolved),
            ).fetchall()
        else:
            option_rows = conn.execute(
                "SELECT product_id, color, size, TRUE AS in_stock FROM product_variants"
                " WHERE store_id IS NULL ORDER BY product_id, color_order, size_order"
            ).fetchall()
        for row in option_rows:
            options.setdefault(row["product_id"], []).append(
                {"color": row["color"], "size": row["size"], "in_stock": row["in_stock"]}
            )

    engine = get_engine()
    result = engine.recommend(
        product_id=product_id,
        text=text,
        now_ranks=ranking,
        saved_ranks=saved_ranks,
        liked_ids=liked_ids,
        store_stock=store_stock,
        options=options,
        exclude_ids=exclude_ids,
    )

    # The engine returns product ids; add the details each card shows
    cards = result["best_matches"] + ([result["for_you"]] if result["for_you"] else [])
    with get_connection() as conn:
        rows = conn.execute(
            product_select(resolved) + sql.SQL("""
                WHERE p.product_id = ANY(%s)
                AND p.deleted_at IS NULL
            """),
            ([card["product_id"] for card in cards],),
        ).fetchall()
    products = {row["product_id"]: row for row in rows}

    # A card that matched a color shows that color's first photo
    color_photos = {}
    colored = [(c["product_id"], c["color"]) for c in cards if c.get("color")]
    if colored:
        with get_connection() as conn:
            for row in conn.execute(
                """
                SELECT DISTINCT ON (product_id, lower(color)) product_id, lower(color) AS color, image_url
                  FROM product_images
                 WHERE (product_id, lower(color)) IN (SELECT * FROM unnest(%s::int[], %s::text[]))
                 ORDER BY product_id, lower(color), image_id
                """,
                ([pid for pid, _ in colored], [color.lower() for _, color in colored]),
            ).fetchall():
                color_photos[(row["product_id"], row["color"])] = row["image_url"]

    def with_product(card):
        product = products.get(card["product_id"])
        if product is None:  # deleted since the engine was last rebuilt
            return None
        photo = color_photos.get((card["product_id"], (card.get("color") or "").lower()))
        if photo:
            product = {**product, "image_url": photo}
        return {
            "product": product,
            "score": card["score"],
            "reasons": card["reasons"],
            "color": card.get("color"),
            "size": card.get("size"),
        }

    best = [c for c in (with_product(card) for card in result["best_matches"]) if c]
    for_you = with_product(result["for_you"]) if result["for_you"] else None
    if user_id is not None:
        _log_impressions(user_id, best, for_you, result.get("signals", {}))

    # How the text was read, so the shopper can see the limits the results follow
    color_names = sorted({o["color"] for os in options.values() for o in os if o.get("color")})
    understood = understand(text, engine.brands, types_named_in(text or "", set(engine.types)), color_names)
    return {"best_matches": best, "for_you": for_you, "understood": understood}