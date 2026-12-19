extends GutTest
## Transport selection and result handling (Day 2). Network transports are exercised end to end
## against wrangler dev; here we check the pure parts and the offline behaviour.

const Transport = preload("res://addons/afterplay/afterplay_transport.gd")
const ConsoleTransport = preload("res://addons/afterplay/afterplay_transport_console.gd")
const WebTransport = preload("res://addons/afterplay/afterplay_transport_web.gd")
const HttpTransport = preload("res://addons/afterplay/afterplay_transport_http.gd")
const Batcher = preload("res://addons/afterplay/afterplay_batcher.gd")

var results: Array = []
var nodes: Array[Node] = []


func before_each() -> void:
	results = []
	nodes = []


func after_each() -> void:
	for n: Node in nodes:
		n.free()


func _collect(batch_number: int, result: int) -> void:
	results.append([batch_number, result])


func test_2xx_is_ok() -> void:
	for status: int in [200, 201, 204]:
		assert_eq(Transport.classify_status(status), Transport.Result.OK, str(status))


func test_network_errors_rate_limits_and_5xx_retry() -> void:
	for status: int in [0, 408, 425, 429, 500, 502, 503]:
		assert_eq(Transport.classify_status(status), Transport.Result.RETRY, str(status))


func test_other_4xx_drop_instead_of_blocking_the_queue() -> void:
	for status: int in [400, 401, 404, 409, 413]:
		assert_eq(Transport.classify_status(status), Transport.Result.DROP, str(status))


func test_console_transport_answers_synchronously() -> void:
	var t: ConsoleTransport = ConsoleTransport.new(false, false)
	nodes.append(t)
	t.batch_done.connect(_collect)
	assert_true(t.is_ready())
	t.send_batch(7, "{}", false)
	assert_eq(results, [[7, Transport.Result.OK]])
	assert_eq(t.sent_count, 1)


func test_web_host_is_absent_outside_the_browser() -> void:
	assert_false(WebTransport.host_available())
	var t: WebTransport = WebTransport.new()
	nodes.append(t)
	t.batch_done.connect(_collect)
	assert_false(t.is_ready())
	assert_eq(t.host_clock(), -1.0)
	t.send_batch(3, "{}", false)
	assert_eq(results, [[3, Transport.Result.RETRY]])


func test_web_end_session_without_a_host_is_a_safe_no_op() -> void:
	var t: WebTransport = WebTransport.new()
	nodes.append(t)
	t.start()
	t.end_session("quit")
	t.end_session("quit")
	assert_false(t.is_ready())


func test_http_transport_retries_until_it_has_a_session() -> void:
	var t: HttpTransport = HttpTransport.new("http://127.0.0.1:9/", "pt_01JFAKEP1AYTE5T000000000AB")
	nodes.append(t)
	assert_eq(t.endpoint, "http://127.0.0.1:9")
	t.batch_done.connect(_collect)
	assert_false(t.is_ready())
	t.send_batch(1, "{}", false)
	assert_eq(results, [[1, Transport.Result.RETRY]])


func test_editor_runs_use_the_console_transport() -> void:
	assert_eq(Afterplay.get_stats()["transport"], "console")
	assert_true(Afterplay.get_stats()["connected"])


func test_rejected_batch_counts_as_dropped_and_clears_backoff() -> void:
	var b: Batcher = Batcher.new(5.0, 50, 500)
	var reasons: Array = []
	b.flush_requested.connect(func(reason: String) -> void: reasons.append(reason))
	for i: int in 3:
		b.push({"id": "evt_%d" % i}, 0.0)
	var batch: Array[Dictionary] = b.take_batch(0.0)
	b.mark_failed(batch, 0.0)
	batch = b.take_batch(1.0)
	b.mark_rejected(batch.size())
	assert_eq(b.dropped_count, 3)
	assert_eq(b.size(), 0)
	b.push({"id": "evt_9"}, 1.0)
	b.tick(6.5)
	assert_eq(reasons, ["interval"], "no retry backoff left after a rejection")
