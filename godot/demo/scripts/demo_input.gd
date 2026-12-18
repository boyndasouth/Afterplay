extends RefCounted
## Registers the demo's input actions at startup so project.godot stays readable.
## (This is the demo game configuring itself; the Afterplay addon never does this.)

const BINDINGS: Dictionary = {
	"move_left": [KEY_A, KEY_LEFT],
	"move_right": [KEY_D, KEY_RIGHT],
	"jump": [KEY_SPACE, KEY_W, KEY_UP],
	"quit_level": [KEY_ESCAPE],
	"restart": [KEY_R],
}


static func ensure_actions() -> void:
	for action: String in BINDINGS:
		if InputMap.has_action(action):
			continue
		InputMap.add_action(action)
		for keycode: Key in BINDINGS[action]:
			var ev: InputEventKey = InputEventKey.new()
			ev.physical_keycode = keycode
			InputMap.action_add_event(action, ev)
