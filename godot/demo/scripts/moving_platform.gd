@tool
extends AnimatableBody2D
## Platform that eases back and forth along `travel`. position = top-left at the start point.

@export var size: Vector2 = Vector2(96, 16):
	set(value):
		size = value
		queue_redraw()
@export var travel: Vector2 = Vector2(400, 0):
	set(value):
		travel = value
		queue_redraw()
@export_range(0.5, 20.0, 0.1) var period: float = 5.0
@export var color: Color = Color("2f5d8a")

var _origin: Vector2
var _time: float = 0.0


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	_origin = position
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = size
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	collider.position = size / 2.0
	add_child(collider)


func _physics_process(delta: float) -> void:
	if Engine.is_editor_hint():
		return
	_time += delta
	var k: float = 0.5 - 0.5 * cos(_time * TAU / period)
	position = _origin + travel * k


func _draw() -> void:
	draw_rect(Rect2(Vector2.ZERO, size), color)
	if Engine.is_editor_hint():
		draw_rect(Rect2(travel, size), Color(color, 0.35), false, 2.0)
