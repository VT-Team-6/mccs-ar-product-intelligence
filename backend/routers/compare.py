"""Product comparison using the recommendation engine."""

from fastapi import APIRouter, Depends, HTTPException
from psycopg import sql
from pydantic import BaseModel, field_validator, model_validator

import auth
import store_selection
from color_view import apply_option, option_for
from database import get_connection
from ranking import get_engine
from routers.products import product_select

router = APIRouter(prefix="/api/compare", tags=["compare"])


class ComparisonRequest(BaseModel):
    product_ids: list[int]
    text: str | None = None
    ranks: dict[str, int] | None = None
    # The color (shoes) or size (coffee) of each product, in the same order,
    # e.g. the liked Black one; empty or missing means its main photo and price.
    # The same product can be picked twice in two colors/sizes (White vs Black).
    colors: list[str | None] | None = None
    sizes: list[str | None] | None = None

    @field_validator("product_ids")
    @classmethod
    def validate_ids(cls, ids: list[int]) -> list[int]:
        if not 2 <= len(ids) <= 4:
            raise ValueError("Select between 2 and 4 products.")
        if any(isinstance(pid, bool) or pid <= 0 for pid in ids):
            raise ValueError("Product IDs must be positive.")
        return ids

    def picks(self) -> list[tuple[int, str | None, str | None]]:
        """(product, color, size) for each pick, in order."""
        colors, sizes = self.colors or [], self.sizes or []
        return [
            (pid, (colors[i] if i < len(colors) else None) or None, (sizes[i] if i < len(sizes) else None) or None)
            for i, pid in enumerate(self.product_ids)
        ]

    @model_validator(mode="after")
    def no_repeats(self):
        seen = {(pid, (c or "").lower(), (z or "").lower()) for pid, c, z in self.picks()}
        if len(seen) != len(self.product_ids):
            raise ValueError("Products cannot be selected twice.")
        return self


@router.post("")
def get_comparison(
    body: ComparisonRequest,
    store_id: int | None = None,
    user=Depends(auth.require_authenticated_user),
):
    product_ids = list(dict.fromkeys(body.product_ids))

    # Product details priced at the shopper's chosen store, plus review counts
    with get_connection() as conn:
        store_id = store_selection.resolve_store_id(conn, user["user_id"], store_id)
        rows = conn.execute(
            product_select(store_id)
            + sql.SQL(" WHERE p.product_id = ANY(%s) AND p.deleted_at IS NULL"),
            (product_ids,),
        ).fetchall()
        review_counts = {
            r["product_id"]: r["review_count"]
            for r in conn.execute(
                "SELECT product_id, review_count FROM product_review_stats WHERE product_id = ANY(%s)",
                (product_ids,),
            ).fetchall()
        }
        products_by_id = {row["product_id"]: row for row in rows}

        # Comparing coffee with shoes means nothing, so every product must share a category
        if len({row["category"] for row in rows}) > 1:
            raise HTTPException(status_code=400, detail="You can only compare products in the same category.")

        # Products that still exist and that the engine knows about
        engine = get_engine()
        valid_ids = [pid for pid in product_ids if pid in products_by_id and pid in engine.index]
        missing = [pid for pid in product_ids if pid not in valid_ids]

        # Each pick in the color/size the shopper picked: its photo, price and stock
        picks = []
        for pid, color, size in body.picks():
            if pid not in valid_ids:
                continue
            color, size = option_for(products_by_id[pid]["category"], color, size)
            picks.append((pid, color, size, apply_option(conn, products_by_id[pid], color, store_id, size)))

    # Pros, cons, notes and best-for-you from the recommendation engine. Two
    # colors of one product share its reviews, so there's nothing to set apart.
    comparison = {"products": [], "best_for_you": None}
    if len(valid_ids) >= 2:
        try:
            comparison = engine.compare(product_ids=valid_ids, text=body.text, ranks=body.ranks)
        except (KeyError, ValueError) as error:
            raise HTTPException(status_code=400, detail=str(error)) from error

    insights_by_id = {item["product_id"]: item for item in comparison["products"]}

    # In the order the shopper picked them
    items = []
    for product_id, color, size, product in picks:
        insights = insights_by_id.get(product_id, {})
        items.append({
            "product": dict(product),
            "color": color,
            "size": size,
            "review_count": review_counts.get(product_id, 0),
            "pros": insights.get("pros", []),
            "cons": insights.get("cons", []),
            "notes": insights.get("notes", []),
        })

    return {
        "items": items,
        "missing": missing,
        "best_for_you": comparison["best_for_you"],
    }
