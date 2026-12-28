# PLAN

This app is built on top of the Lakebase starter template. It's currently a basic CRUD app-a todo application.

Here are the important files and directories:

- `./server/` -> backend
- `./server/routes/lakebase/` -> lakebase code
- `./client/` -> frontend
- `./databricks.yml` -> databricks configuration

## Goal

Build a knowledge-base note-taking application. **Notes replace the existing todo feature** (todo routes and UI are removed; do NOT drop the `app.todos` table). There is a **single shared knowledge base** (no per-user separation).
## Features

### 1. Notes (core)

- Each note has: title, Markdown content, priority, tags, created/updated timestamps.
- Editor: Markdown with edit and preview modes.
- Full CRUD from the UI. A list view with search, plus a note detail/editor view.

### 2. Time tracking

- Start/stop timer per note. Only one timer can run at a time per note.
- Manual time entries (start, end or duration, optional comment).
- Show total tracked time per note and a list of its entries (editable and deletable).

### 3. Prioritization

- Fixed levels: `low`, `medium`, `high`, `urgent` (default `medium`).
- Filter and sort notes by priority.

### 4. Tagging

- Free-form tags, many per note. Tags are created on first use and normalized to lowercase.
- Filter notes by one or more tags. Show a tag list with note counts.

### 5. Interconnected notes

- `[[Note Title]]` wiki-links in Markdown content, rendered as clickable links in preview.
- Links are parsed on save and stored in a `note_links` table, which is rebuilt for that note on every save.
- Backlinks panel: shows the notes that link to the current note.
- Links to missing notes render as "unresolved". Clicking one offers to create the note.
- **Renaming a note must not break links to it.** When a note's title changes, in a single transaction:
  1. Find every note that links to it (via `note_links.target_note_id`).
  2. Rewrite `[[Old Title]]` to `[[New Title]]` in those notes' content. Also handle the alias form `[[Old Title|alias]]` and keep the alias.
  3. Update `note_links.target_title` for those links and bump the linking notes' `updated_at`.
  4. Re-embed the renamed note and every note whose content was rewritten, because their chunks contain the old title.
  - Unresolved links that match the new title get resolved, the same as when a note is created.

### 6. Agent assistant with RAG

- Read-only Q&A over the notes. Answers cite the notes they used, with links to those notes.
- Retrieval: **pgvector in Lakebase**. Note content is chunked and embedded on save, then the top-k most similar chunks are retrieved for each question.
- **Every chunk includes the note title.** The text that gets embedded is `Title: <note title>\n\n<chunk text>`, so chunks deep in a note can still be matched by its subject. The same text is stored in `note_chunks.content` and passed to the LLM, which also makes citations unambiguous. As a result, changing a title requires re-embedding all of that note's chunks.
- Embedding model: `databricks-gte-large-en` (1024 dimensions) via Databricks Model Serving.
- Chat model: `databricks-meta-llama-3-3-70b-instruct` via Databricks Model Serving.
- Chat panel in the UI with history for the current session only (not persisted).

## Data model (Lakebase Postgres)

All tables live in a new dedicated schema, **`kb`** (for example `kb.notes`). The old `app.todos` table is no longer used.

- `notes(id, title UNIQUE, content, priority, created_at, updated_at)`
- `tags(id, name UNIQUE)` and `note_tags(note_id, tag_id)`
- `note_links(source_note_id, target_title, target_note_id NULL)`: unresolved links have `target_note_id` NULL and are resolved when a note with that title is created.
- `time_entries(id, note_id, started_at, ended_at NULL, comment)`: a running timer is a row where `ended_at IS NULL`.
- `note_chunks(id, note_id, chunk_index, content, embedding vector(1024))` with an HNSW index (requires the `vector` extension). `content` includes the title prefix.
- All foreign keys to notes use `ON DELETE CASCADE`.

## API (server/routes/)

- `notes`: list (filters: q, tags, priority; sort), get (with tags, backlinks, time total), create, update (a title change triggers the rename cascade in section 5), delete
- `tags`: list with counts
- `time`: start, stop, add manual entry, update entry, delete entry, list entries for a note
- `assistant`: `POST /ask` with a question and recent history, returning an answer and citations

## Databricks configuration

- Add serving endpoint resources for the embedding and chat models to `databricks.yml` (`CAN_QUERY`).

## Deployment steps

1. Enable the `vector` extension in the Lakebase database (`CREATE EXTENSION IF NOT EXISTS vector;`). This needs a role with enough privileges.
2. Deploy the bundle: `databricks bundle deploy`, then `databricks bundle run app`.
3. **Grant the app's service principal access to the `kb` schema and its tables.** The schema may be created by a different role than the app's service principal, for example during local development, and Postgres object ownership doesn't follow the role that runs the app. Look up the service principal's client ID (`databricks apps get myfirstdb-lakebase-app`, field `service_principal_client_id`), then run the following as the schema owner:
   ```sql
   GRANT USAGE, CREATE ON SCHEMA kb TO "<sp-client-id>";
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA kb TO "<sp-client-id>";
   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA kb TO "<sp-client-id>";
   ALTER DEFAULT PRIVILEGES IN SCHEMA kb GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "<sp-client-id>";
   ALTER DEFAULT PRIVILEGES IN SCHEMA kb GRANT USAGE, SELECT ON SEQUENCES TO "<sp-client-id>";
   ```
   Keep this as a script in the repo (`scripts/grant-app-sp.sql` or similar). Re-run it if new tables are added by a role other than the service principal.
4. Smoke test the deployed app: create a note, link it to another note, rename it, and ask the assistant a question.

## Open items / decisions to confirm during build

- Chunk size and overlap (proposed: about 800 tokens with 100 overlap), and top-k (proposed: 6).
- Re-embedding runs synchronously on save (simple). Move it to async later if saves become slow.
