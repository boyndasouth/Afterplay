extends Node
## Afterplay autoload: records playtest telemetry (SPEC §6).
##
## It only OBSERVES the host game: it reads the tracked node's position, listens to input
## without consuming it, and hears from AfterplayZones. It never changes the game's nodes,
## scenes or files. Its only write is its own log in user://.
##
## Public API:
##   Afterplay.track_player(node)              position source, required
##   Afterplay.event(type, data = {})          custom event
##   Afterplay.death(cause)
##   Afterplay.checkpoint(id)
##   Afterplay.level_start(level_id)
##   Afterplay.level_end(level_id, result)     "complete" | "quit"

## Fired for every recorded event (read-only; handy for debug HUDs).
signal event_recorded(event: Dictionary)
## Fired after a batch has been handed to the transport successfully.
signal batch_flushed(batch_number: int, size: int)

const VERSION: String = "0.1.0"
const CONFIG_PATH: String = "res://addons/afterplay/afterplay_config.tres"
const LOG_PATH: String = "user://afterplay_log.jsonl"
const MAX_FLUSH_LOOPS: int = 20

const AfterplayConfig = preload("res://addons/afterplay/afterplay_config.gd")
const Ulid = preload("res://addons/afterplay/afterplay_ulid.gd")
const IdleDetector = preload("res://addons/afterplay/afterplay_idle_detector.gd")
const Batcher = preload("res://addons/afterplay/afterplay_batcher.gd")
const Events = preload("res://addons/afterplay/afterplay_event.gd")
const AfterplayZone = preload("res://addons/afterplay/afterplay_zone.gd")

var config: AfterplayConfig
var session_id: String = ""

var _ulid: Ulid
var _idle: IdleDetector
var _batcher: Batcher
var _start_usec: int = 0

var _player: Node2D = null
var _last_pos: Vector2 = Vector2.ZERO
var _has_last_pos: bool = false
var _speed: float = 0.0
var _input_since_tick: bool = false
var _sample_accum: float = 0.0

var _zone_stack: Array[AfterplayZone] = []
var _zone_enter_t: Dictionary = {}  # zone instance id -> t

var _level_id: String = ""
var _level_start_t: float = 0.0
var _between_levels: bool = false  # true after level_end until the next level_start

var _batch_number: int = 0
var _in_flight: bool = false
var _last_send_ok: bool = true
var _quit_recorded: bool = false
var _session_ended: bool = false
var _log_warned: bool = false


func _ready() -> void:
	# Keep the clock and sampling running even if the game pauses the tree.
	process_mode = Node.PROCESS_MODE_ALWAYS
	config = _load_config()
	_ulid = Ulid.new()
	_idle = IdleDetector.new(config.idle_seconds, config.idle_speed_threshold)
	_idle.idle_started.connect(_on_idle_started)
	_idle.idle_ended.connect(_on_idle_ended)
	_batcher = Batcher.new(config.flush_interval, config.flush_max_events, config.buffer_cap)
	_batcher.flush_requested.connect(_on_flush_requested)
	_start_usec = Time.get_ticks_usec()
	session_id = _ulid.next_id("ses_")
	if not config.enabled:
		return
	print("[afterplay] v%s session %s (log: %s)" % [VERSION, session_id, ProjectSettings.globalize_path(LOG_PATH)])
	_record("session_start", {
		"playtest_id": config.playtest_id,
		"addon_version": VERSION,
		"engine": Engine.get_version_info().get("string", ""),
		"platform": OS.get_name(),
	})


# --- Public API -------------------------------------------------------------

## Sets the node whose position is sampled. Required for pos, idle and zone events.
func track_player(node: Node2D) -> void:
	_player = node
	_has_last_pos = false
	_speed = 0.0
	_zone_stack.clear()
	_zone_enter_t.clear()
	_idle.reset()


## Records a custom event. Schema types such as "respawn" are kept as-is; anything else
## becomes type "custom" with data.name = type.
func event(type: String, data: Dictionary = {}) -> void:
	var resolved: String = Events.resolve_custom_type(type)
	var payload: Dictionary = data.duplicate()
	if resolved == "custom":
		payload["name"] = type
	_record(resolved, payload)


func death(cause: String) -> void:
	_record("death", {"cause": cause})


func checkpoint(id: String) -> void:
	_record("checkpoint", {"checkpoint_id": id})


