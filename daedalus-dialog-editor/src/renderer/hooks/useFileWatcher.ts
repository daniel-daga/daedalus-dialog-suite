import { useEffect, useRef } from 'react';
import { useProjectStore } from '../store/projectStore';
import { useFileStore, hasUnsavedChanges } from '../store/fileStore';
import { planExitDialogsForAddedFile } from '../utils/npcExitDialog';
import { flushAllPendingEdits } from '../utils/pendingEditFlushRegistry';
import type { FileChangeEvent, SemanticModel } from '../types/global';

// Batch window for external 'change' events. A bulk operation (git checkout,
// branch switch) fires one event per touched file; handling each immediately
// used to cost an O(project) store cascade per event. Changes are buffered for
// this window, deduped by path, re-parsed with bounded concurrency, and
// applied through a single projectStore.updateFileModels call — one
// parsedFiles clone, one parseGeneration bump, at most one re-merge.
const CHANGE_BATCH_WINDOW_MS = 250;

const pendingChangedPaths = new Set<string>();
let changeFlushTimer: ReturnType<typeof setTimeout> | null = null;
let sourceListTimer: ReturnType<typeof setTimeout> | null = null;
// Watcher work runs one task at a time, in event order: a batch still parsing
// X would otherwise finish after a newer batch, add or unlink of X and
// overwrite its model and index with older ones (#382, #390). A flush collects
// its paths when it starts, so changes queued behind a slow task coalesce into
// the next one.
let flushChain: Promise<void> = Promise.resolve();

function enqueue(task: () => Promise<void> | void): void {
  const isCurrent = captureProjectSession();
  flushChain = flushChain
    .then(() => (isCurrent() ? task() : undefined))
    .catch((err) => {
      console.error('[FileWatcher] Watcher task failed:', err);
    });
}

function clearPendingChanges(): void {
  pendingChangedPaths.clear();
  // A flush still running belongs to the ended subscription and drops its own
  // result (#380); the next project's batches must not queue behind it.
  flushChain = Promise.resolve();
  if (changeFlushTimer !== null) {
    clearTimeout(changeFlushTimer);
    changeFlushTimer = null;
  }
  if (sourceListTimer !== null) {
    clearTimeout(sourceListTimer);
    sourceListTimer = null;
  }
}

function queueChangedFile(filePath: string): void {
  pendingChangedPaths.add(filePath);
  if (changeFlushTimer === null) {
    changeFlushTimer = setTimeout(() => {
      changeFlushTimer = null;
      enqueue(flushChangedFiles);
    }, CHANGE_BATCH_WINDOW_MS);
  }
}

/**
 * Hook that watches the project directory for external file changes.
 *
 * When a .d file is added, changed, or removed outside the editor, the
 * corresponding semantic model cache is invalidated and re-parsed so the
 * UI stays in sync with the file system. A change to a .src compilation list
 * re-indexes the project.
 */
export function useFileWatcher(): void {
  const projectPath = useProjectStore((s) => s.projectPath);
  const scriptsRoot = useProjectStore((s) => s.scriptsRoot);
  const watchRoot = scriptsRoot ?? projectPath;
  const unsubscribeRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    if (!watchRoot) {
      // No project open — make sure watcher is stopped
      window.editorAPI.stopFileWatcher().catch(() => {});
      return;
    }

    // Start the file watcher for this project
    window.editorAPI.startFileWatcher(watchRoot).catch((err) => {
      console.error('[useFileWatcher] Failed to start watcher:', err);
    });

    // Subscribe to change events from the main process
    const unsubscribe = window.editorAPI.onFileChanged((event: FileChangeEvent) => {
      handleFileChange(event);
    });
    unsubscribeRef.current = unsubscribe;

    return () => {
      // Clean up on unmount or project change; buffered changes belong to the
      // watcher subscription that just ended, so drop them.
      unsubscribe();
      unsubscribeRef.current = null;
      clearPendingChanges();
      window.editorAPI.stopFileWatcher().catch(() => {});
    };
  }, [watchRoot]);
}

/**
 * A compilation list was added, edited or removed: which scripts the project
 * holds may have changed, so the whole index is taken again (#568). A bulk
 * operation touches several lists; they share one refresh.
 */
function queueSourceListChange(): void {
  if (sourceListTimer !== null) return;
  sourceListTimer = setTimeout(() => {
    sourceListTimer = null;
    enqueue(() => useProjectStore.getState().refreshProjectIndex());
  }, CHANGE_BATCH_WINDOW_MS);
}

