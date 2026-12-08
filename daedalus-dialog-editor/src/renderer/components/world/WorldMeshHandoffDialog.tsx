import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert, Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Typography,
} from '@mui/material';
import type { WorldMeshCheckResult, WorldMeshFinding } from '../../../shared/worldTypes';

/**
 * Replacing the world's mesh (#537, level-editor.md §16.46): a guided hand-off
 * to Spacer, which alone compiles a world. The editor owns the steps around
 * the compile — the check of the re-export before anything is copied, the
 * copy into the GMBT asset folder, `gmbt compile --full`, starting Spacer and
 * reopening the world it saved — and lists the steps only Spacer can do.
 */

type Bounds = [number, number, number, number, number, number];

type State =
  | { phase: 'intro' }
  | { phase: 'checking' }
  | { phase: 'report'; check: WorldMeshCheckResult }
  | { phase: 'importing'; check: WorldMeshCheckResult }
  | { phase: 'handoff'; check: WorldMeshCheckResult; copied: number }
  | { phase: 'failed'; error: string };

const metres = (centimetres: number) => `${(centimetres / 100).toFixed(1)} m`;

export function findingText(finding: WorldMeshFinding): string {
  switch (finding.kind) {
    case 'object-at-limit':
      return `${finding.file}: object ${finding.object} has ${finding.count} ${finding.of}, the most a .3DS object can hold — the exporter has probably cut it off. Split it into several objects.`;
    case 'portal-material-malformed':
      return `${finding.file}: portal material ${finding.material} is not P:<sector>_<sector>, so Spacer builds no portal from it — no portal, dark interiors, rooms owned wrongly.`;
    case 'scale-mismatch':
      return `The new mesh is ${finding.ratio.toFixed(2)}× the size of the one it replaces — exported in other units? Every VOB stays where it is and would hang in mid-air.`;
    case 'offset-mismatch':
      return `The new mesh's centre is ${metres(finding.distance)} from the old one's (the old mesh spans ${metres(finding.diagonal)}) — moved off the origin on export?`;
  }
}

/** What only Spacer can do, in order (§16.46, after the Spacer.NET lesson). */
function spacerSteps(files: string[], worldPath: string): string[] {
  const [first, ...rest] = files;
  return [
    'Open the world in Spacer and save its VOBs: File → Save VOBs, to a file of its own.',
    `File → Open MESH: ${first}${rest.length > 0 ? `; then File → Merge MESH for ${rest.join(', ')}` : ''}.`,
    'File → Merge ZEN with the VOB file you just saved — this brings the VOBs and the static lights back.',
    'World → Compile World, then World → Compile Light.',
    `File → Save ZEN over ${worldPath}.`,
  ];
}

export interface WorldMeshHandoffDialogProps {
  open: boolean;
  onClose: () => void;
  /** The open world's file — what Spacer saves over and the editor reopens. */
  worldPath: string;
  /** The open world's mesh bounds, which the re-export is compared against. */
  currentBbox: Bounds | null;
  /** Spacer starts from the file on disk, so an edit not saved would be lost. */
  unsavedEdits: boolean;
  /** Reopen `worldPath`; false when it did not open. */
  onReopen: () => Promise<boolean>;
}

