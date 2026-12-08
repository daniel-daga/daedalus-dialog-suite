# Problems Panel Architecture

The Problems panel is a project-wide lint surface for the dialog editor. Unlike
`ValidationService` (which validates the active file at save time and reports in
a transient modal), the panel aggregates problems across every parsed file into
a persistent, navigable list.

## Layer boundary

The Kind filter shows counts after Search, Type and Location are applied, but
before Kind itself, so selecting one kind keeps the other kinds' counts visible.

Imports flow one way — UI → application → domain — mirroring the simulator and
quest-editor boundaries:

1. `src/renderer/components/Problems/` — the UI: `ProblemsPanel` (store wiring,
   auto-rescan, navigation) and `ProblemsList` (presentational rows). Rendered
   as the fourth left-sidebar view (`activeView === 'problems'`).
2. `src/renderer/store/problemsStore.ts` — the Zustand seam. `runScan()` reads
   the project store's parsed files and known NPC names and calls the
   application layer; it holds the resulting `problems` plus scanned/total file
   counts.
3. `src/renderer/problems/application/scanProject.ts` — store-agnostic adapter:
   builds the aggregated view and runs the rules. No React/Zustand.
4. `src/renderer/problems/domain/` — pure logic: `types`, the nested-action
   `walk`er, the `projectView` builder, the individual `rules/`, and `runRules`.
   No React, MUI, Electron, or store dependency.

## Scan input and aggregation

