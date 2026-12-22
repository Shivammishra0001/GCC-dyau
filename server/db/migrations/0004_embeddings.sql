-- Semantic matching: text embeddings (bge-m3 via Ollama, or any OpenAI-compatible /embeddings) for jobs and resumes.
-- Stored as real[] and compared in the application layer; no pgvector dependency. Additive only.
CREATE TABLE IF NOT EXISTS embeddings (
  entity_type  text NOT NULL CHECK (entity_type IN ('job','resume')),
  entity_id    uuid NOT NULL,
  model        text NOT NULL,
  dims         integer NOT NULL,
  vector       real[] NOT NULL,
  content_sha  text NOT NULL,                 -- sha256 of the embedded text; unchanged text is never re-embedded
  version      text NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (entity_type, entity_id, model)
);
CREATE INDEX IF NOT EXISTS idx_embeddings_type_created ON embeddings(entity_type, model, created_at DESC);
