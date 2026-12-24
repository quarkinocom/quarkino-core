-- What an import's apply did, kept on the job: a run in the worker has no response to carry it.
ALTER TABLE "transfer_jobs" ADD COLUMN "import_result" JSONB;
