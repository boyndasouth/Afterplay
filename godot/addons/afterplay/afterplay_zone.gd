@tool
extends Area2D
## AfterplayZone: labels a region of the level for Afterplay.
## Add a CollisionShape2D child and set the mask to the player's physics layer.
## Purely observational: it reports when the tracked player enters or leaves.

@export var zone_id: String = "":
	set(value):
		zone_id = value
		queue_redraw()
@export var display_name: String = "":
	set(value):
		display_name = value
		queue_redraw()


func _ready() -> void:
	if Engine.is_editor_hint():
		return
	# A label zone should never be detected by the game's own areas.
	monitorable = false
	if zone_id.is_empty():
		zone_id = String(name).to_snake_case()
		push_warning("AfterplayZone '%s' has no zone_id; using '%s'." % [name, zone_id])
	body_entered.connect(_on_body_entered)
	body_exited.connect(_on_body_exited)


func _on_body_entered(body: Node2D) -> void:
	var afterplay: Node = get_node_or_null("/root/Afterplay")
	if afterplay != null:
		afterplay.call("_zone_entered", self, body)


func _on_body_exited(body: Node2D) -> void:
	var afterplay: Node = get_node_or_null("/root/Afterplay")
	if afterplay != null:
		afterplay.call("_zone_exited", self, body)


func _draw() -> void:
	# Editor-only label so designers can see zone ids in the 2D view.
	if not Engine.is_editor_hint():
		return
	var label: String = display_name if not display_name.is_empty() else zone_id
	for child: Node in get_children():
		var cs: CollisionShape2D = child as CollisionShape2D
		if cs != null and cs.shape is RectangleShape2D:
			var size: Vector2 = (cs.shape as RectangleShape2D).size
			var top_left: Vector2 = cs.position - size / 2.0
			draw_string(ThemeDB.fallback_font, top_left + Vector2(6, 18), "zone: " + label,
					HORIZONTAL_ALIGNMENT_LEFT, -1, 14, Color(0.4, 0.75, 1.0, 0.9))
			return
