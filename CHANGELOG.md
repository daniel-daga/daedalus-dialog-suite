# Changelog

What each published Windows build changed, newest first. Build Windows adds a
build here when it publishes it; write new notes in `RELEASE_NOTES.md`, not here.
Builds before 31 had no release notes.

## Build 48 — 2026-12-09

- #537: Replace world mesh checks a re-exported .3DS, compiles it and hands it to Spacer, then reopens the world
- #537: Editing a light says the game keeps the last light bake until Spacer compiles light again
- #536: The NPC preview sheathes melee, two-handed, bow and crossbow weapons where the game does
- #575: Closing a world no longer loses a queued save, and a slow request no longer times out the save behind it
- #576: A parser worker whose reply finds its channel closed no longer crashes
- #583: The script index and world workers no longer crash when a reply finds their channel closed
- #577: Only .src lists reachable from Gothic.src or the system lists decide which scripts are indexed
- #577: A new NPC the .src lists leave out is reported instead of silently missing from the project
- #419: "Replace mesh…" in the Assets panel imports a .3DS into the GMBT project, compiles it and gives it to the selected VOBs

## Build 47 — 2026-11-18

- #581: World editor lists the project's worlds before one is open, so opening a world is one click
- #580: The NPC editor splits into Character and Routines tabs, with appearance in its own column beside the preview
- #553: A project's script analysis walks each function body once, reusing the call it projects
- #562: Problems Kind options show finding counts, respecting the search, type and location filters
- #559: SRC headers and missing scripts no longer reintroduce unused reference files into project diagnostics
- #560: All findings open details inside Problems; large lists render 50 rows per page without rescanning on tab entry
- #561: Simplify the top bar with a project dropdown, a single theme menu, and compact project actions.
- #564: The NPC editor groups fields as identity, routines, combat and appearance, shows routines as cards, and Ctrl+S saves
- #566: Closing a world or switching project while it is being saved lets the save finish instead of losing it
- #565: World findings in Problems show their location, and Show in World jumps to them in the World Editor
- #567: A function overload's body is indexed (spawns, routines, voice ids, calls) and listed in Problems as a hint
- #569: A compilation list the editor cannot resolve no longer makes every other list's excluded scripts reappear
- #568: Scripts a .src list excludes stay out of the project when they change on disk, and editing a .src re-indexes
- #572: Watching a large project no longer resolves every file's real path on the main process
- #574: Problems checks a function overload's voice ids, subtitles, KnowsInfo and choices
- #574: Renaming a choice target that has an overload is refused, and the refused name is put back

## Build 46 — 2026-11-14

- #559: Project indexing respects SRC lists so unused reference scripts no longer cause project errors
- #558: Syntax-error details stay in Problems instead of replacing the Dialog Editor

## Build 45 — 2026-11-13

- #557: Functions with different parameter signatures no longer cause duplicate-declaration errors
- #556: Problems gains type, location, kind and text filters, and shows Scanning instead of a false empty result
- #554: Large projects retain all indexed scripts for complete analysis instead of reverting files to Pending
- #555: Parse errors show the file first, with one clear warning and actions to edit externally and reload
- #543: A world or asset that crashes the ZenKit reader no longer closes the editor and its unsaved scripts
- #541: A project's scripts are analysed faster, and the editor no longer holds per-call index data
- #546: Saving a large constants or globals file no longer freezes the window while the code is generated
- #544: Opening a project skips links that lead outside its folder, so it lists no files the editor refuses to open

## Build 44 — 2026-11-12

- #541: Scripts are analysed about a fifth faster when a project loads
- #538: A deeply nested script opens with an error naming its line instead of failing to load or to save
- #540: The NPC editor refuses a value that would break the instance instead of saving it
- #539: A file with a syntax error opens without a long stall, however the error is shaped

## Build 43 — 2026-11-06

