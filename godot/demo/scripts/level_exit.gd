@tool
extends Area2D
## End-of-level doorway. position = bottom center, on the ground.

signal reached(body: Node2D)

const DOOR_SIZE: Vector2 = Vector2(40, 64)
const DOOR_COLOR: Color = Color("e8b931")


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	collision_layer = 0
	collision_mask = 2
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = DOOR_SIZE
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	collider.position = Vector2(0, -DOOR_SIZE.y / 2.0)
	add_child(collider)
	body_entered.connect(func(body: Node2D) -> void: reached.emit(body))


func _draw() -> void:
	var r: Rect2 = Rect2(Vector2(-DOOR_SIZE.x / 2.0, -DOOR_SIZE.y), DOOR_SIZE)
	draw_rect(r, Color(DOOR_COLOR, 0.18))
	draw_rect(r, DOOR_COLOR, false, 3.0)
	draw_string(ThemeDB.fallback_font, Vector2(-18, -DOOR_SIZE.y - 8), "EXIT",
			HORIZONTAL_ALIGNMENT_LEFT, -1, 14, DOOR_COLOR)
