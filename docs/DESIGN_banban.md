# Banban — System Design

> **Household Expense Splitting App** — a cross-platform Splitwise clone.
> Architecture, stack & cost design.
>
> _Cross-platform (iOS + Android) · Solo-developer budget · 2026 best practices_
> `v1.0 · 2026-06`

This document is the markdown source of truth for the system design (converted from `DESIGN_banban.pdf`). It is intended to be loaded into Claude's context so design questions can be answered without re-reading the PDF.

---

## 1. Overview — The Problem & What We're Building

### The goal

**Shared-expense pain.** Roommates constantly front money for rent, groceries, utilities and supplies. Tracking who owes whom by memory or spreadsheet is error-prone and awkward.

We build **one shared ledger per household** that auto-splits costs, nudges people to pay, and keeps proof.

**Core capabilities**

- Create a household group; invite members
- Post an expense (rent, food, supplies…) with a receipt photo
- Auto-split equally (or by custom share) across members
- Notify members of what they owe via push
- Record a payment + attach proof (e-transfer screenshot)
- Live running balances — who owes whom, settled up?

### Design principles

- **Write once, ship both** — single cross-platform codebase for iOS & Android; no duplicate native teams.
- **Solo-dev economics** — lean on generous free tiers & flat, predictable pricing. ~$124 year-one fixed cost.
- **Money is sacred** — integer-cents math, ACID transactions, idempotent payments. Never lose a penny.
- **Secure by default** — Row-Level Security isolates each household's data at the database layer.

---

## 2. Architecture — High-Level System Architecture

```mermaid
flowchart TB
    subgraph CLIENT["CLIENT (MOBILE) — React Native + Expo App"]
        UI["UI Layer<br/>Screens, navigation (Expo Router)"]
        STATE["State / Data cache<br/>TanStack Query + offline store"]
        SDK["Supabase client SDK<br/>Auth, queries, realtime subscriptions"]
        DEVICE["Device APIs<br/>Camera / image picker, push token"]
    end

    subgraph BAAS["BACKEND PLATFORM (BaaS) — Supabase"]
        AUTH["Auth (GoTrue)<br/>Email + OAuth, JWT issuing"]
        DB[("PostgreSQL DB<br/>Groups, expenses, splits, payments<br/>+ Row-Level Security")]
        API["Auto REST / Realtime<br/>PostgREST API + WebSocket change feeds"]
        EDGE["Edge Functions<br/>Split math, idempotent payments, fan-out notify"]
    end

    subgraph SUPPORT["SUPPORTING SERVICES"]
        R2["Cloudflare R2<br/>Receipt & payment-proof image object storage"]
        PUSH["Expo Push<br/>Unified APNs + FCM notification delivery"]
        OBS["Sentry / PostHog<br/>Crash + error monitoring & product analytics"]
        DIST["App Store / Play<br/>Distribution via EAS Build & Submit"]
    end

    CLIENT -- HTTPS --> AUTH
    CLIENT -- HTTPS --> API
    CLIENT -- WSS --> API
    API --> DB
    EDGE --> DB
    AUTH --> DB
    EDGE --> R2
    EDGE --> PUSH
    PUSH --> DEVICE
    CLIENT --> OBS
    DIST --> CLIENT
```

---

## 3. Technology Choices — The Stack (2026)

| Layer | Choice | What | Why this |
|-------|--------|------|----------|
| **Frontend** | React Native + Expo (EAS) | One JS/TS codebase → iOS + Android. New Architecture default. Managed camera, image-picker & push modules; cloud builds via EAS. | vs Flutter: JS talent pool is huge, official Plaid SDK, skills reuse on web. |
| **Backend** | Supabase (Postgres BaaS) | Auth + relational DB + auto REST/Realtime + Edge Functions in one. Flat $25/mo Pro; generous free tier. | vs Firebase: real SQL joins & ACID fit expense-splitting data; predictable price. |
| **Storage** | Cloudflare R2 | S3-compatible object store for receipt & proof images. $0.015/GB, 10 GB free. | Zero egress fees — images are read-heavy, so egress is what kills S3/others. |
| **Notify** | Expo Push Notifications | Single API fans out to APNs (iOS) + FCM (Android). Free, auto retry/throttle. | Server SDK handles batching; design for at-least-once delivery (idempotent). |

---

## 4. Frontend — Mobile App Design (React Native + Expo)

### Key libraries

