extends GutTest
## Idle state machine: no input AND speed < threshold for >= 4s.

const IdleDetector = preload("res://addons/afterplay/afterplay_idle_detector.gd")

var det: IdleDetector
var started: Array = []
var ended: Array = []


func before_each() -> void:
	det = IdleDetector.new(4.0, 8.0)
	started = []
	ended = []
	det.idle_started.connect(func(t: float, since: float) -> void: started.append([t, since]))
	det.idle_ended.connect(func(t: float, duration: float) -> void: ended.append([t, duration]))


## Feeds samples every 0.5s from t0 to t1 inclusive.
func _feed(t0: float, t1: float, has_input: bool, speed: float) -> void:
	var t: float = t0
	while t <= t1 + 0.0001:
		det.update(t, has_input, speed)
		t += 0.5


func test_no_idle_before_threshold() -> void:
	_feed(0.0, 3.5, false, 0.0)
	assert_eq(started.size(), 0)
	assert_false(det.is_idle)


func test_idle_starts_at_threshold() -> void:
	_feed(0.0, 4.0, false, 0.0)
	assert_eq(started.size(), 1)
	assert_eq(started[0][0], 4.0)
	assert_eq(started[0][1], 0.0, "since = when stillness began")
	assert_true(det.is_idle)


func test_idle_start_emitted_once() -> void:
	_feed(0.0, 20.0, false, 0.0)
	assert_eq(started.size(), 1)


func test_input_ends_idle_with_full_duration() -> void:
	_feed(0.0, 6.0, false, 0.0)
	det.update(6.5, true, 0.0)
	assert_eq(ended.size(), 1)
	assert_eq(ended[0][0], 6.5)
	assert_almost_eq(float(ended[0][1]), 6.5, 0.0001)
	assert_false(det.is_idle)


func test_movement_ends_idle() -> void:
	_feed(0.0, 5.0, false, 0.0)
	det.update(5.5, false, 50.0)
	assert_eq(ended.size(), 1)


func test_slow_drift_below_threshold_still_counts_as_idle() -> void:
	_feed(0.0, 4.0, false, 7.9)
	assert_eq(started.size(), 1)


func test_input_without_movement_prevents_idle() -> void:
	# e.g. holding a direction while pressed against a wall
	_feed(0.0, 10.0, true, 0.0)
	assert_eq(started.size(), 0)


func test_movement_without_input_prevents_idle() -> void:
	# e.g. riding a moving platform
	_feed(0.0, 10.0, false, 100.0)
	assert_eq(started.size(), 0)


func test_activity_resets_the_still_timer() -> void:
	_feed(0.0, 3.5, false, 0.0)
	det.update(3.6, true, 0.0)
	_feed(4.0, 7.0, false, 0.0)
	assert_eq(started.size(), 0, "only 3.4s still since the input")
	det.update(7.7, false, 0.0)
	assert_eq(started.size(), 1)
	assert_almost_eq(float(started[0][1]), 3.6, 0.0001)


func test_second_idle_stretch() -> void:
	_feed(0.0, 5.0, false, 0.0)
	det.update(5.5, true, 0.0)
	_feed(6.0, 10.0, false, 0.0)
	assert_eq(started.size(), 2)
	assert_eq(ended.size(), 1)
	assert_almost_eq(float(started[1][1]), 5.5, 0.0001)


func test_finish_closes_open_idle() -> void:
	_feed(0.0, 5.0, false, 0.0)
	det.finish(9.0)
	assert_eq(ended.size(), 1)
	assert_eq(ended[0][1], 9.0)
	assert_false(det.is_idle)


func test_finish_when_active_emits_nothing() -> void:
	_feed(0.0, 2.0, false, 0.0)
	det.finish(2.5)
	assert_eq(ended.size(), 0)


func test_clock_restarts_after_finish() -> void:
	_feed(0.0, 3.0, false, 0.0)
	det.finish(3.0)
	_feed(10.0, 13.5, false, 0.0)
	assert_eq(started.size(), 0, "stillness counted from the first update after finish")
	det.update(14.0, false, 0.0)
	assert_eq(started.size(), 1)
