"""Ask Chesty: a shopping chat that works out what each message asks for and
calls the part of the app that answers it.

No paid AI: messages are read with rules (prices, colors, sizes, brands, "show
more", "cheaper") and the same local embeddings the recommendation engine
uses. Chesty only does what's built here, so off-topic questions get a friendly
redirect instead of an answer.

The app keeps the conversation's context (the search so far, what was shown,
the ranking) and sends it with each message; nothing is stored on the server.

Intents so far:
  greeting, thanks, about, help, bye    small talk, with starter suggestions
  reset                                 start over
  find                                  a new search ("blue running shoes under $120")
  refine                                change the last search ("in black", "size 10", "only Nike")
  cheaper / pricier                     the last search, below / above what was shown
  more                                  the next matches for the last search
  rerun                                 the last search again (after "What matters most?")
  not_carried                           sounds like shopping, but nothing we sell matches
  off_topic                             not about shopping ("what is 1+1?")
"""

import re
from difflib import SequenceMatcher

from categories import categories_named_in
from ranking import get_engine, types_named_in
from text_parsing import parse_request

# Shown on an empty chat and after small talk or an off-topic message
STARTERS = [
    "Running shoes under $120",
    "Black Nike sneakers in size 10",
    "Wireless headphones for the gym",
    "A strong dark roast coffee",
]
AFTER_RESULTS = ["Show more", "Show cheaper ones", "Start over"]

_SMALL_TALK = [
    ("reset", re.compile(r"^\s*(start over|new (search|chat)|reset|clear( it| this)?|never ?mind)\b", re.I)),
    ("thanks", re.compile(r"\b(thanks|thank you|thx|ty|appreciate it)\b", re.I)),
    ("bye", re.compile(r"^\s*(bye|goodbye|see you|see ya|later|that'?s all)\b", re.I)),
    ("about", re.compile(r"\b(who are you|what are you|your name|are you (a )?(bot|robot|ai|real))\b", re.I)),
    ("help", re.compile(r"\b(help|what can (you|i) (do|ask)|how does this work|what do you do)\b", re.I)),
    ("greeting", re.compile(r"^\s*(hi|hello|hey|yo|sup|howdy|good (morning|afternoon|evening))\b", re.I)),
]
_MORE = re.compile(r"\b(more|others|other (ones|options)|something else|different ones|next)\b", re.I)
_CHEAPER = re.compile(r"\b(cheaper|less expensive|lower price[sd]?|more affordable|too expensive|too pricey|cheap)\b", re.I)
_PRICIER = re.compile(r"\b(pricier|more expensive|higher end|high end|premium|fancier|nicer)\b", re.I)
_ANY = {
    "colors": re.compile(r"\b(any|all|other) colou?rs?\b", re.I),
    "size": re.compile(r"\b(any|all|other) sizes?\b", re.I),
    "price": re.compile(r"\b(any price|no budget|forget the (price|budget))\b", re.I),
    "brands": re.compile(r"\b(any|all|other) brands?\b", re.I),
}
# Clearly not shopping, whatever else the message says: math, trivia, news, jokes
_NOT_SHOPPING = re.compile(
    r"(\d\s*[-+*/x^]\s*\d|\b(joke|weather|news|score|who won|capital of|president|homework|"
    r"meaning of life|translate|recipe|poem|story|math)\b)",
    re.I,
)
# How close in meaning (local embeddings) a message must be to some product to
# count as shopping when it names nothing we know ("something for the gym").
# Stricter than the engine's own match bar, so small talk isn't read as a search.
CHAT_MATCH = 0.66
_SHOPPING_VERBS = re.compile(
    r"\b(do you (have|sell|carry)|looking for|i need|i want|buy|find me|shopping for|in stock"
    r"|sells?|carry|carries|stocks?)\b", re.I
)
# "Does this store sell SheaMoisture?", "do you carry Nike", "is there any Bose here"
_CARRY_QUESTION = re.compile(
    r"\b(do(es)?|can i (get|buy|find))\b.*\b(sell|sells|carry|carries|have|has|stock|stocks|get|buy|find)\b"
    r"|\bis there any\b|\bany\b.*\bhere\b",
    re.I,
)
# Words that say nothing about the product, left out of a refine ("only the black ones")
_FILLER = {
    "only", "just", "in", "the", "ones", "one", "show", "me", "some", "any", "with", "please",
    "a", "an", "and", "or", "i", "want", "need", "looking", "for", "that", "those", "these", "are",
    "is", "it", "them", "they", "how", "about", "what", "maybe", "instead", "now", "can", "you",
    "do", "have", "got", "pair", "of", "to", "like", "but", "make", "from", "by",
    # "Does this store sell SheaMoisture products?"
    "does", "this", "store", "stores", "here", "there", "sell", "sells", "carry", "carries",
    "stock", "stocks", "products", "product", "items", "stuff", "things", "brand", "mccs",
}