| Library | Role |
|---------|------|
| Expo Router | File-based navigation & deep links |
| TanStack Query | Server-state cache, retries, optimistic UI |
| supabase-js | Auth, queries, realtime subscriptions |
| expo-image-picker | Capture / pick receipt photos |
| expo-notifications | Register push token, handle taps |
| React Hook Form + Zod | Typed, validated expense forms |

### Primary screens

```mermaid
flowchart LR
    G["Groups<br/>list of households,<br/>running totals"]
    D["Group detail<br/>expense feed +<br/>balances tab"]
    A["Add expense<br/>amount, category,<br/>split, receipt"]
    S["Settle up<br/>record payment +<br/>upload proof"]
    G --> D
    D --> A
    D --> S
```

**Offline-first & realtime UX.** TanStack Query caches the ledger locally so the feed opens instantly and tolerates flaky connections; writes queue and sync when back online. Supabase realtime channels push new expenses & payments to every member's screen live — no manual refresh. Optimistic updates make adds feel instant.

---

## 5. Backend — Supabase Building Blocks

- **Authentication** — Email/password + Apple & Google OAuth; the JWT carries the user id RLS keys off. Group invites use single-use, short-TTL, server-validated tokens — never guessable links.
- **PostgreSQL** — The system of record. FK constraints + a `DEFERRABLE` trigger that checks `Σ splits = expense total` make balances correct at the DB layer, not just in app code.
- **Auto REST + Realtime** — PostgREST exposes tables to clients as SELECT-only. Realtime streams changes over WebSockets on RLS-authorized private channels, so one household can't subscribe to another's rows.
- **Edge Functions** — Deno functions own ALL money writes (split calc, idempotent payments, notify fan-out). Client write grants are `REVOKE`d. They run as `service_role` → bypass RLS, so they re-verify membership.
- **File access (R2)** — An Edge Function verifies group membership, then mints short-lived R2 presigned URLs (keys derived server-side → no IDOR). Bytes live in R2; only metadata rows in Postgres.
- **Cron / Scheduler** — Scheduled Edge Functions send "rent due" reminders and weekly "you owe" digests automatically.

**Why a BaaS instead of a hand-rolled server?** A solo developer can't maintain auth, a database, an API layer, realtime sockets, file handling, and DevOps alone. Supabase collapses all of that into one managed platform with a flat, predictable bill — so engineering time goes into product features (splitting logic, receipts, settle-up), not undifferentiated infrastructure. It's standard open-source Postgres underneath, so there is a clean migration path to self-hosting or any cloud later if the app outgrows it.

---

## 6. Database — Data Model (Entity Relationships)

```mermaid
erDiagram
    users {
        uuid id PK
        text email
        text display_name
        text avatar_url
    }
    groups {
        uuid id PK
        text name
        uuid created_by FK
        text currency
    }
    group_members {
        uuid id PK
        uuid group_id FK
        uuid user_id FK
        text role
    }
    expenses {
        uuid id PK
        uuid group_id FK
        uuid paid_by FK
        bigint amount_cents
        text category
        text currency
        text receipt_url
    }
    expense_splits {
        uuid id PK
        uuid expense_id FK
        uuid user_id FK
        bigint share_cents
    }
    payments {
        uuid id PK
        uuid group_id FK
        uuid from_user FK
        uuid to_user FK
        bigint amount_cents
        text status
        text proof_url
        uuid idempotency_key
    }

    users ||--o{ groups : "created_by"
    users ||--o{ group_members : "user_id"
    groups ||--o{ group_members : "group_id"
    groups ||--o{ expenses : "group_id"
    users ||--o{ expenses : "paid_by"
    expenses ||--o{ expense_splits : "expense_id"
    users ||--o{ expense_splits : "user_id"
    groups ||--o{ payments : "group_id"
    users ||--o{ payments : "from_user"
    users ||--o{ payments : "to_user"
```

**Modeling notes**

- `amount_cents` / `share_cents` are **INTEGERS** (minor units) — never floats.
- A `DEFERRABLE` constraint trigger verifies `Σ splits = expense total` at commit — enforced in the DB, not just app code.
- `payments.idempotency_key` is `UNIQUE` (no double-post); `status` (`pending → confirmed`) lets only the payee confirm a settle-up.
- Money rows are soft-deleted + append-only audited; currency is stored per expense (with captured FX) for mixed-currency safety.
- `receipt_url` / `proof_url` hold the R2 object key — image bytes live in R2, not Postgres.

