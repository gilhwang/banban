# Banban

Cross-platform (iOS + Android) household expense-splitting app — a Splitwise clone.
Stack: React Native + Expo → Supabase (Postgres · Auth · RLS · Edge Functions) → Cloudflare R2 → Expo Push.

## Response style

When answering a question, always state the final conclusion/statement in the first sentence. Then follow up with descriptions, keeping them concise. Where possible, explain visually with flow charts and diagrams alongside the description.

## Progress reports

Whenever a Milestone or Phase is completed, update the progress report under `docs/progress_report/` (one file per milestone, e.g. `PROGRESS_REPORT_m1.md`) to reflect the work done. Concisely summarizee the outcome. If there were any problems encountered, briefly summarize what the problem is and the solution. List the added/modified/deleted files.

## Project context docs

For architecture, data model, or design decisions, check `docs/DESIGN_banban.md`. For what's done/in-progress per milestone, check the latest `docs/progress_report/PROGRESS_REPORT_m*.md`. For outstanding or planned work not yet scheduled into a milestone, check `docs/TODO.md`. Read only the relevant section (grep/offset) rather than the whole file unless a broad understanding is actually needed.
