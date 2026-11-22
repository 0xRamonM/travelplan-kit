ALTER TABLE "trips" ALTER COLUMN "end_date" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "idea_week" date;