---

## 7. Core Flow — Posting & Splitting an Expense

```mermaid
flowchart LR
    S1["1. Member adds expense<br/>Enters amount, category,<br/>who paid, snaps receipt"]
    S2["2. Receipt → R2<br/>Image uploaded to<br/>Cloudflare R2 via signed URL"]
    S3["3. Edge Function splits<br/>Server computes per-person<br/>share in integer cents"]
    S4["4. Write in transaction<br/>expenses + splits rows<br/>committed atomically (ACID)"]
    S5["5. Realtime broadcast<br/>New expense pushed to<br/>all members' open screens"]
    S6["6. Push notify<br/>'You owe $X for Groceries'<br/>sent via Expo Push"]
    S1 --> S2 --> S3 --> S4 --> S5 --> S6
```

**Even-split math (no lost cents).** `$100.00` dinner ÷ 3 people → `10000 ¢ ÷ 3` = `3334 ¢, 3333 ¢, 3333 ¢` (remainder rotates by expense id — fair over time). `Σ shares = 10000 ¢` = exactly the total. Always reconciles.

**Why a server-side Edge Function?** Client write grants on money tables are `REVOKE`d (SELECT-only); all writes run only inside Edge Functions, so a tampered client can't bypass split logic or fabricate balances. The whole insert (expense + every split row) is one ACID transaction — it fully commits or fully rolls back, so a half-recorded expense is impossible.

---

## 8. Core Flow — Settling Up (Payment + Proof of Payment)

```mermaid
sequenceDiagram
    participant App as Member App
    participant R2 as Cloudflare R2
    participant BE as Supabase Backend
    participant Payee

    App->>App: 1. Tap 'Settle up', pick amount
    App->>App: 2. Attach e-transfer screenshot as proof
    App->>R2: 3. Proof image uploaded via signed URL
    App->>BE: 4. POST payment with idempotency key (UUID)
    BE->>BE: 5. Unique-key check → insert payment as PENDING
    BE->>Payee: 6. Push notification
    Payee->>BE: CONFIRM → payment counts + view proof
```

**Idempotency key + `UNIQUE` constraint** stops double-posts. Payments are created by `from_user` only and start `PENDING` — only the payee's confirmation moves balances. No unilateral "I paid you".

---

## 9. Notifications — Push Notification Architecture

```mermaid
flowchart TB
    TRIGGER["TRIGGER<br/>Supabase Edge Function or scheduled cron:<br/>• new expense<br/>• payment received<br/>• rent-due reminder"]
    EXPO["Expo Push Service<br/>One API call with device tokens.<br/>Batches, throttles & retries automatically."]
    APNS["APNs<br/>Apple devices"]
    FCM["FCM<br/>Android devices"]
    IPHONE["iPhone"]
    ANDROID["Android"]

    TRIGGER --> EXPO
    EXPO --> APNS
    EXPO --> FCM
    APNS --> IPHONE
    FCM --> ANDROID
```

**Why Expo Push over wiring APNs + FCM by hand.** Expo gives one unified endpoint and SDK that abstracts both Apple (APNs) and Google (FCM) — the app registers a single Expo push token and the server sends one payload. It's free, handles batching/throttling/retries, and the official server SDK reports invalid tokens so we can prune them. Because delivery is at-least-once, notification handlers are idempotent and the in-app balance (from Postgres) is always the source of truth — a duplicate buzz never double-counts.

---

## 10. Best Practices — Security & Financial Correctness

- **Row-Level Security (RLS)** — Every table is default-deny; a policy grants access only to group members (`EXISTS` on `group_members` keyed to `auth.uid()`). Money tables are SELECT-only for clients — all writes go through Edge Functions. Isolation lives in the DB.
- **Auth & JWT** — Supabase issues a signed JWT carrying the user id; PostgREST + RLS scope reads automatically. OAuth (Apple/Google) for low-friction sign-in. In-app account deletion is supported (an App Store requirement).
- **Signed URLs for files** — Receipts & proofs are never public. An Edge Function checks membership, then mints short-lived R2 presigned URLs (no client-supplied keys → no IDOR). EXIF/geo stripped on upload; defined retention for financial PII.
- **Money as integer cents** — All amounts stored & computed as integer minor units; floating point is banned for money. Balances are DERIVED by SUM aggregation — never a stored mutable column — so they can't drift.
- **Idempotent payments** — Every money write carries a client UUID idempotency key; a `UNIQUE` constraint + replay logic give exactly-once recording. Payments are created by `from_user` only and require payee confirmation before affecting balances.
- **ACID transactions** — Expense + its split rows commit together or not at all (one transaction). A `DEFERRABLE` trigger verifies `Σ splits = total` at commit. No partial expense, no orphaned splits, balances never drift.

