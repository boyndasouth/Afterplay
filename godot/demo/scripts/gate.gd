@tool
extends StaticBody2D
## Locked gate. Solid until open() is called. A sensor slightly wider than the gate
## reports touches so the level can check for the key. position = top-left.

signal touched(body: Node2D)

@export var size: Vector2 = Vector2(28, 330):
	set(value):
		size = value
		queue_redraw()

const BAR_COLOR: Color = Color("9aa3b5")
const FRAME_COLOR: Color = Color("5c6475")

var is_open: bool = false
var _collider: CollisionShape2D


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = size
	_collider = CollisionShape2D.new()
	_collider.shape = shape
	_collider.position = size / 2.0
	add_child(_collider)

	var sensor: Area2D = Area2D.new()
	sensor.collision_layer = 0
	sensor.collision_mask = 2
	var sensor_shape: RectangleShape2D = RectangleShape2D.new()
	sensor_shape.size = size + Vector2(24, 0)
	var sensor_collider: CollisionShape2D = CollisionShape2D.new()
	sensor_collider.shape = sensor_shape
	sensor_collider.position = size / 2.0
	sensor.add_child(sensor_collider)
	add_child(sensor)
	sensor.body_entered.connect(func(body: Node2D) -> void: touched.emit(body))


func open() -> void:
	if is_open:
		return
	is_open = true
	# Called from a physics callback, so defer the collision change.
	_collider.set_deferred("disabled", true)
	queue_redraw()


func _draw() -> void:
	if is_open:
		draw_rect(Rect2(Vector2.ZERO, size), Color(FRAME_COLOR, 0.35), false, 2.0)
		return
	draw_rect(Rect2(Vector2.ZERO, size), Color("2a2f3a"))
	var bars: int = 3
	for i: int in bars:
		var x: float = (i + 0.5) * size.x / bars
		draw_line(Vector2(x, 0), Vector2(x, size.y), BAR_COLOR, 3.0)
	for y: float in [12.0, size.y / 2.0, size.y - 12.0]:
		draw_line(Vector2(0, y), Vector2(size.x, y), FRAME_COLOR, 4.0)
