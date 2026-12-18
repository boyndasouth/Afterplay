extends CharacterBody2D
## Demo player: run + jump with coyote time and jump buffering. Placeholder rectangle art.

signal died(cause: String)

const SIZE: Vector2 = Vector2(24, 40)
const RUN_SPEED: float = 220.0
const ACCEL: float = 1800.0
const JUMP_VELOCITY: float = -520.0
const GRAVITY: float = 1400.0
const MAX_FALL: float = 900.0
const COYOTE_TIME: float = 0.08
const JUMP_BUFFER: float = 0.12
const BODY_COLOR: Color = Color("f2efe6")
const EYE_COLOR: Color = Color("1c2230")

var has_key: bool = false
var is_dead: bool = false
var frozen: bool = false

var _coyote: float = 0.0
var _jump_buffer: float = 0.0
var _facing: float = 1.0


func _ready() -> void:
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = SIZE
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	add_child(collider)


func _physics_process(delta: float) -> void:
	if is_dead:
		return
	var direction: float = 0.0 if frozen else Input.get_axis("move_left", "move_right")
	velocity.x = move_toward(velocity.x, direction * RUN_SPEED, ACCEL * delta)
	if direction != 0.0 and signf(direction) != _facing:
		_facing = signf(direction)
		queue_redraw()

	if is_on_floor():
		_coyote = COYOTE_TIME
	else:
		_coyote -= delta
		velocity.y = minf(velocity.y + GRAVITY * delta, MAX_FALL)

	if not frozen and Input.is_action_just_pressed("jump"):
		_jump_buffer = JUMP_BUFFER
	else:
		_jump_buffer -= delta
	if _jump_buffer > 0.0 and _coyote > 0.0:
		velocity.y = JUMP_VELOCITY
		_jump_buffer = 0.0
		_coyote = 0.0
	if Input.is_action_just_released("jump") and velocity.y < 0.0:
		velocity.y *= 0.5  # short hop when jump is released early

	move_and_slide()


func die(cause: String) -> void:
	if is_dead or frozen:
		return
	is_dead = true
	velocity = Vector2.ZERO
	visible = false
	died.emit(cause)


func respawn_at(spawn: Vector2) -> void:
	global_position = spawn
	velocity = Vector2.ZERO
	is_dead = false
	visible = true


func _draw() -> void:
	draw_rect(Rect2(-SIZE / 2.0, SIZE), BODY_COLOR)
	draw_rect(Rect2(Vector2(4.0 * _facing - 2.0, -12.0), Vector2(4, 6)), EYE_COLOR)