- #514: A dialog line's edited subtitle is saved even when the line carried no inline comment
- #410: Particle effects draw in the World viewport from the project's own C_PARTICLEFX definitions
- #426: The NPC editor's preview draws the melee weapon the form selects
- #406: A searched asset that can be placed — a compiled MOB model included — stays in the Assets list
- #530: A negated Npc_KnowsInfo in a quest condition stays structured instead of reading as unknown
- #422: Space, X and PageUp/Down lift and lower a VOB in rotate mode instead of rolling it
- #434: An If card heads its condition with If and the row under it with Effect
- #434: An autocomplete field's clear and follow-reference buttons sit side by side instead of on top of each other
- #499: Trialogue voice ids are no longer flagged as malformed
- #417: A Locator tab lists the world's item VOBs within a radius, bad instances only, by name
- #430: The "+" menu adds a Comment note — a // line in the function body, edited and saved with the script
- #436: A dialog line inside an expanded choice can be dragged into a new order again
- #526: The Items tab lists the project's items as soon as it opens, with no NPC selected first
- #418: The Items tab adds picked items to the selected chest with counts, as one undo
- #525: A keyboard turn that cancels itself out puts the VOBs back on screen instead of leaving them turned
- #412: An Items tab lists the project's item instances with previews, and places one as an oCItem
- #428: The New NPC dialog offers the project's `GIL_` guild constants, with autocomplete
- #433: View Source shows the dialog's own .d file with the file's line numbers, scrolled to the dialog
- #521: A selected waypoint nudges and turns from the keyboard, as a VOB does
- #522: A file that writes `};` before an `else` saves back that `;`
- #529: An Npc_KnowsInfo(...) == FALSE gate evaluates in the simulator instead of reading as unknown

## Build 42 — 2026-11-05

- #424: Items in the World view draw as their mesh, resolved from the item's script instance
- #425: Adding a waypoint selects it, and the dialog can place it in front of the camera
- #423: A waypoint's facing turns with the rotate gizmo, and G drops it to the ground
- #392: zParserExtender mods open — `META` headers, `test` blocks and `namespace` are preserved as written
- #432: "Else If" is a real action — an "Else If" button chains it, and the file keeps the form it was written in
- #441: The NPC preview keeps the camera where it was set when a head, body or armour changes
- #435: A new NPC Knows Dialog condition defaults to the other NPC (the player), not self
- #515: A .d file with a UTF-8 BOM opens without junk characters on its first line
- #427: A new NPC lands in the mod's own Story/NPC folder, not the MDK's Monster folder
- #442: A male NPC's head-mesh suggestions no longer offer the female HUM_HEAD_BABE* meshes

## Build 41 — 2026-11-04

- #325: Named quest stages — declare a stage, set it in a dialog, and branch on it with a "Stage" condition card
- #491: A refused quest upgrade no longer leaves the quest declared but never set
- #487: A variable delete is refused while its file has unsaved changes, so the next save can't bring it back
- #518: An expanded choice whose target file is not open is read-only, and says why
- #517: Install & Restart saves the open world first, and refuses to install when that save fails
- #469: An NPC file added with a new prototype shows up in the NPC list without reopening the project
- #509: Editing the world re-runs the Problems scan, so a routine hint clears once its bed or waypoint is moved
- #423: A waypoint's facing turns with the rotate gizmo, and the turn saves with the world
- #414: The World editor's move gizmo follows the selected VOB's own axes, with a click for world axes

## Build 40 — 2026-11-03

