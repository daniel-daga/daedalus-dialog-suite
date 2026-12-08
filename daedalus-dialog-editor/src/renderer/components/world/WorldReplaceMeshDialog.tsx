import React, { useCallback, useState } from 'react';
import {
  Box, Button, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, Typography,
} from '@mui/material';
import type { MeshImportResult } from '../../../shared/worldTypes';

/**
 * "Replace mesh…" (#419, architecture/level-editor.md §9): one verb over the two halves
 * that already existed — the Assets panel's GMBT compile and "Use as visual".
 * The surface does the work (`replaceMesh`); this dialog says what it will do,
 * waits on it, and says what it did.
 */
export interface MeshReplaceOutcome extends MeshImportResult {
  /** VOBs the mesh was written to. */
  assigned: number;
  /** Selected VOBs that already carried it — the compile alone redrew them. */
  unchanged: number;
  /** Selected VOBs with no static mesh to rename (§14.1 1.7). */
  refused: number;
}

type State =
  | { phase: 'ask' }
  | { phase: 'running' }
  | { phase: 'done'; outcome: MeshReplaceOutcome }
  | { phase: 'failed'; error: string };

const vobs = (count: number) => `${count} VOB${count === 1 ? '' : 's'}`;

/** What happened, one line per kind — the counts sum to the selection. */
function outcomeLines(outcome: MeshReplaceOutcome): string[] {
  const lines = [
    outcome.copied.length === 0
      ? 'Nothing was copied: the file already was the one in the GMBT asset folder.'
      : `Copied into the GMBT asset folder: ${outcome.copied.join(', ')}.`,
    'Compiled with GMBT; the asset list and the viewport read the new mesh.',
  ];
  if (outcome.assigned > 0) lines.push(`${outcome.visual} given to ${vobs(outcome.assigned)} — one undo entry.`);
  if (outcome.unchanged > 0) lines.push(`${outcome.unchanged} already carried it, and now draws the new mesh.`);
  if (outcome.refused > 0) {
    lines.push(`${outcome.refused} ${outcome.refused === 1 ? 'has' : 'have'} no mesh to replace (no visual, a decal, a particle effect or a model) and kept ${outcome.refused === 1 ? 'its' : 'their'} visual.`);
  }
  if (outcome.missingTextures.length > 0) {
    lines.push(`Not beside the .3DS, so not copied — they draw only if already mounted: ${outcome.missingTextures.join(', ')}.`);
  }
  return lines;
}

export interface WorldReplaceMeshDialogProps {
  open: boolean;
  onClose: () => void;
  /** How many VOBs are selected — what the mesh would be written to. */
  selectionCount: number;
  /** The whole verb; null when the file dialog or an overwrite was declined. */
  replaceMesh: () => Promise<MeshReplaceOutcome | null>;
}

const WorldReplaceMeshDialog: React.FC<WorldReplaceMeshDialogProps> = ({
  open, onClose, selectionCount, replaceMesh,
}) => {
  const [state, setState] = useState<State>({ phase: 'ask' });
  const close = useCallback(() => {
    setState({ phase: 'ask' });
    onClose();
  }, [onClose]);
  const run = useCallback(async () => {
    setState({ phase: 'running' });
    try {
      const outcome = await replaceMesh();
      if (outcome === null) close();
      else setState({ phase: 'done', outcome });
    } catch (failure) {
      setState({ phase: 'failed', error: failure instanceof Error ? failure.message : String(failure) });
    }
  }, [replaceMesh, close]);
  const running = state.phase === 'running';

  return (
    <Dialog
      open={open}
      onClose={() => { if (!running) close(); }}
      data-testid="world-asset-replace-mesh-dialog"
    >
      <DialogTitle>Replace mesh</DialogTitle>
      <DialogContent>
        {state.phase !== 'done' && (
          <>
            <Typography variant="body2" gutterBottom>
              Choose a <code>.3DS</code>. It is copied into the GMBT project's last asset folder, under{' '}
              <code>Meshes</code> — over a file of the same name if the folder already keeps one, after
              asking — together with any texture it names that lies beside it, under <code>Textures</code>.
              Then <code>gmbt compile --full</code> runs, which takes a few minutes.
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {selectionCount === 0
                ? 'No VOB is selected, so no visual is changed: every VOB that already names this file draws the new mesh after the compile.'
                : `Afterwards the ${vobs(selectionCount)} selected get the mesh as their visual, where they have a mesh to replace.`}
            </Typography>
          </>
        )}
        {running && (
          <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, mt: 1.5 }} data-testid="world-asset-replace-mesh-running">
            <CircularProgress size={16} />
            <Typography variant="body2">Importing and compiling…</Typography>
          </Box>
        )}
        {state.phase === 'done' && (
          <Box data-testid="world-asset-replace-mesh-outcome">
            {outcomeLines(state.outcome).map((line) => (
              <Typography key={line} variant="body2" gutterBottom>{line}</Typography>
            ))}
          </Box>
        )}
        {state.phase === 'failed' && (
          <Typography
            variant="body2"
            color="error"
            component="pre"
            data-testid="world-asset-replace-mesh-error"
            sx={{ mt: 1.5, whiteSpace: 'pre-wrap', fontSize: 12, maxHeight: 240, overflow: 'auto' }}
          >
            {state.error}
          </Typography>
        )}
      </DialogContent>
      <DialogActions>
        <Button onClick={close} disabled={running}>Close</Button>
        {state.phase !== 'done' && (
          <Button
            variant="contained"
            data-testid="world-asset-replace-mesh-confirm"
            disabled={running}
            onClick={() => { void run(); }}
          >
            {state.phase === 'failed' ? 'Try again' : 'Choose file…'}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
};

export default WorldReplaceMeshDialog;
