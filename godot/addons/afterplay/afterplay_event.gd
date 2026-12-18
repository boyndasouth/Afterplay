extends RefCounted
## Event shape helpers matching SPEC §7 / shared/src/schema.ts (pure, static).

const SCHEMA_TYPES: Array = [
	"session_start", "pos", "idle_start", "idle_end", "death", "respawn",
	"zone_enter", "zone_exit", "checkpoint", "level_start", "level_end", "quit", "custom",
]
## Types the addon produces by itself; Afterplay.event() can't fake them.
const AUTO_TYPES: Array = ["session_start", "pos", "idle_start", "idle_end", "zone_enter", "zone_exit"]
const MAX_DATA_BYTES: int = 1024


## Maps a type passed to Afterplay.event() to a schema type. Unknown or automatic types become "custom".
static func resolve_custom_type(type: String) -> String:
	if type in SCHEMA_TYPES and not (type in AUTO_TYPES):
		return type
	return "custom"


## data must be Record<string, string|number|boolean> and <= 1 KB serialized.
## Other values are stringified; null and non-finite numbers are dropped.
static func sanitize_data(data: Dictionary) -> Dictionary:
	var out: Dictionary = {}
	for key: Variant in data:
		var value: Variant = data[key]
		var k: String = str(key)
		match typeof(value):
			TYPE_NIL:
				pass
			TYPE_BOOL, TYPE_INT, TYPE_STRING:
				out[k] = value
			TYPE_FLOAT:
				var f: float = value
				if is_finite(f):
					out[k] = snappedf(f, 0.001)
			_:
				out[k] = str(value)
	if JSON.stringify(out).to_utf8_buffer().size() > MAX_DATA_BYTES:
		return {"truncated": true}
	return out


static func build(id: String, session_id: String, t: float, type: String, data: Dictionary = {}) -> Dictionary:
	var ev: Dictionary = {
		"id": id,
		"session_id": session_id,
		"t": snappedf(t, 0.001),
		"type": type,
	}
	var clean: Dictionary = sanitize_data(data)
	if not clean.is_empty():
		ev["data"] = clean
	return ev
