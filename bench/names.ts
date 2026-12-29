// Synthetic name generator for the scale benchmark. No real PHI: names are drawn from public
// lists of common US first names and surnames (frequency order, roughly Census/SSA) with a
// Zipf-like weight, plus a long tail of generated names so a 100k practice has the mix of
// very common ("Maria Garcia", "Michael Smith") and one-off names a real practice has.

/** Deterministic PRNG (mulberry32) so every run builds the same practice. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SURNAMES = `Smith Johnson Williams Brown Jones Garcia Miller Davis Rodriguez Martinez Hernandez Lopez Gonzalez
Wilson Anderson Thomas Taylor Moore Jackson Martin Lee Perez Thompson White Harris Sanchez Clark Ramirez Lewis
Robinson Walker Young Allen King Wright Scott Torres Nguyen Hill Flores Green Adams Nelson Baker Hall Rivera
Campbell Mitchell Carter Roberts Gomez Phillips Evans Turner Diaz Parker Cruz Edwards Collins Reyes Stewart
Morris Morales Murphy Cook Rogers Gutierrez Ortiz Morgan Cooper Peterson Bailey Reed Kelly Howard Ramos Kim Cox
Ward Richardson Watson Brooks Chavez Wood James Bennett Gray Mendoza Ruiz Hughes Price Alvarez Castillo Sanders
Patel Myers Long Ross Foster Jimenez Powell Jenkins Perry Russell Sullivan Bell Coleman Butler Henderson Barnes
Gonzales Fisher Vasquez Simmons Romero Jordan Patterson Alexander Hamilton Graham Reynolds Griffin Wallace
Moreno West Cole Hayes Bryant Herrera Gibson Ellis Tran Medina Aguilar Stevens Murray Ford Castro Marshall Owens
Harrison Fernandez McDonald Woods Washington Kennedy Wells Vargas Henry Chen Freeman Webb Tucker Guzman Burns
Crawford Olson Simpson Porter Hunter Gordon Mendez Silva Shaw Snyder Mason Dixon Munoz Hunt Hicks Holmes Palmer
Wagner Black Robertson Boyd Rose Stone Salazar Fox Warren Mills Meyer Rice Schmidt Garza Daniels Ferguson Nichols
Stephens Soto Weaver Ryan Gardner Payne Grant Dunn Kelley Spencer Hawkins Arnold Pierce Vazquez Hansen Peters
Santos Hart Bradley Knight Elliott Cunningham Duncan Armstrong Hudson Carroll Lane Riley Andrews Alvarado Ray
Delgado Berry Perkins Hoffman Johnston Matthews Pena Richards Contreras Willis Carpenter Lawrence Sandoval Guerrero
George Chapman Rios Estrada Ortega Watkins Greene Nunez Wheeler Valdez Harper Burke Larson Santiago Maldonado
Morrison Franklin Carlson Austin Dominguez Carr Lawson Jacobs OBrien Lynch Singh Vega Bishop Montgomery Oliver
Jensen Harvey Williamson Gilbert Dean Sims Espinoza Howell Li Wong Reid Hanson Le McCoy Garrett Burton Fuller
Wang Weber Welch Rojas Lucas Marquez Fields Park Yang Little Banks Padilla Day Walsh Bowman Schultz Luna Fowler
Mejia Davidson Acosta Brewer May Holland Juarez Newman Pearson Curtis Cortez Douglas Schneider Joseph Barrett
Navarro Figueroa Keller Avila Wade Molina Stanley Hopkins Campos Barnett Bates Chambers Caldwell Beck Lambert
Miranda Byrd Craig Ayala Lowe Frazier Powers Neal Leonard Gregory Carrillo Sutton Fleming Rhodes Shelton
Schwartz Norris Jennings Watts Duran Walters Cohen McDaniel Moran Parks Steele Vaughn Becker Holt Deleon Barker
Terry Hale Leon Hail Benson Haynes Horton Miles Lyons Pham Graves Bush Thornton Wolfe Warner Cabrera McKinney
Mann Zimmerman Dawson Lara Fletcher Page McCarthy Love Robles Cervantes Solis Erickson Reeves Chang Klein
Salinas Fuentes Baldwin Daniel Simon Velasquez Hardy Higgins Aguirre Lin Cummings Chandler Sharp Barber Bowen
Ochoa Dennis Robbins Liu Ramsey Francis Griffith Paul Blair OConnor Cardenas Pacheco Cross Calderon Quinn Moss
Swanson Chan Rivas Khan Rodgers Serrano Fitzgerald Rosales Stevenson Christensen Manning Gill Curry McLaughlin
Harmon McGee Gross Doyle Garner Newton Burgess Reese Walton Blake Trujillo Adkins Brady Goodman Roman Webster
Goodwin Fischer Huang Potter Delacruz Montoya Todd Wu Hines Mullins Castaneda Malone Cannon Tate Mack Sherman
Hubbard Hodges Zhang Guerra Wolf Valencia Saunders Franco Rowe Gallagher Farmer Hammond Hampton Townsend Ingram
Wise Gallegos Clarke Barton Schroeder Maxwell Waters Logan Camacho Strickland Norman Person Colon Parsons Frank
Harrington Glover Osborne Buchanan Casey Floyd Patton Ibarra Ball Tyler Suarez Bowers Orozco Salas Cobb Gibbs
Andrade Bauer Conner Moody Escobar McGuire Lloyd Mueller Hartman French Kramer McBride Pope Lindsey Velazquez
Norton McCormick Sparks Flynn Yates Hogan Marsh Macias Villanueva Zamora Pratt Stokes Owen Ballard Lang Brock
Villarreal Charles Drake Barrera Cain Patrick Pineda Burnett Mercado Santana Shepherd Bautista Ali Shaffer Lamb
Trevino McKenzie Hess Beil Olsen Cochran Morton Nash Wilkins Petersen Briggs Shah Roth Nicholson Holloway Lozano
Rangel Flowers Hoover Short Arias Mora Valenzuela Bryan Meyers Weiss Underwood Bass Greer Summers Houston Carson
Morrow Clayton Whitaker Decker Yoder Collier Zuniga Carey Wilcox Melendez Poole Roberson Larsen Conley Davenport
Copeland Massey Lam Huff Rocha Cameron Jefferson Hood Monroe Anthony Pittman Huynh Randall Singleton Kirk Combs
Mathis Christian Skinner Bradford Richard Galvan Wall Boone Kirby Wilkinson Bridges Bruce Atkinson Velez Meza
Roy Vincent York Hodge Villa Abbott Allison Tapia Gates Chase Sosa Sweeney Farrell Wyatt Dalton Horn Barron
Phelps Yu Dickerson Heath Foley Atkins Mathews Bonilla Acevedo Benitez Zavala Hensley Glenn Cisneros Harrell
Shields Rubio Huffman Choi Boyer Garrison Arroyo Bond Kane Hancock Callahan Dillon Cline Wiggins Grimes Arellano
Melton ONeill Savage Ho Beltran Pitts Parrish Ponce Rich Booth Koch Golden Ware Brennan McDowell Marks Cantu
Humphrey Baxter Sawyer Clay Tanner Hutchinson Kaur Berg Wiley Gilmore Russo Villegas Hobbs Keith Wilkerson Ahmed
Beard McClain Montes Mata Rosario Vang Walter Henson ONeal Mosley McClure Beasley Stephenson Snow Huerta
Preston Vance Barry Johns Eaton Blackwell Dyer Prince Macdonald Solomon Guevara Stafford English Hurst Woodard
Cortes Shannon Kemp Nolan McCullough Merritt Murillo Moon Salgado Strong Kline Cordova Barajas Roach Rosas
Winters Jacobson Lester Knox Bullock Kerr Leach Meadows Davila Orr Whitehead Pruitt Kent Conway McKee Barr
David Dejesus Marin Berger McIntyre Blankenship Gaines Palacios Cuevas Bartlett Durham Dorsey McCall ODonnell
Stein Browning Stout Lowery Sloan McLean Hendricks Calhoun Sexton Chung Gentry Hull Duarte Ellison Nielsen
Gillespie Buck Middleton Sellers Leblanc Esparza Hardin Bradshaw McIntosh Howe Livingston Frost Glass Morse
Knapp Herman Stark Bravo Noble Spears Weeks Corona Frederick Buckley McFarland Hebert Enriquez Hickman Quintero
Randolph Schaefer Walls Trejo House Reilly Pennington Michael Conrad Giles Benjamin Crosby Fitzpatrick Donovan
Mays Mahoney Valentine Raymond Medrano Hahn McMillan Small Bentley Felix Peck Lucero Boyle Hanna Pace Rush
Hurley Harding McConnell Bernal Nava Ayers Everett Ventura Avery Pugh Mayer Bender Shepard McMahon Landry Case
Sampson Moses Magana Blackburn Dunlap Gould Duffy Vaughan Herring McKay Espinosa Rivers Farley Bernard Ashley
Friedman Potts Truong Costa Correa Blevins Nixon Clements Fry Delarosa Best Benton Lugo Portillo Dougherty
Crane Haley Phan Villalobos Blanchard Horne Finley Quintana Lynn Esquivel Bean Dodson Mullen Xiong Hayden Cano
Levy Huber Richmond Moyer Lim Frye Sheppard McCarty Avalos Booker Waller Parra Woodward Jaramillo Krueger Rasmussen
Brandt Peralta Donaldson Stuart Faulkner Maynard Galindo Coffey Estes Sanford Burch Maddox Vo OConnell Vu
Andersen Spence McPherson Church Schmitt Stanton Leal Cherry Compton Dudley Sierra Pollard Alfaro Hester Proctor
Lu Hinton Novak Good Madden McCann Terrell Jarvis Dickson Reyna Cantrell Mayo Branch Hendrix Rollins Rowland
Whitney Duke Odom Daugherty Travis Tang Archer`.split(/\s+/).filter(Boolean);

const FIRST = `James Mary Michael Patricia Robert Jennifer John Linda David Elizabeth William Barbara Richard Susan
Joseph Jessica Thomas Karen Christopher Sarah Charles Lisa Daniel Nancy Matthew Sandra Anthony Betty Mark Ashley
Donald Emily Steven Kimberly Andrew Margaret Paul Donna Joshua Michelle Kenneth Carol Kevin Amanda Brian Melissa
Timothy Deborah Ronald Stephanie George Rebecca Jason Sharon Edward Laura Jeffrey Cynthia Ryan Dorothy Jacob Amy
Nicholas Kathleen Gary Angela Eric Shirley Jonathan Emma Stephen Brenda Larry Pamela Justin Nicole Scott Anna
Brandon Samantha Benjamin Katherine Samuel Christine Gregory Debra Alexander Rachel Patrick Carolyn Frank Janet
Raymond Maria Jack Olivia Dennis Heather Jerry Helen Tyler Catherine Aaron Diane Jose Julie Adam Victoria Nathan
Joyce Henry Lauren Zachary Kelly Douglas Christina Peter Ruth Kyle Joan Noah Virginia Ethan Judith Jeremy Evelyn
Walter Hannah Christian Andrea Keith Megan Roger Cheryl Terry Jacqueline Austin Madison Sean Teresa Gerald Abigail
Carl Sophia Harold Martha Dylan Sara Arthur Gloria Lawrence Janice Jordan Kathryn Jesse Ann Bryan Isabella Billy
Judy Bruce Charlotte Gabriel Julia Joe Grace Logan Amber Alan Alice Juan Jean Albert Denise Willie Frances Elijah
Danielle Wayne Marilyn Randy Natalie Vincent Beverly Mason Diana Roy Brittany Ralph Theresa Bobby Kayla Russell
Alexis Bradley Doris Philip Lori Eugene Tiffany Liam Ava Luis Mia Carlos Camila Miguel Sofia Diego Valentina
Aiden Chloe Lucas Zoe Oliver Layla Elena Mateo Lucia Wei Priya Mohammed Fatima Aisha Omar Yusuf Mei Hiroshi Yuki
Siobhan Declan Niamh Tariq Leila Amir Ananya Arjun Rohan Kavya Thanh Linh Minh Jin Hyun Soo Seo Kwame Ama Kofi
Ngozi Chidi Ifeoma Dmitri Anastasia Ivan Olga Sven Ingrid Lars Astrid Mateus Joao Ines Rafael Camille Margot
Theo Felix Hugo Isla Freya Maeve Rowan Quinn Avery Riley Harper Emery Sage Skylar Jaden Malik Imani Jamal Aaliyah
Deshawn Tanisha Marquis Keisha Andre Monique Reggie Latoya Xavier Dominique`.split(/\s+/).filter(Boolean);

/** Common nicknames clinicians use and patients ask for (preferred name). */
export const NICKNAMES: Record<string, string[]> = {
  William: ["Will", "Bill", "Liam"], Robert: ["Bob", "Rob", "Bobby"], Elizabeth: ["Liz", "Beth", "Eliza"],
  Katherine: ["Kate", "Katie", "Kat"], Kathleen: ["Kathy", "Kate"], Michael: ["Mike", "Mikey"], James: ["Jim", "Jamie"],
  Jennifer: ["Jen", "Jenny"], Richard: ["Rick", "Rich", "Dick"], Joseph: ["Joe", "Joey"], Thomas: ["Tom", "Tommy"],
  Christopher: ["Chris", "Topher"], Charles: ["Charlie", "Chuck"], Daniel: ["Dan", "Danny"], Matthew: ["Matt"],
  Anthony: ["Tony"], Margaret: ["Maggie", "Peggy", "Meg"], Steven: ["Steve"], Andrew: ["Andy", "Drew"],
  Kimberly: ["Kim"], Rebecca: ["Becky", "Becca"], Jonathan: ["Jon", "Jonny"], Nicholas: ["Nick"], Samuel: ["Sam"],
  Samantha: ["Sam", "Sammy"], Benjamin: ["Ben"], Alexander: ["Alex", "Xander"], Patricia: ["Pat", "Trish"],
  Alexis: ["Lexi"], Victoria: ["Tori", "Vicky"], Gregory: ["Greg"], Abigail: ["Abby"], Jacqueline: ["Jackie"],
  Theresa: ["Terri"], Gabriel: ["Gabe"], Zachary: ["Zach"], Isabella: ["Bella", "Izzy"], Natalie: ["Nat"],
  Deborah: ["Deb", "Debbie"], Pamela: ["Pam"], Cynthia: ["Cindy"], Christina: ["Tina", "Chris"], Edward: ["Ed", "Eddie", "Ted"],
  Timothy: ["Tim"], Jeffrey: ["Jeff"], Joshua: ["Josh"], Raymond: ["Ray"], Lawrence: ["Larry"], Dmitri: ["Dima"],
  Anastasia: ["Ana", "Stacy"], Valentina: ["Vale"], Madison: ["Maddie"], Danielle: ["Dani"], Frances: ["Fran"],
};

