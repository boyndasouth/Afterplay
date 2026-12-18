@tool
extends StaticBody2D
## Solid rectangle. position = top-left corner, so levels read like a grid.

@export var size: Vector2 = Vector2(64, 32):
	set(value):
		size = value
		queue_redraw()
@export var color: Color = Color("3b4252"):
	set(value):
		color = value
		queue_redraw()


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = size
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	collider.position = size / 2.0
	add_child(collider)


func _draw() -> void:
	draw_rect(Rect2(Vector2.ZERO, size), color)
	draw_line(Vector2(0, 1), Vector2(size.x, 1), color.lightened(0.25), 2.0)
