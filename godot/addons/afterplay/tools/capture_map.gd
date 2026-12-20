extends SceneTree
## Afterplay map capture. A command-line tool, not an editor plugin.
##
## Renders one level scene offscreen and writes two files to a folder OUTSIDE the Godot project:
##   map.png   the level as seen from above, for the dashboard background
##   map.json  world bounds of the image and every AfterplayZone rectangle (zone outlines)
## Upload them with `pnpm upload-map`. The tool never writes into res://, never saves the scene and
## never edits a node's saved state. Telemetry is off for the run (--afterplay-off).
##
##   Godot_v4.8-stable_win64_console.exe --path godot --script res://addons/afterplay/tools/capture_map.gd `
##     -- --afterplay-off --scene res://demo/level_2.tscn --out C:/dev/afterplay-maps/level_2 --hide Player
##
## Options (after `--`):
##   --scene <res://…tscn>   level to capture (required)
##   --out <absolute dir>    output folder; refused if it is inside the Godot project (required)
##   --hide <A,B>            node paths (relative to the scene root) to hide, e.g. the player
##   --scale <float>         pixels per world unit (default 0.5; capped so no side exceeds 4096 px)
##   --rect <x,y,w,h>        world rectangle to capture (default: every collision shape, padded)
## CanvasLayers (HUD, menus) are always hidden and cameras are turned off.

const AfterplayZone = preload("res://addons/afterplay/afterplay_zone.gd")
const MANIFEST_VERSION: int = 1
const MAX_SIDE: float = 4096.0
const PADDING: float = 32.0


func _initialize() -> void:
	_run()


func _run() -> void:
	var args: Dictionary = _parse_args(OS.get_cmdline_user_args())
	var scene_path: String = str(args.get("scene", ""))
	var out_dir: String = str(args.get("out", "")).replace("\\", "/").simplify_path()
	if scene_path.is_empty() or out_dir.is_empty():
		_fail("--scene res://….tscn and --out <absolute folder> are required")
		return
	if not out_dir.is_absolute_path() or out_dir.begins_with("res://") or out_dir.begins_with("user://"):
		_fail("--out must be an absolute folder on disk, outside the Godot project")
		return
	var project_dir: String = ProjectSettings.globalize_path("res://").simplify_path()
	if _is_inside(out_dir, project_dir):
		_fail("--out %s is inside the Godot project (%s); pick a folder outside it" % [out_dir, project_dir])
		return

	var packed: PackedScene = load(scene_path) as PackedScene
	if packed == null:
		_fail("cannot load scene %s" % scene_path)
		return
	var level: Node = packed.instantiate()
	var vp: SubViewport = SubViewport.new()
	vp.transparent_bg = false
	vp.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	# No gameplay runs: _ready and _draw do, physics and _process don't.
	vp.process_mode = Node.PROCESS_MODE_DISABLED
	vp.size = Vector2i(64, 64)
	root.add_child(vp)
	vp.add_child(level)
	_hide_nodes(level, str(args.get("hide", "")))
	# Scripts may build their colliders and visuals in _ready; let them settle.
	await process_frame
	await process_frame

	var bounds: Rect2 = _parse_rect(str(args.get("rect", "")))
	if not bounds.has_area():
		bounds = _shape_bounds(level).grow(PADDING)
	if not bounds.has_area():
		_fail("found no collision shapes to frame; pass --rect x,y,w,h")
		return
	var scale: float = float(str(args.get("scale", "0.5")))
	scale = minf(scale, minf(MAX_SIDE / bounds.size.x, MAX_SIDE / bounds.size.y))
	var image_size: Vector2i = Vector2i(ceili(bounds.size.x * scale), ceili(bounds.size.y * scale))
	vp.size = image_size
	vp.canvas_transform = Transform2D(0.0, Vector2(scale, scale), 0.0, -bounds.position * scale)
	await RenderingServer.frame_post_draw
	await RenderingServer.frame_post_draw

	var image: Image = vp.get_texture().get_image()
	var err: int = DirAccess.make_dir_recursive_absolute(out_dir)
	if err != OK:
		_fail("cannot create %s (error %d)" % [out_dir, err])
		return
	var png_path: String = out_dir.path_join("map.png")
	err = image.save_png(png_path)
	if err != OK:
		_fail("cannot write %s (error %d)" % [png_path, err])
		return

	var zones: Array[Dictionary] = _zone_rects(level)
	var manifest: Dictionary = {
		"version": MANIFEST_VERSION,
		"scene": scene_path,
		"world": _rect_dict(bounds),
		"image": {"width": image_size.x, "height": image_size.y},
		"zones": zones,
	}
	var json_path: String = out_dir.path_join("map.json")
	var file: FileAccess = FileAccess.open(json_path, FileAccess.WRITE)
	if file == null:
		_fail("cannot write %s" % json_path)
		return
	file.store_string(JSON.stringify(manifest, "  ") + "\n")
	file.close()
	print("[afterplay] capture_map: %s (%dx%d px, %d zones) and %s" % [png_path, image_size.x, image_size.y, zones.size(), json_path])
	quit(0)


