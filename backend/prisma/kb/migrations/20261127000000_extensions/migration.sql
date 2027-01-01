-- Must run before the init migration: KbChunk.embedding uses the vector type.
CREATE EXTENSION IF NOT EXISTS vector;
