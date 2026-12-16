-- The baseline (M73 T73.5, D-004 rule 9): the database the migrations up to
-- and including 20261006165117_cart_one_line_per_unit build, as one migration.
-- Written by `npm run squash:build`; do not edit it. `npm run squash:verify`
-- compares it with the chain it replaces.
--
-- First, what `prisma migrate diff --from-empty` writes for prisma/schema/,
-- with these enums' labels in the chain's order: content_field_type, data_export_status.
-- Then the raw section: what the schema cannot declare, read from the chain's
-- database through the catalogue. No data: install writes it (D-003).

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "reservation_status" AS ENUM ('ACTIVE', 'RELEASED', 'CONSUMED');

-- CreateEnum
CREATE TYPE "claim_state_category" AS ENUM ('RAISED', 'PROCESSING', 'RESOLVED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "claim_item_outcome" AS ENUM ('PENDING', 'ACCEPTED', 'REJECTED');

-- CreateEnum
CREATE TYPE "CouponRedemptionStatus" AS ENUM ('HELD', 'CONFIRMED', 'RELEASED');

-- CreateEnum
CREATE TYPE "numbering_reset_policy" AS ENUM ('NEVER', 'YEARLY');

-- CreateEnum
CREATE TYPE "legal_document_kind" AS ENUM ('INVOICE', 'CREDIT_NOTE');

-- CreateEnum
CREATE TYPE "LegalDocumentRenderStatus" AS ENUM ('PENDING', 'RUNNING', 'READY', 'FAILED');

-- CreateEnum
CREATE TYPE "stocktake_state" AS ENUM ('OPEN', 'COMPLETED', 'ABANDONED');

-- CreateEnum
CREATE TYPE "stocktake_discrepancy" AS ENUM ('PRESENT_BUT_SOLD', 'MISSING', 'UNKNOWN_SERIAL');

-- CreateEnum
CREATE TYPE "costing_method" AS ENUM ('WEIGHTED_AVERAGE', 'FIFO');

-- CreateEnum
CREATE TYPE "inventory_item_state" AS ENUM ('AVAILABLE', 'RESERVED', 'SOLD', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "membership_volume_type" AS ENUM ('TIME', 'QUOTA', 'BOTH');

-- CreateEnum
CREATE TYPE "membership_term_unit" AS ENUM ('DAY', 'WEEK', 'MONTH', 'YEAR');

-- CreateEnum
CREATE TYPE "membership_plan_visibility" AS ENUM ('PUBLIC', 'INVITE_ONLY');

-- CreateEnum
CREATE TYPE "subscription_status" AS ENUM ('PENDING', 'ACTIVE', 'EXPIRED', 'CANCELLED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "subscription_source" AS ENUM ('PURCHASED', 'GRANTED');

-- CreateEnum
CREATE TYPE "payment_mandate_status" AS ENUM ('ACTIVE', 'REVOKED', 'UNUSABLE');

-- CreateEnum
CREATE TYPE "membership_usage_kind" AS ENUM ('CONSUME', 'REFUND', 'ADJUSTMENT');

-- CreateEnum
CREATE TYPE "charge_attempt_outcome" AS ENUM ('PENDING', 'SUCCEEDED', 'SOFT_DECLINE', 'HARD_DECLINE', 'AUTHENTICATION_REQUIRED', 'ERROR');

-- CreateEnum
CREATE TYPE "order_state_category" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'CANCELLED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "payment_status" AS ENUM ('PENDING', 'PARTIALLY_PAID', 'PAID', 'FAILED', 'REFUNDED');

-- CreateEnum
CREATE TYPE "RefundAttemptOutcome" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED', 'ERROR');

-- CreateEnum
CREATE TYPE "refund_ref_source" AS ENUM ('GATEWAY', 'NONE', 'OPERATOR');

-- CreateEnum
CREATE TYPE "EffectRunOutcome" AS ENUM ('SUCCEEDED', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "EffectRunKind" AS ENUM ('PRE', 'EFFECT', 'POST');

-- CreateEnum
CREATE TYPE "payment_direction" AS ENUM ('IN', 'OUT');

-- CreateEnum
CREATE TYPE "payment_transaction_status" AS ENUM ('PENDING', 'CLAIMED', 'CONFIRMED', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "price_display_mode" AS ENUM ('INCLUSIVE', 'EXCLUSIVE');

-- CreateEnum
CREATE TYPE "customer_group_source" AS ENUM ('MANUAL', 'MEMBERSHIP');

-- CreateEnum
CREATE TYPE "campaign_discount_kind" AS ENUM ('PERCENT', 'FIXED', 'PRICE_OVERRIDE');

-- CreateEnum
CREATE TYPE "campaign_scope" AS ENUM ('ALL', 'CONTENT_TYPE', 'TERM', 'ENTRY', 'PRICE_LIST');

-- CreateEnum
CREATE TYPE "delivery_type" AS ENUM ('HOME_DELIVERY', 'PRIVATE_PICKUP', 'DIGITAL');

-- CreateEnum
CREATE TYPE "SlotBookingStatus" AS ENUM ('BOOKED', 'RELEASED');

-- CreateEnum
CREATE TYPE "ShipmentStatus" AS ENUM ('PENDING', 'LABEL_PURCHASED', 'IN_TRANSIT', 'DELIVERED', 'CANCELLED', 'FAILED');

-- CreateEnum
CREATE TYPE "tax_class_kind" AS ENUM ('STANDARD', 'REDUCED', 'ZERO', 'EXEMPT');

-- CreateEnum
CREATE TYPE "wallet_owner_type" AS ENUM ('USER');

-- CreateEnum
CREATE TYPE "wallet_status" AS ENUM ('ACTIVE', 'FROZEN');

-- CreateEnum
CREATE TYPE "wallet_direction" AS ENUM ('CREDIT', 'DEBIT');

-- CreateEnum
CREATE TYPE "wallet_entry_kind" AS ENUM ('ADMIN_ADJUST', 'ORDER_PAYMENT', 'ORDER_REFUND', 'CASHBACK', 'DEPOSIT', 'TRANSFER');

-- CreateEnum
CREATE TYPE "wallet_hold_status" AS ENUM ('ACTIVE', 'RELEASED', 'SETTLED');

-- CreateEnum
CREATE TYPE "wallet_deposit_status" AS ENUM ('PENDING', 'PAID', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "entry_status" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "entry_version_event" AS ENUM ('SAVE', 'PUBLISH', 'UNPUBLISH', 'ROLLBACK', 'SCHEDULED_PUBLISH', 'SCHEDULED_UNPUBLISH', 'RESTORE');

-- CreateEnum
CREATE TYPE "menu_layout" AS ENUM ('STANDARD', 'MEGA', 'MULTI_COLUMN');

-- CreateEnum
CREATE TYPE "menu_link_type" AS ENUM ('INTERNAL', 'EXTERNAL', 'NONE');

-- CreateEnum
CREATE TYPE "spec_key_type" AS ENUM ('TEXT', 'TEXTAREA', 'BOOLEAN', 'NUMBER', 'SELECT', 'MULTISELECT', 'GROUP');

-- CreateEnum
CREATE TYPE "content_field_type" AS ENUM ('TEXT', 'TEXTAREA', 'RICHTEXT', 'NUMBER', 'BOOLEAN', 'DATE', 'SELECT', 'MULTISELECT', 'IMAGE', 'URL', 'REFERENCE', 'GROUP', 'VIDEO', 'GALLERY', 'TAXONOMY', 'ALBUM');

-- CreateEnum
CREATE TYPE "content_type_kind" AS ENUM ('COLLECTION', 'SINGLETON', 'BLOCK');

-- CreateEnum
CREATE TYPE "newsletter_consent_status" AS ENUM ('PENDING', 'SUBSCRIBED', 'UNSUBSCRIBED');

-- CreateEnum
CREATE TYPE "newsletter_source" AS ENUM ('FOOTER', 'CHECKOUT', 'REGISTRATION', 'ADMIN', 'JOURNAL');

-- CreateEnum
CREATE TYPE "form_field_type" AS ENUM ('TEXT', 'TEXTAREA', 'EMAIL', 'PHONE', 'NUMBER', 'SELECT', 'MULTISELECT', 'CHECKBOX', 'RADIO', 'DATE', 'FILE');

-- CreateEnum
CREATE TYPE "form_status" AS ENUM ('DRAFT', 'PUBLISHED', 'DISABLED');

-- CreateEnum
CREATE TYPE "form_submission_status" AS ENUM ('NEW', 'IN_PROGRESS', 'CLOSED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "ugc_kind" AS ENUM ('REVIEW', 'COMMENT');

-- CreateEnum
CREATE TYPE "ugc_status" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SPAM');

-- CreateEnum
CREATE TYPE "saved_view_scope" AS ENUM ('PRIVATE', 'ROLE', 'ALL');

-- CreateEnum
CREATE TYPE "change_actor_kind" AS ENUM ('ADMIN', 'CUSTOMER', 'SYSTEM', 'IMPERSONATED');

-- CreateEnum
CREATE TYPE "change_operation" AS ENUM ('CREATE', 'UPDATE', 'DELETE', 'RESTORE');

-- CreateEnum
CREATE TYPE "user_status" AS ENUM ('ACTIVE', 'DISABLED');

-- CreateEnum
CREATE TYPE "user_role" AS ENUM ('CUSTOMER', 'ADMIN');

-- CreateEnum
CREATE TYPE "otp_channel" AS ENUM ('EMAIL', 'SMS');

-- CreateEnum
CREATE TYPE "otp_purpose" AS ENUM ('LOGIN', 'EMAIL_CHANGE');

-- CreateEnum
CREATE TYPE "instance_upgrade_status" AS ENUM ('RUNNING', 'COMPLETED', 'FAILED', 'INTERRUPTED');

-- CreateEnum
CREATE TYPE "recipe_application_status" AS ENUM ('RUNNING', 'APPLIED', 'FAILED', 'REMOVED');

-- CreateEnum
CREATE TYPE "recipe_record_action" AS ENUM ('CREATED', 'UPDATED');

-- CreateEnum
CREATE TYPE "asset_kind" AS ENUM ('IMAGE', 'VIDEO', 'RAW', 'SVG');

-- CreateEnum
CREATE TYPE "AssetScanStatus" AS ENUM ('PENDING', 'CLEAN', 'INFECTED', 'SKIPPED', 'FAILED');

-- CreateEnum
CREATE TYPE "upload_grant_status" AS ENUM ('PENDING', 'CONFIRMED', 'EXPIRED', 'SWEPT', 'REJECTED');

-- CreateEnum
CREATE TYPE "rounding_mode" AS ENUM ('HALF_UP', 'HALF_EVEN', 'DOWN', 'UP');

-- CreateEnum
CREATE TYPE "symbol_position" AS ENUM ('BEFORE', 'AFTER');

-- CreateEnum
CREATE TYPE "channel_type" AS ENUM ('EMAIL_SMTP', 'SMS_TWILIO', 'WEB_PUSH', 'INBOX');

-- CreateEnum
CREATE TYPE "notification_audience" AS ENUM ('USER', 'ADMIN', 'BOTH');

-- CreateEnum
CREATE TYPE "notification_delivery_status" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'SKIPPED');

-- CreateEnum
CREATE TYPE "organization_status" AS ENUM ('ACTIVE', 'SUSPENDED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "membership_status" AS ENUM ('ACTIVE', 'INVITED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "division_level" AS ENUM ('CONTINENT', 'COUNTRY', 'PROVINCE', 'CITY', 'TOWN', 'NEIGHBOURHOOD');

-- CreateEnum
CREATE TYPE "data_export_status" AS ENUM ('PENDING', 'READY', 'FAILED', 'EXPIRED', 'BUILDING');

-- CreateEnum
CREATE TYPE "report_schedule_cadence" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "setting_type" AS ENUM ('TEXT', 'TEXTAREA', 'NUMBER', 'BOOLEAN', 'URL', 'EMAIL', 'PHONE', 'IMAGE', 'SELECT');

-- CreateEnum
CREATE TYPE "TransferDirection" AS ENUM ('EXPORT', 'IMPORT');

-- CreateEnum
CREATE TYPE "TransferStatus" AS ENUM ('QUEUED', 'RUNNING', 'PREVIEWED', 'READY', 'FAILED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TransferFormat" AS ENUM ('CSV', 'XLSX', 'JSONL', 'JSON');

-- CreateEnum
CREATE TYPE "export_destination_kind" AS ENUM ('S3');

-- CreateEnum
CREATE TYPE "export_schedule_cadence" AS ENUM ('DAILY', 'WEEKLY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "transfer_touch_action" AS ENUM ('CREATE', 'UPDATE');

-- CreateTable
CREATE TABLE "carts" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "token" TEXT,
    "user_id" TEXT,
    "gift_packaging" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_lines" (
    "id" TEXT NOT NULL,
    "cart_id" TEXT NOT NULL,
    "product_entry_id" TEXT NOT NULL,
    "product_unit_id" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "unit_price_cents" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cart_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cart_coupons" (
    "id" TEXT NOT NULL,
    "cart_id" TEXT NOT NULL,
    "coupon_id" TEXT NOT NULL,
    "rulebook_version_id" TEXT,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cart_coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reservations" (
    "id" TEXT NOT NULL,
    "product_entry_id" TEXT NOT NULL,
    "product_unit_id" TEXT NOT NULL,
    "inventory_item_id" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "exclusive" BOOLEAN NOT NULL DEFAULT true,
    "cart_id" TEXT,
    "order_id" TEXT,
    "status" "reservation_status" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "released_at" TIMESTAMP(3),
    "held_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "extension_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reservations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_states" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT,
    "category" "claim_state_category" NOT NULL,
    "is_initial" BOOLEAN NOT NULL DEFAULT false,
    "is_terminal" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "sla_thresholds_minutes" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "customer_cancellable" BOOLEAN NOT NULL DEFAULT false,
    "goods_received" BOOLEAN NOT NULL DEFAULT false,
    "decisions_open" BOOLEAN NOT NULL DEFAULT false,
    "customer_visible" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claim_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_transitions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "from_key" TEXT NOT NULL,
    "to_key" TEXT NOT NULL,
    "required_capability" TEXT,
    "guard_keys" TEXT[],
    "pre_effect_keys" TEXT[],
    "effect_keys" TEXT[],
    "post_effect_keys" TEXT[],
    "allow_customer" BOOLEAN NOT NULL DEFAULT false,
    "allow_admin" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claim_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_reasons" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT,
    "deadline_days" INTEGER,
    "requires_evidence" BOOLEAN NOT NULL DEFAULT false,
    "restocks" BOOLEAN NOT NULL DEFAULT true,
    "refunds_shipping" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claim_reasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claims" (
    "id" TEXT NOT NULL,
    "claim_number" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "user_id" TEXT,
    "email" TEXT NOT NULL,
    "reason_key" TEXT NOT NULL,
    "state_key" TEXT NOT NULL,
    "workflow_version" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "deadline_at" TIMESTAMP(3),
    "locale" TEXT,
    "state_since" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "raised_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "received_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "refunded_minor" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claims_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_items" (
    "id" TEXT NOT NULL,
    "claim_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "inventory_item_id" TEXT,
    "requested_qty" INTEGER NOT NULL,
    "accepted_qty" INTEGER NOT NULL DEFAULT 0,
    "outcome" "claim_item_outcome" NOT NULL DEFAULT 'PENDING',
    "claimed_reason" TEXT,
    "inspected_reason" TEXT,
    "rejected_reason" TEXT,
    "damaged" BOOLEAN NOT NULL DEFAULT false,
    "condition" TEXT,
    "line_gross_minor" INTEGER NOT NULL DEFAULT 0,
    "decided_at" TIMESTAMP(3),
    "decided_by" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "claim_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "claim_ageing_alerts" (
    "id" TEXT NOT NULL,
    "claim_id" TEXT NOT NULL,
    "state_key" TEXT NOT NULL,
    "reason_key" TEXT NOT NULL,
    "threshold_minutes" INTEGER NOT NULL,
    "age_minutes" INTEGER NOT NULL,
    "alerted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "claim_ageing_alerts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "times_used" INTEGER NOT NULL DEFAULT 0,
    "rulebook_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_rulebooks" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "draft_rules" JSONB NOT NULL DEFAULT '[]',
    "draft_audience_view_id" TEXT,
    "published_version_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "coupon_rulebooks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_rulebook_versions" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "rulebook_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "audience_query" JSONB,
    "published_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "published_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_rulebook_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_redemptions" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "coupon_id" TEXT NOT NULL,
    "rulebook_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "user_id" TEXT,
    "status" "CouponRedemptionStatus" NOT NULL DEFAULT 'HELD',
    "held_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmed_at" TIMESTAMP(3),
    "released_at" TIMESTAMP(3),

    CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "numbering_series" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "padding" INTEGER NOT NULL DEFAULT 6,
    "separator" TEXT NOT NULL DEFAULT '-',
    "reset_policy" "numbering_reset_policy" NOT NULL DEFAULT 'YEARLY',
    "period_key" TEXT NOT NULL DEFAULT 'all',
    "current_value" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "numbering_series_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "number_voids" (
    "id" TEXT NOT NULL,
    "series_id" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "actor_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "number_voids_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_documents" (
    "id" TEXT NOT NULL,
    "kind" "legal_document_kind" NOT NULL,
    "series_id" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "document_number" TEXT NOT NULL,
    "issued_at" TIMESTAMP(3) NOT NULL,
    "effective_at" TIMESTAMP(3) NOT NULL,
    "documented_at" TIMESTAMP(3) NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "payment_term_days" INTEGER NOT NULL DEFAULT 0,
    "seller_legal_name" TEXT NOT NULL,
    "seller_vat_number" TEXT,
    "seller_registration_number" TEXT,
    "seller_address" TEXT,
    "seller_postal_code" TEXT,
    "seller_city" TEXT,
    "seller_country_code" TEXT,
    "seller_phone" TEXT,
    "seller_governing_law" TEXT,
    "buyer_name" TEXT,
    "buyer_email" TEXT,
    "buyer_vat_number" TEXT,
    "buyer_address" TEXT,
    "buyer_postal_code" TEXT,
    "buyer_city" TEXT,
    "buyer_country_code" TEXT,
    "currency" TEXT NOT NULL,
    "net_minor" INTEGER NOT NULL,
    "tax_minor" INTEGER NOT NULL,
    "gross_minor" INTEGER NOT NULL,
    "discount_minor" INTEGER NOT NULL DEFAULT 0,
    "shipping_minor" INTEGER NOT NULL DEFAULT 0,
    "tax_breakdown" JSONB NOT NULL,
    "jurisdictions" JSONB NOT NULL,
    "reverse_charge" BOOLEAN NOT NULL DEFAULT false,
    "tax_note_key" TEXT,
    "order_id" TEXT,
    "reverses_document_id" TEXT,
    "reason_key" TEXT,
    "reason_note" TEXT,
    "payment_reference" TEXT,
    "content_hash" TEXT NOT NULL,
    "hash_version" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_document_renders" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "calendar" TEXT NOT NULL,
    "status" "LegalDocumentRenderStatus" NOT NULL DEFAULT 'PENDING',
    "storage_key" TEXT,
    "size_bytes" INTEGER,
    "pdf_sha256" TEXT,
    "error" TEXT,
    "attempt_count" INTEGER NOT NULL DEFAULT 0,
    "rendered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "legal_document_renders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "legal_document_lines" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "title" TEXT NOT NULL,
    "reference" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit" TEXT NOT NULL,
    "unit_price_minor" INTEGER NOT NULL,
    "discount_minor" INTEGER NOT NULL DEFAULT 0,
    "net_minor" INTEGER NOT NULL,
    "tax_minor" INTEGER NOT NULL,
    "gross_minor" INTEGER NOT NULL,
    "tax_class_key" TEXT,
    "tax_percent_basis" INTEGER NOT NULL DEFAULT 0,
    "kind" TEXT NOT NULL,
    "reverses_line_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "legal_document_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "units_of_measure" (
    "id" TEXT NOT NULL,
    "concept" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "ratio_to_base" DECIMAL(24,12) NOT NULL,
    "decimals" INTEGER NOT NULL DEFAULT 0,
    "is_base" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "units_of_measure_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_units" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "translation_group_id" TEXT NOT NULL,
    "code" TEXT,
    "option_values" JSONB NOT NULL DEFAULT '{}',
    "option_signature" TEXT NOT NULL DEFAULT '',
    "retired_at" TIMESTAMP(3),
    "unit_of_measure_id" TEXT NOT NULL,
    "height_mm" INTEGER,
    "width_mm" INTEGER,
    "length_mm" INTEGER,
    "weight_grams" INTEGER,
    "availability" TEXT NOT NULL DEFAULT 'in_stock',
    "sale_from" DATE,
    "sale_to" DATE,
    "price_quantity" INTEGER NOT NULL DEFAULT 1,
    "quantity" INTEGER NOT NULL DEFAULT 0,
    "tracks_quantity" BOOLEAN NOT NULL DEFAULT false,
    "low_stock_threshold" INTEGER,
    "stop_sell_threshold" INTEGER,
    "position" INTEGER NOT NULL DEFAULT 0,
    "is_implicit" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "product_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_locations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_locations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_reasons" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stock_reasons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_movements" (
    "id" TEXT NOT NULL,
    "product_unit_id" TEXT NOT NULL,
    "stock_location_id" TEXT NOT NULL,
    "inventory_item_id" TEXT,
    "quantity" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "reason_id" TEXT NOT NULL,
    "actor_id" TEXT,
    "document_type" TEXT,
    "document_id" TEXT,
    "unit_cost_minor" INTEGER,
    "cost_currency_code" TEXT,
    "unit_cost_base_minor" INTEGER,
    "cost_rate_id" TEXT,
    "cost_rate_applied" DECIMAL(24,10),
    "note" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_items" (
    "id" TEXT NOT NULL,
    "product_unit_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "serial" TEXT NOT NULL,
    "state" "inventory_item_state" NOT NULL DEFAULT 'AVAILABLE',
    "condition" TEXT,
    "acquired_at" TIMESTAMP(3),
    "acquisition_cost_minor" INTEGER,
    "acquisition_currency_code" TEXT,
    "acquisition_cost_base_minor" INTEGER,
    "acquisition_rate_id" TEXT,
    "acquisition_rate_applied" DECIMAL(24,10),
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "inventory_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "warranty_registrations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "user_id" TEXT,
    "email" TEXT NOT NULL,
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3) NOT NULL,
    "months" INTEGER NOT NULL,
    "registered_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "warranty_registrations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stocktakes" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "stock_location_id" TEXT,
    "state" "stocktake_state" NOT NULL DEFAULT 'OPEN',
    "opened_by_id" TEXT,
    "closed_by_id" TEXT,
    "note" TEXT,
    "opened_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stocktakes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stocktake_lines" (
    "id" TEXT NOT NULL,
    "stocktake_id" TEXT NOT NULL,
    "product_unit_id" TEXT NOT NULL,
    "inventory_item_id" TEXT,
    "expected_at_snapshot" INTEGER NOT NULL,
    "snapshot_at" TIMESTAMP(3) NOT NULL,
    "counted_quantity" INTEGER,
    "counted_at" TIMESTAMP(3),
    "moved_since_snapshot" INTEGER,
    "adjustment" INTEGER,
    "movement_id" TEXT,
    "discrepancy" "stocktake_discrepancy",
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "stocktake_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "inventory_costing_policies" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "method" "costing_method" NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "actor_id" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_costing_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "unit_components" (
    "id" TEXT NOT NULL,
    "parent_unit_id" TEXT NOT NULL,
    "component_unit_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "unit_components_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_waitlist_entries" (
    "id" TEXT NOT NULL,
    "product_unit_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "user_id" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "consent_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "notified_at" TIMESTAMP(3),
    "purchased_at" TIMESTAMP(3),
    "unsubscribed_at" TIMESTAMP(3),
    "unsubscribe_token" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_waitlist_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "membership_plan_categories" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "membership_plan_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "membership_plans" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "category_id" TEXT NOT NULL,
    "volume_type" "membership_volume_type" NOT NULL,
    "term_unit" "membership_term_unit",
    "term_count" INTEGER,
    "quota_amount" INTEGER,
    "quota_unit" TEXT,
    "product_entry_id" TEXT,
    "customer_group_id" TEXT,
    "entitlements" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "visibility" "membership_plan_visibility" NOT NULL DEFAULT 'PUBLIC',
    "active" BOOLEAN NOT NULL DEFAULT true,
    "grace_days" INTEGER,
    "trial_offered" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "membership_plans_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "membership_trials" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "subscription_id" TEXT,
    "taken_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_trials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscriptions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "plan_id" TEXT NOT NULL,
    "plan_category_id" TEXT NOT NULL,
    "status" "subscription_status" NOT NULL DEFAULT 'PENDING',
    "starts_at" TIMESTAMP(3) NOT NULL,
    "ends_at" TIMESTAMP(3),
    "paid_at" TIMESTAMP(3),
    "grace_ends_at" TIMESTAMP(3),
    "source" "subscription_source" NOT NULL,
    "order_id" TEXT,
    "grant_reason" TEXT,
    "granted_by_id" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "quota_remaining" INTEGER,
    "auto_renew" BOOLEAN NOT NULL DEFAULT false,
    "mandate_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_mandates" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "provider_token" TEXT NOT NULL,
    "display_brand" TEXT,
    "display_last4" TEXT,
    "status" "payment_mandate_status" NOT NULL DEFAULT 'ACTIVE',
    "revoked_at" TIMESTAMP(3),
    "unusable_reason" TEXT,
    "last_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payment_mandates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "membership_usage" (
    "id" TEXT NOT NULL,
    "subscription_id" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "kind" "membership_usage_kind" NOT NULL,
    "reason" TEXT NOT NULL,
    "actor_id" TEXT,
    "idempotency_key" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "membership_usage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "subscription_charge_attempts" (
    "id" TEXT NOT NULL,
    "subscription_id" TEXT NOT NULL,
    "period_key" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "outcome" "charge_attempt_outcome" NOT NULL DEFAULT 'PENDING',
    "amount_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "provider_ref" TEXT,
    "decline_reason" TEXT,
    "mandate_id" TEXT,
    "order_id" TEXT,
    "next_attempt_at" TIMESTAMP(3),
    "idempotency_key" TEXT NOT NULL,
    "attempted_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),

    CONSTRAINT "subscription_charge_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "orders" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "user_id" TEXT,
    "email" TEXT NOT NULL,
    "guest_token_hash" TEXT,
    "state_key" TEXT NOT NULL DEFAULT 'pending_payment',
    "workflow_version" INTEGER NOT NULL DEFAULT 1,
    "payment_status" "payment_status" NOT NULL DEFAULT 'PENDING',
    "priority_handling" BOOLEAN NOT NULL DEFAULT false,
    "currency" TEXT NOT NULL DEFAULT 'EUR',
    "subtotal_cents" INTEGER NOT NULL,
    "discount_cents" INTEGER NOT NULL DEFAULT 0,
    "shipping_cents" INTEGER NOT NULL DEFAULT 0,
    "total_cents" INTEGER NOT NULL,
    "net_cents" INTEGER NOT NULL,
    "vat_cents" INTEGER NOT NULL,
    "shipping_vat_inclusive" BOOLEAN NOT NULL DEFAULT true,
    "coupon_code" TEXT,
    "manual_discount_cents" INTEGER NOT NULL DEFAULT 0,
    "manual_discount_reason" TEXT,
    "manual_discount_by" TEXT,
    "manual_discount_at" TIMESTAMP(3),
    "gift_packaging" BOOLEAN NOT NULL DEFAULT false,
    "delivery_request" TEXT,
    "delivery_type" "delivery_type" NOT NULL DEFAULT 'HOME_DELIVERY',
    "shipping_method_title" TEXT,
    "shipping_courier" TEXT,
    "ship_to" JSONB,
    "shipping_method_id" TEXT,
    "delivery_slot_id" TEXT,
    "delivery_date" TEXT,
    "delivery_form_answers" JSONB,
    "payment_provider_key" TEXT,
    "payment_intent_id" TEXT,
    "paid_at" TIMESTAMP(3),
    "wallet_id" TEXT,
    "wallet_hold_id" TEXT,
    "wallet_applied_cents" INTEGER NOT NULL DEFAULT 0,
    "tracking_code" TEXT,
    "estimated_delivery_at" TIMESTAMP(3),
    "consent_accepted_at" TIMESTAMP(3),
    "consent_doc_version" TEXT,
    "consent_method" TEXT,
    "consent_channel" TEXT,
    "consent_recorded_by_user_id" TEXT,
    "paid_cents" INTEGER NOT NULL DEFAULT 0,
    "referrer_user_id" TEXT,
    "effective_at" TIMESTAMP(3),
    "locale" TEXT,
    "notifications_suppressed" BOOLEAN NOT NULL DEFAULT false,
    "suppressed_by" TEXT,
    "suppression_reason" TEXT,
    "created_by_admin_id" TEXT,
    "payment_term_days" INTEGER,
    "invoice_number" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "handed_over_at" TIMESTAMP(3),
    "handed_over_to" TEXT,
    "handed_over_by_user_id" TEXT,
    "closed_at" TIMESTAMP(3),
    "closed_by_admin_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "price_locked" BOOLEAN NOT NULL DEFAULT false,
    "price_locked_by" TEXT,
    "price_locked_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3),
    "tax_snapshot" JSONB,
    "rules_snapshot" JSONB,
    "tax_breakdown" JSONB,
    "refunded_cents" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_states" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "name_key" TEXT,
    "category" "order_state_category" NOT NULL,
    "is_initial" BOOLEAN NOT NULL DEFAULT false,
    "is_terminal" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_entry" BOOLEAN NOT NULL DEFAULT false,
    "paid" BOOLEAN NOT NULL DEFAULT false,
    "fulfilled" BOOLEAN NOT NULL DEFAULT false,
    "stock_committed" BOOLEAN NOT NULL DEFAULT false,
    "customer_visible" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_states_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_transitions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "from_key" TEXT NOT NULL,
    "to_key" TEXT NOT NULL,
    "required_capability" TEXT,
    "guard_keys" TEXT[],
    "pre_effect_keys" TEXT[],
    "effect_keys" TEXT[],
    "post_effect_keys" TEXT[],
    "allow_customer" BOOLEAN NOT NULL DEFAULT false,
    "allow_admin" BOOLEAN NOT NULL DEFAULT true,
    "auto_after_minutes" INTEGER,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_transitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_lines" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_entry_id" TEXT,
    "product_unit_id" TEXT,
    "inventory_item_id" TEXT,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "title" TEXT NOT NULL,
    "reference" TEXT,
    "unit_price_cents" INTEGER NOT NULL,
    "overridden_unit_price_cents" INTEGER,
    "override_reason" TEXT,
    "override_by" TEXT,
    "override_at" TIMESTAMP(3),
    "net_cents" INTEGER,
    "tax_cents" INTEGER,
    "tax_class_key" TEXT,
    "kind" TEXT NOT NULL DEFAULT 'PHYSICAL',
    "origin" TEXT NOT NULL DEFAULT 'catalogue',
    "description" TEXT,
    "reason" TEXT,
    "bound_overridden_by" TEXT,
    "unavailable_at" TIMESTAMP(3),

    CONSTRAINT "order_lines_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_events" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "message" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_coupons" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "coupon_id" TEXT NOT NULL,
    "rulebook_version_id" TEXT,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_coupons_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_links" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "amount_cents" INTEGER NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "used_at" TIMESTAMP(3),
    "use_count" INTEGER NOT NULL DEFAULT 0,
    "created_by" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "payment_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_refund_attempts" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "outcome" "RefundAttemptOutcome" NOT NULL DEFAULT 'PENDING',
    "amount_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "refunded_before_minor" INTEGER NOT NULL,
    "provider_key" TEXT NOT NULL,
    "provider_ref" TEXT NOT NULL,
    "refund_ref" TEXT,
    "refund_ref_source" "refund_ref_source",
    "failure_reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answered_at" TIMESTAMP(3),
    "resolved_at" TIMESTAMP(3),
    "resolved_by_actor_id" TEXT,
    "resolution_note" TEXT,

    CONSTRAINT "order_refund_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_effect_runs" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "effect_key" TEXT NOT NULL,
    "transition_key" TEXT NOT NULL,
    "kind" "EffectRunKind" NOT NULL,
    "outcome" "EffectRunOutcome" NOT NULL,
    "detail" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_effect_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_reopens" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "actor_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "closed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_reopens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webhook_events" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "webhook_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_transactions" (
    "id" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "direction" "payment_direction" NOT NULL DEFAULT 'IN',
    "amount_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "status" "payment_transaction_status" NOT NULL DEFAULT 'PENDING',
    "provider_ref" TEXT,
    "bank_ref" TEXT,
    "tracking_code" TEXT,
    "receipt_asset_id" TEXT,
    "related_type" TEXT,
    "related_id" TEXT,
    "user_id" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimed_at" TIMESTAMP(3),
    "confirmed_at" TIMESTAMP(3),
    "failed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),

    CONSTRAINT "payment_transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_methods" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "display_title" TEXT,
    "description" TEXT,
    "provider_key" TEXT NOT NULL,
    "credentials" JSONB,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "currency_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "logo_asset_id" TEXT,
    "is_offline" BOOLEAN NOT NULL DEFAULT false,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "payment_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_prices" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "currency_code" TEXT NOT NULL,
    "price_list_id" TEXT,
    "product_unit_id" TEXT,
    "amount_minor" INTEGER NOT NULL,
    "compare_at_minor" INTEGER,
    "valid_from" TIMESTAMP(3),
    "valid_to" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_prices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_groups" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "tax_exempt" BOOLEAN NOT NULL DEFAULT false,
    "price_display_mode" "price_display_mode" NOT NULL DEFAULT 'INCLUSIVE',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_customer_groups" (
    "user_id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "source" "customer_group_source" NOT NULL DEFAULT 'MANUAL',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_customer_groups_pkey" PRIMARY KEY ("user_id","group_id")
);

-- CreateTable
CREATE TABLE "price_lists" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "currency_code" TEXT NOT NULL,
    "group_id" TEXT,
    "valid_from" TIMESTAMP(3),
    "valid_to" TIMESTAMP(3),
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "price_lists_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "discount_kind" "campaign_discount_kind" NOT NULL,
    "value" INTEGER NOT NULL,
    "currency_code" TEXT,
    "scope" "campaign_scope" NOT NULL DEFAULT 'ALL',
    "targets" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "starts_at" TIMESTAMP(3),
    "ends_at" TIMESTAMP(3),
    "priority" INTEGER NOT NULL DEFAULT 0,
    "stackable" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "badge_label" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_price_history" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "currency_code" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "list_open_minor" INTEGER NOT NULL,
    "list_high_minor" INTEGER NOT NULL,
    "list_low_minor" INTEGER NOT NULL,
    "list_close_minor" INTEGER NOT NULL,
    "effective_open_minor" INTEGER NOT NULL,
    "effective_high_minor" INTEGER NOT NULL,
    "effective_low_minor" INTEGER NOT NULL,
    "effective_close_minor" INTEGER NOT NULL,
    "samples" INTEGER NOT NULL DEFAULT 1,
    "first_observed_at" TIMESTAMP(3) NOT NULL,
    "last_observed_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_price_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_zones" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "country_codes" TEXT[],
    "region_codes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "postcode_patterns" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "division_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "matches_union" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipping_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_methods" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "courier" TEXT,
    "description" TEXT,
    "media_asset_id" TEXT,
    "delivery_type" "delivery_type" NOT NULL DEFAULT 'HOME_DELIVERY',
    "requires_address" BOOLEAN NOT NULL DEFAULT true,
    "requires_pickup_location" BOOLEAN NOT NULL DEFAULT false,
    "requires_slot" BOOLEAN NOT NULL DEFAULT false,
    "produces_shipment" BOOLEAN NOT NULL DEFAULT true,
    "charges_rate" BOOLEAN NOT NULL DEFAULT true,
    "tax_class_key" TEXT,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "max_offers" INTEGER,
    "form_id" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipping_methods_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_window_configs" (
    "id" TEXT NOT NULL,
    "method_id" TEXT NOT NULL,
    "lead_days" INTEGER NOT NULL DEFAULT 0,
    "max_advance_days" INTEGER NOT NULL DEFAULT 14,
    "closed_weekdays" INTEGER[],
    "holidays" TEXT[],
    "cutoff_time" TEXT,
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipping_window_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_slots" (
    "id" TEXT NOT NULL,
    "method_id" TEXT NOT NULL,
    "label" TEXT,
    "start_time" TEXT NOT NULL,
    "end_time" TEXT NOT NULL,
    "capacity" INTEGER NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipping_slots_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slot_bookings" (
    "id" TEXT NOT NULL,
    "slot_id" TEXT NOT NULL,
    "slot_date" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "status" "SlotBookingStatus" NOT NULL DEFAULT 'BOOKED',
    "released_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "slot_bookings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_rates" (
    "id" TEXT NOT NULL,
    "method_id" TEXT NOT NULL,
    "zone_id" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL DEFAULT 'EUR',

    CONSTRAINT "shipping_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipping_carriers" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL DEFAULT 'manual',
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "credentials" JSONB,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipping_carriers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipments" (
    "id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "carrier_id" TEXT,
    "carrier_key" TEXT,
    "provider_key" TEXT NOT NULL DEFAULT 'manual',
    "status" "ShipmentStatus" NOT NULL DEFAULT 'PENDING',
    "tracking_code" TEXT,
    "tracking_url" TEXT,
    "label_url" TEXT,
    "cost_minor" INTEGER,
    "currency_code" TEXT,
    "dedupe_key" TEXT,
    "shipped_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_items" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "order_line_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL DEFAULT 1,

    CONSTRAINT "shipment_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tracking_events" (
    "id" TEXT NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "description" TEXT,
    "location" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL,
    "raw" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_classes" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "tax_class_kind" NOT NULL DEFAULT 'STANDARD',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tax_classes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_zones" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "country_codes" TEXT[],
    "region_codes" TEXT[],
    "postcode_prefixes" TEXT[],
    "priority" INTEGER NOT NULL DEFAULT 0,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tax_zones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tax_rates" (
    "id" TEXT NOT NULL,
    "tax_class_id" TEXT NOT NULL,
    "tax_zone_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "components" JSONB NOT NULL,
    "valid_from" TIMESTAMP(3) NOT NULL,
    "valid_to" TIMESTAMP(3),
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "priority" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tax_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "customer_tax_profiles" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "is_business" BOOLEAN NOT NULL DEFAULT false,
    "business_name" TEXT,
    "vat_id" TEXT,
    "vat_id_country" TEXT,
    "vat_id_valid" BOOLEAN,
    "vat_id_validated_at" TIMESTAMP(3),
    "vat_id_validation_source" TEXT,
    "vat_id_registered_name" TEXT,
    "tax_exempt" BOOLEAN NOT NULL DEFAULT false,
    "exemption_reference" TEXT,
    "exemption_valid_until" TIMESTAMP(3),
    "exemption_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customer_tax_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallets" (
    "id" TEXT NOT NULL,
    "owner_type" "wallet_owner_type" NOT NULL DEFAULT 'USER',
    "owner_user_id" TEXT,
    "code" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "purpose" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "currency_code" TEXT NOT NULL,
    "status" "wallet_status" NOT NULL DEFAULT 'ACTIVE',
    "balance_minor" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "wallets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_ledger_entries" (
    "id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "direction" "wallet_direction" NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "kind" "wallet_entry_kind" NOT NULL,
    "reason" TEXT,
    "order_id" TEXT,
    "deposit_id" TEXT,
    "transfer_id" TEXT,
    "counterparty_wallet_id" TEXT,
    "admin_id" TEXT,
    "exchange_rate" DECIMAL(24,10),
    "fee_minor" INTEGER,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "wallet_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_holds" (
    "id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "status" "wallet_hold_status" NOT NULL DEFAULT 'ACTIVE',
    "reason" TEXT,
    "order_id" TEXT,
    "settled_entry_id" TEXT,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolved_at" TIMESTAMP(3),

    CONSTRAINT "wallet_holds_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "wallet_deposits" (
    "id" TEXT NOT NULL,
    "wallet_id" TEXT NOT NULL,
    "amount_minor" INTEGER NOT NULL,
    "currency_code" TEXT NOT NULL,
    "status" "wallet_deposit_status" NOT NULL DEFAULT 'PENDING',
    "payment_intent_id" TEXT,
    "credited_entry_id" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "paid_at" TIMESTAMP(3),

    CONSTRAINT "wallet_deposits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entries" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "content_type_id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "status" "entry_status" NOT NULL DEFAULT 'DRAFT',
    "translation_group_id" TEXT NOT NULL,
    "url_encode" TEXT NOT NULL,
    "preview_token_version" INTEGER NOT NULL DEFAULT 0,
    "is_template" BOOLEAN NOT NULL DEFAULT false,
    "data" JSONB NOT NULL,
    "seo" JSONB,
    "search_vector" tsvector,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "published_at" TIMESTAMP(3),
    "view_count" INTEGER NOT NULL DEFAULT 0,
    "trending_score" INTEGER,
    "trending_basis" TEXT,
    "trending_computed_at" TIMESTAMP(3),
    "like_count" INTEGER NOT NULL DEFAULT 0,
    "dislike_count" INTEGER NOT NULL DEFAULT 0,
    "pinned_at" TIMESTAMP(3),
    "pinned_by" TEXT,
    "pinned_order" INTEGER,
    "pinned_until" TIMESTAMP(3),
    "parent_id" TEXT,
    "path" TEXT NOT NULL DEFAULT '',
    "depth" INTEGER NOT NULL DEFAULT 0,
    "scheduled_publish_at" TIMESTAMP(3),
    "scheduled_unpublish_at" TIMESTAMP(3),
    "author_id" TEXT,
    "visible_to_role_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requires_entitlement" TEXT,
    "duplicated_from_entry_id" TEXT,
    "duplicated_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_versions" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "version_number" INTEGER NOT NULL,
    "event" "entry_version_event" NOT NULL,
    "title" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "status" "entry_status" NOT NULL,
    "data" JSONB NOT NULL,
    "seo" JSONB,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entry_versions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "download_grants" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "field_key" TEXT NOT NULL,
    "item_index" INTEGER NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "form_data" JSONB,
    "token_hash" TEXT NOT NULL,
    "request_ip" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "used_ip" TEXT,
    "max_uses" INTEGER NOT NULL DEFAULT 1,
    "used_count" INTEGER NOT NULL DEFAULT 0,
    "issue_count" INTEGER NOT NULL DEFAULT 1,
    "last_issued_at" TIMESTAMP(3),
    "revoked_at" TIMESTAMP(3),
    "revoke_reason" TEXT,
    "order_id" TEXT,
    "order_line_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "download_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_blocks" (
    "id" TEXT NOT NULL,
    "parent_entry_id" TEXT NOT NULL,
    "block_type_id" TEXT NOT NULL,
    "column_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "data" JSONB NOT NULL,
    "requires_entitlement" TEXT,
    "visible_from" TIMESTAMP(3),
    "visible_until" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_references" (
    "id" TEXT NOT NULL,
    "from_entry_id" TEXT NOT NULL,
    "to_entry_id" TEXT NOT NULL,
    "field_key" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "entry_references_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_field_origins" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "field_path" TEXT NOT NULL,
    "origin" TEXT NOT NULL DEFAULT 'MACHINE',
    "source_locale" TEXT NOT NULL,
    "source_revision" INTEGER NOT NULL,
    "source_hash" TEXT NOT NULL DEFAULT '',
    "provider_key" TEXT NOT NULL,
    "usage_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_field_origins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_related_entries" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "related_id" TEXT NOT NULL,
    "support" INTEGER NOT NULL,
    "computed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entry_related_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menus" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "location" TEXT,
    "layout" "menu_layout" NOT NULL DEFAULT 'STANDARD',
    "locale" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "menus_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "menu_items" (
    "id" TEXT NOT NULL,
    "menu_id" TEXT NOT NULL,
    "parent_id" TEXT,
    "label" TEXT NOT NULL,
    "link_type" "menu_link_type" NOT NULL DEFAULT 'INTERNAL',
    "href" TEXT,
    "target" TEXT,
    "rel" TEXT,
    "icon_slug" TEXT,
    "icon_asset_id" TEXT,
    "config" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "menu_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_rows" (
    "id" TEXT NOT NULL,
    "parent_entry_id" TEXT NOT NULL,
    "parent_block_id" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "shape" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_columns" (
    "id" TEXT NOT NULL,
    "row_id" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "entry_columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "layout_templates" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "content_type_id" TEXT,
    "is_seeded" BOOLEAN NOT NULL DEFAULT false,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "layout_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "layout_template_rows" (
    "id" TEXT NOT NULL,
    "template_id" TEXT NOT NULL,
    "parent_block_id" TEXT,
    "depth" INTEGER NOT NULL DEFAULT 0,
    "shape" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "layout_template_rows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "layout_template_columns" (
    "id" TEXT NOT NULL,
    "row_id" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "layout_template_columns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "layout_template_blocks" (
    "id" TEXT NOT NULL,
    "column_id" TEXT NOT NULL,
    "block_type_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "data" JSONB,

    CONSTRAINT "layout_template_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "not_found_paths" (
    "id" TEXT NOT NULL,
    "path" TEXT NOT NULL,
    "hit_count" INTEGER NOT NULL DEFAULT 0,
    "referrer" VARCHAR(512),
    "first_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dismissed_at" TIMESTAMP(3),
    "dismissed_at_hit_count" INTEGER,

    CONSTRAINT "not_found_paths_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "redirects" (
    "id" TEXT NOT NULL,
    "source_path" TEXT NOT NULL,
    "target" VARCHAR(2048) NOT NULL,
    "target_kind" TEXT NOT NULL DEFAULT 'internal',
    "status_code" INTEGER NOT NULL DEFAULT 301,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "match_kind" TEXT NOT NULL DEFAULT 'exact',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "hit_count" INTEGER NOT NULL DEFAULT 0,
    "provenance" TEXT NOT NULL DEFAULT 'MANUAL',
    "note" TEXT,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "redirects_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "short_links" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "target_type" TEXT NOT NULL DEFAULT 'URL',
    "target_entry_id" TEXT,
    "target_url" VARCHAR(2048),
    "is_manual" BOOLEAN NOT NULL DEFAULT false,
    "expires_at" TIMESTAMP(3),
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "click_count" INTEGER NOT NULL DEFAULT 0,
    "created_by_id" TEXT,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "short_links_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "short_link_key_claims" (
    "key" TEXT NOT NULL,
    "organization_id" TEXT,
    "retired_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "short_link_key_claims_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "short_link_click_days" (
    "id" TEXT NOT NULL,
    "short_link_id" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,
    "campaign" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "short_link_click_days_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sitemap_shards" (
    "id" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT '*',
    "shard_index" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "url_count" INTEGER NOT NULL DEFAULT 0,
    "built_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sitemap_shards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "link_check_runs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "requested_by_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "checked_count" INTEGER NOT NULL DEFAULT 0,
    "reachable_count" INTEGER NOT NULL DEFAULT 0,
    "broken_count" INTEGER NOT NULL DEFAULT 0,
    "refused_count" INTEGER NOT NULL DEFAULT 0,
    "internal_count" INTEGER NOT NULL DEFAULT 0,
    "failure_reason" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "link_check_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "link_check_results" (
    "id" TEXT NOT NULL,
    "run_id" TEXT NOT NULL,
    "entry_id" TEXT,
    "url" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "status_code" INTEGER,
    "reason" TEXT,
    "checked_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "link_check_results_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spec_forms" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spec_forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spec_groups" (
    "id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spec_groups_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spec_keys" (
    "id" TEXT NOT NULL,
    "group_id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "spec_key_type" NOT NULL,
    "unit" TEXT,
    "options" JSONB NOT NULL DEFAULT '[]',
    "config" JSONB NOT NULL DEFAULT '{}',
    "field_set_key" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spec_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_specs" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "spec_form_id" TEXT,
    "disabled_group_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "disabled_key_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_specs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "spec_values" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "spec_key_id" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "spec_values_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_visits" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "dedupe_key" TEXT NOT NULL,
    "user_id" TEXT,
    "window_start" TIMESTAMP(3) NOT NULL,
    "is_bot" BOOLEAN,
    "dwell_seconds" INTEGER,
    "scroll_depth" INTEGER,
    "depth_clamped" BOOLEAN NOT NULL DEFAULT false,
    "visited_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entry_visits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_visit_daily" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "visits" INTEGER NOT NULL DEFAULT 0,
    "bot_visits" INTEGER,
    "depth_samples" INTEGER,
    "completed_reads" INTEGER,
    "median_scroll_depth" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_visit_daily_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visitor_salts" (
    "id" TEXT NOT NULL,
    "secret" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visitor_salts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_searches" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type_key" TEXT NOT NULL,
    "filters" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saved_searches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "taxonomies" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "hierarchical" BOOLEAN NOT NULL DEFAULT true,
    "content_type_keys" TEXT[],
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "taxonomies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "terms" (
    "id" TEXT NOT NULL,
    "taxonomy_id" TEXT NOT NULL,
    "parent_id" TEXT,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "description" TEXT,
    "search_vector" tsvector,
    "icon_slug" TEXT,
    "image_asset_id" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "spec_form_id" TEXT,
    "path" TEXT NOT NULL DEFAULT '/',
    "depth" INTEGER NOT NULL DEFAULT 0,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_terms" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "term_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "entry_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collections" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "key" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "purpose" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "collection_items" (
    "id" TEXT NOT NULL,
    "collection_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "entry_id" TEXT,
    "term_id" TEXT,
    "user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "collection_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_units" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "source_locale" TEXT NOT NULL,
    "target_locale" TEXT NOT NULL,
    "source_hash" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "source_text" TEXT NOT NULL,
    "target_text" TEXT NOT NULL,
    "approved_via" TEXT NOT NULL,
    "glossary_revision" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "translation_units_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "glossary_terms" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "term" TEXT NOT NULL,
    "targets" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "glossary_terms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translation_jobs" (
    "id" TEXT NOT NULL,
    "entry_id" TEXT NOT NULL,
    "source_locale" TEXT NOT NULL,
    "target_locales" TEXT[],
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "force" BOOLEAN NOT NULL DEFAULT false,
    "only_fields" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "requested_by_id" TEXT,
    "results" JSONB NOT NULL DEFAULT '[]',
    "usage_units" INTEGER NOT NULL DEFAULT 0,
    "cost_minor" INTEGER NOT NULL DEFAULT 0,
    "bulk_run_id" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "translation_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bulk_translation_runs" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "requested_by_id" TEXT,
    "target_locales" TEXT[],
    "force" BOOLEAN NOT NULL DEFAULT false,
    "skipped" JSONB NOT NULL DEFAULT '[]',
    "estimated_units" INTEGER NOT NULL DEFAULT 0,
    "estimated_cost_minor" INTEGER NOT NULL DEFAULT 0,
    "estimated_memory_units" INTEGER NOT NULL DEFAULT 0,
    "estimated_avoided_cost_minor" INTEGER NOT NULL DEFAULT 0,
    "currency_code" TEXT NOT NULL,
    "quoted_cost_minor" INTEGER,
    "quoted_units" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "bulk_translation_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_field_definitions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "content_field_type" NOT NULL,
    "placeholder" TEXT,
    "help_text" TEXT,
    "config" JSONB,
    "required_by_default" BOOLEAN NOT NULL DEFAULT false,
    "min_length" INTEGER,
    "max_length" INTEGER,
    "field_set_key" TEXT,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_field_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "content_types" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "content_type_kind" NOT NULL,
    "description" TEXT,
    "is_routable" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "searchable" BOOLEAN NOT NULL DEFAULT false,
    "config" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "content_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "entry_field_claims" (
    "organization_id" TEXT NOT NULL,
    "field_key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "translation_group_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "entry_field_claims_pkey" PRIMARY KEY ("organization_id","field_key","value")
);

-- CreateTable
CREATE TABLE "content_type_fields" (
    "id" TEXT NOT NULL,
    "content_type_id" TEXT NOT NULL,
    "field_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "label_override" TEXT,
    "group" TEXT,
    "visible_when" JSONB,
    "read_permission" TEXT,
    "write_permission" TEXT,
    "computed" JSONB,

    CONSTRAINT "content_type_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cases" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "content_type_id" TEXT NOT NULL,
    "entry_id" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "tracking_code" TEXT NOT NULL,
    "data" JSONB NOT NULL DEFAULT '{}',
    "submitted_at" TIMESTAMP(3),
    "assigned_to_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "case_events" (
    "id" TEXT NOT NULL,
    "case_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "note" TEXT,
    "actor_id" TEXT,
    "metadata" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "case_documents" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "case_id" TEXT,
    "type" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewer_note" TEXT,
    "reviewed_by_id" TEXT,
    "reviewed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_documents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "case_download_tokens" (
    "id" TEXT NOT NULL,
    "document_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "minted_by_id" TEXT,
    "request_ip" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "used_at" TIMESTAMP(3),
    "used_ip" TEXT,
    "used_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "case_download_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "newsletter_subscribers" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "consent_status" "newsletter_consent_status" NOT NULL DEFAULT 'PENDING',
    "source" "newsletter_source" NOT NULL DEFAULT 'FOOTER',
    "confirmation_token" TEXT,
    "confirmation_token_expires_at" TIMESTAMP(3),
    "unsubscribe_token" TEXT,
    "confirmed_at" TIMESTAMP(3),
    "unsubscribed_at" TIMESTAMP(3),
    "user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "newsletter_subscribers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_field_definitions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "form_field_type" NOT NULL,
    "placeholder" TEXT,
    "help_text" TEXT,
    "options" JSONB,
    "config" JSONB,
    "required_by_default" BOOLEAN NOT NULL DEFAULT false,
    "min_length" INTEGER,
    "max_length" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "form_field_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "forms" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" "form_status" NOT NULL DEFAULT 'DRAFT',
    "ack_subject" TEXT,
    "ack_headline" TEXT,
    "ack_body" TEXT,
    "honeypot_key" TEXT,
    "notify_emails" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "forms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_fields" (
    "id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "field_id" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "label_override" TEXT,
    "visible_when" JSONB,

    CONSTRAINT "form_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_submissions" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "form_id" TEXT NOT NULL,
    "user_id" TEXT,
    "contact_name" TEXT,
    "contact_email" TEXT NOT NULL,
    "contact_phone" TEXT,
    "values_json" JSONB NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "status" "form_submission_status" NOT NULL DEFAULT 'NEW',
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "form_submissions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "form_submission_replies" (
    "id" TEXT NOT NULL,
    "submission_id" TEXT NOT NULL,
    "admin_user_id" TEXT,
    "body" TEXT NOT NULL,
    "queued_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "form_submission_replies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ugc_posts" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "kind" "ugc_kind" NOT NULL,
    "entry_id" TEXT NOT NULL,
    "user_id" TEXT,
    "parent_id" TEXT,
    "root_id" TEXT,
    "rating" INTEGER,
    "title" TEXT,
    "body_source" TEXT NOT NULL,
    "body_html" TEXT NOT NULL,
    "body_format" TEXT NOT NULL DEFAULT 'markdown',
    "author_name" TEXT,
    "author_email" TEXT,
    "author_mobile" TEXT,
    "author_tel" TEXT,
    "author_website" TEXT,
    "author_company" TEXT,
    "author_country" TEXT,
    "attachment_asset_id" TEXT,
    "is_private" BOOLEAN NOT NULL DEFAULT false,
    "is_official" BOOLEAN NOT NULL DEFAULT false,
    "status" "ugc_status" NOT NULL DEFAULT 'PENDING',
    "moderated_by_id" TEXT,
    "moderated_at" TIMESTAMP(3),
    "moderation_note" TEXT,
    "like_count" INTEGER NOT NULL DEFAULT 0,
    "dislike_count" INTEGER NOT NULL DEFAULT 0,
    "report_count" INTEGER NOT NULL DEFAULT 0,
    "ip" TEXT,
    "user_agent" TEXT,
    "edited_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ugc_posts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ugc_reactions" (
    "id" TEXT NOT NULL,
    "post_id" TEXT,
    "entry_id" TEXT,
    "user_id" TEXT NOT NULL,
    "value" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ugc_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ugc_reports" (
    "id" TEXT NOT NULL,
    "post_id" TEXT NOT NULL,
    "reporter_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ugc_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public_profiles" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "handle" TEXT NOT NULL,
    "display_name" TEXT,
    "bio" TEXT,
    "avatar_asset_id" TEXT,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "profile_status" "ugc_status" NOT NULL DEFAULT 'PENDING',
    "moderated_by_id" TEXT,
    "moderated_at" TIMESTAMP(3),
    "moderation_note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "public_profiles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "roles" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "level" INTEGER NOT NULL DEFAULT 0,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "roles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_capabilities" (
    "role_id" TEXT NOT NULL,
    "capability" TEXT NOT NULL,
    "scope" TEXT,

    CONSTRAINT "role_capabilities_pkey" PRIMARY KEY ("role_id","capability")
);

-- CreateTable
CREATE TABLE "role_assignments" (
    "user_id" TEXT NOT NULL,
    "role_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMP(3),

    CONSTRAINT "role_assignments_pkey" PRIMARY KEY ("user_id","role_id")
);

-- CreateTable
CREATE TABLE "ip_blocks" (
    "id" TEXT NOT NULL,
    "address_hash" TEXT,
    "cidr" TEXT,
    "action" TEXT NOT NULL DEFAULT '*',
    "reason" TEXT NOT NULL,
    "created_by_kind" TEXT NOT NULL DEFAULT 'SYSTEM',
    "created_by_id" TEXT,
    "offence_count" INTEGER NOT NULL DEFAULT 1,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "lifted_at" TIMESTAMP(3),
    "lifted_by_id" TEXT,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ip_blocks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abuse_counters" (
    "id" TEXT NOT NULL,
    "address_hash" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "window_start" TIMESTAMP(3) NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "abuse_counters_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "dashboard_widgets" (
    "id" TEXT NOT NULL,
    "admin_id" TEXT NOT NULL,
    "widget_key" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "size" TEXT NOT NULL,
    "title" TEXT,
    "color" TEXT,
    "config" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dashboard_widgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_nav_prefs" (
    "id" TEXT NOT NULL,
    "admin_id" TEXT NOT NULL,
    "pinned" JSONB NOT NULL DEFAULT '[]',
    "hidden" JSONB NOT NULL DEFAULT '[]',
    "item_order" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admin_nav_prefs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "saved_views" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT,
    "resource" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query" JSONB NOT NULL,
    "scope" "saved_view_scope" NOT NULL DEFAULT 'PRIVATE',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "saved_views_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "support_visit_stats" (
    "visit_id" TEXT NOT NULL,
    "records_read" INTEGER NOT NULL DEFAULT 0,
    "personal_records_read" INTEGER NOT NULL DEFAULT 0,
    "models" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "request_count" INTEGER NOT NULL DEFAULT 0,
    "first_at" TIMESTAMP(3) NOT NULL,
    "last_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "support_visit_stats_pkey" PRIMARY KEY ("visit_id")
);

-- CreateTable
CREATE TABLE "support_visit_reads" (
    "id" TEXT NOT NULL,
    "visit_id" TEXT NOT NULL,
    "subject_user_id" TEXT,
    "model" TEXT NOT NULL,
    "record_id" TEXT,
    "route" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "support_visit_reads_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "actor_id" TEXT,
    "action" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT,
    "metadata" JSONB,
    "impersonator_id" TEXT,
    "impersonation_visit_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "onboarding_progress" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "step_key" TEXT NOT NULL,
    "completed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "onboarding_progress_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "domain_event_outbox" (
    "id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dispatched_at" TIMESTAMP(3),

    CONSTRAINT "domain_event_outbox_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_records" (
    "id" TEXT NOT NULL,
    "batch_id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "operation" "change_operation" NOT NULL DEFAULT 'UPDATE',
    "actor_id" TEXT NOT NULL,
    "actor_kind" "change_actor_kind" NOT NULL,
    "impersonator_id" TEXT,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "change_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "change_fields" (
    "id" TEXT NOT NULL,
    "change_record_id" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "old_value" TEXT,
    "new_value" TEXT,
    "values_recorded" BOOLEAN NOT NULL DEFAULT true,
    "truncated" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "change_fields_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "timeline_nodes" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor_id" TEXT NOT NULL,
    "actor_kind" "change_actor_kind" NOT NULL,
    "payload" JSONB,
    "confirmed_at" TIMESTAMP(3),
    "confirmed_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "timeline_nodes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "remarks" (
    "id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "author_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "is_pinned" BOOLEAN NOT NULL DEFAULT false,
    "thread_root_id" TEXT,
    "parent_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "remarks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "labels" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "colour" TEXT,
    "description" TEXT,
    "applicable_owner_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "parent_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "labels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "label_operators" (
    "label_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "label_operators_pkey" PRIMARY KEY ("label_id","user_id")
);

-- CreateTable
CREATE TABLE "label_assignments" (
    "id" TEXT NOT NULL,
    "label_id" TEXT NOT NULL,
    "owner_type" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "assigned_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "label_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "first_name" TEXT,
    "last_name" TEXT,
    "phone" TEXT,
    "phone_verified_at" TIMESTAMP(3),
    "email_verified_at" TIMESTAMP(3),
    "username" TEXT,
    "email_verification_token_hash" TEXT,
    "email_verification_expires_at" TIMESTAMP(3),
    "pending_email" TEXT,
    "pending_email_token_hash" TEXT,
    "pending_email_expires_at" TIMESTAMP(3),
    "pending_phone" TEXT,
    "pending_phone_code_hash" TEXT,
    "pending_phone_expires_at" TIMESTAMP(3),
    "password_reset_token_hash" TEXT,
    "password_reset_expires_at" TIMESTAMP(3),
    "password_reset_requested_at" TIMESTAMP(3),
    "locale" TEXT NOT NULL DEFAULT 'en',
    "panel_locale" TEXT,
    "metadata" JSONB,
    "preferences" JSONB,
    "marketing_consent" BOOLEAN NOT NULL DEFAULT false,
    "marketing_consent_updated_at" TIMESTAMP(3),
    "tracking_opt_out" BOOLEAN NOT NULL DEFAULT false,
    "status" "user_status" NOT NULL DEFAULT 'ACTIVE',
    "role" "user_role" NOT NULL DEFAULT 'CUSTOMER',
    "password_hash" TEXT,
    "last_login_at" TIMESTAMP(3),
    "password_changed_at" TIMESTAMP(3),
    "password_change_required" BOOLEAN NOT NULL DEFAULT false,
    "two_factor_secret" TEXT,
    "two_factor_pending_secret" TEXT,
    "two_factor_enabled_at" TIMESTAMP(3),
    "two_factor_last_step" INTEGER,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "deleted_at" TIMESTAMP(3),

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "profile_field_definitions" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "help_text" TEXT,
    "placeholder" TEXT,
    "config" JSONB,
    "is_required" BOOLEAN NOT NULL DEFAULT false,
    "involved_role_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "required_role_ids" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "surfaces" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_unique" BOOLEAN NOT NULL DEFAULT false,
    "is_searchable" BOOLEAN NOT NULL DEFAULT false,
    "group_key" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "profile_field_definitions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "addresses" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "label" TEXT,
    "first_name" TEXT,
    "last_name" TEXT,
    "company" TEXT,
    "address1" TEXT NOT NULL,
    "address2" TEXT,
    "city" TEXT NOT NULL,
    "province" TEXT,
    "zip" TEXT NOT NULL,
    "country_code" TEXT NOT NULL,
    "phone" TEXT,
    "user_phone_id" TEXT,
    "division_id" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_tokens" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "user_id" TEXT,
    "code_hash" TEXT NOT NULL,
    "channel" "otp_channel" NOT NULL DEFAULT 'EMAIL',
    "purpose" "otp_purpose" NOT NULL DEFAULT 'LOGIN',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "ip_address" TEXT,
    "user_agent" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "otp_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "google_identities" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "google_sub" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "picture" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "google_identities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_tokens" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_agent" TEXT,
    "ip_address" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "replaced_by_token_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "refresh_tokens_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "login_attempts" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "user_id" TEXT,
    "success" BOOLEAN NOT NULL,
    "failure_reason" TEXT,
    "method" TEXT NOT NULL,
    "context" TEXT NOT NULL,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "signals" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "login_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recovery_codes" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recovery_codes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "webauthn_credentials" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" TEXT NOT NULL,
    "counter" BIGINT NOT NULL DEFAULT 0,
    "transports" TEXT,
    "label" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "webauthn_credentials_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "trusted_devices" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "label" TEXT,
    "ip_address" TEXT,
    "user_agent" TEXT,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "revoked_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_used_at" TIMESTAMP(3),

    CONSTRAINT "trusted_devices_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "password_history" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "password_history_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_relations" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_relations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_phones" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "label" TEXT,
    "is_primary" BOOLEAN NOT NULL DEFAULT false,
    "verified_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "user_phones_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reference_data_ledger" (
    "id" TEXT NOT NULL,
    "definition" TEXT NOT NULL,
    "row_key" TEXT NOT NULL,
    "owner" TEXT NOT NULL,
    "hash" TEXT,
    "applied_version" TEXT NOT NULL,
    "applied_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "reference_data_ledger_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instance_bootstrap" (
    "id" TEXT NOT NULL DEFAULT 'instance',
    "owner_id" TEXT,
    "site_name" TEXT NOT NULL,
    "default_locale" TEXT NOT NULL,
    "base_currency" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "bootstrapped_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "instance_bootstrap_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "instance_upgrades" (
    "id" TEXT NOT NULL,
    "from_version" TEXT,
    "to_version" TEXT NOT NULL,
    "status" "instance_upgrade_status" NOT NULL DEFAULT 'RUNNING',
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),
    "migrations_applied" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "failed_phase" TEXT,
    "failed_migration" TEXT,
    "error" TEXT,
    "sync" JSONB,
    "notification" TEXT,

    CONSTRAINT "instance_upgrades_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "installed_schedulers" (
    "queue" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "module" TEXT NOT NULL,
    "installed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "installed_schedulers_pkey" PRIMARY KEY ("queue","key")
);

-- CreateTable
CREATE TABLE "recipe_applications" (
    "id" TEXT NOT NULL,
    "recipe_id" TEXT NOT NULL,
    "version" TEXT NOT NULL,
    "inputs" JSONB NOT NULL,
    "requires" TEXT[],
    "applied_steps" TEXT[],
    "status" "recipe_application_status" NOT NULL DEFAULT 'RUNNING',
    "failed_step" TEXT,
    "error" TEXT,
    "started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finished_at" TIMESTAMP(3),

    CONSTRAINT "recipe_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "recipe_records" (
    "id" TEXT NOT NULL,
    "application_id" TEXT NOT NULL,
    "step_key" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "action" "recipe_record_action" NOT NULL,
    "previous" JSONB,
    "content_hash" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "recipe_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "id" TEXT NOT NULL,
    "kind" "asset_kind" NOT NULL,
    "storage_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "duration_sec" INTEGER,
    "original_name" TEXT NOT NULL,
    "checksum" TEXT NOT NULL,
    "is_private" BOOLEAN NOT NULL DEFAULT false,
    "storage_target" TEXT,
    "scan_status" "AssetScanStatus" NOT NULL DEFAULT 'SKIPPED',
    "scanned_at" TIMESTAMP(3),
    "scan_detail" TEXT,
    "focal_x" DECIMAL(9,8),
    "focal_y" DECIMAL(9,8),
    "variants" JSONB NOT NULL DEFAULT '{}',
    "poster_asset_id" TEXT,
    "upload_policy_id" TEXT,
    "upload_intent" TEXT NOT NULL DEFAULT '',
    "upload_intent_used_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_by_id" TEXT,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upload_policies" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "min_files" INTEGER NOT NULL DEFAULT 0,
    "max_files" INTEGER NOT NULL DEFAULT 1,
    "min_bytes" INTEGER NOT NULL DEFAULT 0,
    "max_bytes" INTEGER NOT NULL,
    "kind_max_bytes" JSONB NOT NULL DEFAULT '{}',
    "allowed_mime_types" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowed_extensions" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "allowed_kinds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_private" BOOLEAN NOT NULL DEFAULT false,
    "storage_target" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "rendition_set" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "upload_policies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" TEXT NOT NULL,
    "asset_id" TEXT NOT NULL,
    "owner_type" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "upload_grants" (
    "organization_id" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "upload_policy_id" TEXT NOT NULL,
    "requested_by_id" TEXT,
    "storage_key" TEXT NOT NULL,
    "declared_mime_type" TEXT NOT NULL,
    "declared_size_bytes" INTEGER NOT NULL,
    "original_name" TEXT NOT NULL,
    "status" "upload_grant_status" NOT NULL DEFAULT 'PENDING',
    "expires_at" TIMESTAMP(3) NOT NULL,
    "confirmed_at" TIMESTAMP(3),
    "asset_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "upload_grants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "currencies" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "symbol" TEXT NOT NULL,
    "minor_unit" INTEGER NOT NULL DEFAULT 2,
    "symbol_position" "symbol_position" NOT NULL DEFAULT 'BEFORE',
    "decimal_separator" TEXT,
    "thousand_separator" TEXT,
    "rounding_mode" "rounding_mode" NOT NULL DEFAULT 'HALF_UP',
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "currencies_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "exchange_rates" (
    "id" TEXT NOT NULL,
    "from_code" TEXT NOT NULL,
    "to_code" TEXT NOT NULL,
    "rate" DECIMAL(24,10) NOT NULL,
    "effective_at" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'manual',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "exchange_rates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "user_notifications" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "data" JSONB,
    "delivery_id" TEXT,
    "read_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "user_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_channels" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" "channel_type" NOT NULL,
    "config" JSONB NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "destination_match" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_events" (
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "audience_user" BOOLEAN NOT NULL DEFAULT false,
    "audience_admin" BOOLEAN NOT NULL DEFAULT false,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_events_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "notification_event_channels" (
    "id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "channel_kind" TEXT NOT NULL,
    "audience" "notification_audience" NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL DEFAULT 0,
    "channel_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_event_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_templates" (
    "id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "channel_kind" TEXT NOT NULL,
    "audience" "notification_audience" NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "subject" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "pattern_ref" TEXT,
    "pattern_args" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_customized" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_deliveries" (
    "id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "channel_type" "channel_type" NOT NULL,
    "channel_kind" TEXT NOT NULL DEFAULT 'email',
    "channel_id" TEXT,
    "audience" "notification_audience" NOT NULL,
    "recipient" TEXT NOT NULL,
    "recipient_kind" TEXT NOT NULL DEFAULT 'USER',
    "origin_type" TEXT,
    "origin_id" TEXT,
    "user_id" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "status" "notification_delivery_status" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "error" TEXT,
    "tracked_links" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "is_test" BOOLEAN NOT NULL DEFAULT false,
    "failure_class" TEXT,
    "route_position" INTEGER NOT NULL DEFAULT 0,
    "dedupe_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "sent_at" TIMESTAMP(3),

    CONSTRAINT "notification_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_attempts" (
    "id" TEXT NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "route_position" INTEGER NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "channel_id" TEXT,
    "channel_type" TEXT NOT NULL,
    "device_ref" TEXT,
    "outcome" TEXT NOT NULL,
    "failure_class" TEXT,
    "error" TEXT,
    "units" INTEGER NOT NULL DEFAULT 0,
    "unit_kind" TEXT,
    "cost_minor" INTEGER NOT NULL DEFAULT 0,
    "currency_code" TEXT,
    "receipt_state" TEXT NOT NULL DEFAULT 'not_supported',
    "receipt_code" TEXT,
    "receipt_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_attempts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_tracking_events" (
    "id" TEXT NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "link_ref" TEXT NOT NULL DEFAULT '',
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_tracking_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_digest_windows" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "group_key" TEXT NOT NULL,
    "channel_kind" TEXT NOT NULL,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "closes_at" TIMESTAMP(3) NOT NULL,
    "closed_at" TIMESTAMP(3),
    "delivered_at" TIMESTAMP(3),
    "carrier_delivery_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_digest_windows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_digest_items" (
    "id" TEXT NOT NULL,
    "window_id" TEXT NOT NULL,
    "delivery_id" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "occurred_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_digest_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_receipts" (
    "id" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "event_id" TEXT NOT NULL,
    "attempt_id" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "code" TEXT,
    "reported_at" TIMESTAMP(3) NOT NULL,
    "resolved_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notification_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_channel_health" (
    "channel_id" TEXT NOT NULL,
    "consecutive_outages" INTEGER NOT NULL DEFAULT 0,
    "opened_at" TIMESTAMP(3),
    "cooldown_until" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "last_failure_at" TIMESTAMP(3),
    "last_error" TEXT,
    "window_started_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "success_count" INTEGER NOT NULL DEFAULT 0,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_channel_health_pkey" PRIMARY KEY ("channel_id")
);

-- CreateTable
CREATE TABLE "push_subscriptions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "label" TEXT,
    "last_failure_at" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "push_subscriptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_reminders" (
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "description" TEXT,
    "trigger" TEXT NOT NULL,
    "event_key" TEXT NOT NULL,
    "offsets_minutes" INTEGER[] DEFAULT ARRAY[]::INTEGER[],
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "batch_limit" INTEGER NOT NULL DEFAULT 200,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_reminders_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "notification_reminder_occurrences" (
    "id" TEXT NOT NULL,
    "reminder_key" TEXT NOT NULL,
    "subject_type" TEXT NOT NULL,
    "subject_id" TEXT NOT NULL,
    "offset_minutes" INTEGER NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "sent_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_reminder_occurrences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notification_preferences" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "group_key" TEXT NOT NULL,
    "channel_kind" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "cadence" TEXT NOT NULL DEFAULT 'realtime',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_settings" (
    "organization_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_settings_pkey" PRIMARY KEY ("organization_id","key")
);

-- CreateTable
CREATE TABLE "organizations" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "legal_name" TEXT,
    "registration_number" TEXT,
    "vat_id" TEXT,
    "vat_id_country" TEXT,
    "billing_address1" TEXT,
    "billing_address2" TEXT,
    "billing_city" TEXT,
    "billing_province" TEXT,
    "billing_zip" TEXT,
    "billing_country_code" TEXT,
    "contact_email" TEXT,
    "contact_phone" TEXT,
    "status" "organization_status" NOT NULL DEFAULT 'ACTIVE',
    "is_root" BOOLEAN NOT NULL DEFAULT false,
    "glossary_revision" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_key_claims" (
    "key" TEXT NOT NULL,
    "organization_id" TEXT,
    "claimed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "organization_key_claims_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "memberships" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "role_id" TEXT,
    "status" "membership_status" NOT NULL DEFAULT 'ACTIVE',
    "expires_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "memberships_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "storefront_keys" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMP(3),

    CONSTRAINT "storefront_keys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organization_invitations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role_id" TEXT,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMP(3) NOT NULL,
    "accepted_at" TIMESTAMP(3),
    "accepted_by_user_id" TEXT,
    "revoked_at" TIMESTAMP(3),
    "invited_by_user_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organization_invitations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "countries" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "region" TEXT,
    "is_eu" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "countries_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "divisions" (
    "id" TEXT NOT NULL,
    "parent_id" TEXT,
    "level" "division_level" NOT NULL,
    "name" TEXT NOT NULL,
    "path" TEXT NOT NULL DEFAULT '/',
    "depth" INTEGER NOT NULL DEFAULT 0,
    "latitude" DECIMAL(9,6),
    "longitude" DECIMAL(9,6),
    "iso_code" TEXT,
    "country_code" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "divisions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_export_requests" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "status" "data_export_status" NOT NULL DEFAULT 'PENDING',
    "object_key" TEXT,
    "size_bytes" INTEGER,
    "token_hash" TEXT,
    "expires_at" TIMESTAMP(3),
    "error" TEXT,
    "requested_ip" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMP(3),
    "collected_at" TIMESTAMP(3),

    CONSTRAINT "data_export_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "pending_erasures" (
    "id" TEXT NOT NULL,
    "user_id" TEXT,
    "subject_email" TEXT NOT NULL,
    "legal_document_id" TEXT,
    "document_number" TEXT NOT NULL,
    "requested_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "executable_at" TIMESTAMP(3) NOT NULL,
    "discharged_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "pending_erasures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedules" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "report_key" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "granularity" TEXT,
    "calendar" TEXT,
    "range_days" INTEGER,
    "cadence" "report_schedule_cadence" NOT NULL,
    "send_at_minute" INTEGER NOT NULL DEFAULT 360,
    "day_of_week" INTEGER,
    "day_of_month" INTEGER,
    "format" "TransferFormat" NOT NULL DEFAULT 'CSV',
    "anomaly_rule" JSONB,
    "created_by_id" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "disabled_at" TIMESTAMP(3),
    "disabled_reason" TEXT,
    "signature" TEXT NOT NULL,
    "last_run_at" TIMESTAMP(3),
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedule_recipients" (
    "id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "report_schedule_recipients_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "report_schedule_runs" (
    "id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "anomaly_outcome" TEXT,
    "delivered" INTEGER NOT NULL DEFAULT 0,
    "refused" INTEGER NOT NULL DEFAULT 0,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "report_schedule_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "field_sets" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "members" JSONB NOT NULL DEFAULT '[]',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "field_sets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "group" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "type" "setting_type" NOT NULL,
    "value" JSONB,
    "config" JSONB,
    "is_public" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "feature_flags" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "feature_flags_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "transfer_jobs" (
    "id" TEXT NOT NULL,
    "direction" "TransferDirection" NOT NULL,
    "status" "TransferStatus" NOT NULL DEFAULT 'QUEUED',
    "format" "TransferFormat" NOT NULL,
    "definition_key" TEXT NOT NULL,
    "requested_by_id" TEXT NOT NULL,
    "requested_ip" TEXT,
    "organization_id" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "column_keys" JSONB NOT NULL DEFAULT '[]',
    "includes_personal" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "progress" INTEGER NOT NULL DEFAULT 0,
    "row_count" INTEGER,
    "failed_count" INTEGER,
    "row_errors_truncated" BOOLEAN NOT NULL DEFAULT false,
    "object_key" TEXT,
    "size_bytes" INTEGER,
    "file_name" TEXT,
    "token_hash" TEXT,
    "expires_at" TIMESTAMP(3),
    "file_purged_at" TIMESTAMP(3),
    "input_object_key" TEXT,
    "input_size_bytes" INTEGER,
    "input_file_name" TEXT,
    "input_purged_at" TIMESTAMP(3),
    "input_header" JSONB,
    "preview_token_hash" TEXT,
    "preview_expires_at" TIMESTAMP(3),
    "preview_summary" JSONB,
    "error_key" TEXT,
    "error_detail" TEXT,
    "cancel_requested_at" TIMESTAMP(3),
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "history_batch_id" TEXT,

    CONSTRAINT "transfer_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_column_presets" (
    "id" TEXT NOT NULL,
    "owner_id" TEXT NOT NULL,
    "exporter_key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "column_keys" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "export_column_presets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_destinations" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "kind" "export_destination_kind" NOT NULL DEFAULT 'S3',
    "label" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "region" TEXT NOT NULL DEFAULT 'auto',
    "bucket" TEXT NOT NULL,
    "path_prefix" TEXT NOT NULL DEFAULT '',
    "credentials_sealed" TEXT NOT NULL,
    "credentials_fingerprint" TEXT NOT NULL,
    "created_by_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "export_destinations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_schedules" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "exporter_key" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "column_keys" JSONB,
    "format" "TransferFormat" NOT NULL DEFAULT 'CSV',
    "cadence" "export_schedule_cadence" NOT NULL,
    "send_at_minute" INTEGER NOT NULL DEFAULT 120,
    "day_of_week" INTEGER,
    "day_of_month" INTEGER,
    "includes_personal" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,
    "created_by_id" TEXT NOT NULL,
    "destination_id" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT true,
    "disabled_at" TIMESTAMP(3),
    "disabled_reason" TEXT,
    "signature" TEXT NOT NULL,
    "last_run_at" TIMESTAMP(3),
    "next_run_at" TIMESTAMP(3) NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "export_schedules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "export_schedule_runs" (
    "id" TEXT NOT NULL,
    "schedule_id" TEXT NOT NULL,
    "due_at" TIMESTAMP(3) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "reason" TEXT,
    "transfer_job_id" TEXT,
    "bytes" INTEGER,
    "object_key" TEXT,
    "started_at" TIMESTAMP(3),
    "finished_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "export_schedule_runs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_row_errors" (
    "id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "row_number" INTEGER NOT NULL,
    "errors" JSONB NOT NULL,
    "original_row" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfer_row_errors_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transfer_touched_records" (
    "id" TEXT NOT NULL,
    "job_id" TEXT NOT NULL,
    "target_type" TEXT NOT NULL,
    "target_id" TEXT NOT NULL,
    "action" "transfer_touch_action" NOT NULL,
    "row_number" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transfer_touched_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "translations" (
    "id" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "field" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "translations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_providers" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "provider_key" TEXT NOT NULL,
    "purpose" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "position" INTEGER NOT NULL DEFAULT 0,
    "credentials" JSONB,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_providers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "automation_provider_health" (
    "provider_id" TEXT NOT NULL,
    "consecutive_outages" INTEGER NOT NULL DEFAULT 0,
    "opened_at" TIMESTAMP(3),
    "cooldown_until" TIMESTAMP(3),
    "last_success_at" TIMESTAMP(3),
    "last_failure_at" TIMESTAMP(3),
    "last_error_class" TEXT,
    "success_count" INTEGER NOT NULL DEFAULT 0,
    "failure_count" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "automation_provider_health_pkey" PRIMARY KEY ("provider_id")
);

-- CreateTable
CREATE TABLE "model_usage" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL DEFAULT 'org_root',
    "purpose" TEXT NOT NULL,
    "verdict" TEXT,
    "verdict_similarity" INTEGER,
    "verdict_at" TIMESTAMP(3),
    "answer_digests" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "provider_id" TEXT,
    "provider_key" TEXT NOT NULL,
    "action_key" TEXT,
    "actor_id" TEXT,
    "actor_kind" TEXT NOT NULL,
    "target_type" TEXT,
    "target_id" TEXT,
    "units" INTEGER NOT NULL,
    "unit_kind" TEXT NOT NULL,
    "cost_minor" INTEGER NOT NULL,
    "avoided_cost_minor" INTEGER NOT NULL DEFAULT 0,
    "currency_code" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "error_class" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "model_usage_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "carts_token_key" ON "carts"("token");

-- CreateIndex
CREATE INDEX "carts_organization_id_idx" ON "carts"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "carts_user_id_organization_id_key" ON "carts"("user_id", "organization_id");

-- CreateIndex
CREATE INDEX "cart_lines_cart_id_idx" ON "cart_lines"("cart_id");

-- CreateIndex
CREATE INDEX "cart_lines_product_unit_id_idx" ON "cart_lines"("product_unit_id");

-- CreateIndex
CREATE INDEX "cart_coupons_cart_id_applied_at_idx" ON "cart_coupons"("cart_id", "applied_at");

-- CreateIndex
CREATE UNIQUE INDEX "cart_coupons_cart_id_coupon_id_key" ON "cart_coupons"("cart_id", "coupon_id");

-- CreateIndex
CREATE INDEX "reservations_status_expires_at_idx" ON "reservations"("status", "expires_at");

-- CreateIndex
CREATE INDEX "reservations_product_entry_id_idx" ON "reservations"("product_entry_id");

-- CreateIndex
CREATE INDEX "reservations_product_unit_id_idx" ON "reservations"("product_unit_id");

-- CreateIndex
CREATE INDEX "reservations_inventory_item_id_idx" ON "reservations"("inventory_item_id");

-- CreateIndex
CREATE INDEX "reservations_order_id_idx" ON "reservations"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "claim_states_key_key" ON "claim_states"("key");

-- CreateIndex
CREATE INDEX "claim_states_category_idx" ON "claim_states"("category");

-- CreateIndex
CREATE UNIQUE INDEX "claim_transitions_key_key" ON "claim_transitions"("key");

-- CreateIndex
CREATE INDEX "claim_transitions_from_key_idx" ON "claim_transitions"("from_key");

-- CreateIndex
CREATE UNIQUE INDEX "claim_transitions_from_key_to_key_key" ON "claim_transitions"("from_key", "to_key");

-- CreateIndex
CREATE UNIQUE INDEX "claim_reasons_key_key" ON "claim_reasons"("key");

-- CreateIndex
CREATE INDEX "claim_reasons_is_active_sort_order_idx" ON "claim_reasons"("is_active", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "claims_claim_number_key" ON "claims"("claim_number");

-- CreateIndex
CREATE INDEX "claims_state_key_raised_at_idx" ON "claims"("state_key", "raised_at");

-- CreateIndex
CREATE INDEX "claims_order_id_idx" ON "claims"("order_id");

-- CreateIndex
CREATE INDEX "claims_user_id_idx" ON "claims"("user_id");

-- CreateIndex
CREATE INDEX "claims_reason_key_idx" ON "claims"("reason_key");

-- CreateIndex
CREATE INDEX "claim_items_claim_id_idx" ON "claim_items"("claim_id");

-- CreateIndex
CREATE INDEX "claim_items_order_line_id_idx" ON "claim_items"("order_line_id");

-- CreateIndex
CREATE INDEX "claim_items_outcome_idx" ON "claim_items"("outcome");

-- CreateIndex
CREATE UNIQUE INDEX "claim_items_claim_id_order_line_id_key" ON "claim_items"("claim_id", "order_line_id");

-- CreateIndex
CREATE INDEX "claim_ageing_alerts_alerted_at_idx" ON "claim_ageing_alerts"("alerted_at");

-- CreateIndex
CREATE UNIQUE INDEX "claim_ageing_alerts_claim_id_state_key_threshold_minutes_key" ON "claim_ageing_alerts"("claim_id", "state_key", "threshold_minutes");

-- CreateIndex
CREATE UNIQUE INDEX "coupons_code_key" ON "coupons"("code");

-- CreateIndex
CREATE INDEX "coupons_organization_id_idx" ON "coupons"("organization_id");

-- CreateIndex
CREATE INDEX "coupons_rulebook_id_idx" ON "coupons"("rulebook_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_rulebooks_published_version_id_key" ON "coupon_rulebooks"("published_version_id");

-- CreateIndex
CREATE INDEX "coupon_rulebooks_organization_id_idx" ON "coupon_rulebooks"("organization_id");

-- CreateIndex
CREATE INDEX "coupon_rulebooks_draft_audience_view_id_idx" ON "coupon_rulebooks"("draft_audience_view_id");

-- CreateIndex
CREATE INDEX "coupon_rulebook_versions_organization_id_idx" ON "coupon_rulebook_versions"("organization_id");

-- CreateIndex
CREATE INDEX "coupon_rulebook_versions_rulebook_id_published_at_idx" ON "coupon_rulebook_versions"("rulebook_id", "published_at");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_rulebook_versions_rulebook_id_version_key" ON "coupon_rulebook_versions"("rulebook_id", "version");

-- CreateIndex
CREATE INDEX "coupon_redemptions_coupon_id_status_idx" ON "coupon_redemptions"("coupon_id", "status");

-- CreateIndex
CREATE INDEX "coupon_redemptions_coupon_id_user_id_status_idx" ON "coupon_redemptions"("coupon_id", "user_id", "status");

-- CreateIndex
CREATE INDEX "coupon_redemptions_rulebook_id_status_idx" ON "coupon_redemptions"("rulebook_id", "status");

-- CreateIndex
CREATE INDEX "coupon_redemptions_rulebook_id_user_id_status_idx" ON "coupon_redemptions"("rulebook_id", "user_id", "status");

-- CreateIndex
CREATE INDEX "coupon_redemptions_organization_id_idx" ON "coupon_redemptions"("organization_id");

-- CreateIndex
CREATE INDEX "coupon_redemptions_user_id_idx" ON "coupon_redemptions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_redemptions_order_id_coupon_id_key" ON "coupon_redemptions"("order_id", "coupon_id");

-- CreateIndex
CREATE UNIQUE INDEX "numbering_series_key_key" ON "numbering_series"("key");

-- CreateIndex
CREATE INDEX "number_voids_series_id_period_key_idx" ON "number_voids"("series_id", "period_key");

-- CreateIndex
CREATE UNIQUE INDEX "number_voids_series_id_period_key_number_key" ON "number_voids"("series_id", "period_key", "number");

-- CreateIndex
CREATE UNIQUE INDEX "legal_documents_document_number_key" ON "legal_documents"("document_number");

-- CreateIndex
CREATE INDEX "legal_documents_order_id_idx" ON "legal_documents"("order_id");

-- CreateIndex
CREATE INDEX "legal_documents_reverses_document_id_idx" ON "legal_documents"("reverses_document_id");

-- CreateIndex
CREATE INDEX "legal_documents_kind_effective_at_idx" ON "legal_documents"("kind", "effective_at");

-- CreateIndex
CREATE INDEX "legal_documents_kind_issued_at_idx" ON "legal_documents"("kind", "issued_at");

-- CreateIndex
CREATE INDEX "legal_documents_due_at_idx" ON "legal_documents"("due_at");

-- CreateIndex
CREATE UNIQUE INDEX "legal_documents_series_id_period_key_number_key" ON "legal_documents"("series_id", "period_key", "number");

-- CreateIndex
CREATE INDEX "legal_document_renders_status_rendered_at_idx" ON "legal_document_renders"("status", "rendered_at");

-- CreateIndex
CREATE UNIQUE INDEX "legal_document_renders_document_id_locale_calendar_key" ON "legal_document_renders"("document_id", "locale", "calendar");

-- CreateIndex
CREATE INDEX "legal_document_lines_document_id_sort_order_idx" ON "legal_document_lines"("document_id", "sort_order");

-- CreateIndex
CREATE INDEX "legal_document_lines_reverses_line_id_idx" ON "legal_document_lines"("reverses_line_id");

-- CreateIndex
CREATE UNIQUE INDEX "units_of_measure_key_key" ON "units_of_measure"("key");

-- CreateIndex
CREATE INDEX "units_of_measure_concept_sort_order_idx" ON "units_of_measure"("concept", "sort_order");

-- CreateIndex
CREATE INDEX "product_units_translation_group_id_position_idx" ON "product_units"("translation_group_id", "position");

-- CreateIndex
CREATE INDEX "product_units_organization_id_idx" ON "product_units"("organization_id");

-- CreateIndex
CREATE INDEX "product_units_unit_of_measure_id_idx" ON "product_units"("unit_of_measure_id");

-- CreateIndex
CREATE INDEX "stock_locations_organization_id_idx" ON "stock_locations"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_locations_organization_id_key_key" ON "stock_locations"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "stock_reasons_key_key" ON "stock_reasons"("key");

-- CreateIndex
CREATE INDEX "stock_reasons_kind_sort_order_idx" ON "stock_reasons"("kind", "sort_order");

-- CreateIndex
CREATE INDEX "stock_movements_product_unit_id_occurred_at_idx" ON "stock_movements"("product_unit_id", "occurred_at");

-- CreateIndex
CREATE INDEX "stock_movements_stock_location_id_idx" ON "stock_movements"("stock_location_id");

-- CreateIndex
CREATE INDEX "stock_movements_reason_id_idx" ON "stock_movements"("reason_id");

-- CreateIndex
CREATE INDEX "stock_movements_inventory_item_id_idx" ON "stock_movements"("inventory_item_id");

-- CreateIndex
CREATE INDEX "inventory_items_product_unit_id_state_idx" ON "inventory_items"("product_unit_id", "state");

-- CreateIndex
CREATE INDEX "inventory_items_serial_idx" ON "inventory_items"("serial");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_organization_id_serial_key" ON "inventory_items"("organization_id", "serial");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_items_product_unit_id_serial_key" ON "inventory_items"("product_unit_id", "serial");

-- CreateIndex
CREATE UNIQUE INDEX "warranty_registrations_inventory_item_id_key" ON "warranty_registrations"("inventory_item_id");

-- CreateIndex
CREATE INDEX "warranty_registrations_organization_id_ends_at_idx" ON "warranty_registrations"("organization_id", "ends_at");

-- CreateIndex
CREATE INDEX "warranty_registrations_order_id_idx" ON "warranty_registrations"("order_id");

-- CreateIndex
CREATE INDEX "stocktakes_organization_id_state_idx" ON "stocktakes"("organization_id", "state");

-- CreateIndex
CREATE INDEX "stocktake_lines_stocktake_id_idx" ON "stocktake_lines"("stocktake_id");

-- CreateIndex
CREATE INDEX "stocktake_lines_product_unit_id_idx" ON "stocktake_lines"("product_unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "stocktake_lines_stocktake_id_product_unit_id_inventory_item_id_" ON "stocktake_lines"("stocktake_id", "product_unit_id", "inventory_item_id");

-- CreateIndex
CREATE INDEX "inventory_costing_policies_organization_id_effective_from_idx" ON "inventory_costing_policies"("organization_id", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "inventory_costing_policies_organization_id_effective_from_key" ON "inventory_costing_policies"("organization_id", "effective_from");

-- CreateIndex
CREATE INDEX "unit_components_component_unit_id_idx" ON "unit_components"("component_unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "unit_components_parent_unit_id_component_unit_id_key" ON "unit_components"("parent_unit_id", "component_unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_waitlist_entries_unsubscribe_token_key" ON "stock_waitlist_entries"("unsubscribe_token");

-- CreateIndex
CREATE INDEX "stock_waitlist_entries_product_unit_id_notified_at_created__idx" ON "stock_waitlist_entries"("product_unit_id", "notified_at", "created_at");

-- CreateIndex
CREATE INDEX "stock_waitlist_entries_user_id_idx" ON "stock_waitlist_entries"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_waitlist_entries_product_unit_id_email_key" ON "stock_waitlist_entries"("product_unit_id", "email");

-- CreateIndex
CREATE UNIQUE INDEX "membership_plan_categories_organization_id_key_key" ON "membership_plan_categories"("organization_id", "key");

-- CreateIndex
CREATE INDEX "membership_plans_category_id_idx" ON "membership_plans"("category_id");

-- CreateIndex
CREATE INDEX "membership_plans_product_entry_id_idx" ON "membership_plans"("product_entry_id");

-- CreateIndex
CREATE INDEX "membership_plans_customer_group_id_idx" ON "membership_plans"("customer_group_id");

-- CreateIndex
CREATE UNIQUE INDEX "membership_plans_organization_id_key_key" ON "membership_plans"("organization_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "membership_trials_subscription_id_key" ON "membership_trials"("subscription_id");

-- CreateIndex
CREATE INDEX "membership_trials_plan_id_taken_at_idx" ON "membership_trials"("plan_id", "taken_at");

-- CreateIndex
CREATE UNIQUE INDEX "membership_trials_user_id_plan_id_key" ON "membership_trials"("user_id", "plan_id");

-- CreateIndex
CREATE INDEX "subscriptions_user_id_status_idx" ON "subscriptions"("user_id", "status");

-- CreateIndex
CREATE INDEX "subscriptions_plan_id_idx" ON "subscriptions"("plan_id");

-- CreateIndex
CREATE INDEX "subscriptions_status_ends_at_idx" ON "subscriptions"("status", "ends_at");

-- CreateIndex
CREATE INDEX "subscriptions_status_grace_ends_at_idx" ON "subscriptions"("status", "grace_ends_at");

-- CreateIndex
CREATE INDEX "subscriptions_order_id_idx" ON "subscriptions"("order_id");

-- CreateIndex
CREATE INDEX "subscriptions_auto_renew_status_ends_at_idx" ON "subscriptions"("auto_renew", "status", "ends_at");

-- CreateIndex
CREATE INDEX "subscriptions_mandate_id_idx" ON "subscriptions"("mandate_id");

-- CreateIndex
CREATE INDEX "payment_mandates_user_id_status_idx" ON "payment_mandates"("user_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_mandates_provider_key_provider_token_key" ON "payment_mandates"("provider_key", "provider_token");

-- CreateIndex
CREATE UNIQUE INDEX "membership_usage_idempotency_key_key" ON "membership_usage"("idempotency_key");

-- CreateIndex
CREATE INDEX "membership_usage_subscription_id_occurred_at_idx" ON "membership_usage"("subscription_id", "occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_charge_attempts_idempotency_key_key" ON "subscription_charge_attempts"("idempotency_key");

-- CreateIndex
CREATE INDEX "subscription_charge_attempts_outcome_next_attempt_at_idx" ON "subscription_charge_attempts"("outcome", "next_attempt_at");

-- CreateIndex
CREATE INDEX "subscription_charge_attempts_subscription_id_attempted_at_idx" ON "subscription_charge_attempts"("subscription_id", "attempted_at");

-- CreateIndex
CREATE UNIQUE INDEX "subscription_charge_attempts_subscription_id_period_key_att_key" ON "subscription_charge_attempts"("subscription_id", "period_key", "attempt_number");

-- CreateIndex
CREATE UNIQUE INDEX "orders_order_number_key" ON "orders"("order_number");

-- CreateIndex
CREATE UNIQUE INDEX "orders_payment_intent_id_key" ON "orders"("payment_intent_id");

-- CreateIndex
CREATE UNIQUE INDEX "orders_invoice_number_key" ON "orders"("invoice_number");

-- CreateIndex
CREATE INDEX "orders_user_id_created_at_idx" ON "orders"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "orders_state_key_idx" ON "orders"("state_key");

-- CreateIndex
CREATE INDEX "orders_organization_id_idx" ON "orders"("organization_id");

-- CreateIndex
CREATE INDEX "orders_organization_id_paid_at_idx" ON "orders"("organization_id", "paid_at");

-- CreateIndex
CREATE INDEX "orders_priority_handling_created_at_idx" ON "orders"("priority_handling", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "order_states_key_key" ON "order_states"("key");

-- CreateIndex
CREATE INDEX "order_states_category_idx" ON "order_states"("category");

-- CreateIndex
CREATE UNIQUE INDEX "order_transitions_key_key" ON "order_transitions"("key");

-- CreateIndex
CREATE INDEX "order_transitions_from_key_idx" ON "order_transitions"("from_key");

-- CreateIndex
CREATE INDEX "order_transitions_auto_after_minutes_idx" ON "order_transitions"("auto_after_minutes");

-- CreateIndex
CREATE UNIQUE INDEX "order_transitions_from_key_to_key_key" ON "order_transitions"("from_key", "to_key");

-- CreateIndex
CREATE INDEX "order_lines_order_id_idx" ON "order_lines"("order_id");

-- CreateIndex
CREATE INDEX "order_lines_product_unit_id_idx" ON "order_lines"("product_unit_id");

-- CreateIndex
CREATE INDEX "order_lines_inventory_item_id_idx" ON "order_lines"("inventory_item_id");

-- CreateIndex
CREATE INDEX "order_lines_origin_idx" ON "order_lines"("origin");

-- CreateIndex
CREATE INDEX "order_lines_product_entry_id_idx" ON "order_lines"("product_entry_id");

-- CreateIndex
CREATE INDEX "order_events_order_id_created_at_idx" ON "order_events"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "order_coupons_order_id_idx" ON "order_coupons"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_coupons_order_id_coupon_id_key" ON "order_coupons"("order_id", "coupon_id");

-- CreateIndex
CREATE UNIQUE INDEX "payment_links_token_hash_key" ON "payment_links"("token_hash");

-- CreateIndex
CREATE INDEX "payment_links_order_id_idx" ON "payment_links"("order_id");

-- CreateIndex
CREATE INDEX "payment_links_expires_at_idx" ON "payment_links"("expires_at");

-- CreateIndex
CREATE INDEX "order_refund_attempts_order_id_claimed_at_idx" ON "order_refund_attempts"("order_id", "claimed_at");

-- CreateIndex
CREATE INDEX "order_refund_attempts_outcome_claimed_at_idx" ON "order_refund_attempts"("outcome", "claimed_at");

-- CreateIndex
CREATE INDEX "order_refund_attempts_idempotency_key_idx" ON "order_refund_attempts"("idempotency_key");

-- CreateIndex
CREATE INDEX "order_effect_runs_order_id_started_at_idx" ON "order_effect_runs"("order_id", "started_at");

-- CreateIndex
CREATE INDEX "order_effect_runs_order_id_effect_key_outcome_idx" ON "order_effect_runs"("order_id", "effect_key", "outcome");

-- CreateIndex
CREATE INDEX "order_reopens_order_id_created_at_idx" ON "order_reopens"("order_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_provider_ref_key" ON "payment_transactions"("provider_ref");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_tracking_code_key" ON "payment_transactions"("tracking_code");

-- CreateIndex
CREATE UNIQUE INDEX "payment_transactions_idempotency_key_key" ON "payment_transactions"("idempotency_key");

-- CreateIndex
CREATE INDEX "payment_transactions_related_type_related_id_idx" ON "payment_transactions"("related_type", "related_id");

-- CreateIndex
CREATE INDEX "payment_transactions_user_id_created_at_idx" ON "payment_transactions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "payment_transactions_provider_key_status_idx" ON "payment_transactions"("provider_key", "status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_methods_key_key" ON "payment_methods"("key");

-- CreateIndex
CREATE INDEX "payment_methods_enabled_is_offline_idx" ON "payment_methods"("enabled", "is_offline");

-- CreateIndex
CREATE INDEX "entry_prices_entry_id_currency_code_idx" ON "entry_prices"("entry_id", "currency_code");

-- CreateIndex
CREATE INDEX "entry_prices_currency_code_idx" ON "entry_prices"("currency_code");

-- CreateIndex
CREATE INDEX "entry_prices_product_unit_id_idx" ON "entry_prices"("product_unit_id");

-- CreateIndex
CREATE UNIQUE INDEX "entry_prices_entry_id_product_unit_id_currency_code_price_l_key" ON "entry_prices"("entry_id", "product_unit_id", "currency_code", "price_list_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_groups_key_key" ON "customer_groups"("key");

-- CreateIndex
CREATE INDEX "customer_groups_is_default_idx" ON "customer_groups"("is_default");

-- CreateIndex
CREATE INDEX "user_customer_groups_group_id_idx" ON "user_customer_groups"("group_id");

-- CreateIndex
CREATE UNIQUE INDEX "price_lists_key_key" ON "price_lists"("key");

-- CreateIndex
CREATE INDEX "price_lists_group_id_currency_code_is_active_idx" ON "price_lists"("group_id", "currency_code", "is_active");

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_key_key" ON "campaigns"("key");

-- CreateIndex
CREATE INDEX "campaigns_is_active_starts_at_ends_at_idx" ON "campaigns"("is_active", "starts_at", "ends_at");

-- CreateIndex
CREATE INDEX "entry_price_history_entry_id_day_idx" ON "entry_price_history"("entry_id", "day");

-- CreateIndex
CREATE INDEX "entry_price_history_day_idx" ON "entry_price_history"("day");

-- CreateIndex
CREATE UNIQUE INDEX "entry_price_history_entry_id_currency_code_day_key" ON "entry_price_history"("entry_id", "currency_code", "day");

-- CreateIndex
CREATE UNIQUE INDEX "shipping_methods_key_key" ON "shipping_methods"("key");

-- CreateIndex
CREATE UNIQUE INDEX "shipping_window_configs_method_id_key" ON "shipping_window_configs"("method_id");

-- CreateIndex
CREATE INDEX "shipping_slots_method_id_idx" ON "shipping_slots"("method_id");

-- CreateIndex
CREATE UNIQUE INDEX "slot_bookings_order_id_key" ON "slot_bookings"("order_id");

-- CreateIndex
CREATE INDEX "slot_bookings_slot_id_slot_date_status_idx" ON "slot_bookings"("slot_id", "slot_date", "status");

-- CreateIndex
CREATE INDEX "shipping_rates_zone_id_idx" ON "shipping_rates"("zone_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipping_rates_method_id_zone_id_key" ON "shipping_rates"("method_id", "zone_id");

-- CreateIndex
CREATE UNIQUE INDEX "shipping_carriers_key_key" ON "shipping_carriers"("key");

-- CreateIndex
CREATE UNIQUE INDEX "shipments_dedupe_key_key" ON "shipments"("dedupe_key");

-- CreateIndex
CREATE INDEX "shipments_order_id_idx" ON "shipments"("order_id");

-- CreateIndex
CREATE INDEX "shipments_carrier_id_idx" ON "shipments"("carrier_id");

-- CreateIndex
CREATE INDEX "shipment_items_shipment_id_idx" ON "shipment_items"("shipment_id");

-- CreateIndex
CREATE INDEX "tracking_events_shipment_id_idx" ON "tracking_events"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "tax_classes_key_key" ON "tax_classes"("key");

-- CreateIndex
CREATE UNIQUE INDEX "tax_zones_key_key" ON "tax_zones"("key");

-- CreateIndex
CREATE INDEX "tax_rates_tax_class_id_tax_zone_id_valid_from_idx" ON "tax_rates"("tax_class_id", "tax_zone_id", "valid_from");

-- CreateIndex
CREATE INDEX "tax_rates_is_active_valid_from_idx" ON "tax_rates"("is_active", "valid_from");

-- CreateIndex
CREATE UNIQUE INDEX "customer_tax_profiles_user_id_key" ON "customer_tax_profiles"("user_id");

-- CreateIndex
CREATE INDEX "customer_tax_profiles_vat_id_idx" ON "customer_tax_profiles"("vat_id");

-- CreateIndex
CREATE INDEX "wallets_owner_user_id_currency_code_idx" ON "wallets"("owner_user_id", "currency_code");

-- CreateIndex
CREATE UNIQUE INDEX "wallets_owner_user_id_code_key" ON "wallets"("owner_user_id", "code");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_ledger_entries_idempotency_key_key" ON "wallet_ledger_entries"("idempotency_key");

-- CreateIndex
CREATE INDEX "wallet_ledger_entries_wallet_id_created_at_idx" ON "wallet_ledger_entries"("wallet_id", "created_at");

-- CreateIndex
CREATE INDEX "wallet_ledger_entries_order_id_idx" ON "wallet_ledger_entries"("order_id");

-- CreateIndex
CREATE INDEX "wallet_ledger_entries_transfer_id_idx" ON "wallet_ledger_entries"("transfer_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_holds_idempotency_key_key" ON "wallet_holds"("idempotency_key");

-- CreateIndex
CREATE INDEX "wallet_holds_wallet_id_status_idx" ON "wallet_holds"("wallet_id", "status");

-- CreateIndex
CREATE INDEX "wallet_holds_order_id_idx" ON "wallet_holds"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_deposits_payment_intent_id_key" ON "wallet_deposits"("payment_intent_id");

-- CreateIndex
CREATE UNIQUE INDEX "wallet_deposits_idempotency_key_key" ON "wallet_deposits"("idempotency_key");

-- CreateIndex
CREATE INDEX "wallet_deposits_wallet_id_status_idx" ON "wallet_deposits"("wallet_id", "status");

-- CreateIndex
CREATE INDEX "entries_translation_group_id_idx" ON "entries"("translation_group_id");

-- CreateIndex
CREATE INDEX "entries_content_type_id_status_sort_order_idx" ON "entries"("content_type_id", "status", "sort_order");

-- CreateIndex
CREATE INDEX "entries_content_type_id_status_pinned_order_sort_order_idx" ON "entries"("content_type_id", "status", "pinned_order", "sort_order");

-- CreateIndex
CREATE INDEX "entries_pinned_until_idx" ON "entries"("pinned_until");

-- CreateIndex
CREATE INDEX "entries_content_type_id_status_trending_score_idx" ON "entries"("content_type_id", "status", "trending_score");

-- CreateIndex
CREATE INDEX "entries_path_prefix_idx" ON "entries"("path");

-- CreateIndex
CREATE INDEX "entries_parent_id_idx" ON "entries"("parent_id");

-- CreateIndex
CREATE INDEX "entries_status_scheduled_publish_at_idx" ON "entries"("status", "scheduled_publish_at");

-- CreateIndex
CREATE INDEX "entries_status_scheduled_unpublish_at_idx" ON "entries"("status", "scheduled_unpublish_at");

-- CreateIndex
CREATE INDEX "entries_data_gin_idx" ON "entries" USING GIN ("data" jsonb_path_ops);

-- CreateIndex
CREATE INDEX "entries_search_vector_gin_idx" ON "entries" USING GIN ("search_vector");

-- CreateIndex
CREATE INDEX "entries_visible_to_role_ids_gin_idx" ON "entries" USING GIN ("visible_to_role_ids");

-- CreateIndex
CREATE INDEX "entries_organization_id_idx" ON "entries"("organization_id");

-- CreateIndex
CREATE INDEX "entries_duplicated_from_entry_id_idx" ON "entries"("duplicated_from_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "entries_content_type_id_locale_slug_key" ON "entries"("content_type_id", "locale", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "entries_content_type_id_locale_url_encode_key" ON "entries"("content_type_id", "locale", "url_encode");

-- CreateIndex
CREATE INDEX "entry_versions_entry_id_created_at_idx" ON "entry_versions"("entry_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "entry_versions_entry_id_version_number_key" ON "entry_versions"("entry_id", "version_number");

-- CreateIndex
CREATE UNIQUE INDEX "download_grants_token_hash_key" ON "download_grants"("token_hash");

-- CreateIndex
CREATE INDEX "download_grants_entry_id_idx" ON "download_grants"("entry_id");

-- CreateIndex
CREATE INDEX "download_grants_order_id_idx" ON "download_grants"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "download_grants_order_line_id_field_key_item_index_key" ON "download_grants"("order_line_id", "field_key", "item_index");

-- CreateIndex
CREATE INDEX "entry_blocks_parent_entry_id_sort_order_idx" ON "entry_blocks"("parent_entry_id", "sort_order");

-- CreateIndex
CREATE INDEX "entry_blocks_column_id_sort_order_idx" ON "entry_blocks"("column_id", "sort_order");

-- CreateIndex
CREATE INDEX "entry_blocks_parent_entry_id_visible_from_visible_until_idx" ON "entry_blocks"("parent_entry_id", "visible_from", "visible_until");

-- CreateIndex
CREATE INDEX "entry_references_to_entry_id_idx" ON "entry_references"("to_entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "entry_references_from_entry_id_to_entry_id_field_key_key" ON "entry_references"("from_entry_id", "to_entry_id", "field_key");

-- CreateIndex
CREATE INDEX "entry_field_origins_entry_id_idx" ON "entry_field_origins"("entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "entry_field_origins_entry_id_field_path_key" ON "entry_field_origins"("entry_id", "field_path");

-- CreateIndex
CREATE INDEX "entry_related_entries_entry_id_support_idx" ON "entry_related_entries"("entry_id", "support" DESC);

-- CreateIndex
CREATE UNIQUE INDEX "entry_related_entries_entry_id_related_id_key" ON "entry_related_entries"("entry_id", "related_id");

-- CreateIndex
CREATE UNIQUE INDEX "menus_slug_key" ON "menus"("slug");

-- CreateIndex
CREATE INDEX "menu_items_menu_id_parent_id_sort_order_idx" ON "menu_items"("menu_id", "parent_id", "sort_order");

-- CreateIndex
CREATE INDEX "menu_items_icon_asset_id_idx" ON "menu_items"("icon_asset_id");

-- CreateIndex
CREATE INDEX "entry_rows_parent_entry_id_sort_order_idx" ON "entry_rows"("parent_entry_id", "sort_order");

-- CreateIndex
CREATE INDEX "entry_rows_parent_block_id_sort_order_idx" ON "entry_rows"("parent_block_id", "sort_order");

-- CreateIndex
CREATE INDEX "entry_columns_row_id_sort_order_idx" ON "entry_columns"("row_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "layout_templates_key_key" ON "layout_templates"("key");

-- CreateIndex
CREATE INDEX "layout_templates_content_type_id_idx" ON "layout_templates"("content_type_id");

-- CreateIndex
CREATE INDEX "layout_template_rows_template_id_sort_order_idx" ON "layout_template_rows"("template_id", "sort_order");

-- CreateIndex
CREATE INDEX "layout_template_rows_parent_block_id_sort_order_idx" ON "layout_template_rows"("parent_block_id", "sort_order");

-- CreateIndex
CREATE INDEX "layout_template_columns_row_id_sort_order_idx" ON "layout_template_columns"("row_id", "sort_order");

-- CreateIndex
CREATE INDEX "layout_template_blocks_column_id_sort_order_idx" ON "layout_template_blocks"("column_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "not_found_paths_path_key" ON "not_found_paths"("path");

-- CreateIndex
CREATE INDEX "not_found_paths_dismissed_at_hit_count_idx" ON "not_found_paths"("dismissed_at", "hit_count");

-- CreateIndex
CREATE INDEX "not_found_paths_hit_count_last_seen_at_idx" ON "not_found_paths"("hit_count", "last_seen_at");

-- CreateIndex
CREATE UNIQUE INDEX "redirects_source_path_key" ON "redirects"("source_path");

-- CreateIndex
CREATE INDEX "redirects_enabled_source_path_idx" ON "redirects"("enabled", "source_path");

-- CreateIndex
CREATE INDEX "redirects_provenance_created_at_idx" ON "redirects"("provenance", "created_at");

-- CreateIndex
CREATE INDEX "redirects_match_kind_enabled_sort_order_idx" ON "redirects"("match_kind", "enabled", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "short_links_key_key" ON "short_links"("key");

-- CreateIndex
CREATE INDEX "short_links_target_entry_id_idx" ON "short_links"("target_entry_id");

-- CreateIndex
CREATE INDEX "short_links_enabled_expires_at_idx" ON "short_links"("enabled", "expires_at");

-- CreateIndex
CREATE INDEX "short_links_organization_id_idx" ON "short_links"("organization_id");

-- CreateIndex
CREATE INDEX "short_link_key_claims_organization_id_idx" ON "short_link_key_claims"("organization_id");

-- CreateIndex
CREATE INDEX "short_link_click_days_day_idx" ON "short_link_click_days"("day");

-- CreateIndex
CREATE INDEX "short_link_click_days_campaign_idx" ON "short_link_click_days"("campaign", "day");

-- CreateIndex
CREATE UNIQUE INDEX "short_link_click_days_short_link_id_day_campaign_key" ON "short_link_click_days"("short_link_id", "day", "campaign");

-- CreateIndex
CREATE INDEX "sitemap_shards_format_locale_idx" ON "sitemap_shards"("format", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "sitemap_shards_format_locale_shard_index_key" ON "sitemap_shards"("format", "locale", "shard_index");

-- CreateIndex
CREATE INDEX "link_check_runs_organization_id_created_at_idx" ON "link_check_runs"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "link_check_results_run_id_outcome_idx" ON "link_check_results"("run_id", "outcome");

-- CreateIndex
CREATE UNIQUE INDEX "spec_forms_key_key" ON "spec_forms"("key");

-- CreateIndex
CREATE INDEX "spec_groups_form_id_sort_order_idx" ON "spec_groups"("form_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "spec_groups_id_form_id_key" ON "spec_groups"("id", "form_id");

-- CreateIndex
CREATE INDEX "spec_keys_group_id_sort_order_idx" ON "spec_keys"("group_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "spec_keys_form_id_key_key" ON "spec_keys"("form_id", "key");

-- CreateIndex
CREATE UNIQUE INDEX "entry_specs_entry_id_key" ON "entry_specs"("entry_id");

-- CreateIndex
CREATE INDEX "entry_specs_spec_form_id_idx" ON "entry_specs"("spec_form_id");

-- CreateIndex
CREATE INDEX "spec_values_spec_key_id_idx" ON "spec_values"("spec_key_id");

-- CreateIndex
CREATE UNIQUE INDEX "spec_values_entry_id_spec_key_id_key" ON "spec_values"("entry_id", "spec_key_id");

-- CreateIndex
CREATE INDEX "entry_visits_visited_at_idx" ON "entry_visits"("visited_at");

-- CreateIndex
CREATE INDEX "entry_visits_entry_id_visited_at_idx" ON "entry_visits"("entry_id", "visited_at");

-- CreateIndex
CREATE INDEX "entry_visits_dedupe_key_idx" ON "entry_visits"("dedupe_key");

-- CreateIndex
CREATE INDEX "entry_visits_user_id_idx" ON "entry_visits"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "entry_visits_entry_id_dedupe_key_window_start_key" ON "entry_visits"("entry_id", "dedupe_key", "window_start");

-- CreateIndex
CREATE INDEX "entry_visit_daily_day_idx" ON "entry_visit_daily"("day");

-- CreateIndex
CREATE UNIQUE INDEX "entry_visit_daily_entry_id_locale_day_key" ON "entry_visit_daily"("entry_id", "locale", "day");

-- CreateIndex
CREATE INDEX "visitor_salts_created_at_idx" ON "visitor_salts"("created_at");

-- CreateIndex
CREATE INDEX "saved_searches_user_id_created_at_idx" ON "saved_searches"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "saved_searches_user_id_name_key" ON "saved_searches"("user_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "taxonomies_key_key" ON "taxonomies"("key");

-- CreateIndex
CREATE INDEX "terms_taxonomy_id_parent_id_sort_order_idx" ON "terms"("taxonomy_id", "parent_id", "sort_order");

-- CreateIndex
CREATE INDEX "terms_taxonomy_id_path_idx" ON "terms"("taxonomy_id", "path");

-- CreateIndex
CREATE INDEX "terms_image_asset_id_idx" ON "terms"("image_asset_id");

-- CreateIndex
CREATE INDEX "terms_spec_form_id_idx" ON "terms"("spec_form_id");

-- CreateIndex
CREATE INDEX "terms_search_vector_gin_idx" ON "terms" USING GIN ("search_vector");

-- CreateIndex
CREATE UNIQUE INDEX "terms_taxonomy_id_slug_key" ON "terms"("taxonomy_id", "slug");

-- CreateIndex
CREATE INDEX "entry_terms_term_id_idx" ON "entry_terms"("term_id");

-- CreateIndex
CREATE UNIQUE INDEX "entry_terms_entry_id_term_id_key" ON "entry_terms"("entry_id", "term_id");

-- CreateIndex
CREATE INDEX "collections_organization_id_idx" ON "collections"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "collections_organization_id_key_key" ON "collections"("organization_id", "key");

-- CreateIndex
CREATE INDEX "collection_items_entry_id_idx" ON "collection_items"("entry_id");

-- CreateIndex
CREATE INDEX "collection_items_term_id_idx" ON "collection_items"("term_id");

-- CreateIndex
CREATE INDEX "collection_items_user_id_idx" ON "collection_items"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "collection_items_collection_id_position_key" ON "collection_items"("collection_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "collection_items_collection_id_entry_id_key" ON "collection_items"("collection_id", "entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "collection_items_collection_id_term_id_key" ON "collection_items"("collection_id", "term_id");

-- CreateIndex
CREATE UNIQUE INDEX "collection_items_collection_id_user_id_key" ON "collection_items"("collection_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "translation_units_organization_id_source_locale_target_loca_key" ON "translation_units"("organization_id", "source_locale", "target_locale", "context", "source_hash");

-- CreateIndex
CREATE UNIQUE INDEX "glossary_terms_organization_id_term_key" ON "glossary_terms"("organization_id", "term");

-- CreateIndex
CREATE INDEX "translation_jobs_entry_id_created_at_idx" ON "translation_jobs"("entry_id", "created_at");

-- CreateIndex
CREATE INDEX "translation_jobs_status_created_at_idx" ON "translation_jobs"("status", "created_at");

-- CreateIndex
CREATE INDEX "translation_jobs_bulk_run_id_idx" ON "translation_jobs"("bulk_run_id");

-- CreateIndex
CREATE INDEX "bulk_translation_runs_organization_id_created_at_idx" ON "bulk_translation_runs"("organization_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "content_field_definitions_key_key" ON "content_field_definitions"("key");

-- CreateIndex
CREATE UNIQUE INDEX "content_types_key_key" ON "content_types"("key");

-- CreateIndex
CREATE INDEX "entry_field_claims_translation_group_id_idx" ON "entry_field_claims"("translation_group_id");

-- CreateIndex
CREATE INDEX "content_type_fields_content_type_id_idx" ON "content_type_fields"("content_type_id");

-- CreateIndex
CREATE UNIQUE INDEX "content_type_fields_content_type_id_field_id_key" ON "content_type_fields"("content_type_id", "field_id");

-- CreateIndex
CREATE UNIQUE INDEX "cases_tracking_code_key" ON "cases"("tracking_code");

-- CreateIndex
CREATE INDEX "cases_user_id_status_idx" ON "cases"("user_id", "status");

-- CreateIndex
CREATE INDEX "cases_content_type_id_status_idx" ON "cases"("content_type_id", "status");

-- CreateIndex
CREATE INDEX "cases_status_idx" ON "cases"("status");

-- CreateIndex
CREATE INDEX "cases_assigned_to_id_idx" ON "cases"("assigned_to_id");

-- CreateIndex
CREATE INDEX "cases_organization_id_idx" ON "cases"("organization_id");

-- CreateIndex
CREATE INDEX "case_events_case_id_created_at_idx" ON "case_events"("case_id", "created_at");

-- CreateIndex
CREATE INDEX "case_documents_user_id_idx" ON "case_documents"("user_id");

-- CreateIndex
CREATE INDEX "case_documents_case_id_status_idx" ON "case_documents"("case_id", "status");

-- CreateIndex
CREATE UNIQUE INDEX "case_download_tokens_token_hash_key" ON "case_download_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "case_download_tokens_document_id_idx" ON "case_download_tokens"("document_id");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscribers_email_key" ON "newsletter_subscribers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscribers_confirmation_token_key" ON "newsletter_subscribers"("confirmation_token");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscribers_unsubscribe_token_key" ON "newsletter_subscribers"("unsubscribe_token");

-- CreateIndex
CREATE UNIQUE INDEX "newsletter_subscribers_user_id_key" ON "newsletter_subscribers"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "form_field_definitions_key_key" ON "form_field_definitions"("key");

-- CreateIndex
CREATE UNIQUE INDEX "forms_slug_key" ON "forms"("slug");

-- CreateIndex
CREATE INDEX "forms_organization_id_idx" ON "forms"("organization_id");

-- CreateIndex
CREATE INDEX "form_fields_form_id_idx" ON "form_fields"("form_id");

-- CreateIndex
CREATE UNIQUE INDEX "form_fields_form_id_field_id_key" ON "form_fields"("form_id", "field_id");

-- CreateIndex
CREATE INDEX "form_submissions_form_id_is_read_created_at_idx" ON "form_submissions"("form_id", "is_read", "created_at");

-- CreateIndex
CREATE INDEX "form_submissions_form_id_status_created_at_idx" ON "form_submissions"("form_id", "status", "created_at");

-- CreateIndex
CREATE INDEX "form_submissions_user_id_idx" ON "form_submissions"("user_id");

-- CreateIndex
CREATE INDEX "form_submissions_organization_id_idx" ON "form_submissions"("organization_id");

-- CreateIndex
CREATE INDEX "form_submission_replies_submission_id_idx" ON "form_submission_replies"("submission_id");

-- CreateIndex
CREATE INDEX "ugc_posts_entry_id_kind_status_idx" ON "ugc_posts"("entry_id", "kind", "status");

-- CreateIndex
CREATE INDEX "ugc_posts_root_id_idx" ON "ugc_posts"("root_id");

-- CreateIndex
CREATE INDEX "ugc_posts_user_id_idx" ON "ugc_posts"("user_id");

-- CreateIndex
CREATE INDEX "ugc_posts_status_created_at_idx" ON "ugc_posts"("status", "created_at");

-- CreateIndex
CREATE INDEX "ugc_posts_parent_id_idx" ON "ugc_posts"("parent_id");

-- CreateIndex
CREATE INDEX "ugc_posts_organization_id_idx" ON "ugc_posts"("organization_id");

-- CreateIndex
CREATE INDEX "ugc_reactions_post_id_idx" ON "ugc_reactions"("post_id");

-- CreateIndex
CREATE INDEX "ugc_reactions_entry_id_idx" ON "ugc_reactions"("entry_id");

-- CreateIndex
CREATE UNIQUE INDEX "ugc_reactions_post_id_user_id_key" ON "ugc_reactions"("post_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "ugc_reactions_entry_id_user_id_key" ON "ugc_reactions"("entry_id", "user_id");

-- CreateIndex
CREATE INDEX "ugc_reports_post_id_idx" ON "ugc_reports"("post_id");

-- CreateIndex
CREATE UNIQUE INDEX "ugc_reports_post_id_reporter_id_key" ON "ugc_reports"("post_id", "reporter_id");

-- CreateIndex
CREATE UNIQUE INDEX "public_profiles_user_id_key" ON "public_profiles"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "public_profiles_handle_key" ON "public_profiles"("handle");

-- CreateIndex
CREATE UNIQUE INDEX "roles_key_key" ON "roles"("key");

-- CreateIndex
CREATE INDEX "roles_level_idx" ON "roles"("level");

-- CreateIndex
CREATE INDEX "role_capabilities_capability_idx" ON "role_capabilities"("capability");

-- CreateIndex
CREATE INDEX "role_assignments_role_id_idx" ON "role_assignments"("role_id");

-- CreateIndex
CREATE INDEX "role_assignments_expires_at_idx" ON "role_assignments"("expires_at");

-- CreateIndex
CREATE INDEX "ip_blocks_address_hash_expires_at_idx" ON "ip_blocks"("address_hash", "expires_at");

-- CreateIndex
CREATE INDEX "ip_blocks_expires_at_idx" ON "ip_blocks"("expires_at");

-- CreateIndex
CREATE INDEX "ip_blocks_action_expires_at_idx" ON "ip_blocks"("action", "expires_at");

-- CreateIndex
CREATE INDEX "abuse_counters_window_start_idx" ON "abuse_counters"("window_start");

-- CreateIndex
CREATE INDEX "abuse_counters_address_hash_window_start_idx" ON "abuse_counters"("address_hash", "window_start");

-- CreateIndex
CREATE UNIQUE INDEX "abuse_counters_address_hash_action_window_start_key" ON "abuse_counters"("address_hash", "action", "window_start");

-- CreateIndex
CREATE INDEX "dashboard_widgets_admin_id_sort_order_idx" ON "dashboard_widgets"("admin_id", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "dashboard_widgets_admin_id_widget_key_key" ON "dashboard_widgets"("admin_id", "widget_key");

-- CreateIndex
CREATE UNIQUE INDEX "admin_nav_prefs_admin_id_key" ON "admin_nav_prefs"("admin_id");

-- CreateIndex
CREATE INDEX "saved_views_resource_scope_idx" ON "saved_views"("resource", "scope");

-- CreateIndex
CREATE UNIQUE INDEX "saved_views_owner_id_resource_name_key" ON "saved_views"("owner_id", "resource", "name");

-- CreateIndex
CREATE INDEX "support_visit_stats_records_read_idx" ON "support_visit_stats"("records_read");

-- CreateIndex
CREATE INDEX "support_visit_stats_personal_records_read_idx" ON "support_visit_stats"("personal_records_read");

-- CreateIndex
CREATE INDEX "support_visit_reads_visit_id_at_idx" ON "support_visit_reads"("visit_id", "at");

-- CreateIndex
CREATE INDEX "support_visit_reads_subject_user_id_idx" ON "support_visit_reads"("subject_user_id");

-- CreateIndex
CREATE INDEX "support_visit_reads_at_idx" ON "support_visit_reads"("at");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_idx" ON "audit_logs"("actor_id");

-- CreateIndex
CREATE INDEX "audit_logs_action_idx" ON "audit_logs"("action");

-- CreateIndex
CREATE INDEX "audit_logs_target_type_idx" ON "audit_logs"("target_type");

-- CreateIndex
CREATE INDEX "audit_logs_organization_id_idx" ON "audit_logs"("organization_id");

-- CreateIndex
CREATE INDEX "audit_logs_impersonator_id_idx" ON "audit_logs"("impersonator_id");

-- CreateIndex
CREATE INDEX "audit_logs_impersonation_visit_id_created_at_idx" ON "audit_logs"("impersonation_visit_id", "created_at");

-- CreateIndex
CREATE INDEX "onboarding_progress_user_id_idx" ON "onboarding_progress"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "onboarding_progress_user_id_step_key_key" ON "onboarding_progress"("user_id", "step_key");

-- CreateIndex
CREATE INDEX "domain_event_outbox_dispatched_at_occurred_at_idx" ON "domain_event_outbox"("dispatched_at", "occurred_at");

-- CreateIndex
CREATE INDEX "change_records_target_type_target_id_occurred_at_idx" ON "change_records"("target_type", "target_id", "occurred_at");

-- CreateIndex
CREATE INDEX "change_records_batch_id_idx" ON "change_records"("batch_id");

-- CreateIndex
CREATE INDEX "change_records_actor_id_occurred_at_idx" ON "change_records"("actor_id", "occurred_at");

-- CreateIndex
CREATE INDEX "change_fields_change_record_id_field_idx" ON "change_fields"("change_record_id", "field");

-- CreateIndex
CREATE INDEX "timeline_nodes_target_type_target_id_occurred_at_idx" ON "timeline_nodes"("target_type", "target_id", "occurred_at");

-- CreateIndex
CREATE INDEX "timeline_nodes_confirmed_at_idx" ON "timeline_nodes"("confirmed_at");

-- CreateIndex
CREATE INDEX "remarks_target_type_target_id_is_pinned_created_at_idx" ON "remarks"("target_type", "target_id", "is_pinned", "created_at");

-- CreateIndex
CREATE INDEX "remarks_thread_root_id_idx" ON "remarks"("thread_root_id");

-- CreateIndex
CREATE INDEX "remarks_author_id_idx" ON "remarks"("author_id");

-- CreateIndex
CREATE UNIQUE INDEX "labels_key_key" ON "labels"("key");

-- CreateIndex
CREATE INDEX "labels_parent_id_idx" ON "labels"("parent_id");

-- CreateIndex
CREATE INDEX "label_operators_user_id_idx" ON "label_operators"("user_id");

-- CreateIndex
CREATE INDEX "label_assignments_owner_type_owner_id_idx" ON "label_assignments"("owner_type", "owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "label_assignments_label_id_owner_type_owner_id_key" ON "label_assignments"("label_id", "owner_type", "owner_id");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "users"("email");

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE UNIQUE INDEX "users_email_verification_token_hash_key" ON "users"("email_verification_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "users_pending_email_token_hash_key" ON "users"("pending_email_token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "users_pending_phone_code_hash_key" ON "users"("pending_phone_code_hash");

-- CreateIndex
CREATE UNIQUE INDEX "users_password_reset_token_hash_key" ON "users"("password_reset_token_hash");

-- CreateIndex
CREATE INDEX "users_metadata_gin_idx" ON "users" USING GIN ("metadata" jsonb_ops);

-- CreateIndex
CREATE UNIQUE INDEX "profile_field_definitions_key_key" ON "profile_field_definitions"("key");

-- CreateIndex
CREATE INDEX "profile_field_definitions_is_active_sort_order_idx" ON "profile_field_definitions"("is_active", "sort_order");

-- CreateIndex
CREATE INDEX "addresses_user_id_idx" ON "addresses"("user_id");

-- CreateIndex
CREATE INDEX "addresses_user_phone_id_idx" ON "addresses"("user_phone_id");

-- CreateIndex
CREATE INDEX "addresses_division_id_idx" ON "addresses"("division_id");

-- CreateIndex
CREATE INDEX "otp_tokens_email_consumed_at_idx" ON "otp_tokens"("email", "consumed_at");

-- CreateIndex
CREATE INDEX "otp_tokens_user_id_idx" ON "otp_tokens"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "google_identities_user_id_key" ON "google_identities"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "google_identities_google_sub_key" ON "google_identities"("google_sub");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_tokens_token_hash_key" ON "refresh_tokens"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_tokens_user_id_idx" ON "refresh_tokens"("user_id");

-- CreateIndex
CREATE INDEX "login_attempts_email_created_at_idx" ON "login_attempts"("email", "created_at");

-- CreateIndex
CREATE INDEX "login_attempts_user_id_created_at_idx" ON "login_attempts"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "login_attempts_created_at_idx" ON "login_attempts"("created_at");

-- CreateIndex
CREATE INDEX "login_attempts_success_created_at_idx" ON "login_attempts"("success", "created_at");

-- CreateIndex
CREATE INDEX "recovery_codes_user_id_idx" ON "recovery_codes"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "webauthn_credentials_credential_id_key" ON "webauthn_credentials"("credential_id");

-- CreateIndex
CREATE INDEX "webauthn_credentials_user_id_idx" ON "webauthn_credentials"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "trusted_devices_token_hash_key" ON "trusted_devices"("token_hash");

-- CreateIndex
CREATE INDEX "trusted_devices_user_id_idx" ON "trusted_devices"("user_id");

-- CreateIndex
CREATE INDEX "password_history_user_id_created_at_idx" ON "password_history"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "user_relations_user_id_type_created_at_idx" ON "user_relations"("user_id", "type", "created_at");

-- CreateIndex
CREATE INDEX "user_relations_target_type_target_id_type_idx" ON "user_relations"("target_type", "target_id", "type");

-- CreateIndex
CREATE UNIQUE INDEX "user_relations_user_id_target_type_target_id_type_key" ON "user_relations"("user_id", "target_type", "target_id", "type");

-- CreateIndex
CREATE INDEX "user_phones_user_id_idx" ON "user_phones"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "user_phones_user_id_number_key" ON "user_phones"("user_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "reference_data_ledger_definition_row_key_key" ON "reference_data_ledger"("definition", "row_key");

-- CreateIndex
CREATE INDEX "instance_bootstrap_owner_id_idx" ON "instance_bootstrap"("owner_id");

-- CreateIndex
CREATE INDEX "instance_upgrades_started_at_idx" ON "instance_upgrades"("started_at");

-- CreateIndex
CREATE UNIQUE INDEX "recipe_applications_recipe_id_key" ON "recipe_applications"("recipe_id");

-- CreateIndex
CREATE INDEX "recipe_records_application_id_position_idx" ON "recipe_records"("application_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "recipe_records_application_id_model_record_id_key" ON "recipe_records"("application_id", "model", "record_id");

-- CreateIndex
CREATE INDEX "assets_kind_created_at_idx" ON "assets"("kind", "created_at");

-- CreateIndex
CREATE INDEX "assets_checksum_idx" ON "assets"("checksum");

-- CreateIndex
CREATE INDEX "assets_storage_key_idx" ON "assets"("storage_key");

-- CreateIndex
CREATE INDEX "assets_organization_id_idx" ON "assets"("organization_id");

-- CreateIndex
CREATE INDEX "assets_upload_policy_id_idx" ON "assets"("upload_policy_id");

-- CreateIndex
CREATE INDEX "assets_poster_asset_id_idx" ON "assets"("poster_asset_id");

-- CreateIndex
CREATE INDEX "assets_storage_target_idx" ON "assets"("storage_target");

-- CreateIndex
CREATE UNIQUE INDEX "assets_bytes_policy_org_intent_key" ON "assets"("checksum", "upload_policy_id", "organization_id", "upload_intent");

-- CreateIndex
CREATE UNIQUE INDEX "assets_organization_id_id_key" ON "assets"("organization_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "upload_policies_key_key" ON "upload_policies"("key");

-- CreateIndex
CREATE INDEX "attachments_owner_type_owner_id_group_sort_order_idx" ON "attachments"("owner_type", "owner_id", "group", "sort_order");

-- CreateIndex
CREATE INDEX "attachments_asset_id_idx" ON "attachments"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "attachments_asset_id_owner_type_owner_id_group_key" ON "attachments"("asset_id", "owner_type", "owner_id", "group");

-- CreateIndex
CREATE UNIQUE INDEX "upload_grants_storage_key_key" ON "upload_grants"("storage_key");

-- CreateIndex
CREATE INDEX "upload_grants_status_expires_at_idx" ON "upload_grants"("status", "expires_at");

-- CreateIndex
CREATE INDEX "upload_grants_organization_id_idx" ON "upload_grants"("organization_id");

-- CreateIndex
CREATE INDEX "upload_grants_requested_by_id_created_at_idx" ON "upload_grants"("requested_by_id", "created_at");

-- CreateIndex
CREATE INDEX "currencies_is_active_sort_order_idx" ON "currencies"("is_active", "sort_order");

-- CreateIndex
CREATE INDEX "exchange_rates_from_code_to_code_effective_at_idx" ON "exchange_rates"("from_code", "to_code", "effective_at");

-- CreateIndex
CREATE UNIQUE INDEX "user_notifications_delivery_id_key" ON "user_notifications"("delivery_id");

-- CreateIndex
CREATE INDEX "user_notifications_user_id_read_at_created_at_idx" ON "user_notifications"("user_id", "read_at", "created_at");

-- CreateIndex
CREATE INDEX "user_notifications_user_id_kind_created_at_idx" ON "user_notifications"("user_id", "kind", "created_at");

-- CreateIndex
CREATE INDEX "user_notifications_created_at_idx" ON "user_notifications"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_channels_name_key" ON "notification_channels"("name");

-- CreateIndex
CREATE INDEX "notification_channels_type_idx" ON "notification_channels"("type");

-- CreateIndex
CREATE INDEX "notification_event_channels_event_key_channel_kind_audience_idx" ON "notification_event_channels"("event_key", "channel_kind", "audience", "position");

-- CreateIndex
CREATE INDEX "notification_event_channels_channel_id_idx" ON "notification_event_channels"("channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_event_channels_event_key_channel_kind_audience_key" ON "notification_event_channels"("event_key", "channel_kind", "audience", "position");

-- CreateIndex
CREATE UNIQUE INDEX "notification_templates_event_key_channel_kind_audience_loca_key" ON "notification_templates"("event_key", "channel_kind", "audience", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "notification_deliveries_dedupe_key_key" ON "notification_deliveries"("dedupe_key");

-- CreateIndex
CREATE INDEX "notification_deliveries_event_key_created_at_idx" ON "notification_deliveries"("event_key", "created_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_status_created_at_idx" ON "notification_deliveries"("status", "created_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_channel_kind_created_at_idx" ON "notification_deliveries"("channel_kind", "created_at");

-- CreateIndex
CREATE INDEX "notification_deliveries_recipient_recipient_kind_idx" ON "notification_deliveries"("recipient", "recipient_kind");

-- CreateIndex
CREATE INDEX "notification_deliveries_origin_type_origin_id_idx" ON "notification_deliveries"("origin_type", "origin_id");

-- CreateIndex
CREATE INDEX "notification_deliveries_user_id_created_at_idx" ON "notification_deliveries"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_attempts_channel_id_receipt_state_created_at_idx" ON "notification_attempts"("channel_id", "receipt_state", "created_at");

-- CreateIndex
CREATE INDEX "notification_attempts_delivery_id_created_at_idx" ON "notification_attempts"("delivery_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_attempts_channel_id_created_at_idx" ON "notification_attempts"("channel_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_attempts_created_at_idx" ON "notification_attempts"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_attempts_delivery_id_route_position_attempt_nu_key" ON "notification_attempts"("delivery_id", "route_position", "attempt_number", "device_ref");

-- CreateIndex
CREATE INDEX "notification_tracking_events_occurred_at_idx" ON "notification_tracking_events"("occurred_at");

-- CreateIndex
CREATE UNIQUE INDEX "notification_tracking_events_delivery_id_kind_link_ref_key" ON "notification_tracking_events"("delivery_id", "kind", "link_ref");

-- CreateIndex
CREATE INDEX "notification_digest_windows_closes_at_closed_at_idx" ON "notification_digest_windows"("closes_at", "closed_at");

-- CreateIndex
CREATE INDEX "notification_digest_windows_user_id_idx" ON "notification_digest_windows"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_digest_items_delivery_id_key" ON "notification_digest_items"("delivery_id");

-- CreateIndex
CREATE INDEX "notification_digest_items_window_id_occurred_at_idx" ON "notification_digest_items"("window_id", "occurred_at");

-- CreateIndex
CREATE INDEX "notification_receipts_resolved_at_expires_at_idx" ON "notification_receipts"("resolved_at", "expires_at");

-- CreateIndex
CREATE INDEX "notification_receipts_attempt_id_idx" ON "notification_receipts"("attempt_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_receipts_provider_key_event_id_key" ON "notification_receipts"("provider_key", "event_id");

-- CreateIndex
CREATE INDEX "notification_channel_health_cooldown_until_idx" ON "notification_channel_health"("cooldown_until");

-- CreateIndex
CREATE UNIQUE INDEX "push_subscriptions_endpoint_key" ON "push_subscriptions"("endpoint");

-- CreateIndex
CREATE INDEX "push_subscriptions_user_id_created_at_idx" ON "push_subscriptions"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "notification_reminders_is_enabled_idx" ON "notification_reminders"("is_enabled");

-- CreateIndex
CREATE INDEX "notification_reminder_occurrences_status_due_at_idx" ON "notification_reminder_occurrences"("status", "due_at");

-- CreateIndex
CREATE INDEX "notification_reminder_occurrences_subject_type_subject_id_idx" ON "notification_reminder_occurrences"("subject_type", "subject_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_reminder_occurrences_reminder_key_subject_type_key" ON "notification_reminder_occurrences"("reminder_key", "subject_type", "subject_id", "offset_minutes");

-- CreateIndex
CREATE INDEX "notification_preferences_user_id_idx" ON "notification_preferences"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "notification_preferences_user_id_group_key_channel_kind_key" ON "notification_preferences"("user_id", "group_key", "channel_kind");

-- CreateIndex
CREATE INDEX "organization_settings_key_idx" ON "organization_settings"("key");

-- CreateIndex
CREATE UNIQUE INDEX "organizations_key_key" ON "organizations"("key");

-- CreateIndex
CREATE INDEX "organizations_status_idx" ON "organizations"("status");

-- CreateIndex
CREATE INDEX "organization_key_claims_organization_id_idx" ON "organization_key_claims"("organization_id");

-- CreateIndex
CREATE INDEX "memberships_organization_id_status_idx" ON "memberships"("organization_id", "status");

-- CreateIndex
CREATE INDEX "memberships_role_id_idx" ON "memberships"("role_id");

-- CreateIndex
CREATE INDEX "memberships_expires_at_idx" ON "memberships"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "memberships_user_id_organization_id_key" ON "memberships"("user_id", "organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "storefront_keys_key_key" ON "storefront_keys"("key");

-- CreateIndex
CREATE INDEX "storefront_keys_organization_id_idx" ON "storefront_keys"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "organization_invitations_token_hash_key" ON "organization_invitations"("token_hash");

-- CreateIndex
CREATE INDEX "organization_invitations_organization_id_email_idx" ON "organization_invitations"("organization_id", "email");

-- CreateIndex
CREATE INDEX "organization_invitations_expires_at_idx" ON "organization_invitations"("expires_at");

-- CreateIndex
CREATE INDEX "divisions_path_idx" ON "divisions"("path");

-- CreateIndex
CREATE INDEX "divisions_parent_id_sort_order_idx" ON "divisions"("parent_id", "sort_order");

-- CreateIndex
CREATE INDEX "divisions_country_code_level_idx" ON "divisions"("country_code", "level");

-- CreateIndex
CREATE INDEX "divisions_level_idx" ON "divisions"("level");

-- CreateIndex
CREATE UNIQUE INDEX "divisions_parent_id_level_name_key" ON "divisions"("parent_id", "level", "name");

-- CreateIndex
CREATE UNIQUE INDEX "data_export_requests_token_hash_key" ON "data_export_requests"("token_hash");

-- CreateIndex
CREATE INDEX "data_export_requests_user_id_created_at_idx" ON "data_export_requests"("user_id", "created_at");

-- CreateIndex
CREATE INDEX "data_export_requests_status_expires_at_idx" ON "data_export_requests"("status", "expires_at");

-- CreateIndex
CREATE INDEX "pending_erasures_discharged_at_executable_at_idx" ON "pending_erasures"("discharged_at", "executable_at");

-- CreateIndex
CREATE UNIQUE INDEX "pending_erasures_user_id_legal_document_id_key" ON "pending_erasures"("user_id", "legal_document_id");

-- CreateIndex
CREATE INDEX "report_schedules_is_enabled_next_run_at_idx" ON "report_schedules"("is_enabled", "next_run_at");

-- CreateIndex
CREATE INDEX "report_schedules_organization_id_report_key_idx" ON "report_schedules"("organization_id", "report_key");

-- CreateIndex
CREATE UNIQUE INDEX "report_schedules_organization_id_signature_key" ON "report_schedules"("organization_id", "signature");

-- CreateIndex
CREATE INDEX "report_schedule_recipients_user_id_idx" ON "report_schedule_recipients"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "report_schedule_recipients_schedule_id_user_id_key" ON "report_schedule_recipients"("schedule_id", "user_id");

-- CreateIndex
CREATE INDEX "report_schedule_runs_status_due_at_idx" ON "report_schedule_runs"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "report_schedule_runs_schedule_id_due_at_key" ON "report_schedule_runs"("schedule_id", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "field_sets_key_key" ON "field_sets"("key");

-- CreateIndex
CREATE INDEX "settings_group_sort_order_idx" ON "settings"("group", "sort_order");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_jobs_token_hash_key" ON "transfer_jobs"("token_hash");

-- CreateIndex
CREATE UNIQUE INDEX "transfer_jobs_preview_token_hash_key" ON "transfer_jobs"("preview_token_hash");

-- CreateIndex
CREATE INDEX "transfer_jobs_organization_id_requested_by_id_created_at_idx" ON "transfer_jobs"("organization_id", "requested_by_id", "created_at");

-- CreateIndex
CREATE INDEX "transfer_jobs_status_expires_at_idx" ON "transfer_jobs"("status", "expires_at");

-- CreateIndex
CREATE INDEX "export_column_presets_owner_id_exporter_key_idx" ON "export_column_presets"("owner_id", "exporter_key");

-- CreateIndex
CREATE UNIQUE INDEX "export_column_presets_owner_id_exporter_key_name_key" ON "export_column_presets"("owner_id", "exporter_key", "name");

-- CreateIndex
CREATE INDEX "export_destinations_organization_id_idx" ON "export_destinations"("organization_id");

-- CreateIndex
CREATE UNIQUE INDEX "export_destinations_organization_id_label_key" ON "export_destinations"("organization_id", "label");

-- CreateIndex
CREATE INDEX "export_schedules_is_enabled_next_run_at_idx" ON "export_schedules"("is_enabled", "next_run_at");

-- CreateIndex
CREATE INDEX "export_schedules_organization_id_exporter_key_idx" ON "export_schedules"("organization_id", "exporter_key");

-- CreateIndex
CREATE UNIQUE INDEX "export_schedules_organization_id_signature_key" ON "export_schedules"("organization_id", "signature");

-- CreateIndex
CREATE INDEX "export_schedule_runs_status_due_at_idx" ON "export_schedule_runs"("status", "due_at");

-- CreateIndex
CREATE UNIQUE INDEX "export_schedule_runs_schedule_id_due_at_key" ON "export_schedule_runs"("schedule_id", "due_at");

-- CreateIndex
CREATE INDEX "transfer_row_errors_job_id_row_number_idx" ON "transfer_row_errors"("job_id", "row_number");

-- CreateIndex
CREATE INDEX "transfer_touched_records_job_id_id_idx" ON "transfer_touched_records"("job_id", "id");

-- CreateIndex
CREATE INDEX "transfer_touched_records_target_type_target_id_idx" ON "transfer_touched_records"("target_type", "target_id");

-- CreateIndex
CREATE INDEX "translations_entity_type_entity_id_idx" ON "translations"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "translations_entity_type_locale_idx" ON "translations"("entity_type", "locale");

-- CreateIndex
CREATE INDEX "translations_entity_type_field_locale_value_idx" ON "translations"("entity_type", "field", "locale", "value");

-- CreateIndex
CREATE UNIQUE INDEX "translations_entity_type_entity_id_field_locale_key" ON "translations"("entity_type", "entity_id", "field", "locale");

-- CreateIndex
CREATE UNIQUE INDEX "automation_providers_key_key" ON "automation_providers"("key");

-- CreateIndex
CREATE INDEX "automation_providers_purpose_enabled_idx" ON "automation_providers"("purpose", "enabled");

-- CreateIndex
CREATE INDEX "automation_provider_health_cooldown_until_idx" ON "automation_provider_health"("cooldown_until");

-- CreateIndex
CREATE INDEX "model_usage_organization_id_created_at_idx" ON "model_usage"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "model_usage_purpose_created_at_idx" ON "model_usage"("purpose", "created_at");

-- CreateIndex
CREATE INDEX "model_usage_provider_id_idx" ON "model_usage"("provider_id");

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_product_entry_id_fkey" FOREIGN KEY ("product_entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_coupons" ADD CONSTRAINT "cart_coupons_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_coupons" ADD CONSTRAINT "cart_coupons_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_coupons" ADD CONSTRAINT "cart_coupons_rulebook_version_id_fkey" FOREIGN KEY ("rulebook_version_id") REFERENCES "coupon_rulebook_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_product_entry_id_fkey" FOREIGN KEY ("product_entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "carts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_transitions" ADD CONSTRAINT "claim_transitions_from_key_fkey" FOREIGN KEY ("from_key") REFERENCES "claim_states"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_transitions" ADD CONSTRAINT "claim_transitions_to_key_fkey" FOREIGN KEY ("to_key") REFERENCES "claim_states"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_reason_key_fkey" FOREIGN KEY ("reason_key") REFERENCES "claim_reasons"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claims" ADD CONSTRAINT "claims_state_key_fkey" FOREIGN KEY ("state_key") REFERENCES "claim_states"("key") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_items" ADD CONSTRAINT "claim_items_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_items" ADD CONSTRAINT "claim_items_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_items" ADD CONSTRAINT "claim_items_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_items" ADD CONSTRAINT "claim_items_decided_by_fkey" FOREIGN KEY ("decided_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "claim_ageing_alerts" ADD CONSTRAINT "claim_ageing_alerts_claim_id_fkey" FOREIGN KEY ("claim_id") REFERENCES "claims"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupons" ADD CONSTRAINT "coupons_rulebook_id_fkey" FOREIGN KEY ("rulebook_id") REFERENCES "coupon_rulebooks"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_rulebooks" ADD CONSTRAINT "coupon_rulebooks_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_rulebooks" ADD CONSTRAINT "coupon_rulebooks_draft_audience_view_id_fkey" FOREIGN KEY ("draft_audience_view_id") REFERENCES "saved_views"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_rulebooks" ADD CONSTRAINT "coupon_rulebooks_published_version_id_fkey" FOREIGN KEY ("published_version_id") REFERENCES "coupon_rulebook_versions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_rulebook_versions" ADD CONSTRAINT "coupon_rulebook_versions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_rulebook_versions" ADD CONSTRAINT "coupon_rulebook_versions_rulebook_id_fkey" FOREIGN KEY ("rulebook_id") REFERENCES "coupon_rulebooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_rulebook_versions" ADD CONSTRAINT "coupon_rulebook_versions_published_by_user_id_fkey" FOREIGN KEY ("published_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_id_fkey" FOREIGN KEY ("coupon_id") REFERENCES "coupons"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_rulebook_id_fkey" FOREIGN KEY ("rulebook_id") REFERENCES "coupon_rulebooks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "number_voids" ADD CONSTRAINT "number_voids_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "numbering_series"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "number_voids" ADD CONSTRAINT "number_voids_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_series_id_fkey" FOREIGN KEY ("series_id") REFERENCES "numbering_series"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_reverses_document_id_fkey" FOREIGN KEY ("reverses_document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_document_renders" ADD CONSTRAINT "legal_document_renders_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_document_lines" ADD CONSTRAINT "legal_document_lines_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "legal_document_lines" ADD CONSTRAINT "legal_document_lines_reverses_line_id_fkey" FOREIGN KEY ("reverses_line_id") REFERENCES "legal_document_lines"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_unit_of_measure_id_fkey" FOREIGN KEY ("unit_of_measure_id") REFERENCES "units_of_measure"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_locations" ADD CONSTRAINT "stock_locations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_stock_location_id_fkey" FOREIGN KEY ("stock_location_id") REFERENCES "stock_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_reason_id_fkey" FOREIGN KEY ("reason_id") REFERENCES "stock_reasons"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranty_registrations" ADD CONSTRAINT "warranty_registrations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranty_registrations" ADD CONSTRAINT "warranty_registrations_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranty_registrations" ADD CONSTRAINT "warranty_registrations_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "warranty_registrations" ADD CONSTRAINT "warranty_registrations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_stock_location_id_fkey" FOREIGN KEY ("stock_location_id") REFERENCES "stock_locations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_opened_by_id_fkey" FOREIGN KEY ("opened_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktakes" ADD CONSTRAINT "stocktakes_closed_by_id_fkey" FOREIGN KEY ("closed_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_stocktake_id_fkey" FOREIGN KEY ("stocktake_id") REFERENCES "stocktakes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_costing_policies" ADD CONSTRAINT "inventory_costing_policies_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "inventory_costing_policies" ADD CONSTRAINT "inventory_costing_policies_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_components" ADD CONSTRAINT "unit_components_parent_unit_id_fkey" FOREIGN KEY ("parent_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "unit_components" ADD CONSTRAINT "unit_components_component_unit_id_fkey" FOREIGN KEY ("component_unit_id") REFERENCES "product_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_waitlist_entries" ADD CONSTRAINT "stock_waitlist_entries_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stock_waitlist_entries" ADD CONSTRAINT "stock_waitlist_entries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_plan_categories" ADD CONSTRAINT "membership_plan_categories_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "membership_plan_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_product_entry_id_fkey" FOREIGN KEY ("product_entry_id") REFERENCES "entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_customer_group_id_fkey" FOREIGN KEY ("customer_group_id") REFERENCES "customer_groups"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_trials" ADD CONSTRAINT "membership_trials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_trials" ADD CONSTRAINT "membership_trials_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "membership_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_trials" ADD CONSTRAINT "membership_trials_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_id_fkey" FOREIGN KEY ("plan_id") REFERENCES "membership_plans"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_plan_category_id_fkey" FOREIGN KEY ("plan_category_id") REFERENCES "membership_plan_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_mandate_id_fkey" FOREIGN KEY ("mandate_id") REFERENCES "payment_mandates"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_mandates" ADD CONSTRAINT "payment_mandates_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "membership_usage" ADD CONSTRAINT "membership_usage_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_charge_attempts" ADD CONSTRAINT "subscription_charge_attempts_subscription_id_fkey" FOREIGN KEY ("subscription_id") REFERENCES "subscriptions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "subscription_charge_attempts" ADD CONSTRAINT "subscription_charge_attempts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_transitions" ADD CONSTRAINT "order_transitions_from_key_fkey" FOREIGN KEY ("from_key") REFERENCES "order_states"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_transitions" ADD CONSTRAINT "order_transitions_to_key_fkey" FOREIGN KEY ("to_key") REFERENCES "order_states"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_product_entry_id_fkey" FOREIGN KEY ("product_entry_id") REFERENCES "entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_inventory_item_id_fkey" FOREIGN KEY ("inventory_item_id") REFERENCES "inventory_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_coupons" ADD CONSTRAINT "order_coupons_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_coupons" ADD CONSTRAINT "order_coupons_rulebook_version_id_fkey" FOREIGN KEY ("rulebook_version_id") REFERENCES "coupon_rulebook_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_links" ADD CONSTRAINT "payment_links_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_refund_attempts" ADD CONSTRAINT "order_refund_attempts_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_effect_runs" ADD CONSTRAINT "order_effect_runs_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_reopens" ADD CONSTRAINT "order_reopens_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payment_transactions" ADD CONSTRAINT "payment_transactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_prices" ADD CONSTRAINT "entry_prices_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_prices" ADD CONSTRAINT "entry_prices_currency_code_fkey" FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_prices" ADD CONSTRAINT "entry_prices_price_list_id_fkey" FOREIGN KEY ("price_list_id") REFERENCES "price_lists"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_prices" ADD CONSTRAINT "entry_prices_product_unit_id_fkey" FOREIGN KEY ("product_unit_id") REFERENCES "product_units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_customer_groups" ADD CONSTRAINT "user_customer_groups_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_customer_groups" ADD CONSTRAINT "user_customer_groups_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "customer_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_currency_code_fkey" FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "price_lists" ADD CONSTRAINT "price_lists_group_id_fkey" FOREIGN KEY ("group_id") REFERENCES "customer_groups"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_currency_code_fkey" FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_price_history" ADD CONSTRAINT "entry_price_history_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_price_history" ADD CONSTRAINT "entry_price_history_currency_code_fkey" FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_window_configs" ADD CONSTRAINT "shipping_window_configs_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "shipping_methods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_slots" ADD CONSTRAINT "shipping_slots_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "shipping_methods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slot_bookings" ADD CONSTRAINT "slot_bookings_slot_id_fkey" FOREIGN KEY ("slot_id") REFERENCES "shipping_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "slot_bookings" ADD CONSTRAINT "slot_bookings_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_method_id_fkey" FOREIGN KEY ("method_id") REFERENCES "shipping_methods"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipping_rates" ADD CONSTRAINT "shipping_rates_zone_id_fkey" FOREIGN KEY ("zone_id") REFERENCES "shipping_zones"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_carrier_id_fkey" FOREIGN KEY ("carrier_id") REFERENCES "shipping_carriers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_items" ADD CONSTRAINT "shipment_items_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tracking_events" ADD CONSTRAINT "tracking_events_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_tax_class_id_fkey" FOREIGN KEY ("tax_class_id") REFERENCES "tax_classes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tax_rates" ADD CONSTRAINT "tax_rates_tax_zone_id_fkey" FOREIGN KEY ("tax_zone_id") REFERENCES "tax_zones"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_tax_profiles" ADD CONSTRAINT "customer_tax_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_owner_user_id_fkey" FOREIGN KEY ("owner_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_currency_code_fkey" FOREIGN KEY ("currency_code") REFERENCES "currencies"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_ledger_entries" ADD CONSTRAINT "wallet_ledger_entries_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_holds" ADD CONSTRAINT "wallet_holds_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "wallet_deposits" ADD CONSTRAINT "wallet_deposits_wallet_id_fkey" FOREIGN KEY ("wallet_id") REFERENCES "wallets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entries" ADD CONSTRAINT "entries_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entries" ADD CONSTRAINT "entries_content_type_id_fkey" FOREIGN KEY ("content_type_id") REFERENCES "content_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entries" ADD CONSTRAINT "entries_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entries" ADD CONSTRAINT "entries_author_id_fkey" FOREIGN KEY ("author_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_versions" ADD CONSTRAINT "entry_versions_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_versions" ADD CONSTRAINT "entry_versions_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "download_grants" ADD CONSTRAINT "download_grants_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "download_grants" ADD CONSTRAINT "download_grants_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "download_grants" ADD CONSTRAINT "download_grants_order_line_id_fkey" FOREIGN KEY ("order_line_id") REFERENCES "order_lines"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_blocks" ADD CONSTRAINT "entry_blocks_parent_entry_id_fkey" FOREIGN KEY ("parent_entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_blocks" ADD CONSTRAINT "entry_blocks_block_type_id_fkey" FOREIGN KEY ("block_type_id") REFERENCES "content_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_blocks" ADD CONSTRAINT "entry_blocks_column_id_fkey" FOREIGN KEY ("column_id") REFERENCES "entry_columns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_references" ADD CONSTRAINT "entry_references_from_entry_id_fkey" FOREIGN KEY ("from_entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_references" ADD CONSTRAINT "entry_references_to_entry_id_fkey" FOREIGN KEY ("to_entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_field_origins" ADD CONSTRAINT "entry_field_origins_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_related_entries" ADD CONSTRAINT "entry_related_entries_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_related_entries" ADD CONSTRAINT "entry_related_entries_related_id_fkey" FOREIGN KEY ("related_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_menu_id_fkey" FOREIGN KEY ("menu_id") REFERENCES "menus"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "menu_items"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "menu_items" ADD CONSTRAINT "menu_items_icon_asset_id_fkey" FOREIGN KEY ("icon_asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_rows" ADD CONSTRAINT "entry_rows_parent_entry_id_fkey" FOREIGN KEY ("parent_entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_rows" ADD CONSTRAINT "entry_rows_parent_block_id_fkey" FOREIGN KEY ("parent_block_id") REFERENCES "entry_blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_columns" ADD CONSTRAINT "entry_columns_row_id_fkey" FOREIGN KEY ("row_id") REFERENCES "entry_rows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_templates" ADD CONSTRAINT "layout_templates_content_type_id_fkey" FOREIGN KEY ("content_type_id") REFERENCES "content_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_template_rows" ADD CONSTRAINT "layout_template_rows_template_id_fkey" FOREIGN KEY ("template_id") REFERENCES "layout_templates"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_template_rows" ADD CONSTRAINT "layout_template_rows_parent_block_id_fkey" FOREIGN KEY ("parent_block_id") REFERENCES "layout_template_blocks"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_template_columns" ADD CONSTRAINT "layout_template_columns_row_id_fkey" FOREIGN KEY ("row_id") REFERENCES "layout_template_rows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_template_blocks" ADD CONSTRAINT "layout_template_blocks_column_id_fkey" FOREIGN KEY ("column_id") REFERENCES "layout_template_columns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "layout_template_blocks" ADD CONSTRAINT "layout_template_blocks_block_type_id_fkey" FOREIGN KEY ("block_type_id") REFERENCES "content_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_target_entry_id_fkey" FOREIGN KEY ("target_entry_id") REFERENCES "entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_links" ADD CONSTRAINT "short_links_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_link_key_claims" ADD CONSTRAINT "short_link_key_claims_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "short_link_click_days" ADD CONSTRAINT "short_link_click_days_short_link_id_fkey" FOREIGN KEY ("short_link_id") REFERENCES "short_links"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_check_runs" ADD CONSTRAINT "link_check_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_check_results" ADD CONSTRAINT "link_check_results_run_id_fkey" FOREIGN KEY ("run_id") REFERENCES "link_check_runs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "link_check_results" ADD CONSTRAINT "link_check_results_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spec_groups" ADD CONSTRAINT "spec_groups_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "spec_forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spec_keys" ADD CONSTRAINT "spec_keys_group_id_form_id_fkey" FOREIGN KEY ("group_id", "form_id") REFERENCES "spec_groups"("id", "form_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_specs" ADD CONSTRAINT "entry_specs_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_specs" ADD CONSTRAINT "entry_specs_spec_form_id_fkey" FOREIGN KEY ("spec_form_id") REFERENCES "spec_forms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spec_values" ADD CONSTRAINT "spec_values_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "spec_values" ADD CONSTRAINT "spec_values_spec_key_id_fkey" FOREIGN KEY ("spec_key_id") REFERENCES "spec_keys"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_visits" ADD CONSTRAINT "entry_visits_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_visits" ADD CONSTRAINT "entry_visits_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_visit_daily" ADD CONSTRAINT "entry_visit_daily_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_searches" ADD CONSTRAINT "saved_searches_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms" ADD CONSTRAINT "terms_taxonomy_id_fkey" FOREIGN KEY ("taxonomy_id") REFERENCES "taxonomies"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms" ADD CONSTRAINT "terms_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "terms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms" ADD CONSTRAINT "terms_image_asset_id_fkey" FOREIGN KEY ("image_asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "terms" ADD CONSTRAINT "terms_spec_form_id_fkey" FOREIGN KEY ("spec_form_id") REFERENCES "spec_forms"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_terms" ADD CONSTRAINT "entry_terms_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_terms" ADD CONSTRAINT "entry_terms_term_id_fkey" FOREIGN KEY ("term_id") REFERENCES "terms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collections" ADD CONSTRAINT "collections_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "collections"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_term_id_fkey" FOREIGN KEY ("term_id") REFERENCES "terms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_units" ADD CONSTRAINT "translation_units_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "glossary_terms" ADD CONSTRAINT "glossary_terms_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_jobs" ADD CONSTRAINT "translation_jobs_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "translation_jobs" ADD CONSTRAINT "translation_jobs_bulk_run_id_fkey" FOREIGN KEY ("bulk_run_id") REFERENCES "bulk_translation_runs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "bulk_translation_runs" ADD CONSTRAINT "bulk_translation_runs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "entry_field_claims" ADD CONSTRAINT "entry_field_claims_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_type_fields" ADD CONSTRAINT "content_type_fields_content_type_id_fkey" FOREIGN KEY ("content_type_id") REFERENCES "content_types"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "content_type_fields" ADD CONSTRAINT "content_type_fields_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "content_field_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cases" ADD CONSTRAINT "cases_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cases" ADD CONSTRAINT "cases_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cases" ADD CONSTRAINT "cases_content_type_id_fkey" FOREIGN KEY ("content_type_id") REFERENCES "content_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cases" ADD CONSTRAINT "cases_assigned_to_id_fkey" FOREIGN KEY ("assigned_to_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_events" ADD CONSTRAINT "case_events_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_documents" ADD CONSTRAINT "case_documents_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_documents" ADD CONSTRAINT "case_documents_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "cases"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_documents" ADD CONSTRAINT "case_documents_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "case_download_tokens" ADD CONSTRAINT "case_download_tokens_document_id_fkey" FOREIGN KEY ("document_id") REFERENCES "case_documents"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "newsletter_subscribers" ADD CONSTRAINT "newsletter_subscribers_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "forms" ADD CONSTRAINT "forms_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_fields" ADD CONSTRAINT "form_fields_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_fields" ADD CONSTRAINT "form_fields_field_id_fkey" FOREIGN KEY ("field_id") REFERENCES "form_field_definitions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_form_id_fkey" FOREIGN KEY ("form_id") REFERENCES "forms"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_submissions" ADD CONSTRAINT "form_submissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_submission_replies" ADD CONSTRAINT "form_submission_replies_submission_id_fkey" FOREIGN KEY ("submission_id") REFERENCES "form_submissions"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "form_submission_replies" ADD CONSTRAINT "form_submission_replies_admin_user_id_fkey" FOREIGN KEY ("admin_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_posts" ADD CONSTRAINT "ugc_posts_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_posts" ADD CONSTRAINT "ugc_posts_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_posts" ADD CONSTRAINT "ugc_posts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_posts" ADD CONSTRAINT "ugc_posts_attachment_asset_id_fkey" FOREIGN KEY ("attachment_asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_reactions" ADD CONSTRAINT "ugc_reactions_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "ugc_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_reactions" ADD CONSTRAINT "ugc_reactions_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_reactions" ADD CONSTRAINT "ugc_reactions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_reports" ADD CONSTRAINT "ugc_reports_post_id_fkey" FOREIGN KEY ("post_id") REFERENCES "ugc_posts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ugc_reports" ADD CONSTRAINT "ugc_reports_reporter_id_fkey" FOREIGN KEY ("reporter_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_profiles" ADD CONSTRAINT "public_profiles_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public_profiles" ADD CONSTRAINT "public_profiles_avatar_asset_id_fkey" FOREIGN KEY ("avatar_asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_capabilities" ADD CONSTRAINT "role_capabilities_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "dashboard_widgets" ADD CONSTRAINT "dashboard_widgets_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_nav_prefs" ADD CONSTRAINT "admin_nav_prefs_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "saved_views" ADD CONSTRAINT "saved_views_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET DEFAULT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "onboarding_progress" ADD CONSTRAINT "onboarding_progress_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "change_fields" ADD CONSTRAINT "change_fields_change_record_id_fkey" FOREIGN KEY ("change_record_id") REFERENCES "change_records"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "labels" ADD CONSTRAINT "labels_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_operators" ADD CONSTRAINT "label_operators_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_operators" ADD CONSTRAINT "label_operators_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "label_assignments" ADD CONSTRAINT "label_assignments_label_id_fkey" FOREIGN KEY ("label_id") REFERENCES "labels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_user_phone_id_fkey" FOREIGN KEY ("user_phone_id") REFERENCES "user_phones"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "addresses" ADD CONSTRAINT "addresses_division_id_fkey" FOREIGN KEY ("division_id") REFERENCES "divisions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "otp_tokens" ADD CONSTRAINT "otp_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "google_identities" ADD CONSTRAINT "google_identities_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_tokens" ADD CONSTRAINT "refresh_tokens_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "login_attempts" ADD CONSTRAINT "login_attempts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recovery_codes" ADD CONSTRAINT "recovery_codes_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "webauthn_credentials" ADD CONSTRAINT "webauthn_credentials_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "trusted_devices" ADD CONSTRAINT "trusted_devices_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "password_history" ADD CONSTRAINT "password_history_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_relations" ADD CONSTRAINT "user_relations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_phones" ADD CONSTRAINT "user_phones_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "instance_bootstrap" ADD CONSTRAINT "instance_bootstrap_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "recipe_records" ADD CONSTRAINT "recipe_records_application_id_fkey" FOREIGN KEY ("application_id") REFERENCES "recipe_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_poster_asset_id_fkey" FOREIGN KEY ("poster_asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_upload_policy_id_fkey" FOREIGN KEY ("upload_policy_id") REFERENCES "upload_policies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "attachments" ADD CONSTRAINT "attachments_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_grants" ADD CONSTRAINT "upload_grants_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_grants" ADD CONSTRAINT "upload_grants_upload_policy_id_fkey" FOREIGN KEY ("upload_policy_id") REFERENCES "upload_policies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_grants" ADD CONSTRAINT "upload_grants_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "upload_grants" ADD CONSTRAINT "upload_grants_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_from_code_fkey" FOREIGN KEY ("from_code") REFERENCES "currencies"("code") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_to_code_fkey" FOREIGN KEY ("to_code") REFERENCES "currencies"("code") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_event_channels" ADD CONSTRAINT "notification_event_channels_event_key_fkey" FOREIGN KEY ("event_key") REFERENCES "notification_events"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_event_channels" ADD CONSTRAINT "notification_event_channels_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "notification_channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_templates" ADD CONSTRAINT "notification_templates_event_key_fkey" FOREIGN KEY ("event_key") REFERENCES "notification_events"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_deliveries" ADD CONSTRAINT "notification_deliveries_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_attempts" ADD CONSTRAINT "notification_attempts_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_attempts" ADD CONSTRAINT "notification_attempts_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "notification_channels"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_tracking_events" ADD CONSTRAINT "notification_tracking_events_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_digest_windows" ADD CONSTRAINT "notification_digest_windows_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_window_id_fkey" FOREIGN KEY ("window_id") REFERENCES "notification_digest_windows"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_digest_items" ADD CONSTRAINT "notification_digest_items_delivery_id_fkey" FOREIGN KEY ("delivery_id") REFERENCES "notification_deliveries"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_channel_health" ADD CONSTRAINT "notification_channel_health_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "notification_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "push_subscriptions" ADD CONSTRAINT "push_subscriptions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_reminder_occurrences" ADD CONSTRAINT "notification_reminder_occurrences_reminder_key_fkey" FOREIGN KEY ("reminder_key") REFERENCES "notification_reminders"("key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_preferences" ADD CONSTRAINT "notification_preferences_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_settings" ADD CONSTRAINT "organization_settings_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_key_claims" ADD CONSTRAINT "organization_key_claims_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "memberships" ADD CONSTRAINT "memberships_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "storefront_keys" ADD CONSTRAINT "storefront_keys_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_role_id_fkey" FOREIGN KEY ("role_id") REFERENCES "roles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_accepted_by_user_id_fkey" FOREIGN KEY ("accepted_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organization_invitations" ADD CONSTRAINT "organization_invitations_invited_by_user_id_fkey" FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divisions" ADD CONSTRAINT "divisions_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "divisions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "divisions" ADD CONSTRAINT "divisions_country_code_fkey" FOREIGN KEY ("country_code") REFERENCES "countries"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "data_export_requests" ADD CONSTRAINT "data_export_requests_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_erasures" ADD CONSTRAINT "pending_erasures_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "pending_erasures" ADD CONSTRAINT "pending_erasures_legal_document_id_fkey" FOREIGN KEY ("legal_document_id") REFERENCES "legal_documents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedule_recipients" ADD CONSTRAINT "report_schedule_recipients_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "report_schedule_runs" ADD CONSTRAINT "report_schedule_runs_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "report_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_jobs" ADD CONSTRAINT "transfer_jobs_requested_by_id_fkey" FOREIGN KEY ("requested_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_jobs" ADD CONSTRAINT "transfer_jobs_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_column_presets" ADD CONSTRAINT "export_column_presets_owner_id_fkey" FOREIGN KEY ("owner_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_destinations" ADD CONSTRAINT "export_destinations_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_destinations" ADD CONSTRAINT "export_destinations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_schedules" ADD CONSTRAINT "export_schedules_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_schedules" ADD CONSTRAINT "export_schedules_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_schedules" ADD CONSTRAINT "export_schedules_destination_id_fkey" FOREIGN KEY ("destination_id") REFERENCES "export_destinations"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_schedule_runs" ADD CONSTRAINT "export_schedule_runs_schedule_id_fkey" FOREIGN KEY ("schedule_id") REFERENCES "export_schedules"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "export_schedule_runs" ADD CONSTRAINT "export_schedule_runs_transfer_job_id_fkey" FOREIGN KEY ("transfer_job_id") REFERENCES "transfer_jobs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_row_errors" ADD CONSTRAINT "transfer_row_errors_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "transfer_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transfer_touched_records" ADD CONSTRAINT "transfer_touched_records_job_id_fkey" FOREIGN KEY ("job_id") REFERENCES "transfer_jobs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "automation_provider_health" ADD CONSTRAINT "automation_provider_health_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "automation_providers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_usage" ADD CONSTRAINT "model_usage_organization_id_fkey" FOREIGN KEY ("organization_id") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "model_usage" ADD CONSTRAINT "model_usage_provider_id_fkey" FOREIGN KEY ("provider_id") REFERENCES "automation_providers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── The raw section ───

-- Columns the schema cannot describe: generated columns, NOT NULL lists, defaults
ALTER TABLE "entries" DROP COLUMN "requires_entitlement";
ALTER TABLE "entries" ADD COLUMN "requires_entitlement" text GENERATED ALWAYS AS ((data ->> 'requires_entitlement'::text)) STORED;
ALTER TABLE "entries" ALTER COLUMN "visible_to_role_ids" SET NOT NULL;
ALTER TABLE "instance_upgrades" ALTER COLUMN "migrations_applied" SET NOT NULL;
ALTER TABLE "login_attempts" ALTER COLUMN "signals" SET NOT NULL;
ALTER TABLE "notification_deliveries" ALTER COLUMN "tracked_links" SET NOT NULL;
ALTER TABLE "profile_field_definitions" ALTER COLUMN "involved_role_ids" SET NOT NULL;
ALTER TABLE "profile_field_definitions" ALTER COLUMN "required_role_ids" SET NOT NULL;
ALTER TABLE "profile_field_definitions" ALTER COLUMN "surfaces" SET NOT NULL;
ALTER TABLE "shipping_zones" ALTER COLUMN "division_ids" SET NOT NULL;
ALTER TABLE "shipping_zones" ALTER COLUMN "postcode_patterns" SET DEFAULT '{}'::text[];
ALTER TABLE "shipping_zones" ALTER COLUMN "postcode_patterns" SET NOT NULL;
ALTER TABLE "shipping_zones" ALTER COLUMN "region_codes" SET DEFAULT '{}'::text[];
ALTER TABLE "shipping_zones" ALTER COLUMN "region_codes" SET NOT NULL;
ALTER TABLE "support_visit_stats" ALTER COLUMN "models" SET NOT NULL;

-- Functions
CREATE OR REPLACE FUNCTION public.assets_poster_matches_video()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW."poster_asset_id" IS NOT NULL THEN
    PERFORM 1 FROM "assets" WHERE "id" = NEW."poster_asset_id" FOR SHARE;
    IF EXISTS (
      SELECT 1 FROM "assets" p
       WHERE p."id" = NEW."poster_asset_id"
         AND (p."kind" <> 'IMAGE'
              OR p."organization_id" <> NEW."organization_id"
              OR p."is_private" <> NEW."is_private")
    ) THEN
      RAISE EXCEPTION
        'asset %: a poster is an image of the same organisation and the same privacy (#1129)',
        NEW."id"
        USING ERRCODE = 'check_violation';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE'
     AND (NEW."is_private" IS DISTINCT FROM OLD."is_private"
          OR NEW."kind" IS DISTINCT FROM OLD."kind"
          OR NEW."organization_id" IS DISTINCT FROM OLD."organization_id")
     AND EXISTS (
       SELECT 1 FROM "assets" v
        WHERE v."poster_asset_id" = NEW."id"
          AND (NEW."kind" <> 'IMAGE'
               OR v."organization_id" <> NEW."organization_id"
               OR v."is_private" <> NEW."is_private")
     ) THEN
    RAISE EXCEPTION
      'asset %: a video uses it as its poster, and would no longer match it (#1129)',
      NEW."id"
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.content_search_config(loc text)
 RETURNS regconfig
 LANGUAGE sql
 IMMUTABLE
AS $function$
  SELECT CASE WHEN loc = 'en' THEN 'english'::regconfig ELSE 'simple'::regconfig END;
$function$;
CREATE OR REPLACE FUNCTION public.enrol_user_in_root_organization()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  -- The id is derived from the user's rather than generated, so the enrolment is
  -- idempotent: re-inserting a user with a known id cannot mint a second row,
  -- and `ON CONFLICT` covers the case where a caller created the membership
  -- itself in the same transaction.
  INSERT INTO "memberships" ("id", "user_id", "organization_id", "status", "updated_at")
  VALUES ('mbr_' || NEW."id", NEW."id", 'org_root', 'ACTIVE', CURRENT_TIMESTAMP)
  ON CONFLICT ("user_id", "organization_id") DO NOTHING;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.entries_default_path()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF NEW.path IS NULL OR NEW.path = '' THEN
    NEW.path := '/' || NEW.id || '/';
  END IF;
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.entries_search_vector_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  cfg regconfig := content_search_config(NEW.locale);
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector(cfg, coalesce(NEW.title, '')), 'A') ||
    setweight(jsonb_to_tsvector(cfg, coalesce(NEW.data, '{}'::jsonb), '["string"]'), 'C') ||
    setweight(
      to_tsvector(
        cfg,
        coalesce(NEW.seo ->> 'metaTitle', '') || ' ' || coalesce(NEW.seo ->> 'metaDescription', '')
      ),
      'D'
    );
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.forbid_root_organization_delete()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF OLD."is_root" THEN
    RAISE EXCEPTION 'the root organisation cannot be deleted';
  END IF;
  RETURN OLD;
END;
$function$;
CREATE OR REPLACE FUNCTION public.legal_document_lines_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('app.erasure_discharge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION
    'legal_document_lines is immutable once issued: correct it with a credit note, never an edit (M40 T40.2c)';
END;
$function$;
CREATE OR REPLACE FUNCTION public.legal_documents_credit_within_parent()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
DECLARE
  parent_gross  INTEGER;
  credited      INTEGER;
BEGIN
  IF NEW.kind <> 'CREDIT_NOTE' THEN
    RETURN NEW;
  END IF;

  -- A credit note with no parent is the DISCRIMINATOR's business, and
  -- `legal_documents_reversal_matches_kind` refuses it by name. Returning here
  -- lets that constraint report its own violation: a trigger that raised first
  -- would mask the constraint and hand production an error naming the wrong
  -- rule.
  IF NEW."reverses_document_id" IS NULL THEN
    RETURN NEW;
  END IF;

  -- FOR UPDATE is the whole mechanism. Without it two refunds interleave
  -- between the SELECT and the INSERT and both succeed.
  SELECT "gross_minor" INTO parent_gross
    FROM "legal_documents"
   WHERE "id" = NEW."reverses_document_id"
     FOR UPDATE;

  IF parent_gross IS NULL THEN
    RAISE EXCEPTION
      'credit note %: the invoice it reverses does not exist', NEW."document_number"
      USING ERRCODE = 'foreign_key_violation';
  END IF;

  SELECT COALESCE(SUM("gross_minor"), 0) INTO credited
    FROM "legal_documents"
   WHERE "reverses_document_id" = NEW."reverses_document_id"
     AND "kind" = 'CREDIT_NOTE'
     AND "id" <> NEW."id";

  IF credited + NEW."gross_minor" > parent_gross THEN
    RAISE EXCEPTION
      'credit notes against % would total %, exceeding the invoice total % (M40 T40.3c)',
      NEW."reverses_document_id", credited + NEW."gross_minor", parent_gross
      USING ERRCODE = 'check_violation';
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.legal_documents_immutable()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  IF TG_OP = 'DELETE'
     AND current_setting('app.erasure_discharge', true) = 'on' THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION
    'legal_documents is immutable once issued: correct it with a credit note, never an edit (M40 T40.2c)';
END;
$function$;
CREATE OR REPLACE FUNCTION public.stock_movements_append_only()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  RAISE EXCEPTION
    'stock_movements is append-only: correct it with a compensating movement, never an edit (M38 T38.3b)';
END;
$function$;
CREATE OR REPLACE FUNCTION public.terms_search_vector_update()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  NEW.search_vector :=
    setweight(to_tsvector('simple', coalesce(NEW.name, '')), 'A') ||
    setweight(to_tsvector('simple', coalesce(NEW.description, '')), 'C');
  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION public.user_relations_drop_for_entry()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
  DELETE FROM user_relations
  WHERE target_type = 'entry' AND target_id = OLD.id;
  RETURN OLD;
END;
$function$;

-- Indexes the schema cannot describe: partial, expression, operator class, NULLS NOT DISTINCT
CREATE UNIQUE INDEX cart_lines_one_line_per_unit ON public.cart_lines USING btree (cart_id, product_unit_id) WHERE (product_unit_id IS NOT NULL);
CREATE UNIQUE INDEX cart_lines_one_unitless_line_per_product ON public.cart_lines USING btree (cart_id, product_entry_id) WHERE (product_unit_id IS NULL);
CREATE INDEX entries_availability_idx ON public.entries USING btree (((data ->> 'availability'::text)));
CREATE INDEX entries_brand_idx ON public.entries USING btree (((data ->> 'brand'::text)));
CREATE INDEX entries_compare_at_cents_idx ON public.entries USING btree ((
CASE
    WHEN ((data ->> 'compare_at_cents'::text) ~ '^-?[0-9]{1,9}$'::text) THEN ((data ->> 'compare_at_cents'::text))::integer
    ELSE NULL::integer
END));
DROP INDEX "entries_content_type_id_locale_slug_key";
CREATE UNIQUE INDEX entries_content_type_id_locale_slug_key ON public.entries USING btree (content_type_id, locale, slug) WHERE (deleted_at IS NULL);
DROP INDEX "entries_content_type_id_locale_url_encode_key";
CREATE UNIQUE INDEX entries_content_type_id_locale_url_encode_key ON public.entries USING btree (content_type_id, locale, url_encode) WHERE (deleted_at IS NULL);
CREATE INDEX entries_is_template_idx ON public.entries USING btree (is_template) WHERE is_template;
DROP INDEX "entries_path_prefix_idx";
CREATE INDEX entries_path_prefix_idx ON public.entries USING btree (path text_pattern_ops);
CREATE INDEX entries_price_cents_idx ON public.entries USING btree ((
CASE
    WHEN ((data ->> 'price_cents'::text) ~ '^-?[0-9]{1,9}$'::text) THEN ((data ->> 'price_cents'::text))::integer
    ELSE NULL::integer
END));
CREATE INDEX entries_published_featured_idx ON public.entries USING btree (content_type_id, (
CASE (data ->> 'featured'::text)
    WHEN 'true'::text THEN true
    WHEN 'false'::text THEN false
    ELSE NULL::boolean
END) DESC NULLS LAST, published_at DESC NULLS LAST, id DESC) WHERE ((status = 'PUBLISHED'::entry_status) AND (deleted_at IS NULL) AND (requires_entitlement IS NULL));
CREATE INDEX entries_published_listing_idx ON public.entries USING btree (content_type_id, published_at DESC NULLS LAST, id DESC) WHERE ((status = 'PUBLISHED'::entry_status) AND (deleted_at IS NULL) AND (requires_entitlement IS NULL));
CREATE INDEX entries_published_price_asc_idx ON public.entries USING btree (content_type_id, (
CASE
    WHEN ((data ->> 'price_cents'::text) ~ '^-?[0-9]{1,9}$'::text) THEN ((data ->> 'price_cents'::text))::integer
    ELSE NULL::integer
END), id) WHERE ((status = 'PUBLISHED'::entry_status) AND (deleted_at IS NULL) AND (requires_entitlement IS NULL));
CREATE INDEX entries_published_price_desc_idx ON public.entries USING btree (content_type_id, (
CASE
    WHEN ((data ->> 'price_cents'::text) ~ '^-?[0-9]{1,9}$'::text) THEN ((data ->> 'price_cents'::text))::integer
    ELSE NULL::integer
END) DESC NULLS LAST, id DESC) WHERE ((status = 'PUBLISHED'::entry_status) AND (deleted_at IS NULL) AND (requires_entitlement IS NULL));
DROP INDEX "entry_prices_entry_id_product_unit_id_currency_code_price_l_key";
CREATE UNIQUE INDEX entry_prices_entry_id_product_unit_id_currency_code_price_l_key ON public.entry_prices USING btree (entry_id, product_unit_id, currency_code, price_list_id) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX instance_upgrades_one_running_idx ON public.instance_upgrades USING btree (status) WHERE (status = 'RUNNING'::instance_upgrade_status);
CREATE UNIQUE INDEX legal_documents_one_invoice_per_order ON public.legal_documents USING btree (order_id) WHERE ((kind = 'INVOICE'::legal_document_kind) AND (order_id IS NOT NULL));
CREATE UNIQUE INDEX legal_documents_one_note_per_refund ON public.legal_documents USING btree (reverses_document_id, payment_reference) WHERE ((kind = 'CREDIT_NOTE'::legal_document_kind) AND (payment_reference IS NOT NULL));
CREATE UNIQUE INDEX notification_digest_windows_one_open ON public.notification_digest_windows USING btree (user_id, group_key, channel_kind) WHERE (closed_at IS NULL);
CREATE UNIQUE INDEX order_refund_attempts_one_open_per_key ON public.order_refund_attempts USING btree (idempotency_key) WHERE (outcome <> 'FAILED'::"RefundAttemptOutcome");
CREATE INDEX orders_closed_at_idx ON public.orders USING btree (closed_at) WHERE (closed_at IS NOT NULL);
CREATE INDEX orders_handed_over_at_idx ON public.orders USING btree (handed_over_at) WHERE (handed_over_at IS NOT NULL);
CREATE UNIQUE INDEX organization_invitations_one_pending_idx ON public.organization_invitations USING btree (organization_id, email) WHERE ((accepted_at IS NULL) AND (revoked_at IS NULL));
CREATE UNIQUE INDEX organizations_single_root_idx ON public.organizations USING btree (is_root) WHERE is_root;
CREATE UNIQUE INDEX product_units_one_implicit_per_group ON public.product_units USING btree (translation_group_id) WHERE is_implicit;
CREATE UNIQUE INDEX product_units_one_live_code ON public.product_units USING btree (organization_id, code) WHERE ((code IS NOT NULL) AND (retired_at IS NULL));
CREATE UNIQUE INDEX product_units_one_live_combination ON public.product_units USING btree (translation_group_id, option_signature) WHERE (retired_at IS NULL);
CREATE UNIQUE INDEX reservations_one_active_per_unit ON public.reservations USING btree (product_unit_id) WHERE ((status = 'ACTIVE'::reservation_status) AND exclusive);
CREATE UNIQUE INDEX stock_locations_one_default_per_organization ON public.stock_locations USING btree (organization_id) WHERE is_default;
DROP INDEX "stocktake_lines_stocktake_id_product_unit_id_inventory_item_id_";
CREATE UNIQUE INDEX stocktake_lines_stocktake_id_product_unit_id_inventory_item_id_ ON public.stocktake_lines USING btree (stocktake_id, product_unit_id, inventory_item_id) NULLS NOT DISTINCT;
CREATE UNIQUE INDEX subscriptions_one_active_per_category_idx ON public.subscriptions USING btree (user_id, plan_category_id) WHERE (status = 'ACTIVE'::subscription_status);
CREATE UNIQUE INDEX units_of_measure_one_base_per_concept ON public.units_of_measure USING btree (concept) WHERE is_base;

-- Constraints: CHECKs, and a unique index the chain made a constraint
ALTER TABLE "spec_groups" ADD CONSTRAINT "spec_groups_id_form_id_key" UNIQUE USING INDEX "spec_groups_id_form_id_key";
ALTER TABLE "assets" ADD CONSTRAINT "assets_poster_only_on_video" CHECK (((poster_asset_id IS NULL) OR (kind = 'VIDEO'::asset_kind)));
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_amount_needs_currency" CHECK (((discount_kind = 'PERCENT'::campaign_discount_kind) OR (currency_code IS NOT NULL)));
ALTER TABLE "campaigns" ADD CONSTRAINT "campaigns_value_non_negative" CHECK ((value >= 0));
ALTER TABLE "cart_lines" ADD CONSTRAINT "cart_lines_quantity_positive" CHECK ((quantity > 0));
ALTER TABLE "collection_items" ADD CONSTRAINT "collection_items_exactly_one_member" CHECK ((((
CASE
    WHEN (entry_id IS NOT NULL) THEN 1
    ELSE 0
END +
CASE
    WHEN (term_id IS NOT NULL) THEN 1
    ELSE 0
END) +
CASE
    WHEN (user_id IS NOT NULL) THEN 1
    ELSE 0
END) = 1));
ALTER TABLE "divisions" ADD CONSTRAINT "divisions_latitude_range" CHECK (((latitude IS NULL) OR ((latitude >= ('-90'::integer)::numeric) AND (latitude <= (90)::numeric))));
ALTER TABLE "divisions" ADD CONSTRAINT "divisions_longitude_range" CHECK (((longitude IS NULL) OR ((longitude >= ('-180'::integer)::numeric) AND (longitude <= (180)::numeric))));
ALTER TABLE "entries" ADD CONSTRAINT "entries_template_never_published" CHECK ((NOT (is_template AND (status = 'PUBLISHED'::entry_status))));
ALTER TABLE "entry_prices" ADD CONSTRAINT "entry_prices_amount_non_negative" CHECK ((amount_minor >= 0));
ALTER TABLE "entry_prices" ADD CONSTRAINT "entry_prices_compare_at_gte_amount" CHECK (((compare_at_minor IS NULL) OR (compare_at_minor >= amount_minor)));
ALTER TABLE "entry_related_entries" ADD CONSTRAINT "entry_related_entries_not_self" CHECK ((entry_id <> related_id));
ALTER TABLE "entry_related_entries" ADD CONSTRAINT "entry_related_entries_support_floor" CHECK ((support >= 5));
ALTER TABLE "entry_rows" ADD CONSTRAINT "entry_rows_depth_matches_parent" CHECK ((((depth = 0) AND (parent_block_id IS NULL)) OR ((depth > 0) AND (parent_block_id IS NOT NULL))));
ALTER TABLE "entry_visit_daily" ADD CONSTRAINT "entry_visit_daily_completed_within_samples" CHECK (((completed_reads IS NULL) OR (depth_samples IS NULL) OR (completed_reads <= depth_samples)));
ALTER TABLE "entry_visits" ADD CONSTRAINT "entry_visits_dwell_seconds_check" CHECK (((dwell_seconds IS NULL) OR ((dwell_seconds >= 0) AND (dwell_seconds <= 1800))));
ALTER TABLE "entry_visits" ADD CONSTRAINT "entry_visits_scroll_depth_check" CHECK (((scroll_depth IS NULL) OR ((scroll_depth >= 0) AND (scroll_depth <= 100))));
ALTER TABLE "instance_bootstrap" ADD CONSTRAINT "instance_bootstrap_singleton_check" CHECK ((id = 'instance'::text));
ALTER TABLE "instance_upgrades" ADD CONSTRAINT "instance_upgrades_failed_phase_check" CHECK (((status <> 'FAILED'::instance_upgrade_status) OR (failed_phase IS NOT NULL)));
ALTER TABLE "instance_upgrades" ADD CONSTRAINT "instance_upgrades_finished_check" CHECK (((status = 'RUNNING'::instance_upgrade_status) = (finished_at IS NULL)));
ALTER TABLE "inventory_items" ADD CONSTRAINT "inventory_items_cost_is_whole" CHECK ((((acquisition_cost_minor IS NULL) AND (acquisition_currency_code IS NULL) AND (acquisition_cost_base_minor IS NULL) AND (acquisition_rate_applied IS NULL)) OR ((acquisition_cost_minor IS NOT NULL) AND (acquisition_currency_code IS NOT NULL) AND (acquisition_cost_base_minor IS NOT NULL) AND (acquisition_rate_applied IS NOT NULL)) OR ((acquisition_cost_minor IS NOT NULL) AND (acquisition_currency_code IS NULL) AND (acquisition_cost_base_minor IS NULL) AND (acquisition_rate_applied IS NULL))));
ALTER TABLE "ip_blocks" ADD CONSTRAINT "ip_blocks_target_check" CHECK ((((address_hash IS NOT NULL) AND (cidr IS NULL)) OR ((address_hash IS NULL) AND (cidr IS NOT NULL))));
ALTER TABLE "layout_template_rows" ADD CONSTRAINT "layout_template_rows_depth_matches_parent" CHECK ((((depth = 0) AND (parent_block_id IS NULL)) OR ((depth > 0) AND (parent_block_id IS NOT NULL))));
ALTER TABLE "legal_document_lines" ADD CONSTRAINT "legal_document_lines_net_plus_tax_is_gross" CHECK (((net_minor + tax_minor) = gross_minor));
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_amounts_non_negative" CHECK (((net_minor >= 0) AND (tax_minor >= 0) AND (gross_minor >= 0)));
ALTER TABLE "legal_documents" ADD CONSTRAINT "legal_documents_reversal_matches_kind" CHECK ((((kind = 'CREDIT_NOTE'::legal_document_kind) AND (reverses_document_id IS NOT NULL)) OR ((kind = 'INVOICE'::legal_document_kind) AND (reverses_document_id IS NULL))));
ALTER TABLE "link_check_results" ADD CONSTRAINT "link_check_results_outcome_check" CHECK ((outcome = ANY (ARRAY['REACHABLE'::text, 'BROKEN'::text, 'REFUSED'::text, 'INTERNAL'::text])));
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_grace_days_check" CHECK (((grace_days IS NULL) OR (grace_days >= 0)));
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_quota_amount_positive_check" CHECK (((quota_amount IS NULL) OR (quota_amount > 0)));
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_term_count_positive_check" CHECK (((term_count IS NULL) OR (term_count > 0)));
ALTER TABLE "membership_plans" ADD CONSTRAINT "membership_plans_volume_model_check" CHECK ((((volume_type = 'TIME'::membership_volume_type) AND (term_unit IS NOT NULL) AND (term_count IS NOT NULL) AND (quota_amount IS NULL) AND (quota_unit IS NULL)) OR ((volume_type = 'QUOTA'::membership_volume_type) AND (quota_amount IS NOT NULL) AND (quota_unit IS NOT NULL) AND (term_unit IS NULL) AND (term_count IS NULL)) OR ((volume_type = 'BOTH'::membership_volume_type) AND (term_unit IS NOT NULL) AND (term_count IS NOT NULL) AND (quota_amount IS NOT NULL) AND (quota_unit IS NOT NULL))));
ALTER TABLE "membership_usage" ADD CONSTRAINT "membership_usage_amount_nonzero_check" CHECK ((amount <> 0));
ALTER TABLE "membership_usage" ADD CONSTRAINT "membership_usage_kind_sign_check" CHECK ((((kind = 'CONSUME'::membership_usage_kind) AND (amount < 0)) OR ((kind = 'REFUND'::membership_usage_kind) AND (amount > 0)) OR (kind = 'ADJUSTMENT'::membership_usage_kind)));
ALTER TABLE "order_lines" ADD CONSTRAINT "order_lines_quantity_positive" CHECK ((quantity > 0));
ALTER TABLE "payment_mandates" ADD CONSTRAINT "payment_mandates_revoked_at_check" CHECK (((status = 'ACTIVE'::payment_mandate_status) OR (revoked_at IS NOT NULL)));
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_availability_known" CHECK ((availability = ANY (ARRAY['in_stock'::text, 'reserved'::text, 'sold'::text])));
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_low_stock_threshold_non_negative" CHECK (((low_stock_threshold IS NULL) OR (low_stock_threshold >= 0)));
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_price_quantity_positive" CHECK ((price_quantity > 0));
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_sale_period_ordered" CHECK (((sale_from IS NULL) OR (sale_to IS NULL) OR (sale_from <= sale_to)));
ALTER TABLE "product_units" ADD CONSTRAINT "product_units_stop_sell_threshold_non_negative" CHECK (((stop_sell_threshold IS NULL) OR (stop_sell_threshold >= 0)));
ALTER TABLE "redirects" ADD CONSTRAINT "redirects_match_kind_check" CHECK ((match_kind = ANY (ARRAY['exact'::text, 'pattern'::text])));
ALTER TABLE "redirects" ADD CONSTRAINT "redirects_status_code_check" CHECK ((status_code = ANY (ARRAY[301, 302])));
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_cadence_days_check" CHECK ((((cadence = 'DAILY'::report_schedule_cadence) AND (day_of_week IS NULL) AND (day_of_month IS NULL)) OR ((cadence = 'WEEKLY'::report_schedule_cadence) AND ((day_of_week >= 0) AND (day_of_week <= 6)) AND (day_of_month IS NULL)) OR ((cadence = 'MONTHLY'::report_schedule_cadence) AND ((day_of_month >= 1) AND (day_of_month <= 28)) AND (day_of_week IS NULL))));
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_range_days_check" CHECK (((range_days IS NULL) OR (range_days > 0)));
ALTER TABLE "report_schedules" ADD CONSTRAINT "report_schedules_send_at_minute_check" CHECK (((send_at_minute >= 0) AND (send_at_minute <= 1439)));
ALTER TABLE "reservations" ADD CONSTRAINT "reservations_quantity_positive" CHECK ((quantity > 0));
ALTER TABLE "role_capabilities" ADD CONSTRAINT "role_capabilities_scope_check" CHECK (((scope IS NULL) OR (scope = ANY (ARRAY['own'::text, 'all_orgs'::text]))));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_cost_is_whole" CHECK ((((unit_cost_minor IS NULL) AND (cost_currency_code IS NULL) AND (unit_cost_base_minor IS NULL) AND (cost_rate_applied IS NULL)) OR ((unit_cost_minor IS NOT NULL) AND (cost_currency_code IS NOT NULL) AND (unit_cost_base_minor IS NOT NULL) AND (cost_rate_applied IS NOT NULL)) OR ((unit_cost_minor IS NOT NULL) AND (cost_currency_code IS NULL) AND (unit_cost_base_minor IS NULL) AND (cost_rate_applied IS NULL))));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_kind_known" CHECK ((kind = ANY (ARRAY['stock_in'::text, 'sold_out'::text, 'returned_in'::text, 'returned_to_supplier'::text, 'written_off'::text, 'adjustment'::text])));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_quantity_nonzero" CHECK ((quantity <> 0));
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_sign_matches_kind" CHECK ((((kind = ANY (ARRAY['stock_in'::text, 'returned_in'::text])) AND (quantity > 0)) OR ((kind = ANY (ARRAY['sold_out'::text, 'returned_to_supplier'::text, 'written_off'::text])) AND (quantity < 0)) OR (kind = 'adjustment'::text)));
ALTER TABLE "stock_reasons" ADD CONSTRAINT "stock_reasons_kind_known" CHECK ((kind = ANY (ARRAY['stock_in'::text, 'sold_out'::text, 'returned_in'::text, 'returned_to_supplier'::text, 'written_off'::text, 'adjustment'::text])));
ALTER TABLE "stocktake_lines" ADD CONSTRAINT "stocktake_lines_count_is_whole" CHECK ((((counted_quantity IS NULL) AND (counted_at IS NULL)) OR ((counted_quantity IS NOT NULL) AND (counted_at IS NOT NULL))));
ALTER TABLE "subscription_charge_attempts" ADD CONSTRAINT "subscription_charge_attempts_amount_check" CHECK ((amount_minor > 0));
ALTER TABLE "subscription_charge_attempts" ADD CONSTRAINT "subscription_charge_attempts_number_check" CHECK ((attempt_number >= 1));
ALTER TABLE "subscription_charge_attempts" ADD CONSTRAINT "subscription_charge_attempts_retry_check" CHECK (((next_attempt_at IS NULL) OR (outcome = ANY (ARRAY['SOFT_DECLINE'::charge_attempt_outcome, 'ERROR'::charge_attempt_outcome]))));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_auto_renew_needs_mandate_check" CHECK (((auto_renew = false) OR (mandate_id IS NOT NULL)));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_grace_after_end_check" CHECK (((grace_ends_at IS NULL) OR ((ends_at IS NOT NULL) AND (grace_ends_at >= ends_at))));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_grant_reason_check" CHECK (((source <> 'GRANTED'::subscription_source) OR (grant_reason IS NOT NULL)));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_quota_remaining_check" CHECK (((quota_remaining IS NULL) OR (quota_remaining >= 0)));
ALTER TABLE "subscriptions" ADD CONSTRAINT "subscriptions_term_ordered_check" CHECK (((ends_at IS NULL) OR (ends_at > starts_at)));
ALTER TABLE "transfer_jobs" ADD CONSTRAINT "transfer_jobs_previewed_is_import_only" CHECK (((status <> 'PREVIEWED'::"TransferStatus") OR (direction = 'IMPORT'::"TransferDirection")));
ALTER TABLE "ugc_reactions" ADD CONSTRAINT "ugc_reactions_one_target" CHECK (((post_id IS NOT NULL) <> (entry_id IS NOT NULL)));
ALTER TABLE "unit_components" ADD CONSTRAINT "unit_components_not_self" CHECK ((parent_unit_id <> component_unit_id));
ALTER TABLE "unit_components" ADD CONSTRAINT "unit_components_quantity_positive" CHECK ((quantity > 0));
ALTER TABLE "units_of_measure" ADD CONSTRAINT "units_of_measure_decimals_range" CHECK (((decimals >= 0) AND (decimals <= 6)));
ALTER TABLE "units_of_measure" ADD CONSTRAINT "units_of_measure_ratio_positive" CHECK ((ratio_to_base > (0)::numeric));
ALTER TABLE "warranty_registrations" ADD CONSTRAINT "warranty_registrations_covers_a_period" CHECK (((ends_at > starts_at) AND (months > 0)));

-- Triggers
CREATE TRIGGER assets_poster_matches_video BEFORE INSERT OR UPDATE OF poster_asset_id, is_private, kind, organization_id ON public.assets FOR EACH ROW EXECUTE FUNCTION assets_poster_matches_video();
CREATE TRIGGER entries_default_path_trigger BEFORE INSERT ON public.entries FOR EACH ROW EXECUTE FUNCTION entries_default_path();
CREATE TRIGGER entries_drop_user_relations AFTER DELETE ON public.entries FOR EACH ROW EXECUTE FUNCTION user_relations_drop_for_entry();
CREATE TRIGGER entries_search_vector_trg BEFORE INSERT OR UPDATE OF title, slug, data, seo, locale ON public.entries FOR EACH ROW EXECUTE FUNCTION entries_search_vector_update();
CREATE TRIGGER legal_document_lines_no_delete BEFORE DELETE ON public.legal_document_lines FOR EACH ROW EXECUTE FUNCTION legal_document_lines_immutable();
CREATE TRIGGER legal_document_lines_no_update BEFORE UPDATE ON public.legal_document_lines FOR EACH ROW EXECUTE FUNCTION legal_document_lines_immutable();
CREATE TRIGGER legal_documents_credit_bound BEFORE INSERT ON public.legal_documents FOR EACH ROW EXECUTE FUNCTION legal_documents_credit_within_parent();
CREATE TRIGGER legal_documents_no_delete BEFORE DELETE ON public.legal_documents FOR EACH ROW EXECUTE FUNCTION legal_documents_immutable();
CREATE TRIGGER legal_documents_no_update BEFORE UPDATE ON public.legal_documents FOR EACH ROW EXECUTE FUNCTION legal_documents_immutable();
CREATE TRIGGER organizations_forbid_root_delete BEFORE DELETE ON public.organizations FOR EACH ROW EXECUTE FUNCTION forbid_root_organization_delete();
CREATE TRIGGER stock_movements_no_delete BEFORE DELETE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION stock_movements_append_only();
CREATE TRIGGER stock_movements_no_update BEFORE UPDATE ON public.stock_movements FOR EACH ROW EXECUTE FUNCTION stock_movements_append_only();
CREATE TRIGGER terms_search_vector_trg BEFORE INSERT OR UPDATE OF name, description ON public.terms FOR EACH ROW EXECUTE FUNCTION terms_search_vector_update();
CREATE TRIGGER users_enrol_in_root_organization AFTER INSERT ON public.users FOR EACH ROW EXECUTE FUNCTION enrol_user_in_root_organization();