---

## 11. Economics — Cost Breakdown (Solo Budget)

### One-time / annual fixed costs

| Item | Note | Cost |
|------|------|------|
| Apple Developer Program | Required for App Store + TestFlight | $99 / year |
| Google Play Console | Lifetime developer account | $25 one-time |
| Domain (optional) | For deep links / marketing site | ~$12 / year |
| **Year-one fixed total** | | **≈ $124** |

### Monthly running costs (by stage)

| Stage | Cost | Notes |
|-------|------|-------|
| **MVP / Beta** | $0 / mo | Free tiers: Supabase Free, R2 10 GB, Expo Push, Sentry/PostHog. Heads-up: free EAS caps cloud builds/mo & metered OTA — heavy iteration may need EAS paid. |
| **Early growth** | ~$25–45 / mo | Supabase Pro ($25) past free DB/MAU limits & for always-on + PITR backups (money data!). R2 ~free; budget EAS paid (~$19+) if building often. |
| **Scaling up** | $25–60 / mo | Supabase Pro + R2 storage/ops + usage overages (incl. Supabase egress) + EAS. Costs grow gradually & predictably with users. |

---

## 12. Deployment — Shipping Without a Mac (EAS in the Cloud)

The challenge: building an iOS app normally requires macOS + Xcode. The solution: **Expo Application Services (EAS)** runs the build on Expo's cloud Macs.

```mermaid
flowchart LR
    subgraph YOU["YOUR MACHINE (Windows or Linux)"]
        CODE["Write code<br/>React Native + JS/TS"]
        CLI["eas-cli<br/>one command-line tool"]
        PUSH["git push<br/>trigger cloud builds"]
    end

    subgraph CLOUD["EAS CLOUD (Expo's hosted macOS + Linux runners)"]
        BUILD["EAS Build<br/>Fresh cloud Mac (Xcode) builds iOS;<br/>Linux builds Android"]
        CRED["Managed credentials<br/>Auto-creates & stores Apple<br/>certs & profiles"]
        SUBMIT["EAS Submit<br/>Uploads .ipa & .aab to the stores"]
    end

    subgraph STORES["STORES (all via web browser)"]
        APPSTORE["App Store + TestFlight"]
        PLAY["Play Store / Play Console"]
    end

    subgraph USERS["USERS"]
        PHONES["iPhone & Android phones"]
    end

    CODE --> CLI --> PUSH --> BUILD
    BUILD --> CRED
    BUILD --> SUBMIT
    SUBMIT --> APPSTORE
    SUBMIT --> PLAY
    APPSTORE --> PHONES
    PLAY --> PHONES
```

**Bottom line.** You never touch a physical Mac. EAS rents one in the cloud per build, signs the app for you, and submits it. Everything Apple-side (App Store Connect, TestFlight, review) is done in a web browser from any OS.

---

## 13. Deployment — iOS → Apple App Store (from Windows/Linux)

```mermaid
flowchart LR
    I1["1. Enroll Apple Dev<br/>Pay $99/yr, once,<br/>in a web browser"]
    I2["2. eas build --platform ios<br/>Cloud Mac compiles app &<br/>auto-generates signing certs → .ipa"]
    I3["3. eas submit --platform ios<br/>Uploads .ipa to App Store Connect<br/>(replaces Mac-only Transporter)"]
    I4["4. TestFlight beta<br/>Invite testers in the web UI —<br/>up to 10,000 external"]
    I5["5. Submit for review<br/>Fill listing & submit in browser.<br/>Apple reviews, then goes live"]
    I1 --> I2 --> I3 --> I4 --> I5
```

**The only macOS that ever runs is Expo's.** Apple's toolchain (Xcode, code signing, the Transporter uploader) is Mac-only — but it all runs on Expo's rented cloud Mac, not your computer. In 2026 there is no step in shipping a standard Expo app to the App Store that forces you to own or use a physical Mac.

**What you do need**

- $99/year Apple Developer Program membership
- An App Store Connect API key (EAS can create it)
- App icon, screenshots & a privacy policy URL
- Patience for review (typically hours to ~a day)

