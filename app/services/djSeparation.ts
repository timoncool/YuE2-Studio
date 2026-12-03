/** The DJ UI uses the studio's existing native stem-separation endpoints. */
export type DjSeparationEngine = 'htdemucs' | 'roformer';
export interface DjSeparationStatus {
  ready: boolean;
  engine: DjSeparationEngine;
  /** Native engine readiness is reported independently for both DJ install buttons. */
  engines?: Record<DjSeparationEngine, { ready: boolean }>;
  download?: { asset_id: string; scope?: string; downloaded_bytes: number; total_bytes: number; done: boolean; error: string | null } | null;
  settings: {
    engine?: DjSeparationEngine;
    stems: string[];
    runtime: 'auto' | 'cuda' | 'cpu';
  };
  run: {
    song_id: string;
    started_ms: number;
    stage: 'queued' | 'separating';
    done: boolean;
    progress?: number;
    error: string | null;
    code?: string | null;
    stems: string[];
  } | null;
}

async function requireDjSeparationResponse(response: Response, operation: string): Promise<void> {
  if (response.ok) return;
  const body: { error?: string; code?: string } = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : {};
  const detail = body.error || `${operation} (HTTP ${response.status}).`;
  throw new Error(body.code ? `[${body.code}] ${detail}` : detail);
}

export async function readDjSeparationStatus(): Promise<DjSeparationStatus> {
  const response = await fetch('/v1/separation/status');
  await requireDjSeparationResponse(response, 'Could not read separation status');
  const status: DjSeparationStatus = await response.json();
  const run = status.run;
  if (run && !run.done && run.stage !== 'queued' && run.stage !== 'separating') {
    throw new Error('The separator did not report a valid stage.');
  }
  return status;
}

export async function readDjNativeStems(songId: string): Promise<string[]> {
  const response = await fetch('/v1/library/songs/' + encodeURIComponent(songId) + '/stems');
  await requireDjSeparationResponse(response, 'Could not load native stem information');
  const body: { stems?: string[]; run?: DjSeparationStatus['run'] } = await response.json();
  if (!Array.isArray(body.stems)) throw new Error('The separator did not return a stem list.');
  // A re-separation can replace a previous six-stem job with a two-stem job.
  // Prefer the latest completed job's files to avoid summing stale channels.
  if (body.run?.done && !body.run.error && !body.run.code && body.run.song_id === songId && body.run.stems.length) return body.run.stems;
  const stems = body.stems;
  // Files of both engines on disk are ambiguous; an empty list sends the deck to its grouped library takes.
  return stems.includes('instrumental') && stems.some(name => name !== 'instrumental' && name !== 'vocals') ? [] : stems;
}

/** True only when the native backend confirms this exact engine is installed. */
export function djEngineReady(status: DjSeparationStatus | null, engine: DjSeparationEngine): boolean {
  return status?.engines?.[engine]?.ready ?? (status?.engine === engine && status.ready);
}

/** One click installs the selected engine's model and required native runtime. */
export async function installDjSeparationEngine(engine: DjSeparationEngine): Promise<void> {
  const response = await fetch('/v1/separation/runtime/install', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ asset_id: engine }),
  });
  await requireDjSeparationResponse(response, 'Could not start the ' + engine + ' download');
}

export async function startDjSeparation(songId: string, engine: DjSeparationEngine): Promise<void> {
  const response = await fetch('/v1/library/songs/' + encodeURIComponent(songId) + '/stems', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ engine }),
  });
  await requireDjSeparationResponse(response, 'Separation could not start');
}

export async function cancelDjSeparation(songId: string): Promise<void> {
  const response = await fetch('/v1/library/songs/' + encodeURIComponent(songId) + '/stems', { method: 'DELETE' });
  await requireDjSeparationResponse(response, 'Could not cancel separation');
}
