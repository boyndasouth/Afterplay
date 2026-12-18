extends GutTest
## Flush thresholds (5s / 50 events), buffer cap (500, drop oldest), retry backoff.

const Batcher = preload("res://addons/afterplay/afterplay_batcher.gd")

var b: Batcher
var reasons: Array = []


func before_each() -> void:
	b = Batcher.new(5.0, 50, 500)
	reasons = []
	b.flush_requested.connect(func(reason: String) -> void: reasons.append(reason))


func _ev(i: int) -> Dictionary:
	return {"id": "evt_%d" % i}


func _push_many(count: int, now: float = 0.0, start: int = 0) -> void:
	for i: int in count:
		b.push(_ev(start + i), now)


func test_no_flush_below_50_events() -> void:
	_push_many(49)
	assert_eq(reasons, [])


func test_flush_requested_at_50_events() -> void:
	_push_many(50)
	assert_eq(reasons, ["count"])


func test_take_batch_returns_at_most_50_oldest_first() -> void:
	_push_many(120)
	var batch: Array[Dictionary] = b.take_batch(1.0)
	assert_eq(batch.size(), 50)
	assert_eq(batch[0]["id"], "evt_0")
	assert_eq(batch[49]["id"], "evt_49")
	assert_eq(b.size(), 70)


func test_no_interval_flush_before_5s() -> void:
	_push_many(1)
	b.tick(4.9)
	assert_eq(reasons, [])


func test_interval_flush_at_5s() -> void:
	_push_many(1)
	b.tick(5.0)
	assert_eq(reasons, ["interval"])


func test_empty_buffer_never_requests_flush() -> void:
	b.tick(5.0)
	b.tick(12.0)
	assert_eq(reasons, [])


func test_interval_counts_from_last_flush() -> void:
	_push_many(3)
	b.take_batch(3.0)
	_push_many(1, 3.5)
	b.tick(7.9)
	assert_eq(reasons, [])
	b.tick(8.0)
	assert_eq(reasons, ["interval"])


func test_buffer_cap_drops_oldest() -> void:
	_push_many(510)
	assert_eq(b.size(), 500)
	assert_eq(b.dropped_count, 10)
	assert_eq(b.pushed_count, 510)
	assert_eq(b.peek(0)["id"], "evt_10")
	assert_eq(b.peek(499)["id"], "evt_509")


func test_failed_batch_is_requeued_at_front() -> void:
	_push_many(3)
	var batch: Array[Dictionary] = b.take_batch(0.0)
	_push_many(1, 0.0, 3)
	b.mark_failed(batch, 0.0)
	assert_eq(b.size(), 4)
	assert_eq(b.peek(0)["id"], "evt_0")
	assert_eq(b.peek(3)["id"], "evt_3")


func test_retry_waits_for_backoff() -> void:
	_push_many(3)
	b.mark_failed(b.take_batch(0.0), 0.0)
	b.tick(0.5)
	assert_eq(reasons, [], "first retry after 1s")
	b.tick(1.0)
	assert_eq(reasons, ["retry"])


func test_backoff_doubles() -> void:
	_push_many(3)
	b.mark_failed(b.take_batch(0.0), 0.0)
	b.mark_failed(b.take_batch(1.0), 1.0)
	b.tick(2.9)
	assert_eq(reasons, [], "second retry after 2s")
	b.tick(3.0)
	assert_eq(reasons, ["retry"])


func test_count_trigger_suppressed_during_backoff() -> void:
	_push_many(3)
	b.mark_failed(b.take_batch(0.0), 0.0)
	_push_many(60, 0.5, 3)
	assert_eq(reasons, [])


func test_mark_sent_clears_backoff() -> void:
	_push_many(3)
	b.mark_failed(b.take_batch(0.0), 0.0)
	b.take_batch(1.0)
	b.mark_sent()
	_push_many(50, 1.2, 3)
	assert_eq(reasons, ["count"])


func test_requeue_respects_cap() -> void:
	_push_many(500)
	var batch: Array[Dictionary] = b.take_batch(0.0)
	_push_many(50, 0.0, 500)
	b.mark_failed(batch, 0.0)
	assert_eq(b.size(), 500)
	assert_eq(b.dropped_count, 50)
	assert_eq(b.peek(0)["id"], "evt_50", "the oldest (failed) events were dropped")
