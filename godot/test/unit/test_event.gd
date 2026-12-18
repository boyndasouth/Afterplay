extends GutTest
## Event shape helpers (SPEC §7).

const Events = preload("res://addons/afterplay/afterplay_event.gd")


func test_schema_types_pass_through() -> void:
	assert_eq(Events.resolve_custom_type("respawn"), "respawn")
	assert_eq(Events.resolve_custom_type("death"), "death")


func test_unknown_types_become_custom() -> void:
	assert_eq(Events.resolve_custom_type("key_pickup"), "custom")


func test_automatic_types_cannot_be_faked() -> void:
	assert_eq(Events.resolve_custom_type("pos"), "custom")
	assert_eq(Events.resolve_custom_type("idle_start"), "custom")
	assert_eq(Events.resolve_custom_type("zone_enter"), "custom")


func test_sanitize_keeps_primitives_and_stringifies_the_rest() -> void:
	var out: Dictionary = Events.sanitize_data({
		"s": "a", "i": 3, "b": true, "f": 1.23456,
		"v": Vector2(1, 2), "n": null, "nan": NAN, &"sn": &"name",
	})
	assert_eq(out["s"], "a")
	assert_eq(out["i"], 3)
	assert_eq(out["b"], true)
	assert_almost_eq(float(out["f"]), 1.235, 0.000001)
	assert_eq(typeof(out["v"]), TYPE_STRING)
	assert_false(out.has("n"))
	assert_false(out.has("nan"))
	assert_eq(out["sn"], "name")


func test_oversized_data_is_truncated() -> void:
	var out: Dictionary = Events.sanitize_data({"blob": "x".repeat(2000)})
	assert_eq(out, {"truncated": true})


func test_build_shape() -> void:
	var ev: Dictionary = Events.build("evt_X", "ses_Y", 1.23456, "death", {"cause": "spikes"})
	assert_eq(ev["id"], "evt_X")
	assert_eq(ev["session_id"], "ses_Y")
	assert_almost_eq(float(ev["t"]), 1.235, 0.000001)
	assert_eq(ev["type"], "death")
	assert_eq(ev["data"], {"cause": "spikes"})


func test_build_omits_empty_data() -> void:
	var ev: Dictionary = Events.build("evt_X", "ses_Y", 0.5, "pos")
	assert_false(ev.has("data"))
