@tool
extends EditorPlugin
## Registers the "Afterplay" autoload and the AfterplayZone node type.
## Nothing here touches the game's scenes or files at runtime.

const AUTOLOAD_NAME: String = "Afterplay"
const AUTOLOAD_PATH: String = "res://addons/afterplay/afterplay.gd"
const ZONE_SCRIPT: Script = preload("res://addons/afterplay/afterplay_zone.gd")


func _enable_plugin() -> void:
	add_autoload_singleton(AUTOLOAD_NAME, AUTOLOAD_PATH)


func _disable_plugin() -> void:
	remove_autoload_singleton(AUTOLOAD_NAME)


func _enter_tree() -> void:
	var icon: Texture2D = EditorInterface.get_editor_theme().get_icon("Area2D", "EditorIcons")
	add_custom_type("AfterplayZone", "Area2D", ZONE_SCRIPT, icon)


func _exit_tree() -> void:
	remove_custom_type("AfterplayZone")
