from text_parsing import mentions, parse_request

BRANDS = ["Nike", "Timberland", "Dr. Martens"]


def test_price_limits():
    assert parse_request("boots under $100", BRANDS).max_price == 100
    assert parse_request("less than 80 dollars", BRANDS).max_price == 80
    assert parse_request("over $150", BRANDS).min_price == 150
    both = parse_request("between 50 and 100", BRANDS)
    assert (both.min_price, both.max_price) == (50, 100)
    dash = parse_request("$100-$50 sneakers", BRANDS)
    assert (dash.min_price, dash.max_price) == (50, 100)


def test_price_phrases_are_removed_from_the_text():
    assert parse_request("waterproof boots under $100", BRANDS).remaining_text == "waterproof boots"


def test_brands_match_whole_names_ignoring_punctuation():
    assert parse_request("dr martens boots", BRANDS).brands == {"Dr. Martens"}
    assert parse_request("NIKE running", BRANDS).brands == {"Nike"}
    assert parse_request("running shoes", BRANDS).brands == set()


def test_requirements_from_everyday_words():
    assert parse_request("something for rain", BRANDS).requirements == {"waterproof"}
    assert "insulated" in parse_request("warm winter boots", BRANDS).requirements
    assert parse_request("running shoes", BRANDS).requirements == set()


def test_mentions_is_whole_word():
    assert mentions("Waterproof rubber rain boot", ["rain"])
    assert not mentions("Smooth daily trainer", ["rain"])
    assert not mentions("Rainbow Premier Leather Sandals", ["rain"])

def test_everyday_words_for_product_attributes():
    assert parse_request("strong bold coffee", []).requirements == {"dark roast"}
    assert parse_request("shampoo for oily hair", []).requirements == {"oil control"}
    assert parse_request("shampoo to make thin hair look fuller", []).requirements == {"volume"}


def test_a_two_letter_brand_needs_its_capitals():
    brands = ["On", "Nike"]
    assert parse_request("headphones to block out noise on a flight", brands).brands == set()
    assert parse_request("On running shoes", brands).brands == {"On"}
    assert parse_request("nike running shoes", brands).brands == {"Nike"}


def test_colors_sizes_and_fit_are_read_and_taken_out():
    from text_parsing import parse_request
    parsed = parse_request("Size 10 white Nike sneakers for men", ["Nike"], ["White/Black"])
    assert (parsed.colors, parsed.size, parsed.fit, parsed.brands) == ({"white"}, "10", "mens", {"Nike"})
    assert parsed.remaining_text == "Nike sneakers for"
    # A size isn't a price, and a store color name is read whole
    parsed = parse_request("frost green backpack 40 oz under $50", [], ["Frost Green"])
    assert (parsed.colors, parsed.size, parsed.max_price) == ({"frost green"}, "40 oz", 50)


def test_women_is_not_read_as_men():
    from text_parsing import parse_request
    assert parse_request("women's boots", []).fit == "womens"


def test_color_families_and_sizes_match():
    from text_parsing import color_matches, size_matches
    assert color_matches("Navy", {"blue"})
    assert color_matches("White/Black", {"black"})
    assert color_matches("Platinum Silver", {"gray"})
    assert not color_matches("Red", {"blue"})
    assert size_matches("28 fl oz", "28 oz")
    assert not size_matches("10.5", "10")


def test_colors_joined_by_and_mean_two_tone():
    from text_parsing import color_matches, parse_request
    assert parse_request("white and black sneakers", [], ["White/Black"]).colors == {"black+white"}
    assert parse_request("black or white shoes", []).colors == {"black", "white"}
    assert color_matches("White/Black", {"black+white"})
    assert not color_matches("White", {"black+white"})
