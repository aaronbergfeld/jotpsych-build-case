// The 40 synthetic demo patients (no real PHI). Shared by the seed, the search golden set
// (patient ids pt_001..pt_040) and the blind-index attack simulation (evals/attack/sim.ts).
import type { PatientIdentity } from "../src/lib/blind-index";

// [first, last, preferred, dob]. Near-duplicates on purpose: typos must still pick the right one.
export const PEOPLE: [string, string, string | null, string][] = [
  ["Maya", "Thompson", null, "1991-04-12"],
  ["Maia", "Patel", null, "1987-09-30"],
  ["Elizabeth", "Chen", "Liz", "1979-02-03"],
  ["Elisabeth", "Cheng", null, "2001-11-21"],
  ["Katherine", "O'Brien", "Kate", "1985-06-17"],
  ["Kathy", "Brennan", null, "1962-01-09"],
  ["Alejandro", "Gutiérrez", "Alex", "1994-08-25"],
  ["Alexandra", "Gutierrez-Ruiz", "Sasha", "1998-03-14"],
  ["John", "Smith", null, "1970-12-01"],
  ["Jon", "Smyth", null, "1983-05-05"],
  ["Johnathan", "Smithers", "Jack", "1990-07-19"],
  ["Robert", "Johnson", "Bobby", "1958-10-10"],
  ["Roberta", "Johansson", null, "1976-04-28"],
  ["William", "Nguyen", "Will", "1999-01-31"],
  ["Wilhelmina", "Ng", "Mina", "1988-12-12"],
  ["Siobhan", "Murphy", null, "1993-02-14"],
  ["Chloé", "Dubois", null, "2000-06-06"],
  ["Zoë", "Martínez", null, "1996-09-09"],
  ["Marcus", "Williams", null, "1981-03-03"],
  ["Marcos", "Williamson", null, "1974-11-11"],
  ["Priya", "Raman", null, "1992-05-22"],
  ["Priyanka", "Ramanathan", null, "1989-08-08"],
  ["Daniel", "Kim", "Danny", "1986-10-02"],
  ["Danielle", "Kimball", null, "1995-07-07"],
  ["Theodore", "Brooks", "Teddy", "1968-01-20"],
  ["Thomas", "Brookes", "Tom", "1973-06-29"],
  ["Aaliyah", "Jackson", null, "2002-04-04"],
  ["Jacqueline", "Jacobs", "Jackie", "1964-09-15"],
  ["Mohammed", "Al-Sayed", "Mo", "1990-12-24"],
  ["Fatima", "Hassan", null, "1997-03-18"],
  ["Samuel", "Ortiz", "Sam", "1984-02-27"],
  ["Samantha", "Ortega", "Sam", "1991-10-13"],
  ["Grace", "Lindqvist", null, "1977-05-30"],
  ["Benjamin", "Adeyemi", "Ben", "1982-08-21"],
  ["Olivia", "Bennett", "Liv", "1999-11-02"],
  ["Noah", "Feldman", null, "1966-07-24"],
  ["Isabella", "Rossi", "Bella", "1993-01-16"],
  ["Ethan", "Park", null, "1980-04-09"],
  ["Hannah", "Schwartz", null, "1971-12-19"],
  ["Lucas", "Moreau", null, "1987-02-11"],
];

export const SEED_PATIENTS = PEOPLE.map(([firstName, lastName, preferredName, dob], i) => ({
  id: `pt_${String(i + 1).padStart(3, "0")}`,
  identity: { firstName, lastName, preferredName, mrn: String(4821000 + (i + 1) * 137) } as PatientIdentity,
  dob,
}));