def _squash(text: str) -> str:
    """Lowercase letters and digits only: "Shea Moisture" -> "sheamoisture"."""
    return re.sub(r"[^a-z0-9]", "", text.lower())


def brands_misspelled(text: str, brands: list[str]) -> tuple[set[str], list[str]]:
    """Brands named with a typo or a space in them ("SheaMositure", "Shea
    Moisture", "Timberlands"), and the words that named them. Only brands of 6
    letters or more, so short words aren't read as a short brand."""
    words = re.findall(r"[A-Za-z0-9&'.-]+", text)
    found: set[str] = set()
    used: list[str] = []
    for brand in brands:
        target = _squash(brand)
        if len(target) < 6:
            continue
        for size in (1, 2, 3):
            for start in range(len(words) - size + 1):
                chunk = words[start:start + size]
                squashed = _squash("".join(chunk))
                if abs(len(squashed) - len(target)) > 2:
                    continue
                if SequenceMatcher(None, squashed, target).ratio() >= 0.85:
                    found.add(brand)
                    used.extend(chunk)
    return found, used

_SMALL_TALK_REPLIES = {
    "greeting": "Hi, I'm Chesty. Tell me what you're shopping for, and I'll find the best matches at your store.",
    "thanks": "You're welcome. Is there anything else I can help you find?",
    "bye": "Thanks for shopping with MCCS. Have a great day.",
    "about": (
        "I'm Chesty, the MCCS shopping assistant. I can help you find products, compare prices "
        "and check what's in stock at your store."
    ),
    "help": (
        "Tell me what you're looking for, like \"waterproof boots under $150\" or \"black headphones\". "
        "Then you can say \"cheaper\", \"in blue\", \"size 10\", \"only Nike\" or \"show more\" to narrow it down. "
        "I can also answer \"what's the rating?\" or \"is it in stock?\", add things to your shopping list, "
        "save them to your Likes, and compare products."
    ),
    "reset": "Okay, let's start fresh. What are you looking for?",
}
_OFF_TOPIC = (
    "Sorry, I can only help with shopping at MCCS. I can find products, compare options and check "
    "what's in stock. For example, try \"running shoes under $100\"."
)
_NOT_CARRIED = "Sorry, I couldn't find anything like that at this store. Here are some things I can help with."


def empty_search() -> dict:
    return {"text": "", "colors": [], "size": None, "fit": None, "brands": [],
            "min_price": None, "max_price": None}


def _strip_words(text: str, phrases: list[str]) -> str:
    for phrase in phrases:
        text = re.sub(rf"\b{re.escape(phrase)}\b", " ", text, flags=re.I)
    return " ".join(text.split())


def _meaningful(text: str) -> str:
    """The words that describe a product, without fillers like "only the ones"."""
    words = [w for w in re.findall(r"[A-Za-z0-9'$.-]+", text) if w.lower() not in _FILLER]
    return " ".join(words)


def compose(search: dict) -> str:
    """The search as text the recommendation engine reads: "women's navy running shoes size 8 under $100"."""
    fit = {"mens": "men's", "womens": "women's", "kids": "kids"}.get(search.get("fit") or "", "")
    size = search.get("size")
    size_text = f"size {size}" if size and re.fullmatch(r"\d+(\.\d+)?", size) else (size or "")
    low, high = search.get("min_price"), search.get("max_price")
    if low is not None and high is not None:
        price = f"between ${low:g} and ${high:g}"
    elif high is not None:
        price = f"under ${high:g}"
    elif low is not None:
        price = f"over ${low:g}"
    else:
        price = ""
    # Two-tone colors read as "black/white"
    colors = " or ".join(c.replace("+", "/") for c in search.get("colors") or [])
    brands = " ".join(search.get("brands") or [])
    parts = [fit, colors, brands, search.get("text") or "", size_text, price]
    return " ".join(p for p in parts if p).strip()


