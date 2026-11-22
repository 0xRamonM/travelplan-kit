CREATE TABLE "inbound_emails" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"resend_email_id" text NOT NULL,
	"from_address" text NOT NULL,
	"user_id" uuid,
	"subject" text,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"text" text,
	"html" text,
	"headers" jsonb,
	"attachments" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'processing' NOT NULL,
	"error" text,
	"extracted" jsonb,
	"proposals" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"linked_item_ids" uuid[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "inbound_emails_resend_email_id_unique" UNIQUE("resend_email_id")
);
--> statement-breakpoint
ALTER TABLE "inbound_emails" ADD CONSTRAINT "inbound_emails_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "inbound_emails_status" ON "inbound_emails" USING btree ("status","received_at");