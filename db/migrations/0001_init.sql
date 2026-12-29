-- Whole V1 Home bar data model (PRD #1). Slice 1 uses practices, clinicians, patients,
-- appointments, patient_grams, recents. The rest are defined now so later slices don't collide.

create table practices (
  id          text primary key,
  name        text not null,
  -- Plan entitlement, one kind of Gate: trial < pro < enterprise.
  plan        text not null check (plan in ('trial', 'pro', 'enterprise')),
  -- Practice-wide feature flags (Gate).
  flags       text[] not null default '{}',
  timezone    text not null default 'America/New_York',
  created_at  timestamptz not null default now()
);

create table clinicians (
  id           text primary key,
  practice_id  text not null references practices(id) on delete cascade,
  name         text not null,
  role         text not null check (role in ('psychiatrist', 'therapist', 'admin')),
  -- Role permissions (Gate), e.g. view_patients, prescribe, send_forms, billing.
  permissions  text[] not null default '{}',
  -- Per-clinician feature flags (Gate); effective flags = practice.flags + clinician.flags.
  flags        text[] not null default '{}',
  created_at   timestamptz not null default now()
);
create index clinicians_practice_idx on clinicians (practice_id);

-- Display fields live only in `enc` (AES-256-GCM JSON: firstName, lastName, preferredName,
-- mrn, dob). Search goes through patient_grams, which holds only keyed hashes.
create table patients (
  id           text primary key,
  practice_id  text not null references practices(id) on delete cascade,
  enc          text not null,
  -- Trigram count per indexed field ({"name": 13, "preferred": 9, "mrn": 8}); ranker precision.
  gram_counts  jsonb not null default '{}',
  created_at   timestamptz not null default now()
);
create index patients_practice_idx on patients (practice_id);

-- Blind index (ADR 0001): one row per (patient, field, gram). gram = HMAC, never plaintext.
create table patient_grams (
  practice_id  text not null references practices(id) on delete cascade,
  patient_id   text not null references patients(id) on delete cascade,
  field        text not null check (field in ('name', 'preferred', 'mrn')),
  kind         text not null check (kind in ('tri', 'word', 'full')),
  gram         text not null,
  primary key (practice_id, gram, patient_id, field)
);
create index patient_grams_patient_idx on patient_grams (patient_id);

create table appointments (
  id            text primary key,
  practice_id   text not null references practices(id) on delete cascade,
  patient_id    text not null references patients(id) on delete cascade,
  clinician_id  text not null references clinicians(id) on delete cascade,
  starts_at     timestamptz not null,
  duration_min  int not null default 50,
  visit_type    text not null default 'Follow-up'
);
create index appointments_clinician_day_idx on appointments (clinician_id, starts_at);
create index appointments_patient_idx on appointments (patient_id);

-- Recently opened patients/pages per clinician (Recent in the empty bar; recent boost in the ranker).
create table recents (
  clinician_id    text not null references clinicians(id) on delete cascade,
  kind            text not null check (kind in ('patient', 'page', 'action')),
  ref_id          text not null,
  last_opened_at  timestamptz not null default now(),
  open_count      int not null default 1,
  primary key (clinician_id, kind, ref_id)
);

-- Pages and actions (Slice 2). Not PHI. aliases: [{"text": "insurance", "generated": false}].
-- Gate columns: null = no requirement.
create table registry_entries (
  id               text primary key,
  kind             text not null check (kind in ('page', 'action')),
  key              text not null unique,
  label            text not null,
  description      text,
  href             text,
  aliases          jsonb not null default '[]',
  gate_permission  text,
  gate_plan        text check (gate_plan in ('trial', 'pro', 'enterprise')),
  gate_flag        text,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now()
);

-- Actions a clinician has run (Try next drops these; Slice 3).
create table clinician_action_history (
  clinician_id  text not null references clinicians(id) on delete cascade,
  action_key    text not null,
  first_run_at  timestamptz not null default now(),
  last_run_at   timestamptz not null default now(),
  run_count     int not null default 1,
  primary key (clinician_id, action_key)
);

-- Append-only event log (Slice 4). Raw query text is never stored.
create table events (
  id            bigint generated always as identity primary key,
  name          text not null,
  variant       text,
  practice_id   text references practices(id) on delete cascade,
  clinician_id  text references clinicians(id) on delete cascade,
  query_hash    text,
  query_norm    text,
  result_kind   text,
  result_id     text,
  props         jsonb not null default '{}',
  created_at    timestamptz not null default now()
);
create index events_name_created_idx on events (name, created_at);