def _describe(search: dict) -> str:
    """How the search reads in a reply: "black running shoes under $120"."""
    return compose(search) or "that"


def _has_shopping_signal(message: str, parsed, engine) -> bool:
    """Whether a message is about something we could sell."""
    if (categories_named_in(message) or types_named_in(message, set(engine.types))
            or parsed.brands or parsed.colors or parsed.size or parsed.requirements
            or parsed.max_price is not None or parsed.min_price is not None):
        return True
    words = _meaningful(message)
    if not words or _NOT_SHOPPING.search(message):
        return False
    # Close in meaning to some product (local embeddings), e.g. "something for the gym"
    _, embedding = engine._similarity_to_text(words)
    return float(embedding.max()) >= CHAT_MATCH


# --- questions about a product ("what's the rating on the second one?") ----

INFO_KINDS = [
    # (kind, pattern) checked in order; the first match wins
    ("reviews", re.compile(r"\b(reviews?( say)?|what do (people|customers|buyers|reviewers) (say|think)|pros|cons|worth it|any good|complaints?)\b", re.I)),
    ("rating", re.compile(r"\b(rating|rated|stars?|score)\b", re.I)),
    ("sizes", re.compile(r"\b(what|which) (sizes?|colou?rs?)\b|\bsizes? (do you have|are (there|left|available))|\bcolou?rs? (does it|do they) come in\b|\bcome in\b", re.I)),
    ("stock", re.compile(
        r"\b(in stock|available|have (it|any|them|those|that)|any left|sold out|carry (it|them)|"
        r"where (can i (get|buy|find)|is it|are they)|which stores?|other stores?|another store|nearby stores?)\b",
        re.I,
    )),
    ("price", re.compile(r"\b(how much|price|cost|costs)\b", re.I)),
    ("details", re.compile(r"\b(tell me (more )?about|more (info|details)|details|describe|what is (it|this|that)|what's (it|this|that) like)\b", re.I)),
]
_ORDINALS = {
    "first": 0, "1st": 0, "top": 0, "#1": 0, "number one": 0, "one": None,
    "second": 1, "2nd": 1, "#2": 1, "number two": 1,
    "third": 2, "3rd": 2, "#3": 2, "number three": 2,
}
_THIS = re.compile(r"\b(it|this( one)?|that( one)?|these|those|them|they)\b", re.I)
_LAST_ONE = re.compile(r"\b(last|bottom|for you|recommended (one|pick))\b", re.I)
# "the best pick" after a comparison: the product Chesty picked
_BEST_PICK = re.compile(r"\b(best (pick|one)|your pick|the winner)\b", re.I)


def find_product_reference(message: str, context: dict) -> int | None:
    """The product a question is about: "the second one", "the Brooks", "it",
    or a product named outright. None when it can't tell."""
    engine = get_engine()
    last = list(context.get("last_ids") or [])
    lower = message.lower()
    for word, index in _ORDINALS.items():
        if index is not None and re.search(rf"(?<![\w#]){re.escape(word)}(?!\w)", lower) and index < len(last):
            return last[index]
    if _BEST_PICK.search(lower) and context.get("focus_id") in engine.index:
        return context["focus_id"]
    if _LAST_ONE.search(lower) and last:
        return last[-1]

    def name_words(pid: int) -> set[str]:
        product = engine.products[engine.index[pid]]
        text = f"{product['name']} {product.get('brand') or ''}".lower()
        return {w for w in re.findall(r"[a-z0-9]+", text) if len(w) > 2 or w.isdigit()}

    asked = {w for w in re.findall(r"[a-z0-9]+", lower) if len(w) > 2 or w.isdigit()} - _FILLER
    # One of the products just shown, named by brand or model ("the Brooks")
    shown = [pid for pid in last if pid in engine.index]
    scored = sorted(((len(asked & name_words(pid)), pid) for pid in shown), reverse=True)
    if scored and scored[0][0] > 0 and (len(scored) == 1 or scored[0][0] > scored[1][0]):
        return scored[0][1]
    # "it" / "this one": the product last talked about, or the only one shown
    if _THIS.search(lower):
        if context.get("focus_id") in engine.index:
            return context["focus_id"]
        if len(shown) == 1:
            return shown[0]
    # A product named outright: most of its name's words are in the message
    best = None
    named = None
    for pid in engine.ids:
        words = name_words(int(pid))
        overlap = len(asked & words)
        if overlap >= 2 and overlap >= 0.6 * len(words) and (best is None or overlap > best[0]):
            best = (overlap, int(pid))
    if best:
        return best[1]
    # A follow-up with no product named ("what's the rating?"): the one last asked about
    if context.get("focus_id") in engine.index:
        return context["focus_id"]
    return named


