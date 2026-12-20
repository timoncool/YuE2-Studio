import { compatibleNativeStems } from './separationStems';

/** The DJ UI uses the studio's existing native stem-separation endpoints. */
export type DjSeparationEngine = 'htdemucs' | 'roformer' | 'bs_roformer_sw' | 'deformer_s' | 'deformer_m';
export interface DjSeparationStatus {
  ready: boolean;
  engine: DjSeparationEngine;
  engines?: {
    htdemucs: { ready: boolean };
    roformer: { ready: boolean };
    bs_roformer_sw?: { ready: boolean };
    deformer_s?: { ready: boolean };
    deformer_m?: { ready: boolean };
  };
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

export async function readDjNativeStems(songId: string, expectedRun?: string[]): Promise<string[]> {
  let expected: string[] | undefined;
  if (expectedRun !== undefined) {
    expected = compatibleNativeStems(expectedRun);
    if (!expected.length || new Set(expectedRun).size !== expected.length) return [];
  }
  const response = await fetch('/v1/library/songs/' + encodeURIComponent(songId) + '/stems');
  await requireDjSeparationResponse(response, 'Could not load native stem information');
  const body: { stems?: string[]; run?: DjSeparationStatus['run'] } = await response.json();
  if (!Array.isArray(body?.stems)) throw new Error('The separator did not return a stem list.');
  const { run, stems } = body;
  // The global run can disambiguate leftovers only if its entire set is still on disk.
  if (run?.song_id === songId) {
    if (run.done === true && !run.error && !run.code && Array.isArray(run.stems)) {
      const completed = compatibleNativeStems(run.stems);
      if (completed.length && run.stems.every(name => completed.includes(name) && stems.includes(name))) {
        if (!expected) return completed;
        return expected.length === completed.length && expected.every(name => completed.includes(name)) ? expected : [];
      }
    }
    if (expected) return [];
  }
  if (expected) return expected.every(name => stems.includes(name)) ? expected : [];
  return compatibleNativeStems(stems);
}

/** True only when the native backend confirms this exact engine is installed. */
export function djEngineReady(status: DjSeparationStatus | null, engine: DjSeparationEngine): boolean {
  if (engine !== 'htdemucs' && engine !== 'roformer') return status?.engines?.[engine]?.ready === true;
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