// Long-tail name parts: combined they give tens of thousands of distinct, plausible-looking names.
const SUR_HEAD = ["Ash", "Brad", "Cal", "Dor", "El", "Fair", "Gal", "Hal", "Ing", "Kirk", "Lang", "Mar", "Nor", "Os", "Pem", "Quin", "Rad", "Stan", "Thorn", "Wex", "Abe", "Bel", "Cor", "Dal", "Esk", "Fen", "Gar", "Hol", "Jar", "Kel", "Lor", "Mor", "Nev", "Pell", "Ross", "Sel", "Tal", "Ved", "Wyn", "Zel", "Okon", "Ade", "Naka", "Taka", "Mura", "Kowal", "Nowa", "Pet", "Ivan", "Bala", "Raj", "Sub", "Kris", "Hof", "Lind"];
const SUR_TAIL = ["ford", "ley", "ton", "well", "wood", "by", "more", "field", "son", "sen", "stad", "berg", "mann", "ski", "wicz", "enko", "ova", "ez", "ani", "oye", "mura", "moto", "kawa", "ian", "yan", "ello", "etti", "ard", "ier", "ell", "ham", "worth", "ridge", "brook", "dale", "hurst", "combe", "aker", "inger", "stein"];
const FIRST_HEAD = ["Ka", "Ja", "Ma", "La", "Da", "Ta", "Ra", "Sha", "Bri", "Kai", "Ze", "Ny", "Ary", "Emi", "Ori", "Zu", "Ama", "Eli", "Ana", "Mi", "No", "Ro", "Se", "Ti", "Vi", "Yo", "Bel", "Cor", "Dar", "Fen"];
const FIRST_TAIL = ["ya", "ra", "lyn", "den", "ley", "ton", "na", "ri", "elle", "iah", "son", "ro", "an", "iel", "isa", "ette", "o", "en", "ah", "ira", "us", "ias", "ika", "ani"];

