ALTER TABLE "items" ADD COLUMN "booked_by" uuid;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "booking_platform" text;--> statement-breakpoint
ALTER TABLE "items" ADD COLUMN "booking_account" text;--> statement-breakpoint
ALTER TABLE "items" ADD CONSTRAINT "items_booked_by_users_id_fk" FOREIGN KEY ("booked_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;