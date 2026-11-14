/**
 * Add a penguin: pick its colour and agent (a searchable card grid of
 * `world.kinds`), confirm the project folder (pre-filled with the last one
 * used, else the folder the hub was started in), and optionally give it a
 * first task. Name and launch details sit under "More options".
 * Uninstalled kinds need an explicit install confirm.
 */
import {
  asKindId,
  defaultPenguinColor,
  PENGUIN_COLORS,
  type AgentKind,
  type HubCommandOf,
} from '@club-agents/protocol';
import { useEffect, useId, useMemo, useRef, useState, type JSX, type SyntheticEvent } from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { useCommands } from '../hooks/useCommands.js';
import { hexColor, PenguinAvatar } from '../shared/PenguinAvatar.js';
import { isAbsolutePath, loadRecentCwds, rememberCwd } from './recentCwds.js';
import { suggestName } from './names.js';
import './SpawnDialog.css';

export interface SpawnDialogProps {
  onClose: () => void;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export type SpawnFormField = 'kind' | 'cwd' | 'confirmInstall' | 'displayName';
export type SpawnFormErrors = Partial<Record<SpawnFormField, string>>;

/** Well-known agents listed right after the installed ones. */
const FEATURED_KINDS: readonly string[] = [
  'claude-acp',
  'codex-acp',
  'gemini',
  'github-copilot-cli',
  'cursor',
  'opencode',
  'goose',
];

export function validateSpawn(input: {
  kind: AgentKind | undefined;
  cwd: string;
  confirmInstall: boolean;
  displayName: string;
}): SpawnFormErrors {
  const errors: SpawnFormErrors = {};
  if (!input.kind) errors.kind = 'Pick an agent.';
  const cwd = input.cwd.trim();
  if (cwd.length === 0) errors.cwd = 'Project folder is required.';
  else if (!isAbsolutePath(cwd)) errors.cwd = 'Use a full path (e.g. /Users/you/project).';
  if (input.kind && !input.kind.installed && !input.confirmInstall) {
    errors.confirmInstall = 'Confirm the download to launch this agent for the first time.';
  }
  if (input.displayName.trim().length > 64)
    errors.displayName = 'Keep the name under 64 characters.';
  return errors;
}

/** The command the hub will run. npx packages arrive pinned (`name@version`) from the hub. */
export function launchSummary(kind: AgentKind): string {
  switch (kind.launch.type) {
    case 'npx':
      return `npx ${kind.launch.package} ${kind.launch.args.join(' ')}`.trim();
    case 'binary':
    case 'command':
      return `${kind.launch.cmd} ${kind.launch.args.join(' ')}`.trim();
  }
}

/** Demo-only kinds, listed last so a real agent is the default pick. */
const DEMO_KINDS: readonly string[] = ['test-agent'];

/** Real agents before demo ones; installed first, then featured in listed order, then A–Z. */
export function sortKinds(kinds: Iterable<AgentKind>): AgentKind[] {
  const rank = (kind: AgentKind): number => {
    const featured = FEATURED_KINDS.indexOf(kind.id);
    return featured === -1 ? FEATURED_KINDS.length : featured;
  };
  return [...kinds].sort(
    (a, b) =>
      Number(DEMO_KINDS.includes(a.id)) - Number(DEMO_KINDS.includes(b.id)) ||
      Number(b.installed) - Number(a.installed) ||
      rank(a) - rank(b) ||
      a.name.localeCompare(b.name),
  );
}

export function matchesKind(kind: AgentKind, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [kind.name, kind.id, kind.description ?? ''].some((text) =>
    text.toLowerCase().includes(q),
  );
}

/**
 * Registry descriptions use Markdown-style `code` spans; show them as code
 * instead of raw backticks. Plain React text, so nothing is parsed as HTML.
 */
export function withInlineCode(text: string): Array<string | JSX.Element> {
  return text
    .split(/(`[^`]+`)/)
    .filter((part) => part !== '')
    .map((part, index) =>
      part.length > 2 && part.startsWith('`') && part.endsWith('`') ? (
        <code key={index}>{part.slice(1, -1)}</code>
      ) : (
        part
      ),
    );
}

export function SpawnDialog({ onClose, storage }: SpawnDialogProps): JSX.Element {
  const store = useAppStoreApi();
  const { run } = useCommands();
  const kinds = useAppStore((state) => state.hub.world.kinds);
  const defaultCwd = useAppStore((state) => state.hub.connection.defaultCwd);
  const takenNames = useAppStore((state) =>
    Object.values(state.hub.world.agents)
      .map((agent) => agent.displayName)
      .join('\u0000'),
  );
  const storageImpl = storage === undefined ? safeLocalStorage() : storage;

  const kindList = useMemo(() => sortKinds(Object.values(kinds)), [kinds]);
  const [query, setQuery] = useState('');
  const visibleKinds = useMemo(
    () => kindList.filter((kind) => matchesKind(kind, query)),
    [kindList, query],
  );
  const [recent, setRecent] = useState<string[]>(() => loadRecentCwds(storageImpl));
  const [chosenKindId, setKindId] = useState<string | null>(null);
  // A pick hidden by the search gives way to the top match, so what is
  // highlighted is always what gets added.
  const pickable = visibleKinds.length > 0 ? visibleKinds : kindList;
  const kindId = pickable.find((item) => item.id === chosenKindId)?.id ?? pickable[0]?.id ?? '';
  const [editedCwd, setCwd] = useState<string | null>(null);
  const cwd = editedCwd ?? recent[0] ?? defaultCwd ?? '';
  const [color, setColor] = useState<number>(() =>
    defaultPenguinColor(
      Object.values(store.getState().hub.world.agents).map((agent) => agent.appearance.color),
    ),
  );
  const [displayName, setDisplayName] = useState('');
  const [firstPrompt, setFirstPrompt] = useState('');
  const [confirmInstall, setConfirmInstall] = useState(false);
  const [errors, setErrors] = useState<SpawnFormErrors>({});
  const [submitting, setSubmitting] = useState(false);
  const suggestion = useMemo(
    () => suggestName(takenNames.split('\u0000').filter(Boolean), kindList.length),
    [takenNames, kindList.length],
  );

  const kind = kindList.find((item) => item.id === kindId);
  const ids = {
    title: useId(),
    kinds: useId(),
    search: useId(),
    colors: useId(),
    cwd: useId(),
    name: useId(),
    prompt: useId(),
    list: useId(),
  };
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    formRef.current?.querySelector<HTMLInputElement>('input[name="spawn-kind"]:checked')?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    const nextErrors = validateSpawn({ kind, cwd, confirmInstall, displayName });
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0 || !kind || submitting) return;
    setSubmitting(true);
    const name = displayName.trim() || suggestion;
    const trimmedCwd = cwd.trim();
    const command: HubCommandOf<'agent.spawn'> = {
      type: 'agent.spawn',
      kindId: asKindId(kind.id),
      cwd: trimmedCwd,
      displayName: name,
      color,
    };
    if (!kind.installed) command.confirmInstall = true;
    const spawned = await run(command, { failure: 'Could not add penguin' });
    if (!spawned) {
      setSubmitting(false);
      return;
    }
    setRecent(rememberCwd(storageImpl, trimmedCwd));
    store.getState().ui.openChat(spawned.agentId);
    const prompt = firstPrompt.trim();
    if (prompt) {
      void run(
        {
          type: 'agent.prompt',
          agentId: spawned.agentId,
          blocks: [{ type: 'text', text: prompt }],
        },
        { failure: 'First task not sent' },
      );
    }
    onClose();
  };

  const colorName = PENGUIN_COLORS.find((item) => item.color === color)?.name ?? 'Custom';

  return (
    <div className="spawn-backdrop" onClick={onClose} role="presentation">
      <form
        ref={formRef}
        className="spawn"
        role="dialog"
        aria-modal="true"
        aria-labelledby={ids.title}
        onClick={(event) => {
          event.stopPropagation();
        }}
        onSubmit={(event) => {
          void submit(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) void submit(event);
        }}
        noValidate
      >
        <header className="panel-header spawn__head">
          <h2 id={ids.title}>Add a penguin</h2>
          <button
            type="button"
            className="btn btn--ghost btn--sm btn--icon"
            aria-label="Close"
            onClick={onClose}
          >
            ×
          </button>
        </header>

        <div className="spawn__body">
          {Object.keys(errors).length > 0 ? (
            <ul className="spawn__errors" role="alert">
              {Object.values(errors).map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          ) : null}

          <section className="spawn__card" aria-label="Penguin preview">
            <div className="spawn__preview">
              <PenguinAvatar color={color} size={72} />
              <span className="spawn__preview-name">{displayName.trim() || suggestion}</span>
              <span className="spawn__preview-kind">{kind?.name ?? '—'}</span>
            </div>
            <fieldset className="spawn__colors">
              <legend className="label" id={ids.colors}>
                Colour <span className="muted">{colorName}</span>
              </legend>
              <div className="spawn__swatches">
                {PENGUIN_COLORS.map((item) => (
                  <label
                    key={item.color}
                    className="spawn__swatch"
                    style={{ background: hexColor(item.color) }}
                    title={item.name}
                  >
                    <input
                      type="radio"
                      name="spawn-color"
                      className="sr-only"
                      aria-label={item.name}
                      checked={color === item.color}
                      onChange={() => {
                        setColor(item.color);
                      }}
                    />
                  </label>
                ))}
              </div>
            </fieldset>
          </section>

          <fieldset className="spawn__field">
            <legend className="label" id={ids.kinds}>
              Agent
            </legend>
            {kindList.length === 0 ? (
              <p className="muted">No agents available yet. Is the hub connected?</p>
            ) : (
              <>
                {kindList.length > 6 ? (
                  <input
                    id={ids.search}
                    className="input spawn__search"
                    type="search"
                    value={query}
                    placeholder={`Search ${kindList.length} agents…`}
                    aria-label="Search agents"
                    autoComplete="off"
                    onChange={(event) => {
                      setQuery(event.target.value);
                      setConfirmInstall(false);
                    }}
                    onKeyDown={(event) => {
                      // Enter picks the top match rather than submitting the form.
                      if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey)
                        event.preventDefault();
                    }}
                  />
                ) : null}
                <div className="spawn__kinds" role="radiogroup" aria-labelledby={ids.kinds}>
                  {visibleKinds.map((item) => (
                    <label
                      key={item.id}
                      className={`spawn__kind${item.id === kindId ? ' is-selected' : ''}`}
                      title={item.description?.replaceAll('`', '')}
                    >
                      <input
                        type="radio"
                        name="spawn-kind"
                        className="sr-only"
                        value={item.id}
                        checked={item.id === kindId}
                        onChange={() => {
                          setKindId(item.id);
                          setConfirmInstall(false);
                        }}
                      />
                      <span className="spawn__kind-name">{item.name}</span>
                      <span className={`spawn__kind-state${item.installed ? ' is-ready' : ''}`}>
                        {item.installed ? 'Ready' : 'Download'}
                      </span>
                    </label>
                  ))}
                  {visibleKinds.length === 0 ? (
                    <p className="muted spawn__none">No agents match “{query.trim()}”.</p>
                  ) : null}
                </div>
              </>
            )}
            {kind?.description ? (
              <p className="muted spawn__desc">{withInlineCode(kind.description)}</p>
            ) : null}
            {kind && !kind.installed ? (
              <label className="spawn__confirm">
                <input
                  type="checkbox"
                  checked={confirmInstall}
                  aria-invalid={errors.confirmInstall ? 'true' : undefined}
                  onChange={(event) => {
                    setConfirmInstall(event.target.checked);
                  }}
                />
                <span>
                  First launch downloads and runs <code>{launchSummary(kind)}</code> on this
                  machine. OK to download.
                </span>
              </label>
            ) : null}
          </fieldset>

          <div className="spawn__field">
            <label className="label" htmlFor={ids.cwd}>
              Project folder
            </label>
            <input
              id={ids.cwd}
              className="input spawn__cwd"
              list={ids.list}
              value={cwd}
              placeholder="/Users/you/project"
              autoComplete="off"
              spellCheck={false}
              aria-invalid={errors.cwd ? 'true' : undefined}
              onChange={(event) => {
                setCwd(event.target.value);
              }}
            />
            <datalist id={ids.list}>
              {recent.map((item) => (
                <option key={item} value={item} />
              ))}
            </datalist>
            {recent.length > 1 ? (
              <div className="spawn__recent" aria-label="Recent folders">
                {recent.slice(0, 4).map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="chip spawn__recent-item"
                    title={item}
                    aria-pressed={item === cwd}
                    onClick={() => {
                      setCwd(item);
                    }}
                  >
                    {folderName(item)}
                  </button>
                ))}
              </div>
            ) : null}
            {errors.cwd ? <p className="field-error">{errors.cwd}</p> : null}
          </div>

          <div className="spawn__field">
            <label className="label" htmlFor={ids.prompt}>
              First task <span className="muted">(optional)</span>
            </label>
            <textarea
              id={ids.prompt}
              className="textarea"
              rows={2}
              value={firstPrompt}
              placeholder="What should this penguin start on?"
              onChange={(event) => {
                setFirstPrompt(event.target.value);
              }}
            />
          </div>

          <details className="spawn__more">
            <summary>More options</summary>
            <div className="spawn__field">
              <label className="label" htmlFor={ids.name}>
                Name
              </label>
              <input
                id={ids.name}
                className="input"
                value={displayName}
                placeholder={suggestion}
                maxLength={64}
                aria-invalid={errors.displayName ? 'true' : undefined}
                onChange={(event) => {
                  setDisplayName(event.target.value);
                }}
              />
            </div>
            {kind ? (
              <p className="spawn__launch">
                Runs <code title={launchSummary(kind)}>{launchSummary(kind)}</code>
              </p>
            ) : null}
          </details>
        </div>

        <footer className="spawn__foot">
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn--primary"
            disabled={submitting || kindList.length === 0}
          >
            {submitting ? 'Adding…' : 'Add penguin'}
          </button>
        </footer>
      </form>
    </div>
  );
}

/** Last path segment, for compact recent-folder chips. */
export function folderName(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.at(-1) ?? path;
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
