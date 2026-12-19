extends "res://addons/afterplay/afterplay_transport.gd"
## Editor / offline fallback: prints one JSON line per batch and appends it to
## user://afterplay_log.jsonl (the Day 1 behaviour). Always succeeds, synchronously.

const LOG_PATH: String = "user://afterplay_log.jsonl"

var print_to_console: bool = true
var log_to_file: bool = true
var sent_count: int = 0
var _log_warned: bool = false


func _init(p_print_to_console: bool = true, p_log_to_file: bool = true) -> void:
	print_to_console = p_print_to_console
	log_to_file = p_log_to_file


func transport_name() -> String:
	return "console"


func is_ready() -> bool:
	return true


func send_batch(batch_number: int, body: String, _final: bool) -> void:
	if print_to_console:
		print(body)
	if log_to_file:
		_append_log(body)
	sent_count += 1
	batch_done.emit(batch_number, Result.OK)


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
