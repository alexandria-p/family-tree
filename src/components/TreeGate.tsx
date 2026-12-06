import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { CloudError, cloudFiles, findMyTree, loadTree, type CloudTree } from '../cloud';
import { sampleTree } from '../sample';
import { localStorageAdapter, setCloudFiles } from '../storage';
import { LOCAL_DEMO, supabase } from '../supabase';
import type { Tree } from '../types';
import { ErrorScreen, signOut } from './AuthGate';

type State =
  | { kind: 'loading' }
  | { kind: 'error'; noTree: boolean; message: string }
  | { kind: 'ready'; tree: Tree; cloud: CloudTree | null; unsaved: boolean };

/**
 * Loads the shared family tree before the board opens. If it can't be loaded, or the person isn't in a tree,
 * it says so (with Retry / Sign out) — it never falls back to a tree kept only in this browser.
 * The local demo (development / tutorial screenshots) uses this browser's storage instead.
 */
export function TreeGate({ children }: { children: (tree: Tree, cloud: CloudTree | null, unsaved: boolean) => ReactNode }) {
  const [state, setState] = useState<State>({ kind: 'loading' });

  const load = useCallback(async () => {
    setState({ kind: 'loading' });
    if (LOCAL_DEMO) {
      const t = await localStorageAdapter.loadTree();
      return setState({ kind: 'ready', tree: t ?? sampleTree(), cloud: null, unsaved: !t });
    }
    try {
      const { data } = await supabase!.auth.getSession();
      if (!data.session) throw new CloudError('load', 'You are signed out.');
      const cloud = await findMyTree(data.session.user.id);
      const tree = await loadTree(cloud.id);
      setCloudFiles(cloudFiles(cloud.id));
      setState({ kind: 'ready', tree, cloud, unsaved: false });
    } catch (e) {
      console.error(e);
      setState({
        kind: 'error',
        noTree: e instanceof CloudError && e.kind === 'no-tree',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }, []);

  useEffect(() => void load(), [load]);

  if (state.kind === 'loading') return <div className="loading">Loading the family tree…</div>;
  if (state.kind === 'error') {
    const actions = (
      <>
        {!state.noTree && (
          <button className="primary" onClick={load}>
            Try again
          </button>
        )}
        <button onClick={() => void signOut()}>Sign out</button>
      </>
    );
    return state.noTree ? (
      <ErrorScreen title="No family tree yet" actions={actions}>
        You haven't been added to a family tree yet. Contact your system administrator.
      </ErrorScreen>
    ) : (
      <ErrorScreen title="Couldn't load the family tree" actions={actions}>
        The shared family tree couldn't be loaded, so nothing has been opened or changed. Check your internet connection and
        try again. If it keeps happening, contact your system administrator.
        <span className="muted small" style={{ display: 'block', marginTop: 8 }}>
          Details: {state.message}
        </span>
      </ErrorScreen>
    );
  }
  return <>{children(state.tree, state.cloud, state.unsaved)}</>;
}
