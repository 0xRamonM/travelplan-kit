CREATE TABLE "place_ideas" (
	"key" text PRIMARY KEY NOT NULL,
	"place" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"suggestions" jsonb DEFAULT '[]'::jsonb NOT NULL
);
--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "idea_place" text;--> statement-breakpoint
ALTER TABLE "trips" ADD COLUMN "work_weekdays" boolean DEFAULT false NOT NULL;--> statement-breakpoint
-- Trips already under way keep the assumption ideas are now built on; the switch is on the Ideas page.
UPDATE "trips" SET "work_weekdays" = true;
