"""Pull price limits, brands and requirements out of what the shopper typed (task 6).

"waterproof boots under $100 from Timberland" ->
    max_price=100, brands={"Timberland"}, requirements={"waterproof"},
    remaining_text="waterproof boots from Timberland"

Price limits and brands are hard limits. Requirements only boost products that
mention them, since descriptions don't always say everything about a product.
"""

import re
from dataclasses import dataclass, field

# requirement -> (words the shopper might use, words a product's name/description would use)
REQUIREMENTS = {
    "waterproof": (
        ["waterproof", "water proof", "water resistant", "water-resistant", "rain", "rainy",
         "wet", "puddle", "puddles", "snow"],
        ["waterproof", "water-resistant", "water resistant", "gore-tex", "rain boot", "rain boots"],
    ),
    "insulated": (
        ["warm", "insulated", "winter", "cold", "freezing", "snow"],
        ["insulated", "winter", "warm", "fleece", "shearling", "lined"],
    ),
    # Words people use for what a product description calls something else
    "dark roast": (
        ["strong", "bold", "dark roast", "dark"],
        ["dark roast", "dark-roast", "espresso"],
    ),
    "oil control": (
        ["oily", "greasy"],
        ["oil control", "oil-control", "clarifying", "purifying"],
    ),
    "volume": (
        ["thin hair", "fine hair", "flat hair", "fuller", "thicker", "volume", "volumizing"],
        ["volumizing", "thickening", "thick & full", "volume"],
    ),
    "lightweight": (
        ["light", "lightweight", "light weight"],
        ["lightweight", "light"],
    ),
}

NUMBER = r"\$?\s*(\d+(?:\.\d+)?)\s*(?:dollars|bucks)?"
MAX_PRICE = re.compile(rf"\b(?:under|below|less than|cheaper than|up to|at most|no more than|max)\s*{NUMBER}", re.I)
MIN_PRICE = re.compile(rf"\b(?:over|above|more than|at least|min)\s*{NUMBER}", re.I)
RANGE = re.compile(rf"(?:\bbetween\s*)?{NUMBER}\s*(?:-|to|and)\s*{NUMBER}", re.I)


# Basic colors and the store color names that count as them, so "blue shoes"
# finds a Navy colorway and "purple" finds Lavender
COLOR_FAMILIES = {
    "black": ["black", "onyx", "jet", "charcoal black"],
    "white": ["white", "cream", "ivory", "sail", "off white", "bone"],
    "gray": ["gray", "grey", "charcoal", "slate", "silver", "platinum", "graphite", "smoke"],
    "blue": ["blue", "navy", "royal", "cobalt", "sky", "teal", "denim", "indigo", "midnight"],
    "red": ["red", "maroon", "crimson", "burgundy", "wine", "cherry", "scarlet"],
    "green": ["green", "olive", "sage", "mint", "forest", "khaki green", "frost green", "volt"],
    "brown": ["brown", "tan", "wheat", "chocolate", "mocha", "chestnut", "espresso brown", "cognac"],
    "beige": ["beige", "khaki", "sand", "taupe", "stone", "oatmeal"],
    "pink": ["pink", "rose", "blush", "fuchsia", "magenta"],
    "purple": ["purple", "lavender", "violet", "plum", "lilac"],
    "yellow": ["yellow", "mustard", "lemon"],
    "orange": ["orange", "rust", "coral", "peach"],
    "gold": ["gold"],
}
_FAMILY_OF = {word: family for family, words in COLOR_FAMILIES.items() for word in words}

# "size 10", "size 9.5"; "40 oz", "28 fl oz"
SHOE_SIZE = re.compile(r"\bsize\s*(\d{1,2}(?:\.5)?)\b", re.I)
VOLUME_SIZE = re.compile(r"\b(\d+(?:\.\d+)?)\s*(fl\.?\s*oz|oz|ounces?)\b", re.I)
# Women's before men's, since "women" ends in "men"
FIT_WORDS = [
    ("womens", re.compile(r"\b(?:women'?s?|womens|ladies|female|for her)\b", re.I)),
    ("mens", re.compile(r"\b(?:men'?s?|mens|male|for him)\b", re.I)),
    ("kids", re.compile(r"\b(?:kids?'?s?|children'?s?|boys?|girls?|youth)\b", re.I)),
]


@dataclass
class ParsedRequest:
    min_price: float | None = None
    max_price: float | None = None
    brands: set[str] = field(default_factory=set)
    requirements: set[str] = field(default_factory=set)
    # Colors asked for, as typed ("navy") or basic ("blue"); any of them will do
    colors: set[str] = field(default_factory=set)
    # A size asked for: "10" or "40 oz"
    size: str | None = None
    # mens / womens / kids
    fit: str | None = None
    remaining_text: str = ""


def color_family(name: str) -> set[str]:
    """The basic colors a color name belongs to: "Navy" -> {"blue"},
    "White/Black" -> {"white", "black"}, "Platinum Silver" -> {"gray"}."""
    normalized = _normalize(name.replace("/", " / "))
    families = {_FAMILY_OF[p] for p in _FAMILY_OF if f" {p} " in f" {normalized} "}
    return families


def color_matches(variant_color: str | None, wanted: set[str]) -> bool:
    """Whether a product color is one of the colors asked for. A store name asked
    for ("frost green") must appear in it; a basic color ("blue") matches any
    color of that family ("Navy")."""
    if not variant_color or not wanted:
        return False
    normalized = f" {_normalize(variant_color)} "
    families = color_family(variant_color)

    def has(color: str) -> bool:
        return color in families or f" {_normalize(color)} " in normalized

    # "black+white" needs both: a two-tone White/Black, not plain White
    return any(all(has(part) for part in w.split("+")) for w in wanted)


