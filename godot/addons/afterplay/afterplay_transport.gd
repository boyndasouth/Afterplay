extends Node
## Base class for where batches go (SPEC §6). The autoload owns exactly one transport:
##   web export with an afterplayHost page -> afterplay_transport_web.gd  (JavaScriptBridge -> host fetch)
##   native export with endpoint + playtest_id -> afterplay_transport_http.gd (HTTPRequest)
##   editor, tests, or nothing configured  -> afterplay_transport_console.gd (print + user:// log)
## Contract: every send_batch() is answered by exactly one batch_done, possibly synchronously.
## A transport must never block the main thread or raise; network trouble becomes Result.RETRY.

## The API session exists; events must carry this id from now on.
signal session_ready(session_id: String)
## Outcome of send_batch(batch_number, ...). result is a Result value.
signal batch_done(batch_number: int, result: int)
## The page is being hidden/unloaded (web only); flush synchronously now.
signal page_hidden

enum Result { OK, RETRY, DROP }


func transport_name() -> String:
	return "none"


func start() -> void:
	pass


## True once batches can be sent (e.g. the API session exists).
func is_ready() -> bool:
	return false


## Seconds on the host's session clock, or -1.0 if the game owns the clock.
func host_clock() -> float:
	return -1.0


## Playtest id supplied by the host page, or "" to use the config value.
func host_playtest_id() -> String:
	return ""


## body is the JSON batch envelope. final = page/game is closing; send without waiting.
func send_batch(_batch_number: int, _body: String, _final: bool) -> void:
	pass


func end_session(_reason: String) -> void:
	pass


## Maps an HTTP status (0 = network error/timeout) to what the batcher should do.
## 2xx: sent. 0, 408, 425, 429, 5xx: try again later with backoff.
## Any other 4xx: the server will never accept this batch (bad token, too large, invalid),
## so drop it rather than block the queue forever.
static func classify_status(status: int) -> int:
	if status >= 200 and status < 300:
		return Result.OK
	if status == 0 or status == 408 or status == 425 or status == 429 or status >= 500:
		return Result.RETRY
	return Result.DROP
