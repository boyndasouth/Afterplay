@tool
extends Area2D
## The gate key. position = center.

signal picked_up(body: Node2D)

const KEY_COLOR: Color = Color("e8b931")


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	collision_layer = 0
	collision_mask = 2
	var shape: CircleShape2D = CircleShape2D.new()
	shape.radius = 14.0
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	add_child(collider)
	body_entered.connect(func(body: Node2D) -> void: picked_up.emit(body))


func _draw() -> void:
	draw_circle(Vector2(-6, 0), 7.0, KEY_COLOR)
	draw_circle(Vector2(-6, 0), 3.0, Color("1c2230"))
	draw_rect(Rect2(Vector2(0, -2), Vector2(14, 4)), KEY_COLOR)
	draw_rect(Rect2(Vector2(9, 2), Vector2(3, 5)), KEY_COLOR)