- #511: A save no longer fails because another program is holding the script for a moment
- #454: Saving a script a world or NPC preview holds no longer leaves a stray copy beside it
- #464: A choice that targets its own function keeps the seeded first line in step with the choice text
- #463: Expanding a choice whose target is declared in another file shows its actions instead of "Function not found"
- #397: A save keeps the whitespace between two declarations that shared a line, so tab-aligned pairs don't reflow
- #462: Inserting a condition template into an "or" condition keeps the condition's meaning
- #461: Tabbing through the Conditions panel no longer marks the file dirty or adds undo steps
- #453: Turning auto-save off while a save is running no longer writes one more file
- #512: A project save and a migration that spell the same file two ways can no longer race each other
- #437: A symlinked asset catalog file is refused on open, as it already was on save
- #473: A file changed outside the editor is parsed once per watcher batch instead of twice
- #472: A file whose parse timed out is retried on the next read instead of being cached as "broken"
- #471: Reload no longer keeps a model parsed before the reload; opening a project resets the stale-parse guard
- #470: A project's files are read in one fixed order, so which file owns a twice-declared name no longer changes between opens
- #485: The delete confirmation lists exactly what is deleted, and says when the dialog belongs to another file
- #516: A dialog delete no longer keeps a function alive because a description mentions its name
- #468: An NPC deleted or renamed in a script leaves the NPC list without reopening the project
- #492: An NPC editor save re-indexes its file, so the routine it changed is current everywhere
- #478: The asset thumbnail cache stops growing forever, keeping the newest 1024 images
- #498: Two voice findings on repeated lines in one function are two rows, not one
- #490: The NPC editor refuses a save when the NPC body changed since the form read it
- #489: A routine save refuses a draft whose function changed, instead of rewriting the wrong lines
- #466: A constant or variable ingested after an NPC was selected reaches the merged model
- #465: An NPC whose dialogs spell its name in another case is one NPC row, with all its dialogs
- #484: Renaming a dialog lists the other files whose Npc_KnowsInfo names it, instead of nothing
- #496: A dangling `Npc_KnowsInfo` is reported in a raw `if` guard or condition body, not only an extracted one
- #483: A search hit inside a choice function opens that function under the dialog that owns it
- #475: Install & Restart now closes the editor instead of leaving it open under the running installer
- #476: Clicking X twice no longer closes the window with the unsaved-changes prompt still on screen
- #486: A dialog whose choices all sit inside an if/else can be expanded in the tree
- #482: Recent tabs and search results open their dialog when the file was opened without a project
- #481: A description typed and then saved with Ctrl+S is written to the file, not silently dropped
- #501: A Problems scan no longer spends ~40 ms matching free points, one world name at a time
- #497: NPC routines and start states are no longer reported as unreferenced functions
- #493: A `Topic_`-spelled quest keeps its MIS edges, so its diary stays in story order
- #494: A refused quest title save shows its error instead of leaving the field open
- #488: A quest that ends inside an if no longer shows "In Progress", and its upgrade sets MIS_
- #474: Worker docs: the parser pool starts on the first parse request, not at module load
- #479: The security doc credits the settings/options shape checks to the one save handler that makes them
- #495: Quest docs: MIS_ is appended to the end of the declaring file; the create flow is RegisterTopicDialog
- #500: Problems panel docs list all 18 rule ids and all nine reference inputs
- #507: Dev builds refuse navigation to a page whose host only looks like the dev server
- #444: A missing semicolon is a syntax error; Polish/Czech and BOM'd Windows scripts decode right
- #450: Opening a file that is already open and edited no longer replaces the edits with the disk copy
- #451: The Undo and Redo buttons wait for a pending edit, so the step you meant is the step you get
- #452: A routine, diary or NPC-editor save can be undone like any other edit
- #440: Saving keeps a script's own line endings, blank lines and the statements you grouped on one line
- #443: Edits ship half the data — a dialog no longer carries its own body over IPC
- #445: Clearing an NPC's daily routine and filling another field in the same visit no longer conflicts
- #429: The NPC creator's start routine sits below its routines and fills itself with the first one
- #458: Save-time validation also checks actions nested inside an if/else branch
- #459: Adding a choice or a quest step to an empty if/else branch works
- #460: The Teach arguments field keeps a typed comma, so another argument can be added

## Build 39 — 2026-11-01

- #431: VOB folders made after Save As are saved beside the copy, not the file it was saved from

## Build 38 — 2026-10-31

- #404: Q and E turn a VOB about the vertical in both gizmo modes; in turn mode A/D lean it sideways
- #405: Flying moves at one steady speed instead of one per pivot distance, so a Space tap is a step and not a kilometre
- #415: Ctrl+S, Ctrl+A and Ctrl+W keep working while the right mouse button is held in the world view

## Build 37 — 2026-10-21

- #408: Lights and particles have distinct marker shapes; solid 3D waypoint arrows show their stored facing
- #409: World markers can be hidden, occluded, faint or fully visible, with an independent camera-distance limit
- #403: Finer VOB keyboard movement with millimetre Ctrl taps and smooth holds.

## Build 36 — 2026-10-14

- #399: The asset browser lists source assets (3DS, ASC, MDS, MMS, TGA) by default; the rest behind its filter

## Build 35 — 2026-10-13

- #394: The GMBT quick test and asset compile no longer fail on files locked by an open world
- #262: Decals are drawn with their own blend — additive glows, cut-outs and multiplies, not all as transparency
- #318: Problems hints when a routine state has no bed, bench or other mob near its waypoint
- #391: Editing a decal's size, alpha weight or blend redraws it at once
- #395: Saving keeps a dialog condition as it was written; editing one condition rewrites only that one
- #395: Scripts open with the right characters: German files are no longer misread as Central European, and „“€ show correctly

## Build 34 — 2026-10-11

- #388: Putting a VOB placement down (right-click, Esc) selects the last VOB it placed
- #387: World editor: 1 and 2 switch move/turn (W and E no longer do); in turn mode WASD, Space and X turn the selection
- #386: Moving VOBs with the keys is faster by default; Ctrl moves slower, like the camera
- #390: A file deleted or re-added outside the editor while it was being re-read no longer comes back stale
- #382: A file edited twice in quick succession outside the editor no longer reverts to the first edit
- #381: A world still opening when you close or switch projects no longer leaves an error in the next World view
- #379: Closing, switching or reloading the project now asks before discarding unsaved world edits
- #380: Outside file edits still being read when you switch projects no longer show up in the new project
- #378: Saving no longer overwrites an outside edit to the file after you opened Review Changes

