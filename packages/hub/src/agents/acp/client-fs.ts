/**
 * Client-side file system for ACP agents (`fs/read_text_file`,
 * `fs/write_text_file`), sandboxed to the session's `cwd`.
 *
 * Sandbox rule: the requested path must be absolute and, after resolving the
 * *nearest existing ancestor* through `realpath` (so symlinks cannot point
 * out of the tree and `..` segments are collapsed), it must stay inside the
 * realpath of the root. Existence is probed with `lstat`, so a *dangling*
 * symlink counts as existing and is rejected (its target cannot be
 * canonicalised) instead of being written through. Files are opened with
 * `O_NOFOLLOW`, so a symlink swapped in between the check and the open is
 * refused too. Violations answer with JSON-RPC `-32602`
 * (invalid params); so do oversize files (> {@link DEFAULT_FS_MAX_BYTES}).
 * Content is UTF-8. `line` (1-based) and `limit` select a window of lines.
 */
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

import { RequestError } from '@agentclientprotocol/sdk';
import { z } from 'zod';

export const DEFAULT_FS_MAX_BYTES = 10 * 1024 * 1024;

export const ReadTextFileParamsSchema = z.object({
  sessionId: z.string(),
  path: z.string().min(1),
  line: z.number().int().min(0).nullish(),
  limit: z.number().int().min(0).nullish(),
});
export type ReadTextFileParams = z.infer<typeof ReadTextFileParamsSchema>;

export const WriteTextFileParamsSchema = z.object({
  sessionId: z.string(),
  path: z.string().min(1),
  content: z.string(),
});
export type WriteTextFileParams = z.infer<typeof WriteTextFileParamsSchema>;

export interface ClientFsOptions {
  /** Session cwd; every path must resolve inside it. */
  readonly root: string;
  readonly maxBytes?: number;
}

export interface ClientFs {
  readTextFile(params: unknown): Promise<{ content: string }>;
  writeTextFile(params: unknown): Promise<Record<string, never>>;
}

function invalid(message: string): RequestError {
  return RequestError.invalidParams(undefined, message);
}

function errnoCode(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error
    ? String(error.code)
    : undefined;
}

/** `lstat`-based: a dangling symlink exists (and is then rejected by `realpath`). */
async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

// O_NONBLOCK: a FIFO planted in the tree must not hang the request.
const READ_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const WRITE_FLAGS =
  constants.O_WRONLY |
  constants.O_CREAT |
  constants.O_TRUNC |
  constants.O_NOFOLLOW |
  constants.O_NONBLOCK;

/** `true` when `candidate` is `root` or lies below it (both already canonical). */
export function isInside(root: string, candidate: string): boolean {
  const rel = relative(root, candidate);
  if (rel === '') return true;
  if (isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${sep}`);
}

/**
 * Canonical absolute path of `target` when it lies inside `root`; otherwise a
 * `-32602` `RequestError`. Works for paths that do not exist yet (new files,
 * missing parents) by canonicalising the nearest existing ancestor.
 */
export async function resolveSandboxedPath(root: string, target: string): Promise<string> {
  if (!isAbsolute(target)) throw invalid(`path must be absolute: ${target}`);
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    throw invalid(`session cwd is not accessible: ${root}`);
  }
  const normalised = resolve(target);
  let existing = normalised;
  const missing: string[] = [];
  while (!(await exists(existing))) {
    const parent = dirname(existing);
    if (parent === existing) throw invalid(`path has no existing ancestor: ${target}`);
    missing.unshift(existing.slice(parent.length).replace(/^[\\/]/, ''));
    existing = parent;
  }
  let canonicalBase: string;
  try {
    canonicalBase = await realpath(existing);
  } catch {
    // A dangling symlink (or one looping): its target is unknown, so refuse it.
    throw invalid(`path cannot be resolved (dangling symlink?): ${target}`);
  }
  const canonical = missing.length === 0 ? canonicalBase : resolve(canonicalBase, ...missing);
  if (!isInside(rootReal, canonical)) {
    throw invalid(`path is outside the session directory: ${target}`);
  }
  return canonical;
}

/** Apply ACP's 1-based `line` / `limit` window to text. */
export function selectLines(
  content: string,
  line: number | null | undefined,
  limit: number | null | undefined,
): string {
  if ((line === null || line === undefined || line <= 1) && (limit === null || limit === undefined))
    return content;
  const lines = content.split('\n');
  const start = line === null || line === undefined ? 0 : Math.max(line - 1, 0);
  const end = limit === null || limit === undefined ? lines.length : start + limit;
  return lines.slice(start, end).join('\n');
}

export function createClientFs(options: ClientFsOptions): ClientFs {
  const root = options.root;
  const maxBytes = options.maxBytes ?? DEFAULT_FS_MAX_BYTES;

  const parse = <T>(schema: z.ZodType<T>, params: unknown): T => {
    const parsed = schema.safeParse(params);
    if (!parsed.success) throw invalid(z.prettifyError(parsed.error));
    return parsed.data;
  };

  return {
    async readTextFile(params) {
      const req = parse(ReadTextFileParamsSchema, params);
      const path = await resolveSandboxedPath(root, req.path);
      let content: string;
      try {
        const file = await open(path, READ_FLAGS);
        try {
          const info = await file.stat();
          if (!info.isFile()) throw invalid(`not a regular file: ${req.path}`);
          if (info.size > maxBytes) {
            throw invalid(`file exceeds ${String(maxBytes)} bytes: ${req.path}`);
          }
          content = await file.readFile('utf8');
        } finally {
          await file.close();
        }
      } catch (error) {
        throw fsError(error, req.path, 'read');
      }
      return { content: selectLines(content, req.line, req.limit) };
    },

    async writeTextFile(params) {
      const req = parse(WriteTextFileParamsSchema, params);
      const bytes = Buffer.byteLength(req.content, 'utf8');
      if (bytes > maxBytes) throw invalid(`content exceeds ${String(maxBytes)} bytes`);
      const path = await resolveSandboxedPath(root, req.path);
      try {
        await mkdir(dirname(path), { recursive: true });
        // The parent may have been swapped for a symlink meanwhile: re-check it.
        await resolveSandboxedPath(root, dirname(path));
        const file = await open(path, WRITE_FLAGS, 0o666);
        try {
          const info = await file.stat();
          if (!info.isFile()) throw invalid(`not a regular file: ${req.path}`);
          await file.writeFile(req.content, 'utf8');
        } finally {
          await file.close();
        }
      } catch (error) {
        throw fsError(error, req.path, 'write');
      }
      return {};
    },
  };
}

/** Map a file-system failure to the JSON-RPC error the agent sees. */
function fsError(error: unknown, path: string, op: 'read' | 'write'): RequestError {
  if (error instanceof RequestError) return error;
  const code = errnoCode(error);
  if (code === 'ELOOP' || code === 'EMLINK')
    return invalid(`refusing to follow a symlink: ${path}`);
  if (code === 'EISDIR') return invalid(`not a regular file: ${path}`);
  if (op === 'read' && code === 'ENOENT') return RequestError.resourceNotFound(path);
  return RequestError.internalError(undefined, `cannot ${op} ${path}`);
}