/** Weighted sampler with weight 1 / rank^s (Zipf). */
function zipf(n: number, s: number): (u: number) => number {
  const cum: number[] = [];
  let total = 0;
  for (let i = 0; i < n; i++) {
    total += 1 / Math.pow(i + 1, s);
    cum.push(total);
  }
  return (u) => {
    const x = u * total;
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < x) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
}

export interface SyntheticPerson {
  firstName: string;
  lastName: string;
  preferredName: string | null;
  mrn: string;
  dob: string;
}

/**
 * n synthetic people. Mix: ~65% of surnames and ~75% of first names from the common lists
 * (Zipf weighted, so Smith/Johnson/Garcia repeat hundreds of times at 100k), the rest from the
 * generated long tail; ~4% hyphenated surnames; ~18% have a preferred name (a nickname when
 * one exists, otherwise an unrelated chosen name). MRNs are unique 7-digit numbers.
 */
export function syntheticPeople(n: number, seed: number, takenMrns: Set<string>): SyntheticPerson[] {
  const r = rng(seed);
  const pickSur = zipf(SURNAMES.length, 1.0);
  const pickFirst = zipf(FIRST.length, 0.9);
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)];
  const surname = () =>
    r() < 0.65 ? SURNAMES[pickSur(r())] : pick(SUR_HEAD) + pick(SUR_TAIL);
  const first = () => (r() < 0.75 ? FIRST[pickFirst(r())] : pick(FIRST_HEAD) + pick(FIRST_TAIL));
  const out: SyntheticPerson[] = [];
  const mrns = new Set(takenMrns);
  for (let i = 0; i < n; i++) {
    const firstName = first();
    let lastName = surname();
    if (r() < 0.04) lastName = `${lastName}-${surname()}`;
    let preferredName: string | null = null;
    const nicks = NICKNAMES[firstName];
    if (nicks && r() < 0.45) preferredName = pick(nicks);
    else if (r() < 0.06) preferredName = first();
    if (preferredName === firstName) preferredName = null;
    let mrn: string;
    do mrn = String(1_000_000 + Math.floor(r() * 9_000_000));
    while (mrns.has(mrn));
    mrns.add(mrn);
    const y = 1940 + Math.floor(r() * 66);
    const m = 1 + Math.floor(r() * 12);
    const d = 1 + Math.floor(r() * 28);
    out.push({ firstName, lastName, preferredName, mrn, dob: `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` });
  }
  return out;
}

/** PRNG seed per practice size, shared by bench/seed.ts and bench/search.ts (which rebuilds the same people as ground truth). */
export const benchSeed = (n: number) => 0xbe9c4 + n;
