// Seeded demo identities (db/seed.ts). Real auth is out of scope; the UI switches between these.

export const PRACTICES = {
  established: { id: "pr_lakeside", name: "Lakeside Behavioral Health", state: "Established practice" },
  trialer: { id: "pr_northside", name: "Northside Counseling", state: "Trialer" },
} as const;

export const CLINICIANS = [
  { id: "cl_rivera", practiceId: PRACTICES.established.id, name: "Dr. Ana Rivera", role: "psychiatrist" },
  { id: "cl_lee", practiceId: PRACTICES.established.id, name: "Jamie Lee, LCSW", role: "therapist" },
  { id: "cl_owens", practiceId: PRACTICES.established.id, name: "Pat Owens", role: "admin" },
  { id: "cl_hale", practiceId: PRACTICES.trialer.id, name: "Dr. Morgan Hale", role: "therapist" },
] as const;

export type DemoClinician = (typeof CLINICIANS)[number];

export const DEFAULT_CLINICIAN: DemoClinician = CLINICIANS[0];

/** Seeded "recently opened" charts (db/seed.ts); the demo reset restores them. [clinician, patient, how long ago]. */
export const DEMO_RECENTS: readonly [clinicianId: string, patientId: string, ago: string][] = [
  ["cl_rivera", "pt_005", "2 hours"],
  ["cl_rivera", "pt_012", "1 day"],
  ["cl_rivera", "pt_031", "3 days"],
  ["cl_rivera", "pt_020", "9 days"],
];