func _parse_args(argv: PackedStringArray) -> Dictionary:
	var out: Dictionary = {}
	var i: int = 0
	while i < argv.size():
		var a: String = argv[i]
		if a.begins_with("--") and a != "--afterplay-off" and i + 1 < argv.size():
			out[a.trim_prefix("--")] = argv[i + 1]
			i += 2
		else:
			i += 1
	return out


func _parse_rect(text: String) -> Rect2:
	var parts: PackedStringArray = text.split(",", false)
	if parts.size() != 4:
		return Rect2()
	return Rect2(float(parts[0]), float(parts[1]), float(parts[2]), float(parts[3]))


func _is_inside(path: String, dir: String) -> bool:
	# Windows paths are case-insensitive; compare folder by folder.
	var p: String = path.to_lower().trim_suffix("/")
	var d: String = dir.to_lower().trim_suffix("/")
	return p == d or p.begins_with(d + "/")


func _hide_nodes(level: Node, hide_list: String) -> void:
	for rel: String in hide_list.split(",", false):
		var node: Node = level.get_node_or_null(NodePath(rel.strip_edges()))
		if node is CanvasItem:
			(node as CanvasItem).visible = false
		elif node == null:
			push_warning("[afterplay] capture_map: --hide %s not found" % rel)
	for node: Node in _descendants(level):
		if node is CanvasLayer:
			(node as CanvasLayer).visible = false
		elif node is Camera2D:
			(node as Camera2D).enabled = false


func _shape_bounds(level: Node) -> Rect2:
	var bounds: Rect2 = Rect2()
	var first: bool = true
	for node: Node in _descendants(level):
		var cs: CollisionShape2D = node as CollisionShape2D
		if cs == null or cs.shape == null or not cs.is_visible_in_tree():
			continue
		var r: Rect2 = cs.global_transform * cs.shape.get_rect()
		bounds = r if first else bounds.merge(r)
		first = false
	return bounds


func _zone_rects(level: Node) -> Array[Dictionary]:
	var zones: Array[Dictionary] = []
	for node: Node in _descendants(level):
		if not node is AfterplayZone:
			continue
		var zone: AfterplayZone = node as AfterplayZone
		var rect: Rect2 = Rect2()
		var found: bool = false
		for child: Node in zone.get_children():
			var cs: CollisionShape2D = child as CollisionShape2D
			if cs == null or cs.shape == null:
				continue
			var r: Rect2 = cs.global_transform * cs.shape.get_rect()
			rect = r if not found else rect.merge(r)
			found = true
		if not found:
			continue
		var entry: Dictionary = _rect_dict(rect)
		entry["zone_id"] = zone.zone_id if not zone.zone_id.is_empty() else String(zone.name).to_snake_case()
		entry["display_name"] = zone.display_name
		# Same form as the addon's event node_path: "<scene root>/<path from the root>".
		entry["node_path"] = "%s/%s" % [level.name, level.get_path_to(zone)]
		zones.append(entry)
	return zones


func _rect_dict(r: Rect2) -> Dictionary:
	return {
		"x": snappedf(r.position.x, 0.1),
		"y": snappedf(r.position.y, 0.1),
		"w": snappedf(r.size.x, 0.1),
		"h": snappedf(r.size.y, 0.1),
	}


func _descendants(node: Node) -> Array[Node]:
	var out: Array[Node] = []
	for child: Node in node.get_children():
		out.append(child)
		out.append_array(_descendants(child))
	return out


func _fail(message: String) -> void:
	push_error("[afterplay] capture_map: " + message)
	quit(1)
