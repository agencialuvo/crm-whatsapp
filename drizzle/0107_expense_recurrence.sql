-- 0107: gastos fijos recurrentes. Dos tablas nuevas; `expense_item` no cambia (cada mes vigente se materializa como un
-- gasto normal, así Gastos, Panel, Resultados y Caja lo leen igual). El índice único va ANTES de la FK compuesta que lo usa.
CREATE TABLE "expense_recurrence" (
	"id" text PRIMARY KEY NOT NULL,
	"organization_id" text NOT NULL,
	"name" text NOT NULL,
	"total_price_cents" integer NOT NULL,
	"notes" text,
	"day_of_month" smallint NOT NULL,
	"start_month" text NOT NULL,
	"end_month" text,
	"stopped_at" timestamp,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "expense_recurrence_price_ck" CHECK ("expense_recurrence"."total_price_cents" >= 0),
	CONSTRAINT "expense_recurrence_day_ck" CHECK ("expense_recurrence"."day_of_month" between 1 and 31),
	CONSTRAINT "expense_recurrence_start_ck" CHECK ("expense_recurrence"."start_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
	CONSTRAINT "expense_recurrence_end_ck" CHECK ("expense_recurrence"."end_month" is null or ("expense_recurrence"."end_month" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' and "expense_recurrence"."end_month" >= "expense_recurrence"."start_month"))
);
--> statement-breakpoint
CREATE TABLE "expense_recurrence_run" (
	"organization_id" text NOT NULL,
	"recurrence_id" text NOT NULL,
	"period" text NOT NULL,
	"expense_id" text,
	"created_at" timestamp DEFAULT now() NOT NULL,
	CONSTRAINT "expense_recurrence_run_recurrence_id_period_pk" PRIMARY KEY("recurrence_id","period"),
	CONSTRAINT "expense_recurrence_run_period_ck" CHECK ("expense_recurrence_run"."period" ~ '^[0-9]{4}-(0[1-9]|1[0-2])$')
);
--> statement-breakpoint
CREATE UNIQUE INDEX "expense_recurrence_org_id_uq" ON "expense_recurrence" USING btree ("organization_id","id");--> statement-breakpoint
ALTER TABLE "expense_recurrence" ADD CONSTRAINT "expense_recurrence_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_recurrence_run" ADD CONSTRAINT "expense_recurrence_run_organization_id_organization_id_fk" FOREIGN KEY ("organization_id") REFERENCES "public"."organization"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_recurrence_run" ADD CONSTRAINT "expense_recurrence_run_expense_id_expense_item_id_fk" FOREIGN KEY ("expense_id") REFERENCES "public"."expense_item"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_recurrence_run" ADD CONSTRAINT "expense_recurrence_run_recurrence_fk" FOREIGN KEY ("organization_id","recurrence_id") REFERENCES "public"."expense_recurrence"("organization_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "expense_recurrence_org_idx" ON "expense_recurrence" USING btree ("organization_id","end_month");--> statement-breakpoint
CREATE INDEX "expense_recurrence_run_expense_idx" ON "expense_recurrence_run" USING btree ("expense_id");