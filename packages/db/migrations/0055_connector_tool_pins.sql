ALTER TABLE `connectors` ADD `tool_pins` text;--> statement-breakpoint
ALTER TABLE `connectors` ADD `held_tools` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `connectors` ADD `tool_warnings` text DEFAULT '[]' NOT NULL;