@tool
extends Area2D
## Checkpoint flag. position = foot of the pole, on the ground.

signal reached(checkpoint: Area2D, body: Node2D)

@export var checkpoint_id: String = "cp"

const POLE_HEIGHT: float = 64.0
const IDLE_COLOR: Color = Color("8a93a6")
const ACTIVE_COLOR: Color = Color("e8b931")

var active: bool = false


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	collision_layer = 0
	collision_mask = 2
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = Vector2(32, POLE_HEIGHT)
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	collider.position = Vector2(0, -POLE_HEIGHT / 2.0)
	add_child(collider)
	body_entered.connect(func(body: Node2D) -> void: reached.emit(self, body))


func activate() -> void:
	active = true
	queue_redraw()


## Where the player's center goes on respawn.
func spawn_position() -> Vector2:
	return global_position + Vector2(0, -20)


func _draw() -> void:
	var c: Color = ACTIVE_COLOR if active else IDLE_COLOR
	draw_line(Vector2.ZERO, Vector2(0, -POLE_HEIGHT), c, 3.0)
	draw_colored_polygon(PackedVector2Array([
		Vector2(0, -POLE_HEIGHT), Vector2(24, -POLE_HEIGHT + 9), Vector2(0, -POLE_HEIGHT + 18)
	]), c)