func level_start(level_id: String) -> void:
	_level_id = level_id
	_level_start_t = now()
	_between_levels = false
	_idle.reset()
	_record("level_start", {"level_id": level_id})


## result: "complete" | "quit". Flushes immediately.
func level_end(level_id: String, result: String) -> void:
	_idle.finish(now())
	_record("level_end", {
		"level_id": level_id,
		"result": result,
		"duration": now() - _level_start_t,
	})
	if result == "quit":
		_record_quit("level_end")
	_level_id = ""
	_between_levels = true
	flush()


## Seconds since session start (monotonic).
func now() -> float:
	return float(Time.get_ticks_usec() - _start_usec) / 1000000.0


## Sends everything buffered right now, in batches.
func flush() -> void:
	var loops: int = 0
	while _batcher.size() > 0 and not _in_flight and loops < MAX_FLUSH_LOOPS:
		if not _flush_once():
			break
		loops += 1


## Read-only counters for debug UIs and the event-loss check.
func get_stats() -> Dictionary:
	var zone: AfterplayZone = _current_zone()
	return {
		"session_id": session_id,
		"events": _batcher.pushed_count,
		"dropped": _batcher.dropped_count,
		"buffered": _batcher.size(),
		"batches": _batch_number,
		"zone_id": zone.zone_id if zone != null else "",
		"zone_name": zone.display_name if zone != null else "",
		"idle": _idle.is_idle,
	}


# --- Sampling ---------------------------------------------------------------

func _physics_process(delta: float) -> void:
	if not config.enabled or _session_ended:
		return
	var t: float = now()
	var player: Node2D = _get_player()
	if player != null:
		var pos: Vector2 = player.global_position
		if _has_last_pos and delta > 0.0:
			_speed = pos.distance_to(_last_pos) / delta
		_last_pos = pos
		_has_last_pos = true

	var has_input: bool = _input_since_tick or Input.is_anything_pressed()
	_input_since_tick = false
	var sampling: bool = player != null and not _between_levels
	if sampling:
		_idle.update(t, has_input, _speed)

	_sample_accum += delta
	var interval: float = 1.0 / maxf(config.sample_hz, 0.1)
	if _sample_accum >= interval:
		_sample_accum = fmod(_sample_accum, interval)
		if sampling:
			_record("pos", {}, null, false)

	_batcher.tick(t)


## Observes input without consuming it (never calls set_input_as_handled).
func _input(input_event: InputEvent) -> void:
	if input_event is InputEventJoypadMotion:
		if absf((input_event as InputEventJoypadMotion).axis_value) > 0.3:
			_input_since_tick = true
	elif input_event is InputEventKey or input_event is InputEventMouseButton \
			or input_event is InputEventJoypadButton or input_event is InputEventScreenTouch:
		if input_event.is_pressed():
			_input_since_tick = true


func _on_idle_started(_t: float, since: float) -> void:
	_record("idle_start", {"since": since})


func _on_idle_ended(_t: float, duration: float) -> void:
	_record("idle_end", {"duration": duration})


# --- Zones (called by AfterplayZone; addon-internal) ----------------------------

func _zone_entered(zone: AfterplayZone, body: Node2D) -> void:
	if body == null or body != _get_player() or zone in _zone_stack:
		return
	_zone_stack.append(zone)
	_zone_enter_t[zone.get_instance_id()] = now()
	_record("zone_enter", {"display_name": zone.display_name}, zone)


func _zone_exited(zone: AfterplayZone, body: Node2D) -> void:
	if body == null or body != _get_player():
		return
	var index: int = _zone_stack.find(zone)
	if index == -1:
		return
	_zone_stack.remove_at(index)
	var entered: float = _zone_enter_t.get(zone.get_instance_id(), now())
	_zone_enter_t.erase(zone.get_instance_id())
	_record("zone_exit", {"display_name": zone.display_name, "duration": now() - entered}, zone)


func _current_zone() -> AfterplayZone:
	# Zones freed with their scene (e.g. on reload) disappear without an exit signal.
	for i: int in range(_zone_stack.size() - 1, -1, -1):
		if not is_instance_valid(_zone_stack[i]):
			_zone_stack.remove_at(i)
	return _zone_stack.back() if not _zone_stack.is_empty() else null


# --- Recording --------------------------------------------------------------