function handleFileChange(event: FileChangeEvent): void {
  const { type, filePath } = event;

  if (/\.src$/i.test(filePath)) {
    queueSourceListChange();
    return;
  }

  switch (type) {
    case 'change':
      queueChangedFile(filePath);
      break;

    case 'add':
      // A queued change is subsumed by the add's own parse.
      pendingChangedPaths.delete(filePath);
      enqueue(async () => { await handleFileAdded(filePath, useProjectStore.getState()); });
      break;

    case 'unlink':
      // A queued change must not resurrect the removed file.
      pendingChangedPaths.delete(filePath);
      enqueue(() => {
        // Drain editor debounces before checking whether the open file has
        // unsaved work. Read the store after flushing so the pending text
        // cannot be lost when the file slot is closed.
        flushAllPendingEdits();
        handleFileRemoved(filePath, useProjectStore.getState(), useFileStore.getState());
      });
      break;
  }
}

/**
 * Captures the active project session; the returned check is false once that
 * session is closed or replaced, so async watcher work started for one
 * project never lands in the next (#380).
 */
function captureProjectSession(): () => boolean {
  const session = useProjectStore.getState().getProjectSession();
  return () => useProjectStore.getState().getProjectSession() === session;
}

/** Inject the source file path into symbols for cross-file tracking. */
function injectFilePathIntoSymbols(semanticModel: SemanticModel, filePath: string): void {
  if (semanticModel.constants) {
    Object.values(semanticModel.constants).forEach((c: any) => { c.filePath = filePath; });
  }
  if (semanticModel.variables) {
    Object.values(semanticModel.variables).forEach((v: any) => { v.filePath = filePath; });
  }
}

/**
 * Flush the buffered 'change' events: open files are reloaded or marked
 * conflicted individually (their state is read at flush time, not event
 * time); every changed file's share of the index is re-read in one update,
 * and the background files' models are applied in one batched store update.
 */
async function flushChangedFiles(): Promise<void> {
  const paths = Array.from(pendingChangedPaths);
  pendingChangedPaths.clear();
  if (paths.length === 0) return;
  const isCurrent = captureProjectSession();

  // Bring debounced editor controls into the store before deciding whether a
  // disk change may reload the open file or must raise a conflict.
  flushAllPendingEdits();

  if (!useProjectStore.getState().projectPath) {
    // Project closed while the batch was buffered — nothing to update.
    return;
  }

  const backgroundPaths: string[] = [];
  for (const filePath of paths) {
    // Live state, not the map captured above: every earlier `await` in this
    // loop lets the renderer commit an edit, and a file that is dirty *now*
    // must take the conflict path rather than the disk copy (#449).
    const currentStore = useFileStore.getState();
    const openFileState = currentStore.openFiles.get(filePath);
    if (!openFileState) {
      backgroundPaths.push(filePath);
      continue;
    }

    // If the file has unsaved changes in the editor (model- or source-dirty, or
    // already in conflict), record an external conflict instead of overwriting
    // the user's work — the conflict dialog then drives resolution (E4).
    if (hasUnsavedChanges(openFileState)) {
      currentStore.markExternalConflict(filePath);
      continue;
    }

    // Clean file: reload in place (preserves activeFile, reuses the slot — N3).
    try {
      await currentStore.reloadFile(filePath);
    } catch (err) {
      console.error('[FileWatcher] Failed to reload open file:', filePath, err);
    }
    if (!isCurrent()) return;
  }

  // Re-read each changed file's share of the index with bounded concurrency —
  // one read per path, and one parse: main hands back the model it parsed on
  // the way, so the batch does not ask for the same file twice (#473). The
  // models are applied only to the background files: an open one holds the
  // editor's own model, or is in conflict, and must not take the disk's.
  const models = await useProjectStore.getState().reindexFiles(paths);
  if (!isCurrent()) return;

  const updates: Array<{ filePath: string; model: SemanticModel }> = [];
  for (const filePath of backgroundPaths) {
    const model = models.get(filePath);
    if (!model) continue;
    injectFilePathIntoSymbols(model, filePath);
    updates.push({ filePath, model });
  }

  if (updates.length > 0) {
    useProjectStore.getState().updateFileModels(updates);
  }
}

/**
 * A new .d file was added to the project — parse and index it. Exported for
 * the editor's own new files (Create NPC), which the watcher suppresses as
 * self-writes.
 *
 * Answers whether the file joined the project. `createdByEditor` is for a file
 * the editor just wrote on the user's behalf: if the SRC lists leave it out it
 * is reported where the user sees it (#577). A file dropped in from outside is
 * the user's own, and excluding it stays a console line.
 */