def size_matches(variant_size: str | None, wanted: str | None) -> bool:
    """ "10" matches size "10"; "40 oz" matches "40 oz" and "40 fl oz"."""
    if not variant_size or not wanted:
        return False
    def key(size: str) -> str:
        return _normalize(size).replace("fl oz", "oz").replace("ounces", "oz").replace("ounce", "oz")
    return key(variant_size) == key(wanted)


def _parse_options(text: str, color_names: list[str]) -> tuple[set[str], str | None, str | None, str]:
    """Colors, size and fit in the text, and the text with them taken out."""
    remaining = text
    size = None
    if match := SHOE_SIZE.search(remaining):
        size = match.group(1)
        remaining = remaining.replace(match.group(0), " ")
    elif match := VOLUME_SIZE.search(remaining):
        size = f"{match.group(1)} oz"
        remaining = remaining.replace(match.group(0), " ")

    fit = None
    for value, pattern in FIT_WORDS:
        if match := pattern.search(remaining):
            fit = value
            remaining = remaining[: match.start()] + " " + remaining[match.end():]
            break

    # Store color names first, longest first ("platinum silver" before "silver"),
    # then basic color words. Each found color is noted with where it was.
    found: list[tuple[int, int, str]] = []
    phrases = sorted({_normalize(c) for c in color_names if c} | set(_FAMILY_OF), key=len, reverse=True)
    for phrase in phrases:
        # Whole words, any case and spacing/punctuation between them ("Frost-Green")
        pattern = re.compile(r"\b" + r"[\s/-]+".join(map(re.escape, phrase.split())) + r"\b", re.I)
        for match in pattern.finditer(remaining):
            found.append((match.start(), match.end(), phrase))
        remaining = pattern.sub(lambda m: " " * len(m.group(0)), remaining)  # keeps positions

    # Colors joined by "and", "&" or "/" mean one two-tone color ("white and
    # black" -> "black+white"); "or" means either one
    found.sort()
    colors: set[str] = set()
    group: list[str] = []
    for n, (start, end, phrase) in enumerate(found):
        group.append(phrase)
        between = text_between(remaining, end, found[n + 1][0]) if n + 1 < len(found) else ""
        joined = re.fullmatch(r"\s*(and|&|/|\+|-|or)\s*", between)
        if joined:
            # The joining word goes too ("white and black sneakers" -> "sneakers")
            remaining = remaining[:end] + " " * len(between) + remaining[found[n + 1][0]:]
        if not joined or joined.group(1) == "or":
            colors.add(_two_tone(group))
            group = []
    return colors, size, fit, " ".join(remaining.split())


def text_between(text: str, start: int, end: int) -> str:
    return text[start:end] if end >= start else ""


def _two_tone(parts: list[str]) -> str:
    """One color, or two-tone parts as "black+white". A store name made of basic
    colors ("white black", from "White/Black") is two-tone too."""
    if len(parts) == 1:
        words = parts[0].split()
        if len(words) > 1 and all(w in _FAMILY_OF for w in words) and len({_FAMILY_OF[w] for w in words}) > 1:
            parts = words
        else:
            return parts[0]
    return "+".join(sorted(set(parts)))


def _normalize(text: str) -> str:
    """Lowercase, punctuation to spaces: "Dr. Martens" -> "dr martens"."""
    return " ".join(re.sub(r"[^a-z0-9$]+", " ", (text or "").lower()).split())


def mentions(text: str, phrases: list[str]) -> bool:
    """Whole-word match, so "rain" doesn't match "trainer" or "Rainbow"."""
    normalized = f" {_normalize(text)} "
    return any(f" {_normalize(p)} " in normalized for p in phrases)


def _names_brand(text: str, brand: str) -> bool:
    """Whether the text names a brand. A brand of 2 letters or fewer, like "On",
    only counts with its capitals, so "headphones on a flight" isn't a brand."""
    if len(brand.strip()) <= 2:
        return re.search(rf"\b{re.escape(brand.strip())}\b", text or "") is not None
    return mentions(text, [brand])


def parse_request(text: str, brands: list[str], color_names: list[str] | None = None) -> ParsedRequest:
    """color_names: the store's color names (e.g. "Frost Green"), so they're read as colors."""
    parsed = ParsedRequest()
    remaining = text or ""

    # Size, fit and colors first, so "size 9 to 10" or "40 oz" isn't read as a price
    parsed.colors, parsed.size, parsed.fit, remaining = _parse_options(remaining, color_names or [])

    # Price: a range first, then single limits; each phrase is removed once read
    if match := RANGE.search(remaining):
        low, high = sorted(float(n) for n in match.groups())
        parsed.min_price, parsed.max_price = low, high
        remaining = remaining.replace(match.group(0), " ")
    if match := MAX_PRICE.search(remaining):
        parsed.max_price = float(match.group(1))
        remaining = remaining.replace(match.group(0), " ")
    if match := MIN_PRICE.search(remaining):
        parsed.min_price = float(match.group(1))
        remaining = remaining.replace(match.group(0), " ")

    parsed.brands = {b for b in brands if _names_brand(remaining, b)}
    parsed.requirements = {name for name, (asks, _) in REQUIREMENTS.items() if mentions(remaining, asks)}
    parsed.remaining_text = " ".join(remaining.split())
    return parsed