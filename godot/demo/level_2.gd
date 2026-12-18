extends Node2D
## Ember Hollow, Level 2. Wires every Afterplay call for the demo.
##
## Planted friction points (each wrapped in an AfterplayZone):
##   1. Spike corridor: low ceiling clips your jumps over the spike strips -> deaths.
##   2. Moving-platform bridge: the far ledge is only reachable from the end of the
##      platform's swing -> deaths in the pit + idle while waiting/watching.
##   3. Hidden key room: entrance is a fake wall at the dead end of the upper ledge
##      -> idle and backtracking between the ledge and the gate.
##   4. Locked gate: blocks the exit until you have the key.

const LEVEL_ID: String = "ember_hollow_2"
const RESPAWN_DELAY: float = 0.7
const DemoInput = preload("res://demo/scripts/demo_input.gd")
const PlayerScript = preload("res://demo/scripts/player.gd")
const HudScript = preload("res://demo/scripts/hud.gd")
const GateScript = preload("res://demo/scripts/gate.gd")
const CheckpointScript = preload("res://demo/scripts/checkpoint_flag.gd")
const KeyScript = preload("res://demo/scripts/key_pickup.gd")
const ExitScript = preload("res://demo/scripts/level_exit.gd")

@onready var player: PlayerScript = $Player
@onready var hud: HudScript = $HUD
@onready var gate: GateScript = $Gameplay/Gate
@onready var key: KeyScript = $Gameplay/Key
@onready var level_exit: ExitScript = $Gameplay/Exit
@onready var secret_reveal: Area2D = $Gameplay/SecretReveal
@onready var secret_cover: CanvasItem = $Decor/SecretCover

var _respawn_point: Vector2
var _respawn_id: String = "spawn"
var _reached_checkpoints: Dictionary = {}
var _deaths: int = 0
var _level_over: bool = false
var _secret_revealed: bool = false
var _gate_hint_shown: bool = false
var _level_start_t: float = 0.0


func _ready() -> void:
	DemoInput.ensure_actions()
	_respawn_point = player.global_position

	player.died.connect(_on_player_died)
	for node: Node in $Gameplay/Checkpoints.get_children():
		var cp: CheckpointScript = node as CheckpointScript
		if cp != null:
			cp.reached.connect(_on_checkpoint_reached)
	key.picked_up.connect(_on_key_picked_up)
	gate.touched.connect(_on_gate_touched)
	level_exit.reached.connect(_on_exit_reached)
	secret_reveal.body_entered.connect(_on_secret_entered)

	Afterplay.track_player(player)
	Afterplay.level_start(LEVEL_ID)
	_level_start_t = Afterplay.now()


func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("quit_level"):
		_quit()
	elif event.is_action_pressed("restart") and _level_over:
		get_tree().reload_current_scene()


func _quit() -> void:
	if not _level_over:
		_level_over = true
		Afterplay.level_end(LEVEL_ID, "quit")  # also records a quit event and flushes
	get_tree().quit()


func _on_player_died(cause: String) -> void:
	_deaths += 1
	hud.set_deaths(_deaths)
	Afterplay.death(cause)
	get_tree().create_timer(RESPAWN_DELAY).timeout.connect(_respawn)


func _respawn() -> void:
	if _level_over:
		return
	player.respawn_at(_respawn_point)
	Afterplay.event("respawn", {"checkpoint_id": _respawn_id})


func _on_checkpoint_reached(cp: Area2D, body: Node2D) -> void:
	var flag: CheckpointScript = cp as CheckpointScript
	if body != player or flag == null or _reached_checkpoints.has(flag.checkpoint_id):
		return
	_reached_checkpoints[flag.checkpoint_id] = true
	_respawn_point = flag.spawn_position()
	_respawn_id = flag.checkpoint_id
	flag.activate()
	Afterplay.checkpoint(flag.checkpoint_id)
	hud.flash("Checkpoint")


func _on_key_picked_up(body: Node2D) -> void:
	if body != player or player.has_key:
		return
	player.has_key = true
	hud.set_has_key(true)
	hud.flash("You found the gate key!")
	Afterplay.event("key_pickup")
	key.queue_free()


func _on_gate_touched(body: Node2D) -> void:
	if body != player or gate.is_open:
		return
	if player.has_key:
		gate.open()
		hud.flash("The gate swings open.")
		Afterplay.event("gate_open")
	else:
		hud.flash("Locked. The key must be hidden somewhere nearby...")
		Afterplay.event("gate_locked", {"first_time": not _gate_hint_shown})
		_gate_hint_shown = true


func _on_secret_entered(body: Node2D) -> void:
	if body != player or _secret_revealed:
		return
	_secret_revealed = true
	create_tween().tween_property(secret_cover, "modulate:a", 0.2, 0.4)
	Afterplay.event("secret_found", {"secret": "key_room"})


func _on_exit_reached(body: Node2D) -> void:
	if body != player or _level_over:
		return
	_level_over = true
	player.frozen = true
	var seconds: float = Afterplay.now() - _level_start_t
	Afterplay.level_end(LEVEL_ID, "complete")
	hud.show_complete(_deaths, seconds)
