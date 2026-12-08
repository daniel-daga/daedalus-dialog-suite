# Parser Roundtrip Fidelity

## Function parameter signatures

Function duplicate checks compare case-insensitive names and ordered parameter
types/array-size tokens (#557), ignoring comments and whitespace, not parameter
names or return types. Distinct signatures such as `Hlp_GetInstanceID(var C_NPC npc)`
and `Hlp_GetInstanceID(var C_ITEM item)`
are accepted. A repeated signature still blocks saving.

The function dictionary and reference linking remain name-based: only the first
signature is projected for editing and analysis. Additional overloads are `raw`
declaration-order entries, preserving their source, comments and position in the
file through JSON hydration and generation. They are not visually editable or
individually resolved at call sites. Signature-aware editing would need a richer
function identity; accepting overloads must not overwrite or merge their bodies.
Regression coverage is in `test/semantic-error-handling.test.js`.

An overload's body still runs, so its calls are indexed (#567) under the first
signature's name, which is how every consumer already addresses a function:
its callees are appended to that function's `calls`, and its call sites to
`callSites` with `overload: true`. Nothing reaches `actions` or `conditions`,
the raw entry's `sourceText` remains what a save writes, and generation is
unchanged. The marker exists because an overload's arguments name the
overload's parameters: the routine wrapper-layout derivation skips marked
sites, and the main-process voice-id index reads an overload's `AI_Output`
ids from them. The raw entry carries `overloadOf` (the first signature's key)
and its 1-based `line`; an extension block carries neither.

`callSites` stops at the IPC boundary, so the renderer reads an overload's
body from the raw entry instead (#574): `overloadBody` holds its `actions` and
`conditions`, projected by the same walk as any function's (an overload of a
condition function in condition mode). It is read-only — never merged into the
first signature, never editable, never generated from; a save still writes
`sourceText`. Problems turns each into facts of its own (`FileFacts.overloads`),
named by the first signature and located by the overload's own lines, which
the body-reading rules (`voice-id-*`, `output-unit-*`, `knowsinfo-dangling`)
walk beside `functions`. `choice-no-clearchoices` starts from an overload too,
but a choice target still resolves by name to the first signature only, so an
overload is never reached through one. Finding ids carry the overload's index,
so a line repeated in both bodies yields two findings, not one id twice.

Problems reports each overload as a `function-overload` hint, so a
redeclaration with an accidentally changed parameter list is visible without
blocking a save. Neither rename rewrites raw source, so both refuse: renaming
a dialog when any raw entry's source names a renamed identifier (which
includes an overload of a renamed function), and renaming a choice target
(`renameFunction`) when it has an overload — the choice field validates this
and puts the old name back.

Dialog deletion removes only dialog/function order entries, never raw entries
with matching names. Its existing conservative reference check also scans raw
declaration source, retaining functions called by overloads (and their reachable
choice targets). Regression coverage is in the editor's `tests/historyActions.test.ts`.

### Engine reference files are not compilation evidence

The published [Gothic-2-localization Externals.d](https://github.com/auronen/Gothic-2-localization/blob/master/Scripts/Content/AI/AI_Intern/Externals.d#L773-L780)
contains two identical `Npc_GetActiveSpell(var C_Npc self)` stubs with
`return 0;` bodies (checked 2026-11-13). Its
[Gothic.src](https://github.com/auronen/Gothic-2-localization/blob/master/Scripts/Content/Gothic.src)
does not include that file. The duplicate therefore does not establish that
the engine accepts repeated script function definitions. Engine externals are
registered natively; these reference stubs are not their implementations.
Do not infer compiler legality from a declaration's presence in the script
directory, or downgrade all function duplicates based on this reference file.

Project indexing respects discovered `.src` lists (#559): it indexes the `.d`
entries of the lists the engine compiles, with case-insensitive paths, `*`/`?`
wildcards, comments, and entries relative to each list's directory, a nested
list's relative to its own folder, not the root list's (engine-witnessed, #584).
**Which lists count (#577, maintainer's decision 2026-12-08):** the roots are
the lists named `Gothic.src`, `Menu.src`, `Camera.src`, `Fight.src`,
`Music.src`, `SFX.src`, `VisualFX.src` and `ParticleFX.src`, wherever they are
in the tree, and a list counts when a root reaches it through nested `.src`
entries. A list no root reaches — a backup, a leftover — names nothing, and a
warning says so; its folder is still governed, so its scripts stay out unless a
reached list names them. A nested entry that is a wildcard is not followed.
**With no root-named list in the project, every list is an entry point** and
their union counts, as before #577: a mod can rename its content root with
`[FILES] Game=` in its `.ini`, which is not read, and a root the editor cannot
identify must not hide scripts. The one misreading left is a mod that renamed
its root *and* still carries a `Gothic.src`. Files outside any list's directory
subtree retain folder-scan behavior, as do projects without lists. Non-source entries such as the MDK's
`_INTERN\SCRIPTBIN` header are ignored. Missing explicit `.d` entries are logged
without undoing membership: a missing script cannot include other scripts.
A list governs its directory subtree, and a list whose membership is unknown
falls back to the folder scan for that subtree only, with a logged warning; the
other lists still apply (#569). Unknown means: the list is unreadable, or it
names a nested `.src` that is missing or outside the project. A missing nested
list also distrusts the folder it would have governed. A `.d` entry outside the
project is skipped with a warning instead: it can only name files the project
does not hold, so dropping it hides nothing. A leading `\` or `/` is read as
relative to the list's directory, because the engine appends the entry to that
directory as a string. **Witnessed 2026-12-08 (#584)** with a `-zreparse` of a
probe mod on Gothic II 2.6 + SystemPack: a root list in `Content\PROBE584\`
naming `\PROBE584_A.d` parsed `CONTENT\PROBE584\\PROBE584_A.D` (zSpy, doubled
separator), with candidates also placed relative to `Content`, `Scripts`,
`_work\Data`, `_work`, the game root and `System`. Only the list-relative
constant reached the `.DAT`. Its nested `SUB\NESTED.SRC` naming `PROBE584_B.d`
took `SUB\PROBE584_B.d` over the root list's folder, `Content` and `Scripts`.
Only `\` was probed; `/` is read the same way, which is unwitnessed.
Empty wildcard matches are allowed.
This filters metadata, background ingestion and project diagnostics together;
it does not relax parser validation or saving of directly opened files.
The main process keeps the decision of the last index build
(`ProjectService.isProjectSource`) and applies it wherever one file re-enters
the index (#568): `project:indexFile` answers `excluded` for a script the lists
leave out, so a watcher change or a save cannot put it back, and a file that
appears asks `project:isProjectSource` before it is registered. Unknown is
included: before a build, or outside the indexed folder. The watcher also
watches `.src` files; a change to one makes the renderer take the whole index
again (`refreshProjectIndex`), which drops the models of files that left it and
ingests the ones that joined, without closing open files, and clears the NPC
selection when the selected NPC left the NPC list (#577).

A file the editor writes itself — Create NPC, the EXIT dialog it adds (#141) —
where the lists leave it out is reported with a dismissible warning
(`projectStore.reportUncompiledScript`, code `script-not-compiled`) instead of
vanishing with a console line, and Create NPC then neither lists nor opens the
NPC. A file dropped in from outside stays a console line: it is the user's own.

Known, accepted limits (#577): membership follows the lists as of the last
build, so a `.src` edit takes the watcher's ~250 ms debounce plus an index
build before it applies. A file replaced by a link to outside the project with
no `unlink` event keeps its cached verdict; `PathValidationService` still
refuses the read, so nothing outside the project is opened. Windows junctions
rely on Node reporting them as symbolic links, which is untested on Windows.

## Reference, hydration and export ownership

Reference identity is separate from preserved expression text. A shared AST
helper resolves bare or parenthesized identifiers, including comment trivia,
without treating strings, member access or calls as identifiers. Structured and
raw choice analysis use the same rule; information/condition properties and
typed `Npc_KnowsInfo` references use it too. Current model fields remain the
source of reference analysis after edits. Generation retains parentheses,
quotes and trivia rather than overwriting fields with normalized names.

`Dialog.actions` is an enumerable editable view of its current information
function's array. Shared dialogs share that body after parsing and official
JSON hydration. Replacing the function's action array, editing through the
dialog view or relinking the information property changes the same source of
truth. The visitor records each action only once. Hydration ignores stale
serialized dialog snapshots when a live information function exists;
standalone legacy action arrays are still restored with their action classes.
The function lookup source is held outside the serialized model. Parsed and
officially hydrated dialogs keep a callback to the owning model's current
function dictionary, so replacing function objects or the dictionary itself
changes the action view. Exports always resolve information and condition
references against their supplied model dictionary, even for object-valued
properties. Deleting a function cannot resurrect a stale linked body. Detached
legacy dialogs retain direct function-object compatibility.

String generation uses `source-value.ts`: a tagged string-content value or a
source expression renders through one helper. Legacy `…IsExpression` flags
adapt into that representation without changing their JSON shape. Literal
contents containing double quotes fail explicitly because Daedalus has no
escape sequences; backslashes and multiline strings remain verbatim. Actor and
target fields store raw argument text, never normalized display text. Future
typed actions must choose the content or expression contract at extraction and
use the shared renderer for literal-capable fields.

`quote-export-contract.test.js` compares original source AST argument types and
text with both export paths across three JSON cycles. This catches loss during
extraction that semantic-model equality alone would miss. It also covers edited
literal/expression fields, quote rejection, shared information functions,
function-object and dictionary replacement, and deletion before/after hydration.

Each declaration emitter owns its leading comments. Direct declaration calls,
single-dialog exports, ordered whole-model emission and fallback clustering
all use those emitters; callers do not add the same comments again. Shared
functions emit their declaration comments once, `includeComments: false`
suppresses them, and LF/CRLF multiline comment token text remains unchanged.

`test/review-reference-hydration-export.test.js` exercises real native parsing,
official JSON hydration, current edits, shared functions, transitive choices and
cycles, literal/reference controls, direct and whole-model exports, and three
roundtrip cycles. The test-only commit reproduced 17 failures before the fixes;
the five other new cases guarded existing behavior.

### Instance map authority (#353)

A native parse indexes one `GlobalInstance` four ways without copying it:
`declaration-visitor.ts` writes `instances[name]` and then `items` / `npcs` /
`animations` by case-insensitive parent class (`C_ITEM`, `C_NPC`, `C_MDS`),
for bodied instances and for `instance a, b(C);` forward declarations alike.
`semantic-error-handling.test.js` pins that identity.

Serialization breaks it. The parser worker sends JSON, and
`deserializeSemanticModel` rebuilds `instances`, then each categorized map from
its own JSON category with its own `plainToInstance`; deriving from `instances`
happens only for a category the payload omits. A natively parsed file populates
its categories, so each instance is serialized twice and
`model.instances.X !== model.npcs.X` after the first cycle — a complete copy,
not a reference. The derivation still serves payloads that omit a category (a
hand-built model, an older or foreign serializer), and a category entry whose
name is absent from `instances` survives hydration but is then invisible to
generation. Neither hydration branch has a regression test.

Authority by path: native parse, one object in all four maps; the worker
boundary is JSON, so the live editor model is the diverged one; generation
reads `instances` alone (ordered emission, fallback clustering,
`lookupGlobalSymbol`); the NPC editor's save and routine creation write
`instances[key]`, plus `npcs[key]` when it exists. The renderer never hydrates,
and the main-process generator rehydrates the renderer's payload, where
`instances` is again what a save emits.

Only an edit made through `instances` alone can be observed elsewhere. The two
consumers that would see it are `npcFieldValues`
(`npc/npcFieldOptions.ts`, `sourceText` read from `npcs`) and the routine names
in `useVariableOptions` (its instance list dedupes by name, so `instances`
wins, but a stale `dailyRoutine` in `npcs` could still offer a routine that no
longer exists). Nothing writes `items` or `animations`; their readers
(`npcItemCategories`, `spawnNpcVisuals`, `itemCatalogue`, the world item
catalogue and property grid) take names and `sourceText` as of the parse, so
item authoring would be the first path to observe a divergence. Consumers that
cannot: `fileFacts` reads `npcs` for names only and aggregates into a set;
navigation, `CreateNpcDialog` and the main process's metadata extraction read
`instances` alone; quest logic reads neither. `mergeSemanticModels` merges each
category separately and reconciles nothing, so a per-file divergence reaches
the merged project model unchanged.

Any consolidation must keep the parent classification case-insensitive and
per-name (every name of a comma-list declaration), the derivation for payloads
without a category, and category entries absent from `instances` — dropping
those would be new loss. It must leave generation reading `instances`, so a
save is unaffected by which map the editor's lists read.

Durable decisions from the 2026-07 fidelity remediation (review findings
P1–P7, M1–M5, N1–N10). The governing principle:

> **Fidelity by construction** — keep the source token text in the model;
> parse into structured fields for the editor, but never regenerate from a
> lossy projection when the original text is representable.

## Capture patterns

- **Verbatim `sourceText`** for constructs the editor does not edit
  structurally: globals, `C_Item`/`C_Npc`/MDS instances, and (since P1)
  `class` / `prototype` declarations (`GlobalClass`, `GlobalPrototype`).
- **`…IsExpression` flags** on string-ish action arguments (`DialogLine.id`,
  `LogEntry.text`, routine/animation/spawn-point fields): `true` means the
  source argument was *not* a string literal, so `generateCode` must not
  quote it. Absent flag = quote (legacy/editor-created data keeps today's
  behavior).
- **Raw argument text** (quotes intact) stored directly in fields whose
  generators emit verbatim (`CreateTopic`, `LogSetTopicStatus`,
  `SetAttitude`, `Teach`, pickpocket args, targets/items). Never strip
  quotes without re-quoting on emit.
- **`number | string` numeric fields** (`quantity`, `damage`, `seconds`,
  `chapter`): safe integer literals stay numbers; noncanonical spelling is
  retained in `sourceCall`. Unsafe integers, other literals and
  identifiers/constant names keep their raw text (`parseNumericArg`). Literal `0` is a number —
  falsy-coercion defaults are forbidden.
- **Arity mismatch → generic fallback, never drop**: `parseSemanticAction`
  falls back to `parseGenericAction` (verbatim call text) when a recognized
  function has unexpected argument count in either direction
  (`Npc_RemoveInvItem` = 2 args vs `Npc_RemoveInvItems` = 3).

### Parsed call identity

Semantic dispatch selects the editor's action or condition type; it does not
own the emitted callee. Parsed calls carry JSON-safe `callIdentity` metadata
with the original `sourceName` and the generator's `generatedName` baseline.
A shared call renderer retains the source name while generating current
arguments. It uses an explicitly edited callee when that differs from the
baseline, independent of comment and source-style options. This includes
structured predicates under negation and comparisons.

`Log_AddEntry` and `B_LogEntry` may both project to `LogEntry`, but remain
distinct calls on output. New actions and older JSON without source identity
keep their constructor defaults. Older commented action JSON can recover the
callee from its existing `sourceText`/`sourceCall` range. Unknown and declined
calls continue to emit their verbatim action or condition text.

### Commented action edits

Commented typed calls carry JSON-safe `sourceCall` metadata: the AST ranges of
their original argument expressions, the original generated argument values,
the function-name range, and comments outside those expressions. The generator
uses the Daedalus grammar to read current call boundaries; there is no separate
regex tokenizer or numeric normalization for detecting edits.

An unchanged argument retains its original source spelling and comment layout.
An edited argument is replaced by the current field's complete text, including
new leading/trailing comments and the newline ending a line comment. Comments
inside the old editable expression belong to that field: changing or deleting
them takes effect, and replacing the whole expression replaces them too.
Comments outside expression ranges stay in the source. An arity change keeps
those outside comments ahead of the current call; argument comments come from
the current fields. AI_Output subtitle text always comes from the current model.

Older JSON carrying only `sourceText` recovers its original ranges and baseline
with the same parser and action extraction, before applying current edits.
Malformed edited calls fail visibly rather than replaying stale source.
`test/commented-action-edits.test.js` covers ownership, official JSON hydration,
legacy metadata, direct/then/else/nested calls and three parse/generate cycles.

### Commented assignment edits (#344)

The old assignment extractor retained only target, operator and value, so
comments in the gaps between them had no model slot: `x /* keep */ = 1;`
became `x = 1;` even with comments enabled. Both top-level extraction
and conditional-branch extraction now use the same constructor for
`SetVariableAction`. Commented assignments carry their original `sourceText`
and JSON-safe `sourceAssignment` ranges/baselines for the target, operator and
value. Official hydration retains both.

Generation reparses the current typed statement with the Daedalus grammar,
requires exactly one valid assignment and patches only changed components.
Original token-gap comments remain outside edits. Comments inside an edited
target/value belong to that expression and are replaced with it; newly authored
leading/trailing comments and the newline ending a line comment come from the
current field. Numeric baselines compare generated values, so unchanged literal
spelling survives but a real numeric edit cannot replay stale source.
Unsupported metadata versions and malformed edited statements fail visibly.
With `includeComments: false`, generation uses current canonical typed fields.

Indentation also keeps the interior lines of block comments verbatim; adding
indentation there on every cycle would alter their token text. This does not
promise byte identity for all surrounding whitespace.
`test/commented-assignment-edits.test.js` covers typed editing, exact single
assignment replay, comment tokens over hydration and three cycles, direct,
then/else/nested statements, all relevant token positions, multiline comments
and strings, member/array targets, current operator/value edits, new comments
and visible failures. Sixteen of seventeen regressions failed before the fix.
The actual editor worker → JSON → CodeGeneratorService path retains an edited
nested assignment's comment.

## Conditional projection boundary

Condition functions are classified as whole bodies before extracting predicates.
The flat editor representation is used for a single comment-free
`if (expression) { return TRUE; };` with a uniform AND or OR operator, or an
unconditional `return TRUE;` / `return 1;`. Standalone body comments surrounding
that guard or return are retained in `conditionBodyLeadingComments` and
`conditionBodyTrailingComments`, including through JSON hydration and predicate
edits. They do not disable typed conditions or simulator evaluation.
Only parentheses and logical
composition are traversed when collecting clauses; calls, unary expressions,
comparisons, arithmetic, member access and array access are atomic roots.
Their descendants must never become extra predicates.

Nested guards, alternative branches, additional statements, mixed AND/OR, and
comments inside a guard's header or branch remain raw actions. This retains explicit branch boundaries
without assuming that a compiler short-circuits logical operators. It also
retains comment positions that the flat fields cannot express. The editor shows
these bodies as raw actions rather than editable typed condition rows, and
offers no Add Condition beside them: generation emits `conditions` in place of
`actions` and never both, so the click would delete the preserved guard (#446).
Call-site indexing remains a separate full-body pass, including raw expressions.

Comparison normalization may swap operands only when the moved operand is a
literal. Compound operands can change associativity, and calls or identifier
reads can observe evaluation order. Quoted `"TRUE"` / `"FALSE"` values are not
Boolean constants. Unsupported comparisons stay verbatim.

The generator brackets generic condition clauses as individual operands and
puts their closing delimiter on a new line so a trailing `//` cannot consume it.
Conditional action headers use AST parentheses, never character counting;
commented headers fall back to raw source. Editor-authored action headers also
place their closing delimiter on a new line when `//` is present.

A projected guard or unconditional return keeps its source statement in
`conditionSource` (#395): the MDK writes guards the flat model cannot spell back
— no parentheses, `(A) && (B)`, `== FALSE`, `IF`, `return 1`. It is stored
with each clause's offsets. Each condition carries its own `sourceText` and a
`sourceBaseline` — `snapshotCondition` of its fields, ignoring key order,
position and the methods the condition editor attaches — and is written as its
source while that still matches. While the clause count and operator stand,
the guard is its source text with only the edited clauses rewritten in place;
otherwise the guard is regenerated around the unedited clauses' own text.
Force-regenerating all 2,927 MDK guards (5,588 clauses) without any spelling
parses and re-reads to the same conditions (2026-10-12). A conditional action likewise keeps a non-lowercase
`keyword`, an `emptyElse`, an `unterminated` (no `;`) flag and a
`thenTerminated` (`;` between the consequence block and `else`, #522), and a raw
block statement gains no `;`.

Single-dialog export uses the shared choice-reachability walk. It includes
choice targets in both structured conditional branches and their transitive
sub-dialogs, handles case drift, and emits each target once even with cycles.

`test/conditional-path-review.test.js` checks source-based truth tables, call
order, explicit branch boundaries, comments, manual model edits, JSON hydration,
and three parse/generate cycles. The JavaScript oracle is limited to the tested
shared expression semantics; it does not establish Gothic engine behavior or
replace a real mod corpus run.


Condition calls still require exact arity; unsupported calls remain verbatim.
String comparison values retain their literal flag when structured.

## Expression identity and formatting (#341)

The expression marker `Dialog.propertyExpressionKeys` is semantic metadata.
Previously `formatDialogPropertyValue` consulted it only with
`preserveSourceStyle: true`, so disabling formatting preservation changed
`nr = BASE + 2;` into `nr = "BASE + 2";`. The AST and JSON model already
retained the correct expression; its type was lost only at emission.

Expression values now emit verbatim for either style setting. Literal strings
still use the normal string path, and edited marked values come from the current
model. Formatting options cannot change expression identity.
`test/dialog-property-expression-options.test.js` exercises arithmetic, calls,
bitwise, array, member and unary expressions, literals alongside them, edits,
official JSON hydration and three cycles with alternating style settings.
All eight regressions failed before the fix and pass after it.

## String-literal properties hold contents

A C_INFO property assigned a string literal holds the string's contents, not
its token: `description = "Hallo";` reads as `'Hallo'`. The kind lives only in
`propertyLiteralKeys` / `propertyExpressionKeys`, and generation quotes literal
keys. Before this, the value kept its quotes and every consumer stripped, added
or guessed them; the editor's guess (`DIALOG_ENDE`-shaped → constant, quoted →
keep, else quote) turned a deleted closing quote into `""Hallo`.

Daedalus strings cannot contain `"`, so a quoted value that is not an
expression is unambiguously a token. `Dialog.fromJSON` unwraps one from older
JSON, marks the key literal before function linking (so a literal naming a
function never becomes a reference), and unwraps a preserved body's baseline
the same way. Generation throws on a literal containing `"`. The fixture and
MDK corpus results are identical before and after.

The editor writes the kind explicitly (`descriptionSync.ts` `withDescription`):
the Properties panel has a Text/Constant switch, Text strips `"` and line breaks
on input, and a constant description never follows the first line (#277).

Global constants follow the same rule (#355): `const string TOPIC_A = "Die
Banditen";` reads as `value: 'Die Banditen'` with `valueIsLiteral: true`, while
`const string TOPIC_B = TOPIC_A;` keeps `'TOPIC_A'` and no flag. A parsed
constant is still emitted from its `sourceText`; a constant built without one
is quoted when `valueIsLiteral` is set, even as a single word. Hydration
unwraps a legacy value that is one whole token (`/^"[^"]*"$/`, so `"a" + "b"`
is left alone) and sets the flag; the dialog-property migration uses the same
test. The editor's topic-title readers (`QuestList`, `QuestPicker`,
`LogEntryRenderer`, `quest/domain/analysis.ts`) no longer strip quotes, and the
Variable Manager and constant autocomplete show the text. The editor's constant
writers (`addVariable`, `updateGlobalConstant`, `questLogFiles`) already took
text and quoted by type. NPC field values (`npc-definition` statements) are a
different model and still carry their source text.

## C_INFO constructor projection boundary (#340)

A C_INFO body is a program, not necessarily a property initializer list. The
old second pass recursively collected assignments anywhere in that program
into `Dialog.properties`, overwriting repeated keys, discarding assignment
operators, and ignoring instance-body calls. The declaration pass retained no
original body. `generateDialog` then emitted the dictionary as unconditional
`=` assignments. This was irreversible information loss before generation;
different branch conditions and calls could produce the same model.

Classify the whole body before projecting it. Only comments and unique,
case-insensitive, direct identifier `=` assignments without embedded comments
use the editable property representation. Branches, calls, declarations,
returns, repeated writes, compound operators, member/array writes and embedded
comments keep the complete block in JSON-safe `Dialog.sourceBody.text`.
`Dialog.fromJSON` restores it across IPC and official model hydration.
Generation emits that block verbatim, independently of formatting/comment
options. This preserves statement order, operator spelling, comments and line
endings; it does not attempt to evaluate a Gothic constructor.

Only direct simple writes contribute property/reference metadata. Nested and
compound writes are never represented as unconditional values or references;
the metadata is not the constructor's final runtime state. The condition/info
pre-scan follows the same boundary and only examines C_INFO declarations.

`sourceBody.propertyValues` records the property baseline, with function
references represented by name. Generation rejects changed, added or deleted
properties and renamed function references rather than silently replaying stale
source or flattening executable code. Edit the constructor source and reparse
before changing such properties. Editing the bodies of directly linked
functions still works. `allowPartialModel` does not bypass this fidelity check.
Ordinary property-only dialogs retain their existing structured edit behavior.

This addresses the representation failure, rather than special-casing `if` or
`+=` in the generator. `test/dialog-instance-body-fidelity.test.js` covers
multiple different programs with identical property projections, exact complete
body preservation through JSON and three cycles, CRLF/Unicode comments,
compound/member/array/repeated writes, visible edit rejection, linked function
edits and normal structured property edits. The initial tests reproduced 14
failures before the fix; all 18 final regressions pass with the real native Node
binding and real class-transformer hydration.

The actual editor parser worker → JSON → CodeGeneratorService path was also
executed for preservation and forced-generation rejection. SaveFileFlow writes
after generation/validation; its syntax-only reparse could not detect the old
semantic loss because the corrupted program was still valid syntax. The new
generator check reaches both its validation and fallback generation paths.
No Gothic engine, licensed MDK corpus or interactive Electron UI run was made.

Local validation used the committed native grammar and reconstructed offline
dependencies: 417 non-CLI tests passed, including the fixture corpus; lint and
typecheck passed. The two CLI help tests require unavailable `ts-node`, and
`npm test` stops at the unavailable Tree-sitter CLI. Grammar sources were not
changed. The standard CI toolchain subsequently passed all 419 tests (including both
CLI help tests), grammar generation, lint and typecheck on fix commit
`efd9c30d562cf1c2fffd3ed1a288a7ec26bb75ad`:
[parser-tests job](https://github.com/daniel-daga/daedalus-dialog-suite/actions/runs/37113289639/job/111175181411).

## Statements and symbols

- Operators and operands are found **by token, not child position** —
  tree-sitter comment extras are children too (`value /* note */ += 1`).
- Expression statements that are not calls are kept verbatim.
- The call-site index is built once from the whole function body, so local
  initializers and raw-mode condition bodies are indexed.
- An information function shared by several `C_INFO` instances is projected
  onto **every** referencing dialog, independent of declaration order.
- Identifier tables are prototype-free dictionaries (names like
  `__proto__`, `constructor` are ordinary symbols), lookups resolve own keys
  only, and a cached case-insensitive miss is refreshed after model mutation.
- NPC edits insert inside the instance body even when the anchor and closing
  brace share a line; compound assignments (`+=`) are not field sets.
- A comma list in one declaration — `var int a, b;`, `var int a, var
  string b;`, `const int A = 1, B = 2;`, `var int a = 1, b;` (#383) — parses
  anywhere a declaration does. At global scope every name is a
  `GlobalConstant`/`GlobalVariable` with its own value; the ones after the
  first carry `declaredWith` (the first name), whose `sourceText` writes the
  whole statement, so a save emits it once, as written.
- `@` and `^` continue an identifier but never start one (#383; Ikarus's
  `_@`/`_^`, LeGo's `Foo@`), the rule of the DaedalusLanguageServer and
  DaedalusCompiler grammars. So `a^b` is one name, and `a ^ b` is a syntax
  error: there is no xor operator (#389).
- An instance declared without a body — `instance MEM_Game(oCGame);`, or
  several at once, `instance a, b(C);` (#383) — is its own node,
  `instance_forward_declaration`, so nothing that reads an instance body
  meets one without. Each name is a `GlobalInstance` (never a dialog, even
  under `C_INFO`), indexed into items/npcs/animations by parent as usual;
  extra names carry `declaredWith` like a comma-list variable. The NPC
  editor's reader refuses one: there is no body to edit.
- Three layout facts survive a save (#384). An `if` condition written
  without enclosing parentheses (`if x < 0`, `if (a) && (b)`) is
  `bareCondition` and is written back without them. A comment keeps its
  trailing whitespace. A multi-line statement's continuation lines keep
  their indentation relative to the statement: the source line's leading
  whitespace is `sourceIndent` on the action, and generation strips it before
  re-indenting, so a tab-indented source round-trips byte for byte and a
  space-indented one moves its continuation lines with the statement. The
  corpus treats `sourceIndent` like `line`, and whitespace in a value or a
  condition like whitespace in a raw action.

Engine semantics were not checked for any of these — the guarantee is source
fidelity (the regenerated guard has the same truth table), not that the
source is valid Gothic.

## NPC edit batch contract (#343)

`applyNpcEdits` resolves all targets and ranges against the original source.
Applying patches back to front preserves those coordinates only for disjoint
replacements. The old writer never checked this prerequisite: two writes to
`level = 1;`, first `2` and then `100`, could produce `200`.

A batch now validates before changing the text. At most one set/remove operation
may target a case-insensitively matched field/index or call-name/occurrence.
This includes absent targets, for which a source-range check alone cannot find
the conflict. Replacement ranges must be disjoint, and an insertion cannot sit
inside or at the start of a replaced/removed range. Removing an anchor's line
and inserting on that line is therefore a conflict too. Errors name the
zero-based edit indices; no partial result is returned. Sequential intent must
use separate calls so the second call obtains fresh ranges.

Disjoint targets still resolve against the original source, including later call
occurrences after removing earlier ones. Multiple pure insertions at one point
are compatible and retain edit order; repeated `addCall` deliberately creates
distinct calls. There is no silent last-write-wins rule.
`test/npc-edit-conflicts.test.js` covers same/absent/indexed fields, call
occurrences, set/remove conflicts, CRLF anchor deletion, different replacement
lengths, Unicode, stable insertions and explicit sequential edits.
Ten of fourteen regressions failed before the fix. The existing 28 NPC tests
remain green. The actual editor parser worker also rejects a conflicting batch;
the NPC dialog surfaces that error before assigning the result to sourceText.

Values, field names, call names and arguments are spliced in as given, so the
writer checks its own result (#540): it re-extracts the edited source and
requires one instance with the same name and parent, holding the statement
count the batch implies (one more per insertion, one fewer per removal). A
value carrying `;`, `}` or a line comment that ends its statement early, and
one that closes the instance and declares more, are refused with an
`NPC edit …` error instead of reaching the save's syntax check, which
accepts any well-formed file.

## Comments

- An AI_Output subtitle comment must be on the **same line** as the completed statement;
  next-line comments are standalone.
- Standalone comments in function bodies (including raw-mode condition
  bodies and conditional branches) become `CommentAction` entries —
  first-class actions whose `generateCode()` is the comment text.
- C_INFO instance bodies carry `propertyLeadingComments` /
  `propertyTrailingComments` / `trailingBodyComments`; files carry
  `SemanticModel.trailingComments` (EOF comments).

## Generation order

When a model has `declarationOrder` (i.e. it came from a parse), the
generator emits **strictly in that order** — no dialog-clustering
pull-forward, no synthesized section headers. Clustering and headers remain
the fallback for models (or entries) without order data, e.g. editor-created
content.

The clustering fallback now uses one function-emission registry per export
(#342), just as the declaration-order path does. Previously it recorded emitted
associated functions but never checked the registry before the next dialog,
so a shared condition, information function or choice target became duplicate
declarations. Leftover functions also checked dictionary keys rather than
declaration names. Both paths now identify declarations by their case-insensitive
function name, check before emitting and record every emitted function.
A single-dialog export gets its own registry; repeated exports remain independent.
`test/shared-function-generation.test.js` covers shared condition/info functions,
cyclic choices, absent/empty/partial/parsed order data and dictionary-key case
drift through hydration. Three of five regressions failed before the fix.

## Errored models

`generateSemanticModel` **throws** when `model.hasErrors` is truthy unless
`allowPartialModel: true` is passed (`CodeGeneratorOptions`). Scope: the
whole-model entry point only; `generateFunction`/`generateDialog` accept
hand-built partial models. Editor contract: the save path must surface this
error and gate auto-save on parse-errored files (slice 2 / E3 owns that UX;
until it lands, such saves fail visibly rather than silently corrupting).

**Nesting is bounded (#538).** The linking pass, hydration
(`deserializeSemanticModel`) and generation recurse once per conditional, and
the save path runs all three. Hydration overflowed the JS stack from about
900 nested `if`s, below the ~1,840 the build reached, so a file could open and
then fail to save. Calls inside calls are the other unbounded shape: every
call site keeps its arguments' text, so `f(f(f(…)))` grows the model
quadratically (10,000 levels made 287 MB). The build refuses either past
`MAX_NESTING_DEPTH` (256) with a `nesting_too_deep` error at the node that
crosses it, and any other overflow of the linking walk (a 20,000-clause
condition guard) with the same error at the deepest node. Either is an
errored model like a syntax error: it opens, names the line, and refuses a
save. Every model the build returns hydrates and generates. An expression is
no nesting at all: the walk does not descend into one (#541), so a
20,000-term sum builds and saves. The error walks
(`DaedalusParser.collectErrors`, `ErrorVisitor`) are iterative, so a syntax
error nested past the stack keeps its own line.

## Case-insensitive references

Daedalus is case-insensitive; the model preserves source casing but all
lookups tolerate case drift: `namesEqual` / `resolveCaseInsensitive`
(`src/semantic/name-utils.ts`, WeakMap-cached lowercase index) back
cross-references, choice-target clustering, and `findDialogForFunction`
(which also caches misses). Never normalize stored names — tolerance lives
in the lookups. A C_INFO function reference spelled unlike its declaration
keeps that spelling in `propertyReferenceSpelling` until it is relinked to a
function of another name (#395).

## Fidelity measurement (corpus)

`scripts/roundtrip-corpus.js` measures three tiers:

1. **Token fidelity (strict, failing):** original vs generated compared as
   tree-sitter token streams. Whitespace/line endings/BOM normalized;
   identifier case, literal text, string quotes, comment text, and token
   order must match exactly. Corpus config:
   `{ includeComments: true, sectionHeaders: false, preserveSourceStyle: true }`.
2. **Byte fidelity (reported, non-failing):** the file's bytes on disk
   against `iconv.encode(generatedText, source.encoding)` — what the editor's
   save path (`FileService.writeFile`) would write (#448). Neither side is
   normalized: generation writes the file's own line ending (#440), so a CRLF
   file that comes back as LF is drift. An encode loss the decoded-string
   comparison this tier used to be could not see, such as an unassigned byte
   `0x81` decoded to U+FFFD and written back as `0x9D`, now reports drift.
   Indentation preservation is the remaining gap (known:
   `CreateTopic`/`LogEntry` blank-line padding, N3; the residues are listed
   under the layout paragraph below).
   **Blank lines between top-level declarations are kept (#286).** The
   declaration pass records on each `declarationOrder` entry the blank lines
   before the declaration and its leading comments (`blankLinesBefore`), and
   blank lines inside a leading-comment block or between it and its
   declaration as empty `leadingComments` entries. A model built in code has
   no record and keeps the old spacing: none between consecutive globals, one
   otherwise. The smoke test's `BYTE_EXACT_FIXTURES` pins the fixtures that
   round-trip byte-identical, so byte drift in them fails rather than only
   being reported.
   **The layout the source had is re-emitted (#440).** The visitor records
   `lineEnding` from the file's first line break and the generator applies it
   once to the whole result, so a CRLF file stays CRLF; `emitOrdered` joins
   two declarations the source put on one line instead of breaking the line,
   with the whitespace `sameLineBefore` recorded between them (#397), so a
   tab-aligned pair stays aligned and a sibling after a multi-line
   declaration's closing `};` stays on that line; the action loop puts each
   entry back on its `line`,
   emitting the blank lines of a gap and continuing the previous line when the
   next entry starts on the same one; and `Dialog.propertyBlankLinesBefore`
   records the gaps in a `C_INFO` property list. What a save still reflows:
   a declaration's own leading indentation is not captured, a declaration after
   an inline `/* */` between same-line siblings moves to the next line, and a
   space-indented body is re-indented to the configured `indentChar`.
3. **Semantic drift + idempotence:** model summaries (including
   class/prototype/global name sets) across reparse.

**Save after an edit (#514).** The corpus only proves a file can be re-saved
untouched; the editor's real path is a save *after* the user changed the model,
and the edit-then-save defects (slice 2, 4 and 5) live outside it.
`test/roundtrip-edits.test.js` parses a fixture, edits the model the way the
editor does — a subtitle, a typed action's argument, a condition added to the
guard, a `C_INFO` property — then runs the save path as it actually is
(`JSON` → `deserializeSemanticModel` → generate, the hop across the IPC
boundary) and compares the result against the source carrying the same edit, as
token streams. The expected text is written in the test, never recorded from
the generator, so a generator that drops the edit or a statement beside it
fails. Add one case per edit family. Its first run caught a lost edit: a
subtitle edited on a line whose source had no `//` comment was never written,
because `DialogLine` preferred the parsed `inlineComment: false` over the
changed text — `inlineComment` now only forces a comment, it no longer
suppresses one.

The committed fixture corpus (`test/fixtures/corpus/`, 18 files, one per
construct family) runs fully strict via `test/roundtrip-corpus-smoke.test.js`
— all fixtures are in the green set and the test fails if any regresses.
The real MDK corpus is licensed/gitignored; run it locally with
`npm run test:roundtrip-corpus -- --root <mdk path>`. It is strict-green as of
#395 (1,725 files, exit 0); its one source syntax error is
`AI/AI_Intern/Externals.d`, a listing of bodiless engine prototypes that no
`.src` compiles, and `--strict` now fails on any file the grammar cannot parse
(#448), so that run names the exception:
`--allow-syntax-error <mdk path>/AI/AI_Intern/Externals.d`. "Fallback-decoded"
counts the files `parseFile` read as anything but UTF-8 — pure ASCII included,
since that reads as Windows-1252. Re-enabling the standalone CI corpus job is
slice 8's call.

## 2026-10-03 review validation

The original five-finding review was recorded at
[072b312](https://github.com/daniel-daga/daedalus-dialog-suite/blob/072b3122723bf12f050c262dedd574d71886077d/docs/plans/parser-review-2026-10-03.md).
Its settled contracts now live above; the completed plan is removed.

| Issue | Root boundary | Regression file | New tests |
|---|---|---|---:|
| #341 | Expression identity is independent of formatting | `test/dialog-property-expression-options.test.js` | 8 |
| #342 | One declaration identity registry per export | `test/shared-function-generation.test.js` | 5 |
| #343 | Original-coordinate patches require validated disjoint targets/ranges | `test/npc-edit-conflicts.test.js` | 14 |
| #344 | Assignment trivia and edits need explicit AST ownership | `test/commented-assignment-edits.test.js` | 17 |

These regressions reproduced 37 failures before their respective fixes; the
seven remaining cases guarded existing behavior. Combined local validation:
461 non-CLI parser tests, lint and typecheck passed using the real native binding
and real model hydration. The local environment still lacks the Tree-sitter CLI
and ts-node, so standard CI supplies grammar regeneration and both CLI tests.

On source tip `779763e16765c506570daa33016b753a3e49e018`,
[parser-tests](https://github.com/daniel-daga/daedalus-dialog-suite/actions/runs/37116593815/job/111184497434)
passed all **463 tests**, grammar generation, lint and typecheck.
The separate
[strict fixture corpus](https://github.com/daniel-daga/daedalus-dialog-suite/actions/runs/37116593815/job/111184497600)
also passed. The follow-up documentation commit changes no parser source.
No licensed MDK corpus or Gothic engine run was performed.

## Export and declaration boundaries (2026-10-04)

The five review failures had distinct root causes, reproduced before their fixes
in `daedalus-parser/test/review-export-boundaries.test.js`:

| Failure | Root cause | Settled contract |
|---|---|---|
| Single-dialog export leaves choice callbacks undeclared | Reachability walked only typed choices, while commented headers and unsupported branch statements are preserved as raw actions | The shared reference walk parses current raw action text with the Daedalus grammar and follows actual `Info_AddChoice` callback identifiers, including transitive targets and cycles |
| Function-key case drift crashes export | Reachability returns declaration names but export indexed the function dictionary by exact key | Resolve emitted definitions through the same case-insensitive lookup used by reachability |
| Style normalization inserts a success return in empty functions | Default body generation was enabled by `preserveSourceStyle: false` even for parsed empty bodies | Explicit empty-body metadata controls behavior independently of formatting; new functions retain their defaults |
| Comments after a body and before its semicolon disappear | Header and body capture left declaration footer trivia without an owner | Functions and dialogs carry JSON-safe `declarationSuffix` text, emitted after the current body and omitted with comments disabled |
| Standalone comments ignore `includeComments: false` | `CommentAction` ignored the options passed to its generator | Explicit comment suppression applies to standalone actions in ordinary, nested and raw condition bodies |

Raw choice analysis uses current action text rather than the historical
`callSites` index, so editing a callback or deleting a choice cannot resurrect
the old dependency. Strings, comment text, member-call names and declined
argument counts do not become references. Structured choices still use their
current editable fields. Invalid edited raw statements fail visibly rather
than producing an incomplete dependency export. Raw source remains verbatim;
this does not make its embedded comments structurally removable or turn its
statements into editable typed actions.

Footer trivia belongs to the declaration, independently of signature and body
edits. Its LF/CRLF and comment text survive official JSON hydration and repeated
parse/generate cycles. Existing JSON without footer metadata keeps its existing
behavior. The grammar and native binding are unchanged.

## Additional source-boundary review fixes

The follow-up review identified five distinct information-loss boundaries.
`test/review-source-boundaries.test.js` covers their fixes, current model edits,
official JSON hydration, three parse/generate cycles and related controls.

| Failure | Root cause | Contract after the fix |
|---|---|---|
| New NPC statements disappear inside block comments | Insertion used a physical newline without checking AST comment spans | Advance past complete trailing comments before inserting; retain CRLF and the instance boundary |
| Unresolved Latin-1 identifiers become quoted strings | Extraction omitted expression identity and the legacy generator recognized only ASCII identifiers | Mark every non-string source expression and use the grammar's identifier alphabet for the legacy fallback |
| Numeric spelling changes or becomes invalid exponent notation | Converting every literal to `Number` loses precision/spelling; JavaScript formats small/large values using unsupported exponents | Retain noncanonical tokens as strings or safe-integer action source metadata; expand edited finite numbers into decimal notation in properties, assignments, comparisons and numeric action fields |
| Comments between `)` and `;` disappear | Action capture stopped at the call node, before statement-level comment extras | Optional JSON-safe `sourceCall.statementSuffix` retains that gap for typed and generic calls; typed edits and arity changes still use current fields |
| Only the last trailing property comment survives | Each comment overwrote one dictionary slot | Keep the complete comment run, including its intervening whitespace, in the existing string slot |

For commented calls, suffix trivia belongs to the statement, separately from
the editable arguments. Subtitle ownership is determined using the completed
expression statement's ending row, including when a suffix comment spans lines.
With comments disabled, current canonical typed fields are generated as before.
The numeric representation uses existing `number | string` model fields and
expression flags rather than introducing a new JSON numeric wrapper. Non-finite
edited JavaScript numbers fail visibly instead of generating invalid code.

The initial 26 regressions failed before these fixes. The final 28 tests also
cover edited numeric values that require decimal expansion and existing safe
integer action-field types. All 489 non-CLI parser tests, `build:ts` and
typecheck pass locally using the real native Node binding, committed grammar
and real model hydration. The standard CI toolchain supplies Tree-sitter
regeneration, lint with the pinned dependencies and the two CLI help tests.

## Formatter safety and semantic header preservation

Six further review findings were reproduced before implementation. The first
regression run had 16 failures and three passing controls using the actual
native grammar, CLI entry points and official model hydration.

| Failure | Root cause | Contract after the fix |
|---|---|---|
| Malformed input replaces a destination with a partial reconstruction | The formatter only warned about parse errors, skipped the visitor error pass and wrote before optional verification | Reject source errors and validate generated syntax before writing, with or without verbose output |
| Windows-1252 string text becomes replacement characters | The formatter always decoded bytes as UTF-8; replacement characters inside strings still parse | Prefer valid UTF-8, otherwise Windows-1252; accept explicit input/output encodings, preserve input encoding by default and reject unrepresentable output before writing |
| Edited string properties become identifiers or function references | Generation inferred identity from spelling and JSON hydration linked matching strings to functions | Retain `propertyLiteralKeys`; expression metadata takes precedence, new descriptions default to literals and legacy JSON retains its inference behavior |
| Function and C_INFO header comments disappear or contaminate parameter keywords | Reconstruction had no header trivia ownership; parameter keyword extraction included its whole commented prefix | Capture AST token ranges and comment text in JSON-safe `sourceHeader`; patch current typed tokens, recover only the real parameter keyword and honor `includeComments` |
| Projected condition block comments gain indentation on each save | Generation indented every internal comment line | Indent the comment's first line only; preserve its interior text, including CRLF |
| Parser JSON stdout cannot be parsed as JSON | Human-readable banners were emitted before the JSON document | Suppress those banners in JSON mode |

Statistical encoding detection misclassified a German Windows-1252 regression
as an unsupported encoding with high confidence; on the MDK, jschardet read
German files as ISO-8859-7 or x-mac-cyrillic and chardet as ISO-8859-2, and
neither recognises Windows-1251 in script-sized text (#395). So one detector of
byte rules, `daedalus-parser/source-encoding` (`detectSourceEncoding`, also a
static on `DaedalusParser`), serves `parseFile`, the formatter, the corpus
script and the editor's `FileService` and metadata reads: pure ASCII →
Windows-1252, valid UTF-8 → UTF-8, Central European bytes → Windows-1250
(a byte Windows-1252 leaves unassigned, or renders as punctuation where a
Central European letter belongs, or two distinct ambiguous ones), anything else
→ Windows-1252. A leading UTF-8 BOM is dropped before decoding, so a file that
has drifted one byte out of UTF-8 is not read as `ï»¿` plus two errors at 1:1
(#444). It reads all 1,725 MDK files as Windows-1252 but
two, which hold literal UTF-8 replacement characters from an earlier bad save.
Other encodings, Windows-1251 among them, must be named (`encoding`,
`--encoding`). The module is pure JS, so the editor's main process imports it
without loading the native addon.

Header comment metadata belongs to the declaration, separately from its editable
signature. Changes in parameter count or keyword presence move the original
comments ahead of the current canonical header. Ordinary token edits preserve
their original comment gaps. The metadata survives JSON hydration and remains
active when source-style preservation is disabled. An integration regression
also exposed mixed dictionary-key/current-name tracking for renamed dialogs;
generation now records the current declaration name consistently and emits it
once.

The 22 follow-up tests cover destination preservation (including in-place
formatting), UTF-8 and legacy encoding paths, edited literals and function-name
collisions, legacy JSON, expression precedence, header edits and arity changes,
comment removal, LF/CRLF block comments and three hydrated roundtrip cycles.
All 513 parser tests, grammar regeneration, lint, typecheck and the strict
synthetic fixture corpus pass locally with the real native Node binding.
No licensed MDK corpus or Gothic engine run was performed.

## Reference grammars (#383)

Two open-source Daedalus grammars, both MIT-licensed ANTLR, reverse-engineered
like ours rather than taken from the original compiler. Where they agree, treat
that as strong evidence; where they disagree, the call is a decision.

- **DaedalusLanguageServer** (kirides), `antlr_parser/Daedalus.g4`, checked at
  `ecb1805`. Maintained. Covers zParserExtender's `META` block and `namespace`.
- **DaedalusCompiler** (dzieje-khorinis), `src/Common/Grammars/Daedalus.g4`,
  checked at `7fc9871` (2020). Its extended syntax adds `while`, `break`,
  `continue` and `extern func`. Its `test/` holds two `.d` files and about
  thirteen C# files with inline Daedalus snippets.

Checked against ours on 2026-10-10:

| Construct | DLS | DaedalusCompiler | Ours |
|---|---|---|---|
| `@`/`^` continuing an identifier | yes | yes | yes (#383) |
| `var int a, b;`, `const int A = 1, B = 2;` | yes | yes | yes (#383) |
| `instance a, b(C);` without a body | yes | yes | yes (#383) |
| float `1e5`, `.5`, `5.` | yes | yes | yes (#383) |
| array parameter `var int a[3]` | yes | yes | yes (#383) |
| `&=`, `\|=` | yes | no | no, by decision (#389) |
| `extern func` | no | yes | no, by decision (#389) |
| `\"` escape in a string | no | yes | no, by design (#389) |
| `^` as xor | no | no | no, removed (#389) |
| `while`/`break`/`continue` | no | yes | no (#392) |
| `namespace`, `META` | yes | no | yes, accepted and preserved (#392) |
| `test NAME { … };` | no | no | yes, accepted and preserved (#392) |

`META { … };`, `test NAME { … };` and `namespace NAME { … };` are
zParserExtender's Union extension, not the original compiler's syntax. They are
carried, not modelled: the grammar keeps each block as one node, the model holds
it as a `raw` declaration-order entry with its verbatim source text, and a save
writes it back byte for byte. Nothing reads inside one, so a `test` block's
`INSTANCE` or a `namespace` body's `const` never enters the symbol tables and
the NPC/quest surfaces never see it. zPE writes `META` entries with or without a
trailing semicolon, so both parse. `while`/`break`/`continue` remain out — the
row above is untouched.

The four #389 rows were settled by one rule: accept only what there is
evidence the game's compiler accepts, since a construct the editor accepts and
the game rejects surfaces only in Gothic. None occurs in LeGo, Ikarus or the
corpus. Escapes stay out for a second reason: a string ending in a backslash,
such as a path, would swallow its closing quote.

Both accept keywords as names, `var func`/`var instance`, `a.b.c`, `else if`,
`null` and `nofunc`, as ours does. Our class bodies allow assignments and our
`if` takes any expression, where both are stricter; that looseness is
deliberate for an editor.
