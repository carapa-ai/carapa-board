CREATE TABLE "deploy_build_commits" (
	"service" text PRIMARY KEY NOT NULL,
	"commit" text NOT NULL,
	"retry_required" boolean DEFAULT false NOT NULL
);
