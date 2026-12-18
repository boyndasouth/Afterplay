extends RefCounted
## Monotonic ULID generator (https://github.com/ulid/spec), no plugins needed.
## 48-bit Unix ms timestamp + 80 random bits, Crockford base32, 26 chars.
## IDs made by one generator always sort in creation order, even within one ms
## or if the system clock steps backwards.

const ALPHABET: String = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
const TIME_LEN: int = 10
const RANDOM_LEN: int = 16
const MAX_TIME: int = 281474976710655  # 2^48 - 1

var _rng: RandomNumberGenerator = RandomNumberGenerator.new()
var _last_ms: int = -1
var _last_random: PackedInt32Array = PackedInt32Array()


func _init(seed_value: int = 0) -> void:
	if seed_value != 0:
		_rng.seed = seed_value
	else:
		_rng.randomize()


## Returns prefix + 26-char ULID. Pass unix_ms only in tests; by default the system clock is used.
func next_id(prefix: String = "", unix_ms: int = -1) -> String:
	var ms: int = unix_ms if unix_ms >= 0 else now_ms()
	if ms <= _last_ms:
		# Same millisecond (or clock went backwards): keep the old time, bump the random part.
		ms = _last_ms
		if not _increment_random():
			ms += 1
			_fresh_random()
	else:
		_fresh_random()
	ms = clampi(ms, 0, MAX_TIME)
	_last_ms = ms
	return prefix + encode_time(ms) + _encode_random()


static func now_ms() -> int:
	return int(Time.get_unix_time_from_system() * 1000.0)


static func encode_time(ms: int) -> String:
	var chars: PackedStringArray = PackedStringArray()
	chars.resize(TIME_LEN)
	var v: int = ms
	for i: int in range(TIME_LEN - 1, -1, -1):
		chars[i] = ALPHABET[v & 31]
		v = v >> 5
	return "".join(chars)


## Decodes the first 10 chars of a ULID body back to Unix ms.
static func decode_time(ulid_body: String) -> int:
	var v: int = 0
	for i: int in TIME_LEN:
		v = (v << 5) | ALPHABET.find(ulid_body[i])
	return v


func _fresh_random() -> void:
	_last_random.resize(RANDOM_LEN)
	for i: int in RANDOM_LEN:
		_last_random[i] = _rng.randi() & 31


## Adds 1 to the 80-bit random part. Returns false on overflow (astronomically unlikely).
func _increment_random() -> bool:
	for i: int in range(RANDOM_LEN - 1, -1, -1):
		if _last_random[i] < 31:
			_last_random[i] += 1
			return true
		_last_random[i] = 0
	return false


func _encode_random() -> String:
	var chars: PackedStringArray = PackedStringArray()
	chars.resize(RANDOM_LEN)
	for i: int in RANDOM_LEN:
		chars[i] = ALPHABET[_last_random[i]]
	return "".join(chars)
