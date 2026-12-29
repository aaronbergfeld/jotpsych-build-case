import type { RegistryEntrySeed } from "@/lib/registry";

/**
 * Hand-written registry: the pages and actions of the JotPsych slice the Home bar can open.
 * Aliases are the words clinicians use for each one ("insurance" for payer settings).
 * Every alias here is hand-written ({generated: false} when stored); Slice 6's offline alias
 * generator adds {generated: true} ones, which re-seeding never removes.
 *
 * Gates use the seeded permissions in db/seed.ts:
 *   clinical = view_patients, edit_patients, record_session, send_forms, schedule
 *   cl_rivera (psychiatrist): clinical + prescribe, order_labs, billing_view; flag labs_beta
 *   cl_lee (therapist):       clinical
 *   cl_owens (admin):         view_patients, schedule, billing_view, billing_edit, manage_practice
 *   cl_hale (therapist, trial practice): clinical + prescribe, billing_view, billing_edit, manage_practice
 * Plans: Lakeside = pro, Northside = trial. Nobody is on enterprise.
 *
 * Keep text ASCII: SQL-side normalization (bar_normalize) does not strip accents.
 * Keys are stable identifiers: Try next (Slice 3) and Ask (Slice 5) refer to actions by key.
 */
export const REGISTRY_SEED: RegistryEntrySeed[] = [
  // ---------- Pages ----------
  {
    key: "patients",
    kind: "page",
    label: "Patients",
    description: "All patients in the practice",
    aliases: ["patient list", "clients", "client list", "caseload", "roster", "charts"],
    gate: { permission: "view_patients" },
  },
  {
    key: "schedule",
    kind: "page",
    label: "Schedule",
    description: "Calendar of appointments",
    aliases: ["calendar", "appointments", "agenda", "my day", "today"],
    gate: { permission: "schedule" },
  },
  {
    key: "notes",
    kind: "page",
    label: "Notes",
    description: "Session notes to review and sign",
    aliases: ["progress notes", "documentation", "unsigned notes", "drafts", "note inbox"],
    gate: { permission: "record_session" },
  },
  {
    key: "templates",
    kind: "page",
    label: "Templates",
    description: "Note templates and sections",
    aliases: ["note templates", "note format", "soap template", "dap template", "custom sections"],
    gate: { permission: "record_session" },
  },
  {
    key: "recordings",
    kind: "page",
    label: "Session recordings",
    description: "Audio from recorded sessions",
    aliases: ["audio", "recordings", "transcripts", "dictations"],
    gate: { permission: "record_session" },
  },
  {
    key: "forms_library",
    kind: "page",
    label: "Forms library",
    description: "Questionnaires and intake forms you can send",
    aliases: ["questionnaires", "measures", "phq 9", "gad 7", "intake forms", "assessments", "screeners"],
    gate: { permission: "send_forms" },
  },
  {
    key: "treatment_plans",
    kind: "page",
    label: "Treatment plans",
    description: "Goals and objectives per patient",
    aliases: ["tx plan", "goals", "care plan", "objectives"],
    gate: { permission: "record_session" },
  },
  {
    key: "prescriptions",
    kind: "page",
    label: "Prescriptions",
    description: "Medication history and e-prescribing",
    aliases: ["eprescribing", "erx", "meds", "medications", "refills", "rx"],
    gate: { permission: "prescribe" },
  },
  {
    key: "lab_orders",
    kind: "page",
    label: "Lab orders",
    description: "Order and review labs (beta)",
    aliases: ["labs", "lab results", "bloodwork", "lithium level"],
    gate: { permission: "order_labs", flag: "labs_beta" },
  },
  {
    key: "billing",
    kind: "page",
    label: "Billing",
    description: "Claims, superbills and payments",
    aliases: ["claims", "superbills", "invoices", "payments", "cpt codes", "revenue"],
    gate: { permission: "billing_view" },
  },
  {
    key: "payer_settings",
    kind: "page",
    label: "Payer settings",
    description: "Insurance payers, fee schedules and clearinghouse",
    aliases: ["insurance", "insurance settings", "payers", "fee schedule", "clearinghouse", "in network", "credentialing"],
    gate: { permission: "billing_edit" },
  },
  {
    key: "team",
    kind: "page",
    label: "Team members",
    description: "Clinicians and staff, roles and permissions",
    aliases: ["staff", "users", "colleagues", "roles", "permissions", "providers"],
    gate: { permission: "manage_practice" },
  },
  {
    key: "practice_settings",
    kind: "page",
    label: "Practice settings",
    description: "Practice name, locations, NPI and time zone",
    aliases: ["clinic settings", "locations", "npi", "office", "organization"],
    gate: { permission: "manage_practice" },
  },
  {
    key: "subscription",
    kind: "page",
    label: "Plan and subscription",
    description: "Your JotPsych plan, seats and invoices",
    aliases: ["upgrade", "pricing", "my plan", "seats", "trial", "credit card"],
    gate: { permission: "manage_practice" },
  },
  {
    key: "integrations",
    kind: "page",
    label: "Integrations",
    description: "Connect your EHR and calendar",
    aliases: ["ehr", "ehr sync", "simplepractice", "therapynotes", "calendar sync", "connect"],
    gate: { permission: "manage_practice", plan: "pro" },
  },
  {
    key: "analytics",
    kind: "page",
    label: "Practice analytics",
    description: "Visits, documentation time and no-show rates",
    aliases: ["reports", "stats", "dashboard", "metrics", "no shows"],
    gate: { plan: "pro" },
  },
  {
    key: "audit_log",
    kind: "page",
    label: "Audit log",
    description: "Who viewed or changed what (Enterprise)",
    aliases: ["access log", "hipaa log", "activity log", "compliance"],
    gate: { permission: "manage_practice", plan: "enterprise" },
  },
  {
    key: "profile",
    kind: "page",
    label: "My profile",
    description: "Your name, credentials and signature",
    aliases: ["account", "signature", "credentials", "my settings", "password"],
    gate: {},
  },
  {
    key: "note_preferences",
    kind: "page",
    label: "Note preferences",
    description: "Default note style, length and voice",
    aliases: ["writing style", "note length", "pronouns", "first person", "documentation settings"],
    gate: { permission: "record_session" },
  },
  {
    key: "help",
    kind: "page",
    label: "Help center",
    description: "Guides, videos and support",
    aliases: ["support", "how to", "tutorial", "faq", "contact support", "guide"],
    gate: {},
  },

  // ---------- Actions ----------
  {
    key: "create_patient",
    kind: "action",
    label: "Create patient",
    description: "Add a new patient chart",
    aliases: ["new patient", "add patient", "add client", "new client", "intake new patient"],
    gate: { permission: "edit_patients" },
  },
  {
    key: "record_session",
    kind: "action",
    label: "Record session",
    description: "Start recording a visit for a note",
    aliases: ["start recording", "record", "new note", "start session", "dictate", "scribe"],
    gate: { permission: "record_session" },
  },
  {
    key: "send_form",
    kind: "action",
    label: "Send form",
    description: "Send a questionnaire or intake form to a patient",
    aliases: ["send questionnaire", "send phq 9", "send gad 7", "send intake", "send assessment", "send measure"],
    gate: { permission: "send_forms" },
  },
  {
    key: "schedule_appointment",
    kind: "action",
    label: "Schedule appointment",
    description: "Book a visit on the calendar",
    aliases: ["book appointment", "new appointment", "add appointment", "book session", "follow up"],
    gate: { permission: "schedule" },
  },
  {
    key: "upload_prior_notes",
    kind: "action",
    label: "Upload prior notes",
    description: "Import past notes so Jot knows the history",
    aliases: ["import notes", "upload records", "previous notes", "outside records", "upload pdf"],
    gate: { permission: "edit_patients" },
  },
  {
    key: "create_template",
    kind: "action",
    label: "Create template",
    description: "Build a new note template",
    aliases: ["new template", "custom template", "make template", "build template"],
    gate: { permission: "record_session" },
  },
  {
    key: "invite_team_member",
    kind: "action",
    label: "Invite team member",
    description: "Add a clinician or staff member to the practice",
    aliases: ["add user", "invite colleague", "add clinician", "add staff", "new user"],
    gate: { permission: "manage_practice" },
  },
  {
    key: "write_prescription",
    kind: "action",
    label: "Write prescription",
    description: "Start an e-prescription",
    aliases: ["prescribe", "new rx", "refill", "send rx", "erx"],
    gate: { permission: "prescribe" },
  },
  {
    key: "order_lab",
    kind: "action",
    label: "Order lab",
    description: "Order a lab test (beta)",
    aliases: ["order labs", "order bloodwork", "lab order", "order lithium level"],
    gate: { permission: "order_labs", flag: "labs_beta" },
  },
  {
    key: "create_claim",
    kind: "action",
    label: "Create claim",
    description: "Bill a visit to insurance",
    aliases: ["submit claim", "bill insurance", "create superbill", "new claim"],
    gate: { permission: "billing_edit" },
  },
  {
    key: "connect_ehr",
    kind: "action",
    label: "Connect EHR",
    description: "Sync notes to your EHR",
    aliases: ["sync ehr", "connect simplepractice", "connect therapynotes", "ehr integration"],
    gate: { permission: "manage_practice", plan: "pro" },
  },
];
