CREATE TABLE "conversation_prompt_bookmarks" (
	"conversation_id" text NOT NULL,
	"user_id" text NOT NULL,
	"message_id" text NOT NULL,
	"created_at" text NOT NULL,
	CONSTRAINT "pk_conversation_prompt_bookmarks" PRIMARY KEY("conversation_id","user_id","message_id")
);
--> statement-breakpoint
ALTER TABLE "conversation_prompt_bookmarks" ADD CONSTRAINT "conversation_prompt_bookmarks_conversation_id_conversations_id_fk" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversation_prompt_bookmarks" ADD CONSTRAINT "conversation_prompt_bookmarks_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;