const WorldMeshHandoffDialog: React.FC<WorldMeshHandoffDialogProps> = ({
  open, onClose, worldPath, currentBbox, unsavedEdits, onReopen,
}) => {
  const [state, setState] = useState<State>({ phase: 'intro' });
  const [spacer, setSpacer] = useState<{ started: boolean; error: string | null }>({ started: false, error: null });
  const [reopening, setReopening] = useState(false);

  // Only while open: a launch that failed belongs to the hand-off that made it.
  useEffect(() => {
    if (!open) return undefined;
    return window.editorAPI.onGmbtSpacerFailed((message) => {
      setSpacer({ started: false, error: message });
    });
  }, [open]);

  const close = useCallback(() => {
    setState({ phase: 'intro' });
    setSpacer({ started: false, error: null });
    onClose();
  }, [onClose]);

  const fail = (failure: unknown) => setState({
    phase: 'failed', error: failure instanceof Error ? failure.message : String(failure),
  });

  const choose = useCallback(async () => {
    setState({ phase: 'checking' });
    try {
      const check = await window.editorAPI.checkWorldMeshExport({ current: currentBbox });
      setState(check === null ? { phase: 'intro' } : { phase: 'report', check });
    } catch (failure) { fail(failure); }
  }, [currentBbox]);

  const importAndCompile = useCallback(async (check: WorldMeshCheckResult) => {
    setState({ phase: 'importing', check });
    try {
      const imported = await window.editorAPI.importCheckedWorldMesh();
      if (imported === null) {
        setState({ phase: 'report', check });
        return;
      }
      await window.editorAPI.compileWorldAssets();
      setState({ phase: 'handoff', check, copied: imported.copied.length });
    } catch (failure) { fail(failure); }
  }, []);

  const startSpacer = useCallback(async () => {
    setSpacer({ started: false, error: null });
    try {
      await window.editorAPI.startGmbtSpacer();
      setSpacer({ started: true, error: null });
    } catch (failure) {
      setSpacer({ started: false, error: failure instanceof Error ? failure.message : String(failure) });
    }
  }, []);

  const reopen = useCallback(async () => {
    setReopening(true);
    try {
      if (await onReopen()) close();
    } finally {
      setReopening(false);
    }
  }, [onReopen, close]);

  const busy = state.phase === 'checking' || state.phase === 'importing' || reopening;
  const errors = state.phase === 'report'
    ? state.check.report.findings.filter((finding) => finding.severity === 'error').length
    : 0;

  return (
    <Dialog open={open} onClose={() => { if (!busy) close(); }} maxWidth="sm" fullWidth data-testid="world-mesh-handoff-dialog">
      <DialogTitle>Replace world mesh</DialogTitle>
      <DialogContent>
        {(state.phase === 'intro' || state.phase === 'checking') && (
          <>
            <Typography variant="body2" gutterBottom>
              Choose the <code>.3DS</code> you re-exported — several, if the world is split into parts. They are
              checked before anything is copied. Then they go into the GMBT project's last asset folder
              under <code>Meshes</code>, <code>gmbt compile --full</code> runs, and Spacer does the rest:
              only Spacer can compile a world and its light.
            </Typography>
            {unsavedEdits && (
              <Alert severity="warning" data-testid="world-mesh-handoff-unsaved">
                Save the world first: Spacer starts from the file on disk, and an edit not saved would be lost.
              </Alert>
            )}
          </>
        )}
        {state.phase === 'checking' && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1.5 }}>
            <CircularProgress size={16} />
            <Typography variant="body2">Checking…</Typography>
          </Box>
        )}
        {(state.phase === 'report' || state.phase === 'importing') && (
          <Box data-testid="world-mesh-handoff-report">
            <Typography variant="body2" gutterBottom>
              {state.check.files.join(', ')}: {state.check.report.objects} object
              {state.check.report.objects === 1 ? '' : 's'}, {state.check.report.triangles} triangles,{' '}
              {state.check.report.portalMaterials} portal material{state.check.report.portalMaterials === 1 ? '' : 's'}.
            </Typography>
            {state.check.report.findings.length === 0 && (
              <Alert severity="success" sx={{ mb: 1 }}>Nothing found that Spacer would drop silently.</Alert>
            )}
            {state.check.report.findings.map((finding) => (
              <Alert key={findingText(finding)} severity={finding.severity} sx={{ mb: 1 }} data-testid="world-mesh-handoff-finding">
                {findingText(finding)}
              </Alert>
            ))}
            {state.check.missingTextures.length > 0 && (
              <Typography variant="body2" color="text.secondary" gutterBottom>
                Not beside the .3DS, so not copied — they draw only if already mounted:{' '}
                {state.check.missingTextures.join(', ')}.
              </Typography>
            )}
            <Typography variant="body2" color="text.secondary">
              {state.check.copies} file{state.check.copies === 1 ? '' : 's'} to copy into {state.check.assetDir}
              {state.check.replaces.length > 0 ? `, ${state.check.replaces.length} over a file already there (you are asked first)` : ''}.
            </Typography>
          </Box>
        )}
        {state.phase === 'importing' && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1.5 }} data-testid="world-mesh-handoff-importing">
            <CircularProgress size={16} />
            <Typography variant="body2">Importing and compiling — this takes a few minutes…</Typography>
          </Box>
        )}
        {state.phase === 'handoff' && (
          <Box data-testid="world-mesh-handoff-steps">
            <Typography variant="body2" gutterBottom>
              {state.copied === 0 ? 'Nothing needed copying' : `Copied ${state.copied} file${state.copied === 1 ? '' : 's'}`} and
              compiled with GMBT. Now in Spacer:
            </Typography>
            <Box component="ol" sx={{ pl: 3, my: 1 }}>
              {spacerSteps(state.check.files, worldPath).map((step) => (
                <Typography key={step} component="li" variant="body2" sx={{ mb: 0.5 }}>{step}</Typography>
              ))}
            </Box>
            <Typography variant="body2" color="text.secondary" gutterBottom>
              Then reopen the world here: compiling changes what the file holds.
            </Typography>
            {spacer.started && (
              <Typography variant="body2" color="text.secondary" data-testid="world-mesh-handoff-spacer-started">
                Spacer is starting.
              </Typography>
            )}
            {spacer.error !== null && (
              <Alert severity="error" sx={{ mt: 1, whiteSpace: 'pre-wrap' }} data-testid="world-mesh-handoff-spacer-error">
                {spacer.error}
              </Alert>
            )}
          </Box>
        )}
        {state.phase === 'failed' && (
          <Typography
            variant="body2"
            color="error"
            component="pre"
            data-testid="world-mesh-handoff-error"
            sx={{ mt: 1.5, whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 240, overflow: 'auto' }}
          >
            {state.error}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={busy}>{state.phase === 'handoff' ? 'Done' : 'Cancel'}</Button>
        {(state.phase === 'intro' || state.phase === 'checking' || state.phase === 'failed') && (
          <Button
            variant="contained"
            disabled={busy || unsavedEdits}
            onClick={() => { void choose(); }}
            data-testid="world-mesh-handoff-choose"
          >
            {state.phase === 'failed' ? 'Try again' : 'Choose .3DS…'}
          </Button>
        )}
        {(state.phase === 'report' || state.phase === 'importing') && (
          <>
            <Button disabled={busy} onClick={() => { void choose(); }}>Choose again</Button>
            <Button
              variant="contained"
              color={errors > 0 ? 'warning' : 'primary'}
              disabled={busy}
              onClick={() => { void importAndCompile(state.check); }}
              data-testid="world-mesh-handoff-import"
            >
              {errors > 0 ? 'Import anyway' : 'Import and compile'}
            </Button>
          </>
        )}
        {state.phase === 'handoff' && (
          <>
            <Button onClick={() => { void startSpacer(); }} data-testid="world-mesh-handoff-spacer">
              Start Spacer
            </Button>
            <Button
              variant="contained"
              disabled={reopening}
              onClick={() => { void reopen(); }}
              data-testid="world-mesh-handoff-reopen"
            >
              Reopen world
            </Button>
          </>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default WorldMeshHandoffDialog;