The parser emits one `SemanticModel` per file, so cross-file lints aggregate in
the renderer. The scan's main input is `projectStore.parsedFiles` — the full
per-file models already cached by background ingestion — joined by nine pieces of
reference data the rules read but never walk: the project index passes' records of
waypoint sites (`waypointSiteIndex`), spawn sites (`spawnSiteIndex`), routine
sites (`routineSiteIndex`), parse errors (`parseErrorIndex`) and the NPCs the
project holds dialog for; `projectStore.outputUnits`, the OutputUnit database; and
the open world's point names (`waynetNames`), portal findings and waypoint
positions with their mobs. The index passes see every file, not only the ones
opened. Each is absent-means-nothing-is-known, never
absent-means-nothing-is-legal. `buildProjectView` folds them into
case-insensitive lookup sets (`dialogNameKeys`, `npcNameKeys`)
and a `functionsByKey` map. Known NPCs come from the project index
(`npcList ∪ npcPrototypes`, which already resolve prototype/instance chains to
C_NPC) plus any file-local C_NPC instance. The panel re-scans whenever
`projectStore.parseGeneration` changes, so problems appear as ingestion
advances, and whenever the open world changes what a rule can see — its
waypoint name set, its edit count, or new portal findings (#509); a manual
**Rescan** button and scanned/total counts cover the
mid-ingestion window.

## Rules

All read only structured, typed data, except `knowsinfo-dangling`, which also
scans the condition/action text the parser left unstructured:

| Rule | Severity | Detection |
|---|---|---|
| `parse-error` | error | a file the index pass could not parse, one row per syntax error |
| `npc-not-found` | error | dialog `npc` not in the known-NPC set |
| `knowsinfo-dangling` | error | a `Npc_KnowsInfo` dialog ref names no known dialog, whether the parser structured it or left it in raw body/guard text |
| `choice-no-clearchoices` | warning | an `Info_AddChoice` with no `Info_ClearChoices` reachable via the choice-target chain |
| `orphaned-function` | warning | function referenced by no dialog property, choice target, or `calls` entry |
| `function-overload` | hint | a function name declared again in one file with a different parameter list; the parser keeps the additional signature as raw source (#567), so an accidental one is otherwise silent. Its body is still checked by the body-reading rules, from a read-only projection (#574) |
| `voice-id-duplicate` / `voice-id-malformed` | warning | a voice id used cross-file, or not matching `…_<n>_<n>` |
| `output-unit-stale` / `output-unit-missing` | warning | the OutputUnit database holds different text for an `AI_Output` line, or no entry at all; these two rows carry the line the panel's **Update OUs** writes, and are silent when no database was found |
| `waypoint-not-in-world` | warning | a script site names a waypoint the open world's waynet has no point for; silent when no world is open, and free points are matched by prefix because the engine matches them that way |
| `duplicate-spawn` | warning | one NPC is statically inserted at two different spawn points, so both sites running puts two copies in the world |
| `routine-overlap` | warning | two `TA` entries of one routine in force at the same minute, so nothing in the format decides where the NPC stands; silent when the index holds no routine sites |
| `routine-mob-missing` | hint | a routine entry whose state sits down at a mob (`TA_Sleep` → `BEDHIGH`, `TA_Sit_Bench` → `BENCH`, 22 states) has no mob of that scheme within 20 m of its waypoint in the open world; skips `TOT`; silent when no world is open |
| `portal-material-malformed` / `portal-material-unknown-sector` | error | a portal material that is not `P:<sector>_<sector>`, or names a sector the world does not have |
| `portal-unpaired` / `portal-non-planar` / `portal-reversed` | warning | a portal with no mirror material, a polygon 12.1 units off its own plane, or one facing away from its sector; silent when no world is open |

Four decisions worth keeping:

- **`parse-error` reads the index, not the parsed files.** It is the only rule
  about a file that *has* no model: `extractFileMetadataFromSource` calls
  `checkForSyntaxErrors` on every file in the project and then withholds the
  model of any file that has errors, so the errors were found and dropped, and
  a project with a broken file nobody had opened reported clean (#267). The
  index carries them now (`ProjectIndex.parseErrors`), bounded twice, because
  the list is not virtualized and this crosses IPC: tree-sitter collapses a
  mis-encoded file into one ERROR node whose text is the whole file (so the
  quoted source is truncated at 120 chars), while a file broken declaration by
  declaration yields one node each (so 20 errors per file are carried, and the
  true count with them — the rule reports the remainder as its own row).

- **Reachability, not per-function, for choices.** The standard Daedalus pattern
  adds a choice in the info function but clears it in the *target* function. The
  rule follows `Choice.targetFunction` transitively and only flags a function
  when no reachable target clears — avoiding a false positive on every normal
  choice menu.
- **`duplicate-spawn` fires only for NPCs the project holds dialog for.**
  Measured over retail Gothic II's 3,722 literal `Wld_InsertNpc` sites: 103
  instances are spawned at more than one distinct point, and nearly all are
  monster templates (`Draconian` at 186 points, `Wolf` at 49) — the normal shape
  of the game. The index's NPC set cannot separate them, because monsters are
  `C_NPC` instances too; dialog can, and it takes the same corpus to **4**
  findings. Same NPC at the *same* point twice is not this rule (598 retail site
  pairs do it deliberately, a pack on one waypoint).
- **`routine-mob-missing` is a hint.** Without its mob a state stands
  at the waypoint, so a miss is cosmetic, and retail does it on purpose: of
  1,537 such entries, 1,451 have the mob within 5 m and 80 are beyond 20 m,
  37 of them parked at `TOT` and most of the rest dead NPCs posed with a sleep
  or bench state (#318, measured by `zenkit-node/scripts/check-routine-mobs.js`).
  The state → scheme table is that script's output, not derived per project.
  Mobs are read from the live VOB columns on every scan, so a moved bench
  counts at the next scan; waypoint positions are a live view of the waynet
  payload's own buffer, so a moved waypoint does too (#509).
- **Defensive optional arrays.** A project-wide scan consumes many models,
  including partial/error models and the browser-harness mock, which may omit
  arrays the native parser always sets. Rules treat `conditions`/`calls`/
  `actions` as possibly-absent.

## Navigation

A row click never leaves Problems (#560). It opens the finding's details pane in
place — the Dialog Editor's file stays as it was and nothing is opened — and
**Back to problems** returns to the filtered list.

For a script finding the pane shows the file and whatever the locus carries: the
NPC, the dialog, the function, the line and the waypoint. `runRules` fills in the
dialog from the one that owns the finding's `information`/`condition` function,
so a finding inside a dialog's function names its dialog even when the rule
only knew the function. A `parse-error` re-parses the file from disk
(`parseDialogFile`) to list every error location. The way out is `ScriptFileActions`: **Edit externally** opens the
original in the system's application for `.d` files, and **Reload file**
re-indexes it and rescans. Reload replaces the file's model only when the file
is not open in an editor, so an open file's unsaved edits survive it.

A world finding has no file to open. The pane shows the world file and the
waypoint, VOB or polygon the locus carries. Where `worldFocusOf` answers a
focus, the pane's **Show in World** button requests it on the world store and
switches to the World view (#565); the button is disabled, with the reason,
while no world is open, and absent for a locus with nothing to frame.

**Only portal findings produce a world locus today**, and only with a polygon
and its corners. `worldFocusOf` and the details pane also handle a waypoint and
a VOB locus, but no rule emits one yet, so those branches are covered by Jest
alone (`ProblemDetails.world.test.tsx`, and the surface's own focus tests in
`WorldSurface.editing.properties.test.tsx`). The first rule that emits one owes
the end-to-end spec that drives it. The portal path is covered end to end in
`tests/e2e/problems-panel.spec.ts`, down to the camera target the jump leaves
(#578).

## Source lines

Every finding names a line (#267). The semantic model used to keep positions on
top-level declarations alone, so `parse-error` was the only rule with one; the
linking visitor now stamps a 1-based `line` on every action and condition as it
parses them, and the declaration visitor stamps one on every dialog and
function. `ScriptLocus.line` is what the rules fill from it.

Three things follow from how the line is chosen:

- **The finest construct the rule is actually about**, not the declaration that
  contains it. `knowsinfo-dangling` names the condition, a voice-id finding the
  `AI_Output`, `waypoint-not-in-world` the call, `duplicate-spawn` the spawn,
  `routine-overlap` the first entry in force over the overlap. Only the rules
  that *are* about a declaration — `npc-not-found`, `orphaned-function`,
  `choice-no-clearchoices` — name one.
- **The line does not replace the declaration; the row shows both.** The
  declaration is what the click navigates to, and the line is what tells two
  findings inside one function apart. `parse-error` shows a line and no
  declaration because a syntax error has no declaration to name.
- **Nothing *jumps* to a line.** There is no source view, so the click still
  opens the file and selects the symbol; the line is read, not followed.

It stays optional at every layer. A model the editor built or edited carries no
source line, the browser harness's stand-in parser computes its own, and a
project index written before the field existed has none — so an absent line is
a row without one, never a refusal.

The signature the roundtrip corpus compares actions by excludes `line`
(`scripts/roundtrip-corpus.js`): regenerated source formats to its own line
numbers, and where an action was written is not what it is.

## Deferred

Undeclared `MIS_`/`TOPIC_` identifiers (references buried in raw condition/
action text need string scanning) and unsatisfiable dialog conditions (only
simple AND/OR bodies are structurally analyzable) were scoped out of the first
cut. List virtualization and a bottom-docked variant are also open.
