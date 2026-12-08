import { contextBridge, ipcRenderer } from 'electron';
import type {
  CodeGenerationSettings, SaveResult, SemanticModel, ValidationOptions, ValidationResult,
} from '../shared/types';
import type { SaveFileFlowOptions } from './services/SaveFileFlow';

// Expose protected methods that allow the renderer process to use
// the ipcRenderer without exposing the entire object
// All daedalus-parser operations run in main process (has access to native modules)
contextBridge.exposeInMainWorld('editorAPI', {
  // Parser API
  parseSource: (sourceCode: string) => ipcRenderer.invoke('parser:parseSource', sourceCode),

  // NPC editor API
  extractNpc: (sourceText: string) => ipcRenderer.invoke('npc:extract', sourceText),
  applyNpcEdits: (sourceText: string, edits: unknown[]) => ipcRenderer.invoke('npc:applyEdits', { sourceText, edits }),

  // Validation API
  validateModel: (
    model: SemanticModel, settings: CodeGenerationSettings, options?: ValidationOptions,
  ): Promise<ValidationResult> => ipcRenderer.invoke('validation:validate', model, settings, options),

  // Code Generator API
  generateCode: (model: SemanticModel, settings: CodeGenerationSettings): Promise<string> =>
    ipcRenderer.invoke('generator:generateCode', model, settings),
  generateDialogCode: (
    model: SemanticModel, dialogName: string, settings: CodeGenerationSettings,
  ): Promise<string> => ipcRenderer.invoke('generator:generateDialogCode', model, dialogName, settings),
  saveFile: (
    filePath: string, model: SemanticModel, settings: CodeGenerationSettings, options?: SaveFileFlowOptions,
  ): Promise<SaveResult> =>
    ipcRenderer.invoke('generator:saveFile', filePath, model, settings, options),

  // File I/O API
  readFile: (filePath: string) => ipcRenderer.invoke('file:read', filePath),
  readFileVersioned: (filePath: string) => ipcRenderer.invoke('file:readVersioned', filePath),
  writeFile: (filePath: string, content: string, options?: { expectedVersion?: string }) =>
    ipcRenderer.invoke('file:write', filePath, content, options),
  openFileDialog: () => ipcRenderer.invoke('file:openDialog'),
  saveFileDialog: () => ipcRenderer.invoke('file:saveDialog'),

  // Project API
  openProjectFolderDialog: () => ipcRenderer.invoke('project:openFolderDialog'),
  buildProjectIndex: (folderPath: string) => ipcRenderer.invoke('project:buildIndex', folderPath),
  parseDialogFile: (filePath: string) => ipcRenderer.invoke('project:parseDialogFile', filePath),
  isProjectSource: (filePath: string) => ipcRenderer.invoke('project:isProjectSource', filePath),
  indexFile: (filePath: string, layouts: unknown) => ipcRenderer.invoke('project:indexFile', { filePath, layouts }),
  addAllowedPath: (folderPath: string) => ipcRenderer.invoke('project:addAllowedPath', folderPath),
  loadProjectConfig: (projectRoot: string) => ipcRenderer.invoke('project:loadConfig', projectRoot),
  readOutputUnits: () => ipcRenderer.invoke('project:readOutputUnits'),
  updateOutputUnits: (lines: Array<{ name: string; text: string }>) => ipcRenderer.invoke('project:updateOutputUnits', lines),
  selectAssetSourceFolder: (defaultPath?: string) => ipcRenderer.invoke('project:selectAssetSourceFolder', defaultPath),
  saveProjectAssetSources: (projectFilePath: string, assetSources: string[], gmbtProjectDir?: string | null) =>
    ipcRenderer.invoke('project:saveAssetSources', projectFilePath, assetSources, gmbtProjectDir),

  // Settings API
  getRecentProjects: () => ipcRenderer.invoke('settings:getRecentProjects'),

  // File Watcher API
  startFileWatcher: (projectPath: string) => ipcRenderer.invoke('fileWatcher:start', projectPath),
  stopFileWatcher: () => ipcRenderer.invoke('fileWatcher:stop'),
  onFileChanged: (callback: (event: { type: string; filePath: string }) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, data: { type: string; filePath: string }) => callback(data);
    ipcRenderer.on('fileWatcher:changed', listener);
    // Return unsubscribe function
    return () => { ipcRenderer.removeListener('fileWatcher:changed', listener); };
  },

  // App info
  getAppVersion: () => ipcRenderer.invoke('app:getVersion'),

  // Crash logging (fix-08 §5)
  logRendererError: (payload: { message: string; stack?: string }) => ipcRenderer.invoke('log:rendererError', payload),
  getLogPath: () => ipcRenderer.invoke('app:getLogPath'),
  showLogFile: () => ipcRenderer.invoke('app:showLogFile'),

  // Window close guard (E1)
  onCloseRequested: (callback: () => void) => {
    const listener = () => callback();
    ipcRenderer.on('app:closeRequested', listener);
    return () => { ipcRenderer.removeListener('app:closeRequested', listener); };
  },
  ackCloseRequest: () => ipcRenderer.send('app:ackCloseRequest'),
  approveClose: () => ipcRenderer.send('app:approveClose'),
  cancelClose: () => ipcRenderer.send('app:cancelClose'),

  // World API (level-editor.md §7). The world stays in the main process; what
  // crosses here is the lightweight VOB index and geometry/texture buffers.
  openWorldDialog: () => ipcRenderer.invoke('world:openDialog'),
  listWorlds: () => ipcRenderer.invoke('world:listWorlds'),
  selectGothicInstall: () => ipcRenderer.invoke('settings:selectGothicInstall'),
  clearGothicInstall: () => ipcRenderer.invoke('settings:clearGothicInstall'),
  openWorld: (request: { worldPath: string; gameVersion: string; projectFilePath: string }) =>
    ipcRenderer.invoke('world:open', request),
  getWorldMesh: () => ipcRenderer.invoke('world:mesh'),
  getWorldVisuals: (
    have?: string[],
    visualOverrides?: { vobs: number[]; visuals: string[] },
  ) => ipcRenderer.invoke('world:visuals', have === undefined && visualOverrides === undefined
    ? undefined
    : { have: have ?? [], visualOverrides }),
  // The item instance every `oCItem` VOB names (#424) — what the renderer
  // joins with the project's item sources to draw an item as its mesh.
  getWorldItemInstances: () => ipcRenderer.invoke('world:itemInstances'),
  ensureNpcPreviewAssets: () => ipcRenderer.invoke('world:ensureNpcPreviewAssets'),
  listWorldAssets: (path: string) => ipcRenderer.invoke('world:assets', { path }),
  searchWorldAssets: (query: string) => ipcRenderer.invoke('world:assetSearch', { query }),
  resolveWorldAssets: (names: string[]) => ipcRenderer.invoke('world:assetResolve', { names }),
  getWorldWaynet: () => ipcRenderer.invoke('world:waynet'),
  getWorldPortalFindings: () => ipcRenderer.invoke('world:portalFindings'),
  getVisualBounds: (name: string) => ipcRenderer.invoke('world:visualBounds', { name }),
  getWorldVisual: (name: string) => ipcRenderer.invoke('world:visual', { name }),
  getNpcBody: (request: unknown) => ipcRenderer.invoke('world:npcBody', request),
  getAssetThumbnail: (name: string) => ipcRenderer.invoke('world:getThumbnail', { name }),
  getAssetCatalog: (projectFilePath: string) =>
    ipcRenderer.invoke('project:getAssetCatalog', { projectFilePath }),
  saveAssetCatalog: (projectFilePath: string, catalog: unknown) =>
    ipcRenderer.invoke('project:saveAssetCatalog', { projectFilePath, catalog }),
  putAssetThumbnail: (key: string, dataUrl: string) =>
    ipcRenderer.invoke('world:putThumbnail', { key, dataUrl }),
  getVobProps: (path: string) => ipcRenderer.invoke('world:vobProps', { path }),
  refreshWorldIndex: () => ipcRenderer.invoke('world:refreshIndex'),
  getWorldTexture: (name: string, maxSize: number) =>
    ipcRenderer.invoke('world:texture', { name, maxSize }),
  applyWorldOps: (ops: unknown[]) => ipcRenderer.invoke('world:applyOps', { ops }),
  saveWorld: () => ipcRenderer.invoke('world:save'),
  saveWorldAs: () => ipcRenderer.invoke('world:saveAs'),
  // The GMBT quick test (§16.29). No arguments: main names the world and the
  // GMBT project folder itself.
  startGmbtQuickTest: () => ipcRenderer.invoke('world:gmbtQuickTest'),
  // A quick test that failed after the launch returned (#266).
  onGmbtQuickTestFailed: (callback: (message: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('world:gmbtQuickTestFailed', listener);
    return () => { ipcRenderer.removeListener('world:gmbtQuickTestFailed', listener); };
  },
  compileWorldAssets: () => ipcRenderer.invoke('world:compileAssets'),
  // "Replace mesh…" (#419). No arguments: main shows the file dialog and
  // picks the GMBT asset folder, so the renderer never names a path to write.
  importWorldMesh: () => ipcRenderer.invoke('world:importMesh'),
  // Replacing the world's mesh (#537). The check keeps what it planned in
  // main; the import takes no arguments and copies exactly that.
  checkWorldMeshExport: (request: unknown) => ipcRenderer.invoke('world:checkWorldMesh', request),
  importCheckedWorldMesh: () => ipcRenderer.invoke('world:importWorldMesh'),
  startGmbtSpacer: () => ipcRenderer.invoke('world:startSpacer'),
  onGmbtSpacerFailed: (callback: (message: string) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, message: string) => callback(message);
    ipcRenderer.on('world:gmbtSpacerFailed', listener);
    return () => { ipcRenderer.removeListener('world:gmbtSpacerFailed', listener); };
  },
  // VOB folders (VOB folders slice) — a virtual grouping kept beside the
  // world file, never in it; see zen-world's vobFolders.ts.
  getVobFolders: (worldPath: string) => ipcRenderer.invoke('world:getVobFolders', { worldPath }),
  saveVobFolders: (worldPath: string, folders: unknown) =>
    ipcRenderer.invoke('world:saveVobFolders', { worldPath, folders }),
  appendInsertNpc: (filePath: string, functionName: string, npcInstance: string, spawnPoint: string) =>
    ipcRenderer.invoke('script:appendInsertNpc', { filePath, functionName, npcInstance, spawnPoint }),
  undoWorldEdit: () => ipcRenderer.invoke('world:undo'),
  redoWorldEdit: () => ipcRenderer.invoke('world:redo'),
  getWorldHistoryDepth: () => ipcRenderer.invoke('world:historyDepth'),
  closeWorld: () => ipcRenderer.invoke('world:close'),

  // Updater API
  checkForUpdate: () => ipcRenderer.invoke('updater:checkForUpdate'),
  downloadUpdate: (url: string) => ipcRenderer.invoke('updater:downloadUpdate', url),
  installUpdate: (installerPath: string) => ipcRenderer.invoke('updater:installUpdate', installerPath),
  dismissUpdateVersion: (version: string) => ipcRenderer.invoke('updater:dismissVersion', version),
  openExternal: (url: string) => ipcRenderer.invoke('shell:openExternal', url),
  openScriptInExternalEditor: (filePath: string) => ipcRenderer.invoke('file:openScriptInExternalEditor', filePath),
  onDownloadProgress: (callback: (percent: number) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, percent: number) => callback(percent);
    ipcRenderer.on('updater:downloadProgress', listener);
    return () => { ipcRenderer.removeListener('updater:downloadProgress', listener); };
  },
});
