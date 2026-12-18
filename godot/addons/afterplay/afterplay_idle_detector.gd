extends RefCounted
## Idle state machine (pure logic, no nodes).
## "Still" = no input AND speed below threshold. Still for >= idle_seconds -> idle_started.
## Any input or movement while idle -> idle_ended with the full still duration
## (measured from the moment stillness began, not from when idle was detected).

signal idle_started(t: float, since: float)
signal idle_ended(t: float, duration: float)

var idle_seconds: float
var speed_threshold: float
var is_idle: bool = false

var _still_since: float = -1.0


func _init(p_idle_seconds: float = 4.0, p_speed_threshold: float = 8.0) -> void:
	idle_seconds = p_idle_seconds
	speed_threshold = p_speed_threshold


## Feed one sample. t = session clock (s), speed in px/s.
func update(t: float, has_input: bool, speed: float) -> void:
	if _still_since < 0.0:
		_still_since = t
	var active: bool = has_input or speed >= speed_threshold
	if active:
		if is_idle:
			is_idle = false
			idle_ended.emit(t, t - _still_since)
		_still_since = t
	elif not is_idle and t - _still_since >= idle_seconds:
		is_idle = true
		idle_started.emit(t, _still_since)


## Closes an open idle stretch (level end, session end) and restarts the clock on the next update.
func finish(t: float) -> void:
	if is_idle:
		is_idle = false
		idle_ended.emit(t, t - _still_since)
	_still_since = -1.0


## Forget any partial stillness without emitting anything.
func reset() -> void:
	is_idle = false
	_still_since = -1.0
