extends "res://addons/afterplay/afterplay_transport.gd"
## Native builds (and the editor when send_from_editor is on): talks to the API with
## HTTPRequest, which is non-blocking. Creates the session itself and retries with backoff.
## The upload token lives only in memory and is never printed.

const TIMEOUT_SEC: float = 10.0
const MAX_BACKOFF: float = 30.0

var endpoint: String
var playtest_id: String

var _session_id: String = ""
var _token: String = ""
var _session_attempts: int = 0
var _gave_up: bool = false


func _init(p_endpoint: String = "", p_playtest_id: String = "") -> void:
	endpoint = p_endpoint.strip_edges().trim_suffix("/")
	playtest_id = p_playtest_id


func transport_name() -> String:
	return "http"


func start() -> void:
	_create_session()


func is_ready() -> bool:
	return not _token.is_empty()


func send_batch(batch_number: int, body: String, _final: bool) -> void:
	# Out of the tree (the game is exiting: children leave before the autoload's _exit_tree),
	# HTTPRequest can't run. A window close request still sends while we are in the tree.
	if not is_ready() or not is_inside_tree():
		batch_done.emit(batch_number, Result.RETRY)
		return
	var req: HTTPRequest = _new_request()
	req.request_completed.connect(_on_batch_response.bind(req, batch_number))
	var err: Error = req.request(
		"%s/v1/sessions/%s/events" % [endpoint, _session_id], _headers(true), HTTPClient.METHOD_POST, body)
	if err != OK:
		req.queue_free()
		batch_done.emit(batch_number, Result.RETRY)


func end_session(reason: String) -> void:
	if not is_ready() or not is_inside_tree():
		return
	var req: HTTPRequest = _new_request()
	req.request_completed.connect(func(_r: int, _c: int, _h: PackedStringArray, _b: PackedByteArray) -> void: req.queue_free())
	if req.request("%s/v1/sessions/%s/end" % [endpoint, _session_id], _headers(true),
			HTTPClient.METHOD_POST, JSON.stringify({"reason": reason})) != OK:
		req.queue_free()


func _create_session() -> void:
	if _gave_up or not is_inside_tree():
		return
	var req: HTTPRequest = _new_request()
	req.request_completed.connect(_on_session_response.bind(req))
	var body: String = JSON.stringify({"playtestId": playtest_id, "consentAudio": false})
	if req.request(endpoint + "/v1/sessions", _headers(false), HTTPClient.METHOD_POST, body) != OK:
		req.queue_free()
		_retry_session()


func _on_session_response(result: int, code: int, _headers_in: PackedStringArray, body: PackedByteArray, req: HTTPRequest) -> void:
	req.queue_free()
	if result == HTTPRequest.RESULT_SUCCESS and code == 201:
		var parsed: Variant = JSON.parse_string(body.get_string_from_utf8())
		if parsed is Dictionary and (parsed as Dictionary).has("sessionId") and (parsed as Dictionary).has("uploadToken"):
			var data: Dictionary = parsed
			_session_id = str(data["sessionId"])
			_token = str(data["uploadToken"])
			print("[afterplay] API session %s (%s)" % [_session_id, str(data.get("testerLabel", ""))])
			session_ready.emit(_session_id)
			return
	if result == HTTPRequest.RESULT_SUCCESS and (code == 400 or code == 404):
		_gave_up = true
		push_warning("[afterplay] API rejected playtest_id (HTTP %d); events stay buffered locally." % code)
		return
	_retry_session()


func _on_batch_response(result: int, code: int, _headers_in: PackedStringArray, _body: PackedByteArray, req: HTTPRequest, batch_number: int) -> void:
	req.queue_free()
	var status: int = code if result == HTTPRequest.RESULT_SUCCESS else 0
	batch_done.emit(batch_number, classify_status(status))


func _retry_session() -> void:
	_session_attempts += 1
	var delay: float = minf(pow(2.0, float(_session_attempts - 1)), MAX_BACKOFF)
	# process_always + ignore_time_scale: retries continue while the game is paused or slowed.
	get_tree().create_timer(delay, true, false, true).timeout.connect(_create_session)


func _new_request() -> HTTPRequest:
	var req: HTTPRequest = HTTPRequest.new()
	req.timeout = TIMEOUT_SEC
	req.process_mode = Node.PROCESS_MODE_ALWAYS
	add_child(req)
	return req


func _headers(with_auth: bool) -> PackedStringArray:
	var h: PackedStringArray = PackedStringArray(["Content-Type: application/json"])
	if with_auth:
		h.append("Authorization: Bearer " + _token)
	return h