func _record(type: String, data: Dictionary = {}, zone: AfterplayZone = null, with_node_path: bool = true) -> void:
	if not config.enabled or _session_ended:
		return
	var t: float = now()
	var ev: Dictionary = Events.build(_ulid.next_id("evt_"), session_id, t, type, data)
	var player: Node2D = _get_player()
	if player != null:
		ev["x"] = snappedf(player.global_position.x, 0.1)
		ev["y"] = snappedf(player.global_position.y, 0.1)
	var z: AfterplayZone = zone if zone != null else _current_zone()
	if z != null:
		ev["zone_id"] = z.zone_id
		if with_node_path:
			ev["node_path"] = _scene_path(z)
	_batcher.push(ev, t)
	event_recorded.emit(ev)


func _record_quit(reason: String) -> void:
	if _quit_recorded:
		return
	_quit_recorded = true
	_record("quit", {"reason": reason})


func _get_player() -> Node2D:
	if _player != null and is_instance_valid(_player) and _player.is_inside_tree():
		return _player
	return null


## Path relative to the running scene, e.g. "Level2/Zones/SpikeCorridor".
func _scene_path(node: Node) -> String:
	var scene: Node = get_tree().current_scene
	if scene == null:
		return str(node.get_path())
	if node == scene:
		return String(scene.name)
	if scene.is_ancestor_of(node):
		return "%s/%s" % [scene.name, scene.get_path_to(node)]
	return str(node.get_path())


# --- Flushing & transport ---------------------------------------------------

func _on_flush_requested(_reason: String) -> void:
	_flush_once()


func _flush_once() -> bool:
	if _in_flight or _batcher.size() == 0:
		return true
	var batch: Array[Dictionary] = _batcher.take_batch(now())
	_batch_number += 1
	_in_flight = true
	_send_batch(batch, _batch_number)
	# A synchronous transport has already reported back; an async one (Day 2) reports later.
	return not _in_flight and _last_send_ok


## TRANSPORT: the only place a batch leaves the addon. Must call _on_batch_result exactly once.
## v0 prints one JSON line per batch (and appends it to user://afterplay_log.jsonl).
## Day 2 replaces the body with JavaScriptBridge (web) / HTTPRequest (native) and calls
## _on_batch_result from the response callback.
func _send_batch(batch: Array[Dictionary], batch_number: int) -> void:
	var line: String = JSON.stringify({
		"playtest_id": config.playtest_id,
		"session_id": session_id,
		"batch": batch_number,
		"sent_at": Ulid.now_ms(),
		"events": batch,
	})
	if config.print_to_console:
		print(line)
	if config.log_to_file:
		_append_log(line)
	_on_batch_result(batch, batch_number, true)


func _on_batch_result(batch: Array[Dictionary], batch_number: int, ok: bool) -> void:
	_in_flight = false
	_last_send_ok = ok
	if ok:
		_batcher.mark_sent()
		batch_flushed.emit(batch_number, batch.size())
	else:
		_batcher.mark_failed(batch, now())


func _append_log(line: String) -> void:
	var file: FileAccess = FileAccess.open(LOG_PATH, FileAccess.READ_WRITE)
	if file == null:
		file = FileAccess.open(LOG_PATH, FileAccess.WRITE)
	if file == null:
		if not _log_warned:
			_log_warned = true
			push_warning("[afterplay] can't write %s (error %d); console only." % [LOG_PATH, FileAccess.get_open_error()])
		return
	file.seek_end()
	file.store_line(line)
	file.close()


# --- Session end ------------------------------------------------------------

func _notification(what: int) -> void:
	if what == NOTIFICATION_WM_CLOSE_REQUEST:
		_end_session("window_closed")


func _exit_tree() -> void:
	_end_session("exit")


## Closing the game mid-level counts as quitting that level.
func _end_session(reason: String) -> void:
	if _session_ended or config == null or not config.enabled:
		return
	if not _level_id.is_empty():
		_idle.finish(now())
		_record("level_end", {"level_id": _level_id, "result": "quit", "duration": now() - _level_start_t, "reason": reason})
		_record_quit(reason)
		_level_id = ""
	flush()
	_session_ended = true


func _load_config() -> AfterplayConfig:
	var res: Resource = load(CONFIG_PATH) if ResourceLoader.exists(CONFIG_PATH) else null
	if res is AfterplayConfig:
		return res as AfterplayConfig
	push_warning("[afterplay] %s missing or invalid; using defaults." % CONFIG_PATH)
	return AfterplayConfig.new()
