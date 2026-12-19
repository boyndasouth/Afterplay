extends "res://addons/afterplay/afterplay_transport.gd"
## Web export: hands batches to the host page's window.afterplayHost, which owns the API
## session, the upload token and fetch(). Keeps network code out of GDScript on web (SPEC §6).
## Host contract: api/src/play/host-bridge.ts. JavaScriptBridge callbacks get one Array of args.

const HOST_NAME: String = "afterplayHost"

var _host: JavaScriptObject = null
var _session_cb: JavaScriptObject = null
var _batch_cb: JavaScriptObject = null
var _hide_cb: JavaScriptObject = null
var _connected: bool = false


static func host_available() -> bool:
	return OS.has_feature("web") and JavaScriptBridge.get_interface(HOST_NAME) != null


func transport_name() -> String:
	return "web"


func start() -> void:
	_host = JavaScriptBridge.get_interface(HOST_NAME)
	if _host == null:
		return
	# Keep references: callbacks are freed with their JavaScriptObject.
	_session_cb = JavaScriptBridge.create_callback(_on_js_session)
	_batch_cb = JavaScriptBridge.create_callback(_on_js_batch)
	_hide_cb = JavaScriptBridge.create_callback(_on_js_page_hide)
	_host.call("onPageHide", _hide_cb)
	_host.call("onSession", _session_cb)


func is_ready() -> bool:
	return _connected


func host_clock() -> float:
	if _host == null:
		return -1.0
	return float(_host.call("now"))


func host_playtest_id() -> String:
	if _host == null:
		return ""
	var id: Variant = _host.get("playtestId")
	return str(id) if id != null else ""


func send_batch(batch_number: int, body: String, final: bool) -> void:
	if _host == null:
		batch_done.emit(batch_number, Result.RETRY)
		return
	_host.call("sendBatch", batch_number, body, _batch_cb, final)


## Tells the host page the game ended the session (quit, window closed, tree exit). On the
## player page this lets it flush the last audio chunk and call /end. Hosts without
## endSession (older bridges) are left alone; never raises if the page is gone.
func end_session(reason: String) -> void:
	if _host == null:
		return
	if _host.get("endSession") == null:
		return
	_host.call("endSession", reason)


func _on_js_session(args: Array) -> void:
	if args.is_empty():
		return
	var parsed: Variant = JSON.parse_string(str(args[0]))
	if parsed is Dictionary and (parsed as Dictionary).has("sessionId"):
		_connected = true
		session_ready.emit(str((parsed as Dictionary)["sessionId"]))


func _on_js_batch(args: Array) -> void:
	if args.size() < 2:
		return
	batch_done.emit(int(args[0]), classify_status(int(args[1])))


func _on_js_page_hide(_args: Array) -> void:
	page_hidden.emit()