# --- actions ("add it to my list", "save it", "compare the first two") --------

# "save it", "like the second one", "add it to my likes" (not "I'd like boots")
_LIKE = re.compile(
    r"\b(like|save|favou?rite|heart)\s+(it|this|that|them|those|these|the (first|second|third|last|top)( one)?|the \w+ one|one)\b(?!.*\blist\b)"
    r"|\b(add|put|save)\b.*\b(likes?|favou?rites)\b",
    re.I,
)
_ADD = re.compile(r"\b(add|put)\b", re.I)
_COMPARE = re.compile(r"\bcompare\b|\bvs\.?\b|\bversus\b|\bwhich (one )?is better\b|\bdifference between\b", re.I)
_NUMBER_WORDS = {"one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6, "a couple": 2, "a pair": 1}


def action_kind(message: str) -> str | None:
    """like, add_to_list or compare, when the message asks Chesty to do something."""
    if _COMPARE.search(message):
        return "compare"
    if _LIKE.search(message):
        return "like"
    if _ADD.search(message):
        return "add_to_list"
    return None


def quantity_in(message: str) -> int:
    """ "add 2 of the black ones" -> 2; 1 when no number is given."""
    lower = message.lower()
    if match := re.search(r"\b(?:add|put)\s+(\d{1,2})\b|\b(\d{1,2})\s*(?:x|of (?:them|it|those|these|the))\b", lower):
        return max(1, min(99, int(match.group(1) or match.group(2))))
    for word, number in _NUMBER_WORDS.items():
        if re.search(rf"\b(?:add|put)\s+{word}\b", lower):
            return number
    return 1


def products_to_compare(message: str, context: dict) -> list[int]:
    """The products "compare the first two", "compare them", "the Nike vs the
    Adidas" or "compare it with the third one" are about, in order."""
    last = [pid for pid in dict.fromkeys(context.get("last_ids") or [])]
    lower = message.lower()
    picked: list[int] = []
    # "first two", "top 3", "both", "all of them"
    if match := re.search(
        r"\b(?:first|top|all|the|these|those)\s+(two|three|four|2|3|4)\b|\b(two|three|four|2|3|4)\s+of (?:them|these|those)\b",
        lower,
    ):
        word = match.group(1) or match.group(2)
        count = {"two": 2, "three": 3, "four": 4}.get(word) or int(word)
        return last[:count]
    # Numbers from the list: "compare 1 and 2", "1 vs 3", "#2 and #3"
    spots = [int(n) - 1 for n in re.findall(r"(?<![\w$.])#?([1-9])(?![\w.%])", lower)]
    numbered = list(dict.fromkeys(last[i] for i in spots if i < len(last)))
    if len(numbered) >= 2:
        return numbered[:5]
    # Each part of the message may name one product
    parts = re.split(r"\band\b|\bvs\.?\b|\bversus\b|,|\bwith\b|\bto\b|\bor\b", lower)
    no_focus = {**context, "focus_id": None}
    for part in parts:
        if not part.strip():
            continue
        pid = find_product_reference(part, no_focus)
        if pid is not None and pid not in picked:
            picked.append(pid)
    # "compare it with the third one": "it" is the product last asked about
    if len(picked) == 1 and context.get("focus_id") and context["focus_id"] not in picked and _THIS.search(lower):
        picked.insert(0, context["focus_id"])
    if len(picked) >= 2:
        return picked[:5]
    if re.search(r"\b(both|them|these|those|all)\b", lower) or re.fullmatch(r"\s*compare\s*", lower):
        best = [pid for pid in last][:3]
        return best if len(best) >= 2 else []
    return picked


def info_kind(message: str) -> str | None:
    """What a question asks about a product: reviews, rating, sizes, stock, price or details."""
    for kind, pattern in INFO_KINDS:
        if pattern.search(message):
            return kind
    return None


def understand_message(message: str, context: dict, color_names: list[str]) -> tuple[str, dict]:
    """The intent of a message and the search it leads to (the last search,
    changed by this message). color_names are the store's colors ("Frost Green").
    Returns (intent, search)."""
    engine = get_engine()
    search = dict(context.get("search") or empty_search())
    has_search = bool(compose(search))
    text = message.strip()

    for intent, pattern in _SMALL_TALK:
        # Small talk only counts on short messages: "hi, I need boots" is a search
        if pattern.search(text) and (intent == "reset" or len(text.split()) <= 6):
            if intent in ("thanks", "greeting", "bye") and _has_shopping_signal(
                    _strip_words(text, ["hi", "hello", "hey", "thanks", "thank you"]),
                    parse_request(text, engine.brands, color_names), engine):
                break  # "thanks, now show me boots"
            return intent, empty_search() if intent == "reset" else search

    parsed = parse_request(text, engine.brands, color_names)
    # A brand with a typo or a space ("SheaMositure", "Shea Moisture")
    misspelled_words: list[str] = []
    if not parsed.brands:
        found, misspelled_words = brands_misspelled(text, list(engine.brands))
        parsed.brands = found
    names_kind = bool(categories_named_in(text) or types_named_in(text, set(engine.types)))

    # Something to do: add to the shopping list, save to Likes, compare
    action = action_kind(text)
    if action == "compare":
        return "action:compare", {**search, "_product_ids": products_to_compare(text, context)}
    if action in ("like", "add_to_list"):
        product_id = find_product_reference(text, context)
        # "add a size 10 to my list" right after asking about a product
        if product_id is not None or not names_kind:
            return f"action:{action}", {**search, "_product_id": product_id, "_color": sorted(parsed.colors),
                                        "_size": parsed.size, "_quantity": quantity_in(text)}

    # A question about one product ("is the second one in stock?")
    kind = info_kind(text)
    if kind:
        product_id = find_product_reference(text, context)
        if product_id is not None or (kind != "price" and not names_kind):
            return f"info:{kind}", {**search, "_product_id": product_id, "_color": sorted(parsed.colors),
                                    "_size": parsed.size}

    if has_search and not names_kind:
        # Loosening a filter: "any color", "any size", "any price", "any brand"
        loosened = False
        for key, pattern in _ANY.items():
            if pattern.search(text):
                loosened = True
                if key == "price":
                    search["min_price"] = search["max_price"] = None
                else:
                    search[key] = [] if key in ("colors", "brands") else None
        if loosened:
            return "refine", search
        if _CHEAPER.search(text) and parsed.max_price is None:
            return "cheaper", search
        if _PRICIER.search(text) and parsed.min_price is None:
            return "pricier", search
        if _MORE.search(text) and not (parsed.colors or parsed.size or parsed.brands or parsed.fit):
            return "more", search

    if not _has_shopping_signal(text, parsed, engine):
        return ("not_carried" if _SHOPPING_VERBS.search(text) else "off_topic"), search

    # Colors, sizes, fit and prices are already out of remaining_text; brands are kept apart too
    described = _meaningful(_strip_words(parsed.remaining_text, list(parsed.brands) + misspelled_words))
    # "Does this store sell SheaMoisture?": a yes/no about a brand, answered with its products
    asks_carry = bool(parsed.brands) and bool(_CARRY_QUESTION.search(text))

    if has_search and not names_kind:
        # A change to the last search: what's given replaces it, anything new is added
        if parsed.colors:
            search["colors"] = sorted(parsed.colors)
        if parsed.size:
            search["size"] = parsed.size
        if parsed.fit:
            search["fit"] = parsed.fit
        if parsed.brands:
            search["brands"] = sorted(parsed.brands)
        if parsed.max_price is not None:
            search["max_price"] = parsed.max_price
        if parsed.min_price is not None:
            search["min_price"] = parsed.min_price
        if described:
            search["text"] = f"{search['text']} {described}".strip()
        return "refine", search

    return "find", {
        **({"_asks_carry": True} if asks_carry else {}),
        "text": described,
        "colors": sorted(parsed.colors),
        "size": parsed.size,
        "fit": parsed.fit,
        "brands": sorted(parsed.brands),
        "min_price": parsed.min_price,
        "max_price": parsed.max_price,
    }