export async function handleFileAdded(
  filePath: string,
  projectStore: ReturnType<typeof useProjectStore.getState>,
  options: { createdByEditor?: boolean } = {},
): Promise<boolean> {
  const isCurrent = captureProjectSession();
  // Main decides whether the project's SRC lists compile this file. One they
  // leave out is not part of the project, whoever created it (#568). A failed
  // question is not an exclusion: unknown membership must not hide a file.
  const isSource = await window.editorAPI.isProjectSource(filePath).catch(() => true);
  if (!isCurrent()) return false;
  if (!isSource) {
    console.warn('[FileWatcher] Not indexing a script the SRC lists exclude:', filePath);
    if (options.createdByEditor) projectStore.reportUncompiledScript(filePath);
    return false;
  }

  // Register the file path in the project
  projectStore.addProjectFile(filePath);

  // Parse and cache it
  try {
    const semanticModel = await window.editorAPI.parseDialogFile(filePath);
    if (!isCurrent()) return false;
    injectFilePathIntoSymbols(semanticModel, filePath);

    projectStore.updateFileModel(filePath, semanticModel);
    await projectStore.reindexFiles([filePath]);
    if (!isCurrent()) return false;

    // If the file contains dialog metadata, add it to the dialog index
    if (semanticModel.dialogs) {
      for (const [dialogName, dialog] of Object.entries(semanticModel.dialogs)) {
        const npc = dialog?.properties?.npc;
        if (npc) {
          projectStore.addDialogToIndex({
            dialogName,
            npc: typeof npc === 'string' ? npc : String(npc),
            filePath,
          });
        }
      }
    }

    // If the file introduces NPCs that have no dialogs yet, auto-create their
    // EXIT dialog file (issue #141)
    await autoCreateExitDialogFiles(filePath, semanticModel, isCurrent);
  } catch (err) {
    console.error('[FileWatcher] Failed to parse new file:', filePath, err);
  }
  return true;
}

/**
 * Issue #141: a new NPC .d file dropped into the project should automatically
 * get a DIA_<NPC>.d file with the standard EXIT dialog. The editor's own
 * writes are suppressed by the file watcher, so each generated file is fed
 * back through handleFileAdded to parse and index it immediately.
 */
async function autoCreateExitDialogFiles(
  addedFilePath: string,
  model: SemanticModel,
  isCurrent: () => boolean
): Promise<void> {
  const projectStore = useProjectStore.getState();
  const plans = planExitDialogsForAddedFile({
    model,
    addedFilePath,
    npcPrototypes: projectStore.npcPrototypes,
    dialogIndex: projectStore.dialogIndex,
  });

  for (const plan of plans) {
    // Never overwrite an EXIT dialog file that already exists on disk
    const existing = await window.editorAPI.readFile(plan.filePath).catch(() => null);
    if (typeof existing === 'string' && existing.length > 0) continue;
    if (!isCurrent()) return;

    try {
      const result = await window.editorAPI.writeFile(plan.filePath, plan.content);
      if (!result?.success) {
        console.error('[FileWatcher] Failed to create EXIT dialog file:', plan.filePath);
        continue;
      }
    } catch (err) {
      console.error('[FileWatcher] Failed to create EXIT dialog file:', plan.filePath, err);
      continue;
    }
    if (!isCurrent()) return;

    await handleFileAdded(plan.filePath, useProjectStore.getState(), { createdByEditor: true });
  }
}

/**
 * A .d file was removed from the project — clean up caches.
 */
function handleFileRemoved(
  filePath: string,
  projectStore: ReturnType<typeof useProjectStore.getState>,
  fileStore: ReturnType<typeof useFileStore.getState>
): void {
  // Close the file in the editor if it was open. But if it holds unsaved work
  // (N5: external delete/rename of a dirty file), keep the FileState — the only
  // copy of the user's edits — and mark a fileMissing conflict so the dialog
  // can offer to restore it.
  const openFileState = fileStore.openFiles.get(filePath);
  if (openFileState) {
    if (hasUnsavedChanges(openFileState)) {
      fileStore.markExternalConflict(filePath, { fileMissing: true });
    } else {
      fileStore.closeFile(filePath);
    }
  }

  projectStore.dropFileFromIndex(filePath);

  // Remove from project cache — clearing the cache entry is sufficient
  // since the project index will be rebuilt on next full reload
  projectStore.updateFileModel(filePath, {
    dialogs: {},
    functions: {},
    constants: {},
    variables: {},
    instances: {},
    items: {},
    npcs: {},
    animations: {},
    hasErrors: false,
    errors: [],
  });
}
