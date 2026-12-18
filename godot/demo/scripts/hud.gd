extends CanvasLayer
## Demo HUD: controls, key/deaths/zone, flash messages, and a live Afterplay counter.
## It only reads Afterplay (signals + get_stats); it never drives it.

const INK: Color = Color("f2efe6")
const MUTED: Color = Color("8a93a6")
const ACCENT: Color = Color("e8b931")

var _status: Label
var _message: Label
var _telemetry: Label
var _message_tween: Tween
var _deaths: int = 0
var _has_key: bool = false


func _ready() -> void:
	var box: VBoxContainer = VBoxContainer.new()
	box.position = Vector2(16, 12)
	add_child(box)
	box.add_child(_make_label("Ember Hollow · Level 2", 20, INK))
	box.add_child(_make_label("A/D or arrows: move   Space/W/Up: jump   Esc: quit", 14, MUTED))
	_status = _make_label("", 16, INK)
	box.add_child(_status)

	_message = _make_label("", 26, ACCENT)
	_message.set_anchors_and_offsets_preset(Control.PRESET_CENTER_TOP)
	_message.offset_top = 120
	_message.grow_horizontal = Control.GROW_DIRECTION_BOTH
	_message.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	add_child(_message)

	_telemetry = _make_label("", 13, MUTED)
	_telemetry.set_anchors_and_offsets_preset(Control.PRESET_BOTTOM_LEFT)
	_telemetry.offset_left = 16
	_telemetry.offset_top = -32
	add_child(_telemetry)

	Afterplay.event_recorded.connect(_on_afterplay_event)
	Afterplay.batch_flushed.connect(_on_afterplay_batch)
	_refresh()


func set_deaths(count: int) -> void:
	_deaths = count
	_refresh()


func set_has_key(value: bool) -> void:
	_has_key = value
	_refresh()


func flash(text: String, seconds: float = 2.5) -> void:
	if _message_tween != null:
		_message_tween.kill()
	_message.text = text
	_message.modulate.a = 1.0
	_message_tween = create_tween()
	_message_tween.tween_interval(seconds)
	_message_tween.tween_property(_message, "modulate:a", 0.0, 0.6)


func show_complete(deaths: int, seconds: float) -> void:
	if _message_tween != null:
		_message_tween.kill()
	_message.modulate.a = 1.0
	_message.text = "Level complete!  %d deaths · %.1fs\nR to play again · Esc to quit" % [deaths, seconds]


func _on_afterplay_event(_event: Dictionary) -> void:
	_refresh()


func _on_afterplay_batch(_batch_number: int, _size: int) -> void:
	_refresh()


func _refresh() -> void:
	var stats: Dictionary = Afterplay.get_stats()
	var zone: String = stats.get("zone_name", "")
	_status.text = "Key: %s   Deaths: %d   Zone: %s%s" % [
		"yes" if _has_key else "no",
		_deaths,
		zone if not zone.is_empty() else "-",
		"   (idle)" if stats.get("idle", false) else "",
	]
	_telemetry.text = "Afterplay %s · %d events · %d batches · %d buffered · %d dropped" % [
		stats.get("session_id", ""), stats.get("events", 0), stats.get("batches", 0),
		stats.get("buffered", 0), stats.get("dropped", 0),
	]


func _make_label(text: String, font_size: int, color: Color) -> Label:
	var label: Label = Label.new()
	label.text = text
	label.add_theme_font_size_override("font_size", font_size)
	label.add_theme_color_override("font_color", color)
	label.add_theme_color_override("font_outline_color", Color(0, 0, 0, 0.8))
	label.add_theme_constant_override("outline_size", 4)
	return label