## Build 33 — 2026-10-09

- #367: Save As: write the world to a new .zen file
- #366: Place an asset by double-clicking it in the asset browser, or selecting it and pressing Space
- #364: Place in World stays armed until right-click or Esc, with an optional random Y; its clicks go through VOBs
- #373: Paste lands in front of the camera, standing on the ground
- #372: Drop to ground rests the model's base on the ground, or sinks it in with the new "Into ground"
- #374: Delete removes a VOB straight away; the confirm only appears when its children would go too
- #358: Holding a nudge key moves the selection smoothly, and undoes in one step
- #363: Hold Ctrl to slow the fly camera, as Shift speeds it up
- #362: The selected VOB is outlined instead of tinted yellow
- #368: Bushes and other card meshes are no longer placed upside down
- #371: The viewport no longer twitches when a VOB is added or removed in a world with missing textures
- #369: Clicking quickly through meshes in the asset browser no longer turns the app white
- #375: The asset preview spins on its own and shows the model's size
- #361: Asset search finds a raw .3DS by its source file name
- #360: Asset browser rows give their width to the file name
- #357: Asset browser filters stay usable in a narrow panel
- #324: The quest page is the quest's diary: edit its entries in place, and upgrade an implicit quest to MIS_
- #323: Quest conditions read "Quest X is running / completed / not running …", with the quest picked by its diary title
- #304: New dialog action "Use Item" (B_UseItem): an NPC uses an item, e.g. smokes a joint
- #275: Help button (or F1) shows every keyboard shortcut
- #355: String constants are edited as plain text, without their quotes
- #321: Waypoint pickers open their list on focus, like the other autocompletes

## Build 31 — 2026-10-08

- #285: New NPC editor: edit an existing NPC's attributes, talents, weapons and looks from the NPC list
- #298: The NPC editor shows a live preview of body, head and armour beside the form
- #311: Scrub Gothic animations in the NPC preview
- #306: NPC preview: correct texture orientation, texture variants and head/neck join
- #309: NPCs are drawn with their real meshes at their spawn points in the World view
- #315: Routine mode in the World view: see and edit an NPC's daily routine on the waynet
- #317: Edit an NPC's routine as a table in the NPC editor
- #316: Create a routine for an NPC that has none, and add routine variants
- #319: Routines, spawns and NPCs re-index when a script changes outside the editor
- #322: Quest steps as dialog actions: pick a quest by its diary title; new quests are declared automatically
- #278: Create log notes (LOG_NOTE) and see the diary title of a Log Entry's topic
- #280: Log Entry and other autocompletes open their list on focus
- #277: Default settings for new dialogs
- #279: Dialog numbers (priority) start at 1
- #281: The NPCs tab lists every NPC, not only those that already have a dialog
- #283: The important/permanent checkboxes match what the file says
- #264: Writes the scripts' subtitles into the OutputUnits database (OU.BIN / OU.CSL)
- #265: Warns when the OutputUnits database looks like another language
- #286: Saving no longer changes the blank lines between declarations
- #340: Saving keeps if/else blocks and every statement in dialog functions
- #328: Saving keeps conditions, comparisons and call arguments exactly as written
- #344: Saving keeps comments, literals and quoted arguments in place
- #300: Reloading a file changed outside the editor no longer overwrites your edits
- #301: Deleting a file outside the editor no longer loses edits not yet applied
- #299: Closing the window asks before discarding unsaved world edits
- #334: Opening another world asks before discarding unsaved world edits
- #302: Ctrl+S in the World view saves only the world
- #288: Asset browser: filter by VOB vs MOB
- #289: Asset browser: filter by file format
- #294: Uncompiled mod assets (raw .3DS/.ASC/.TGA) show up in the asset browser
- #297: Preview a raw .3DS without compiling it
- #296: Compile a mod's assets with GMBT from the asset browser
- #295: File many assets into a category at once
- #290: Placing an asset picks the VOB class automatically
- #291: Placed VOBs collide by default; bushes and grass do not
- #292: Moving or rotating a parent VOB moves its children
- #293: Reparent a whole selection at once in the scene tree
- #270: A MOB's interaction scheme is shown, read off its visual
- #266: A GMBT quick test that fails says why
- #351: Saving a script on Windows no longer fails while an NPC preview or a world is open
