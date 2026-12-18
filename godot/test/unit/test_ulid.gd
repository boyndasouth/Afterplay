extends GutTest
## ULID format, time encoding, ordering and uniqueness.

const Ulid = preload("res://addons/afterplay/afterplay_ulid.gd")

var _pattern: RegEx = RegEx.new()


func before_all() -> void:
	_pattern.compile("^evt_[0-9A-HJKMNP-TV-Z]{26}$")


func test_format_is_prefixed_crockford_base32() -> void:
	var gen: Ulid = Ulid.new(1234)
	for i: int in 50:
		var id: String = gen.next_id("evt_")
		assert_eq(id.length(), 30, "length of %s" % id)
		assert_not_null(_pattern.search(id), "format of %s" % id)


func test_known_timestamp_encoding() -> void:
	# Example from the ULID spec: 01ARYZ6S41... encodes 1469918176385 ms.
	assert_eq(Ulid.encode_time(1469918176385), "01ARYZ6S41")
	assert_eq(Ulid.decode_time("01ARYZ6S41"), 1469918176385)


func test_time_round_trip() -> void:
	var gen: Ulid = Ulid.new(7)
	var ms: int = 1766000000123
	var id: String = gen.next_id("evt_", ms)
	assert_eq(Ulid.decode_time(id.substr(4, 10)), ms)


func test_default_clock_is_close_to_now() -> void:
	var id: String = Ulid.new().next_id("")
	var delta: int = absi(Ulid.decode_time(id) - Ulid.now_ms())
	assert_lt(delta, 5000)


func test_monotonic_within_same_millisecond() -> void:
	var gen: Ulid = Ulid.new(42)
	var previous: String = gen.next_id("evt_", 1000)
	for i: int in 500:
		var id: String = gen.next_id("evt_", 1000)
		assert_true(id > previous, "%s should sort after %s" % [id, previous])
		previous = id


func test_monotonic_when_clock_goes_backwards() -> void:
	var gen: Ulid = Ulid.new(42)
	var first: String = gen.next_id("evt_", 5000)
	var second: String = gen.next_id("evt_", 4000)
	assert_true(second > first)
	assert_eq(Ulid.decode_time(second.substr(4, 10)), 5000)


func test_later_millisecond_sorts_later() -> void:
	var a: String = Ulid.new(1).next_id("", 2000)
	var b: String = Ulid.new(2).next_id("", 2001)
	assert_true(b > a)


func test_unique_over_many_ids() -> void:
	var gen: Ulid = Ulid.new()
	var seen: Dictionary = {}
	for i: int in 5000:
		seen[gen.next_id("evt_")] = true
	assert_eq(seen.size(), 5000)
