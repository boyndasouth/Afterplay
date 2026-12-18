@tool
extends Area2D
## Kills the player on touch. With draw_spikes on it renders a spike strip (hitbox slightly
## smaller than the art, for fairness); with it off it is an invisible kill plane.

@export var size: Vector2 = Vector2(64, 16):
	set(value):
		size = value
		queue_redraw()
@export var cause: String = "spikes"
@export var draw_spikes: bool = true:
	set(value):
		draw_spikes = value
		queue_redraw()

const SPIKE_WIDTH: float = 16.0
const SPIKE_COLOR: Color = Color("c8102e")


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	collision_layer = 0
	collision_mask = 2
	var inset: Vector2 = Vector2(8, 6) if draw_spikes else Vector2.ZERO
	var shape: RectangleShape2D = RectangleShape2D.new()
	shape.size = size - inset
	var collider: CollisionShape2D = CollisionShape2D.new()
	collider.shape = shape
	collider.position = size / 2.0 + Vector2(0, inset.y / 2.0)
	add_child(collider)
	body_entered.connect(_on_body_entered)


func _on_body_entered(body: Node2D) -> void:
	if body.has_method("die"):
		body.call("die", cause)


func _draw() -> void:
	if draw_spikes:
		var count: int = maxi(1, int(size.x / SPIKE_WIDTH))
		var w: float = size.x / count
		for i: int in count:
			var x: float = i * w
			draw_colored_polygon(PackedVector2Array([
				Vector2(x, size.y), Vector2(x + w / 2.0, 0), Vector2(x + w, size.y)
			]), SPIKE_COLOR)
	elif Engine.is_editor_hint():
		draw_rect(Rect2(Vector2.ZERO, size), Color(0.8, 0.1, 0.2, 0.15))
