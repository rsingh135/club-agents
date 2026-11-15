/**
 * Failure/cancellation guard for mounting the world: anything the mount adds
 * to `host` (canvas, overlay root) and the renderer itself are torn down when
 * the mount throws or is cancelled part-way, so a failed attempt (or a
 * StrictMode/HMR remount) never leaves a live WebGL context behind.
 */

/** The bit of `Application` the guard needs (kept pixi-free for tests). */
export interface Destroyable {
  destroy(removeView?: boolean, options?: { children?: boolean }): void;
}

export class MountCancelledError extends Error {
  constructor() {
    super('world mount cancelled');
    this.name = 'MountCancelledError';
  }
}

/** Throws `MountCancelledError` when `signal` has been aborted. */
export const throwIfCancelled = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) throw new MountCancelledError();
};

export const mountGuarded = async <T>(
  host: HTMLElement,
  app: Destroyable,
  mount: () => T | Promise<T>,
): Promise<T> => {
  const before = new Set(Array.from(host.children));
  try {
    return await mount();
  } catch (error) {
    try {
      app.destroy(true, { children: true });
    } catch (destroyError) {
      console.warn('[world] cleanup after a failed mount threw', destroyError);
    }
    for (const child of Array.from(host.children)) {
      if (!before.has(child)) child.remove();
    }
    throw error;
  }
};
