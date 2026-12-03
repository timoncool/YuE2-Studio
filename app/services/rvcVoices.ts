export interface Voice {
  id: string;
  format?: 'pth' | 'burn_safetensors';
  model_name: string;
  index_name: string | null;
  version: number | null;
  origin?: { name: string };
}

export const voiceName = (voice: Voice) => voice.origin?.name ?? voice.model_name;

/** A refused request: the server's text, its code (when it gave one) and the HTTP status. */
export class ApiError extends Error {
  constructor(message: string, readonly code: string | null, readonly status: number) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function responseJson<T>(response: Response): Promise<T> {
  if (response.ok) return response.json() as Promise<T>;
  const body = await response.json().catch(() => null);
  throw new ApiError(body?.error ?? `HTTP ${response.status}`, typeof body?.code === 'string' ? body.code : null, response.status);
}
