extends RefCounted
## Event buffer + flush policy (pure logic, no nodes, no I/O).
## - Requests a flush every flush_interval seconds, or as soon as max_batch events are waiting.
## - Holds at most buffer_cap events; past that it drops the OLDEST so memory stays bounded
##   and the game never stalls, even if the transport is down for a long time.
## - After a failed send the batch goes back to the front and retries back off exponentially.

signal flush_requested(reason: String)

const MAX_BACKOFF: float = 30.0

var flush_interval: float
var max_batch: int
var buffer_cap: int

var pushed_count: int = 0
var dropped_count: int = 0

var _buffer: Array[Dictionary] = []
var _last_flush_t: float = 0.0
var _failures: int = 0
var _retry_at: float = 0.0


func _init(p_flush_interval: float = 5.0, p_max_batch: int = 50, p_buffer_cap: int = 500) -> void:
	flush_interval = p_flush_interval
	max_batch = maxi(p_max_batch, 1)
	buffer_cap = maxi(p_buffer_cap, max_batch)


func size() -> int:
	return _buffer.size()


func peek(index: int) -> Dictionary:
	return _buffer[index]


func push(event: Dictionary, now: float) -> void:
	_buffer.append(event)
	pushed_count += 1
	_trim()
	if _buffer.size() >= max_batch and not _waiting_for_retry(now):
		flush_requested.emit("count")


## Call regularly with the session clock; requests time-based flushes and retries.
func tick(now: float) -> void:
	if _waiting_for_retry(now):
		return
	if _failures > 0 and not _buffer.is_empty():
		flush_requested.emit("retry")
		return
	if now - _last_flush_t >= flush_interval:
		if _buffer.is_empty():
			_last_flush_t = now
		else:
			flush_requested.emit("interval")


## Removes and returns up to max_batch of the oldest events.
func take_batch(now: float) -> Array[Dictionary]:
	var out: Array[Dictionary] = []
	var n: int = mini(max_batch, _buffer.size())
	for i: int in n:
		out.append(_buffer[i])
	for i: int in n:
		_buffer.pop_front()
	_last_flush_t = now
	return out


func mark_sent() -> void:
	_failures = 0
	_retry_at = 0.0


## The server refused a batch for good (e.g. 4xx): count it as dropped and clear the backoff.
func mark_rejected(count: int) -> void:
	dropped_count += count
	_failures = 0
	_retry_at = 0.0


## Puts a failed batch back at the front (still respecting the cap) and schedules a retry.
func mark_failed(batch: Array[Dictionary], now: float) -> void:
	var merged: Array[Dictionary] = []
	merged.append_array(batch)
	merged.append_array(_buffer)
	_buffer = merged
	_trim()
	_failures += 1
	_retry_at = now + minf(pow(2.0, float(_failures - 1)), MAX_BACKOFF)


func _waiting_for_retry(now: float) -> bool:
	return _failures > 0 and now < _retry_at


func _trim() -> void:
	while _buffer.size() > buffer_cap:
		_buffer.pop_front()
		dropped_count += 1