---

## 14. Deployment — Android → Google Play + OTA Updates

```mermaid
flowchart TB
    A1["1. Register Play Console<br/>$25 one-time (lifetime account)"]
    A2["2. eas build --platform android<br/>Cloud Linux runner produces an .aab<br/>(now required, not APK)"]
    A3["3. Play App Signing<br/>Google securely manages your<br/>signing key (recommended default)"]
    A4["4. Closed test: 12 testers / 14 days<br/>New personal accounts must run a<br/>closed test with ≥12 opted-in testers"]
    A5["5. eas submit → Production<br/>EAS uploads the .aab;<br/>promote to production & publish"]
    A1 --> A2 --> A3 --> A4 --> A5
```

> Line up 12+ testers ~2 weeks before launch — it's the only real scheduling hurdle (logistics, not cost).

### EAS Update — over-the-air fixes

- **Push fixes in minutes, skip review.** For JavaScript / styling / image changes, run `eas update` to deliver the fix directly to installed apps — no store resubmission, no review wait. Perfect for hotfixing a split-calculation bug or tweaking copy.
- **What still needs a full rebuild.** Native code, new device permissions, or an Expo SDK upgrade need a new binary (`eas build` + `submit`). Runtime versions keep OTA updates matched to the right build.

**One toolchain, three commands**

```
eas build   →  compile in cloud
eas submit  →  upload to stores
eas update  →  ship JS fixes instantly
```

---

## 15. Wrap-Up — Delivery Roadmap & Summary

```mermaid
flowchart LR
    P1["PHASE 1 — Foundation<br/>Auth, create/join group,<br/>post expense, even split,<br/>running balances"]
    P2["PHASE 2 — Receipts & Pay<br/>R2 image upload, receipt attach,<br/>settle-up with proof, idempotency"]
    P3["PHASE 3 — Notify & Polish<br/>Expo push, realtime feed,<br/>reminders, custom splits, offline cache"]
    P4["PHASE 4 — Launch<br/>Closed test (12 testers, 14 days),<br/>store assets, EAS submit to both stores"]
    P1 --> P2 --> P3 --> P4
```

**The stack, in one line:**
`React Native + Expo → Supabase (Postgres · Auth · RLS · Edge Functions) → Cloudflare R2 → Expo Push`

One codebase ships to both stores · relational data keeps money correct · zero-egress image storage · free unified push. Starts at $0/mo, scales to ~$25 — engineering effort stays on product, not infrastructure.

---

## 16. Roadmap — Development Timeline (MVP First, Then Milestones)

```mermaid
gantt
    title Banban Development Timeline (~16 weeks, solo & part-time)
    dateFormat X
    axisFormat %s

    section M0 (Wk 1-2)
    Setup & Foundations           :m0, 0, 2
    section M1 (Wk 3-6) ★MVP
    MVP — Core Ledger             :m1, 2, 4
    section M2 (Wk 7-9)
    Receipts & Settle-Up          :m2, 6, 3
    section M3 (Wk 10-12)
    Notify & Realtime             :m3, 9, 3
    section M4 (Wk 13-16)
    Harden & Launch               :m4, 12, 4
```

| Milestone | Weeks | Focus |
|-----------|-------|-------|
| **M0** | 1–2 | **Setup & Foundations** — Repo, Expo + Supabase scaffold, schema + RLS, auth, EAS/CI pipeline. |
| **M1 ★MVP** | 3–6 | **MVP — Core Ledger** — Create/join group, post expense, server even-split, derived balances. Dogfood via TestFlight internal. |
| **M2** | 7–9 | **Receipts & Settle-Up** — R2 presigned uploads, receipt attach, settle-up (`PENDING → payee confirm`), idempotent payments. |
| **M3** | 10–12 | **Notify & Realtime** — Expo push, realtime feed, reminders, custom splits, offline cache. |
| **M4** | 13–16 | **Harden & Launch** — Security/RLS audit, sum trigger, account deletion, PITR backups, closed test (12/14), store submit. |

**MVP-first, milestone-driven.** Ship a usable MVP by ~Week 6, then layer one milestone at a time — each ends in a shippable build (EAS Update / TestFlight). ≈ 16 weeks (~4 months) solo & part-time; each milestone is a demoable increment, not a big-bang launch; re-order or compress M2–M4 once real users validate the core ledger.
