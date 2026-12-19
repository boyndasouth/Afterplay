extends Resource
## Afterplay settings. Edit afterplay_config.tres in the Inspector.

## Master switch. When off, the addon records nothing.
@export var enabled: bool = true
## Ingest API base URL for NATIVE builds, e.g. http://127.0.0.1:8787 or https://afterplay-api.<you>.workers.dev.
## Web exports ignore it: the page that hosts the game (served by the Worker) talks to the API.
@export var endpoint: String = ""
## Playtest for native builds (pt_<ULID> from POST /v1/playtests). Web exports take it from the URL.
@export var playtest_id: String = "pt_local"
## Also upload when running from the editor (needs endpoint + playtest_id). Off: the editor logs locally.
@export var send_from_editor: bool = false

@export_group("Sampling")
## Position samples per second.
@export_range(0.5, 10.0, 0.5) var sample_hz: float = 2.0
## Seconds of no input AND low speed before idle_start is recorded.
@export_range(1.0, 30.0, 0.5) var idle_seconds: float = 4.0
## Below this speed (px/s) the player counts as standing still.
@export_range(0.0, 200.0, 1.0) var idle_speed_threshold: float = 8.0

@export_group("Batching")
## Flush at least this often (seconds).
@export_range(1.0, 60.0, 0.5) var flush_interval: float = 5.0
## Flush as soon as this many events are waiting.
@export_range(1, 200, 1) var flush_max_events: int = 50
## Hard cap on buffered events; the oldest are dropped past this.
@export_range(50, 5000, 10) var buffer_cap: int = 500

@export_group("Local output (editor / offline fallback)")
## Print one JSON line per batch to the Output panel.
@export var print_to_console: bool = true
## Also append each batch line to user://afterplay_log.jsonl.
@export var log_to_file: bool = true
