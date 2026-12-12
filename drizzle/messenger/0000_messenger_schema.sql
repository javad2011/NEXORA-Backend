
CREATE TABLE "users" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "username" text NOT NULL,
  "email" text,
  "phone" text,
  "password_hash" text NOT NULL,
  "display_name" text NOT NULL,
  "bio" text,
  "locale" text DEFAULT 'en' NOT NULL,
  "avatar_color" text DEFAULT '#5b8def' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_seen_at" timestamp with time zone
);

CREATE UNIQUE INDEX "users_username_unique" ON "users" USING btree ("username");
CREATE UNIQUE INDEX "users_email_unique" ON "users" USING btree ("email");
CREATE UNIQUE INDEX "users_phone_unique" ON "users" USING btree ("phone");

CREATE TABLE "sessions" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "user_id" uuid NOT NULL,
  "family_id" uuid NOT NULL,
  "refresh_hash" text NOT NULL,
  "user_agent" text,
  "ip_address" text,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_used_at" timestamp with time zone DEFAULT now() NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "revoked_at" timestamp with time zone
);

CREATE UNIQUE INDEX "sessions_refresh_hash_unique" ON "sessions" USING btree ("refresh_hash");
CREATE INDEX "sessions_user_id_idx" ON "sessions" USING btree ("user_id");
CREATE INDEX "sessions_family_id_idx" ON "sessions" USING btree ("family_id");

CREATE TABLE "chats" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "type" text DEFAULT 'private' NOT NULL,
  "title" text,
  "dm_key" text,
  "created_by" uuid,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE UNIQUE INDEX "chats_dm_key_unique" ON "chats" USING btree ("dm_key");

CREATE TABLE "chat_members" (
  "chat_id" uuid NOT NULL,
  "user_id" uuid NOT NULL,
  "role" text DEFAULT 'member' NOT NULL,
  "joined_at" timestamp with time zone DEFAULT now() NOT NULL,
  "last_read_at" timestamp with time zone,
  CONSTRAINT "chat_members_chat_id_user_id_pk" PRIMARY KEY ("chat_id", "user_id")
);

CREATE INDEX "chat_members_user_id_idx" ON "chat_members" USING btree ("user_id");

CREATE TABLE "messages" (
  "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
  "chat_id" uuid NOT NULL,
  "sender_id" uuid NOT NULL,
  "client_message_id" uuid NOT NULL,
  "type" text DEFAULT 'text' NOT NULL,
  "body" text NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "edited_at" timestamp with time zone,
  "deleted_at" timestamp with time zone
);

CREATE UNIQUE INDEX "messages_client_id_unique" ON "messages" USING btree ("chat_id", "sender_id", "client_message_id");
CREATE INDEX "messages_chat_created_idx" ON "messages" USING btree ("chat_id", "created_at");

ALTER TABLE "sessions"
  ADD CONSTRAINT "sessions_user_id_users_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "chats"
  ADD CONSTRAINT "chats_created_by_users_id_fk"
  FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE set null ON UPDATE no action;

ALTER TABLE "chat_members"
  ADD CONSTRAINT "chat_members_chat_id_chats_id_fk"
  FOREIGN KEY ("chat_id") REFERENCES "chats"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "chat_members"
  ADD CONSTRAINT "chat_members_user_id_users_id_fk"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "messages"
  ADD CONSTRAINT "messages_chat_id_chats_id_fk"
  FOREIGN KEY ("chat_id") REFERENCES "chats"("id") ON DELETE cascade ON UPDATE no action;

ALTER TABLE "messages"
  ADD CONSTRAINT "messages_sender_id_users_id_fk"
  FOREIGN KEY ("sender_id") REFERENCES "users"("id") ON DELETE cascade ON UPDATE no action;
