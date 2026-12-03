ALTER TABLE "booking" ADD COLUMN "agenda_request_id" text;--> statement-breakpoint
CREATE UNIQUE INDEX "booking_org_agenda_request_uq" ON "booking" USING btree ("organization_id", "agenda_request_id") WHERE "booking"."agenda_request_id" IS NOT NULL;--> statement-breakpoint
DROP INDEX "booking_org_active_slot_uq";--> statement-breakpoint
CREATE UNIQUE INDEX "booking_org_active_slot_uq" ON "booking" USING btree ("organization_id", "scheduled_at") WHERE "booking"."status" in ('agendada','realizada') and "booking"."is_test" = false and "booking"."agenda_request_id" IS NULL;
