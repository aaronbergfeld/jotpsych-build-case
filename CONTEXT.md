# Home bar

One input on JotPsych's Home page (and over any page via ⌘K) that finds patients, product pages, and actions, and hands open questions to Jot. It exists so clinicians see what the product can do and get there fast.

## Language

### Who uses it

**Trialer**:
A clinician in a practice that is trying JotPsych and has little or no data yet: no patients, notes, or appointments.
_Avoid_: new user, trial user, onboarding user

**Established practice**:
A practice with real patients, appointments, and notes, whose clinicians use the bar for speed rather than discovery.
_Avoid_: power user, active practice

### What the bar finds

**Index**:
The single store of everything Search can return. In V1 that is patients, pages, and actions.
_Avoid_: catalog, database, search table

**Index key version**:
Which key a practice's patient index is hashed with. Search reads only the current version. While a key rotation runs, writes also go to the next version, so it's complete before search switches to it.
_Avoid_: key generation, epoch

**Page**:
A place in the product a clinician can open, such as the Patients list or a settings screen.
_Avoid_: surface, screen, route, section

**Action**:
Something a clinician can start, such as Send form or Schedule appointment, which opens an existing flow.
_Avoid_: command, task, verb

**Gate**:
A check that decides whether a clinician may see a page or action: their role's permission, the practice's plan, or a feature flag.
_Avoid_: access rule, entitlement (that is one kind of gate)

**Today's patients**:
Patients with an appointment today for the clinician. They rank above other patients but are not results of their own.

### Before typing

**Empty bar**:
What the bar shows when it's focused and nothing has been typed.
_Avoid_: zero state, landing, default view

**Try next**:
The empty bar's short list of actions this clinician has never run, picked from the setup ladder.
_Avoid_: suggestions, recommendations, things to try

**Setup ladder**:
A fixed, ordered list of actions that takes a practice from empty to established, such as creating a first patient, then recording a first session.
_Avoid_: onboarding checklist, funnel

**Empty-bar variant**:
Which empty bar a clinician sees in the A/B test: Suggest (Today, Recent, Try next) or Blank (only a prompt).

### How the bar answers

**Search**:
The instant, deterministic list of results the bar shows on every keystroke. No language model is involved.
_Avoid_: lookup, autocomplete, query

**Ask**:
Handing the typed text to Jot when Enter is pressed and Search has only a weak match, or the text reads as a question or request.
_Avoid_: chat, AI search, prompt

**Strong match**:
A Search result that explains the whole input well enough that Enter opens it directly instead of Asking.
_Avoid_: top hit, best result

**Weak match**:
A Search result that explains only part of the input, or explains it poorly. Enter on a weak match leads to Ask.

**Jot**:
JotPsych's assistant. In the bar it answers how-to questions and turns a request into an action card.
_Avoid_: the AI, chatbot, copilot

**Action card**:
Jot's answer to a request: one action, with its patient and pre-filled values, each showing where it came from. Opening it starts the product's existing flow. It never sends anything itself.
_Avoid_: suggestion, draft, command

**Practice state**:
How far a practice has set itself up (patients, appointments, notes, actions run). It decides what the empty bar shows.
_Avoid_: maturity, stage
