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
- All foreign keys to notes use `ON DELETE CASCADE`, except `note_links.target_note_id`, which uses `ON DELETE SET NULL`. Deleting a note turns links to it into unresolved links instead of removing them from the index while the `[[...]]` text remains in the other notes.
- Titles are unique case-insensitively (`lower(title)`), cannot contain `[`, `]` or `|`, and links resolve case-insensitively.
- The schema DDL runs at startup only if `kb` doesn't exist yet or is owned by the current role. Other roles can't create indexes on tables they don't own.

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
   GRANT USAGE ON SCHEMA kb TO "<sp-client-id>";
   GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA kb TO "<sp-client-id>";
   GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA kb TO "<sp-client-id>";
   ALTER DEFAULT PRIVILEGES IN SCHEMA kb GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO "<sp-client-id>";
   ALTER DEFAULT PRIVILEGES IN SCHEMA kb GRANT USAGE, SELECT ON SEQUENCES TO "<sp-client-id>";
   ```
   This is kept in [`scripts/grant-app-sp.sql`](scripts/grant-app-sp.sql). Re-run it if new tables are added by a role other than the service principal. `CREATE` on the schema isn't granted because the service principal doesn't run the DDL when it doesn't own `kb`.
4. Smoke test the deployed app: create a note, link it to another note, rename it, and ask the assistant a question.

## Open items / decisions to confirm during build

- Chunk size and overlap (proposed: about 800 tokens with 100 overlap), and top-k (proposed: 6).
- Re-embedding runs synchronously on save (simple). Move it to async later if saves become slow.

## Implementation todo list

### Backend
- [x] Add `react-markdown` dependency (safe Markdown rendering, no raw HTML)
- [x] Remove todo feature: `server/routes/lakebase/todo-routes.ts` and its registration in `server/server.ts` (the `app.todos` table is left in place, unused)
- [x] Schema init on startup for `kb` (`vector` extension, `notes`, `tags`, `note_tags`, `note_links`, `time_entries`, `note_chunks` + HNSW index), guarded by a `CREATE` privilege check
- [x] Wiki-link utilities: parse `[[Title]]` / `[[Title|alias]]`, rewrite links on rename (unit-tested)
- [x] Chunking utility: about 800 tokens with 100 overlap, each chunk prefixed with `Title: <title>` (unit-tested)
- [x] Model client: embeddings (`databricks-gte-large-en`) and chat (`databricks-meta-llama-3-3-70b-instruct`) via serving endpoints, authenticated with the Databricks SDK
- [x] Notes service: create, update, delete in one transaction each, with tag sync, link rebuild and resolution, and synchronous re-embedding
- [x] Rename cascade: rewrite linking notes, update `note_links`, bump `updated_at`, re-embed affected notes, resolve matching unresolved links
- [x] Notes API: list (q, tags, priority, sort), get (tags, outgoing links, backlinks, time total), get-by-title, create, update, delete
- [x] Tags API: list with counts
- [x] Time API: start, stop, manual entry, update entry, delete entry, list for a note
- [x] Assistant API: `POST /api/assistant/ask` with top-6 retrieval, cited answer, and `sources`

### Frontend
- [x] API client and shared types
- [x] Notes list page: search, tag filter, priority filter, sort, tag list with counts, new-note button, loading/empty/error states
- [x] Note page: title, Markdown edit/preview tabs, priority, tag input, save/delete
- [x] Wiki-link rendering in preview: resolved links navigate, unresolved links are styled and offer to create the note
- [x] Backlinks panel
- [x] Time tracking panel: start/stop timer, running timer display, total, manual entry form, edit/delete entries
- [x] Assistant page: chat with session-only history, cited notes linked, "AI-generated — verify" note, loading/error states
- [x] Navigation: Notes and Assistant, with the todo/Lakebase demo page and home page removed

### Configuration & docs
- [x] `databricks.yml`: serving endpoint resources (`CAN_QUERY`) for embedding and chat models
- [x] `app.yaml` / `.env.example`: `EMBEDDING_ENDPOINT`, `CHAT_ENDPOINT`
- [x] `scripts/grant-app-sp.sql`: service principal grants for the `kb` schema
- [x] README: describe the app, env vars and deployment steps

### Verification
- [x] Typecheck, lint, unit tests, build
- [x] `databricks bundle validate`
- [x] Local end-to-end test against Lakebase: CRUD, tags, links, rename cascade, time tracking, assistant

## Change request 1: Visible time totals

**Problem:** The total is only shown in the "Time tracked" card header. Below 1024px wide, that card sits under the editor, so it's out of view. In the list, the total is hidden when it's 0, and a running timer shows "Timer running" without a time.

**Design**
- One definition of the total: **sum of all finished entries (manual and stopped timers) + elapsed time of the running timer**. The server already returns `tracked_seconds` (finished entries) and `running_since`. The client adds `now - running_since` and ticks every second while a timer runs.
- **Note view:** show the total prominently in the note header row next to the dates (clock icon, "Total 1h 05m"), so it's visible at every screen width. Keep it in the Time tracked card too. The note page owns the time entries (lifted out of `TimeTracker`), so both places use the same numbers, and they update right after an entry is started, stopped, added, edited or deleted.
- **Notes list (and Archive):** every row shows its total, including "0s", in a fixed place. Running timers count up live with a "running" marker.

## Change request 2: Completing notes and Archive

**Design**
- **Migration:** `ALTER TABLE kb.notes ADD COLUMN IF NOT EXISTS completed_at TIMESTAMPTZ` (NULL = active). This is safe to re-run, and existing notes keep their data and become active. It runs in the startup schema init (for the role that owns `kb`) and is also provided as `scripts/migrations/001_notes_completed_at.sql` for the owner to run before deploying, because the deployed service principal doesn't own `kb` and can't `ALTER` it.
- **Complete:** `POST /api/notes/:id/complete` runs in one transaction. It stops the running timer (`ended_at = NOW()`) and sets `completed_at = NOW()`. Completing an already completed note is a no-op that keeps the original date. `updated_at` and embeddings are unchanged.
- **Reopen:** `POST /api/notes/:id/reopen` sets `completed_at = NULL`.
- **Timer on completed notes:** starting a timer on a completed note returns 409 ("Reopen the note to track time"). Manual entries can still be added, edited and deleted, for corrections.
- **Lists:** `GET /api/notes?status=active|completed` (default `active`). New sort `completed` (recently completed), the default in Archive. Search, tag and priority filters work in both views. Tag counts (`GET /api/tags?status=…`) are per view, so a count always matches the list.
- **Main list:** active notes only. Each row has a **Complete** button.
- **Archive view (`/archive`, new nav item):** completed notes only. Each row shows the completion date, total time, and **Reopen** and **Delete** buttons. Delete asks for confirmation first.
- **Note view:** a **Complete** button next to Save. On a completed note, a banner shows "Completed on <date>" with **Reopen** instead. Completing or reopening doesn't discard unsaved edits.
- **Links:** wiki-links and backlinks to completed notes keep working unchanged.
- **Assistant:** retrieval still searches all notes. Excerpts from completed notes are labelled `(from note "X", completed on YYYY-MM-DD)`, and the prompt tells the model to mention it when citing one. Each source also returns `completed_at`, and the Sources list shows a "Completed" badge, so this doesn't depend on the model following instructions.

## Change request checklist

### Backend
- [x] Migration: `completed_at` column in startup schema init (idempotent) and `scripts/migrations/001_notes_completed_at.sql`
- [x] `completed_at` returned by note list and get endpoints
- [x] `status` filter (`active` default / `completed`) and `completed` sort for the note list, and `status` for tag counts
- [x] `POST /api/notes/:id/complete` (stops running timer, idempotent) and `POST /api/notes/:id/reopen`
- [x] Reject timer start on completed notes (409)
- [x] Assistant: completed label in excerpt context, prompt instruction, `completed_at` on sources (unit-tested label)

### Frontend
- [x] Shared live-total helper: finished seconds + running elapsed, ticking every second
- [x] Note view: prominent total in header, time entries owned by the note page, refreshed after every time change
- [x] Notes list: total on every row, live while running
- [x] Notes list: Complete button per row (removes row, shows confirmation with link to Archive)
- [x] Archive page and nav item: completed notes with completion date, total, Reopen, Delete (with confirmation)
- [x] Note view: Complete button, completed banner with Reopen, Start timer disabled while completed
- [x] Assistant: "Completed" badge on cited sources from completed notes

### Docs & verification
- [x] README: features and migration deployment step
- [x] Typecheck, lint, unit tests, build
- [x] Local end-to-end test: migration re-run keeps data, totals (manual + timer + live), complete stops timer, archive, reopen, delete, assistant on archived notes

## Change request 3: Assistant answers from note metadata

**Cause:** The model only received the top-6 retrieved chunks, which hold the note title and Markdown content. Tags, priority, status and time entries are in other tables and never reached the prompt, so "How much time did I spend on notes tagged personal?" got "The notes don't cover it."

**Design**
- On every question, `server/routes/lakebase/metadata.ts` reads the current metadata in one read-only `REPEATABLE READ` transaction, so all numbers share one snapshot and one `NOW()`:
  - **Per note:** title, tags, priority, status (active/completed, with date), tracked seconds = finished entries + `NOW() - started_at` of a running timer, and a running flag. Archived notes are included.
  - **Totals computed in SQL:** overall (each note once, however many tags it has), per status, per priority, per tag, and "(untagged)". Per-note seconds are whole seconds and the totals are sums of those, so the listed numbers always add up exactly.
- The metadata block goes into the model's context next to the retrieved excerpts. **Each note has one number, used in both sections:** notes are numbered 1..n by tracked time (highest first), and excerpts are labelled with their note's number. Each total line lists the numbers of the notes it counts (`counts [1][2][3]`), so the model copies citations instead of working them out. In a first version, excerpts and metadata used separate numbers, and the model cited the wrong notes.
- **System prompt:** the model may answer from the metadata, must use the precomputed totals and never add or estimate times itself, treats "tasks" as notes, and must cite every note it counted. If a needed total isn't precomputed (e.g. a combination of tag and priority), it says so and lists the per-note times instead.
- **Sources:** cited metadata notes are returned as sources like excerpts, with the "Completed" badge.
- **Embeddings:** unchanged. Only title or content changes re-embed a note, and tag, priority, completion and time changes don't. A unit test covers this.
- **Size:** every note is listed on every question. That's fine for a personal knowledge base; very large ones would need a cap or summarisation.

## Change request 3 checklist
- [x] `metadata.ts`: per-note metadata and SQL totals (overall, status, priority, tag, untagged) in one snapshot
- [x] Format the metadata block deterministically (durations formatted in code, no arithmetic) and number notes after the excerpts
- [x] Assistant: metadata in context, updated system prompt, cited metadata notes returned as sources
- [x] Tests: SQL totals against Postgres temp tables (multi-tag note counted once overall, running timer, archived notes, untagged), formatting, and no re-embed on tag-only updates
- [x] Typecheck, lint, tests, build
- [x] Run the three questions end to end and record the answers (see below)

**Recorded answers (local, 2026-12-28):**
1. "How much time did I spend on notes tagged personal?": "You spent 1h 30m 05s on notes tagged #personal", citing Launch Plan, Fix my watch strap and Wash my car.
2. "Which notes are completed?": "None of the notes are completed", with no citations. With a temporary completed note added, it named that note and marked it completed.
3. "Which high priority note took the most time?": Project Firebird, 2s, the only high-priority note. With the temporary completed high-priority note (45m) added, it picked that note and said it was completed.
