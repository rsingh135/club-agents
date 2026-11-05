/**
 * Spawn a new agent: kind (from `world.kinds`), working directory, optional
 * name and first prompt. Uninstalled kinds need an explicit install confirm.
 */
import { asKindId, type AgentKind, type HubCommandOf } from '@club-agents/protocol';
import { useEffect, useId, useMemo, useRef, useState, type JSX, type SyntheticEvent } from 'react';

import { useAppStore, useAppStoreApi } from '../../state/react.js';
import { useCommands } from '../hooks/useCommands.js';
import { isAbsolutePath, loadRecentCwds, rememberCwd } from './recentCwds.js';
import { suggestName } from './names.js';
import './SpawnDialog.css';

export interface SpawnDialogProps {
  onClose: () => void;
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export type SpawnFormField = 'kind' | 'cwd' | 'confirmInstall' | 'displayName';
export type SpawnFormErrors = Partial<Record<SpawnFormField, string>>;

export function validateSpawn(input: {
  kind: AgentKind | undefined;
  cwd: string;
  confirmInstall: boolean;
  displayName: string;
}): SpawnFormErrors {
  const errors: SpawnFormErrors = {};
  if (!input.kind) errors.kind = 'Pick an agent kind.';
  const cwd = input.cwd.trim();
  if (cwd.length === 0) errors.cwd = 'Working directory is required.';
  else if (!isAbsolutePath(cwd)) errors.cwd = 'Use an absolute path (e.g. /Users/you/project).';
  if (input.kind && !input.kind.installed && !input.confirmInstall) {
    errors.confirmInstall = 'Confirm the install to launch this kind for the first time.';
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

export function SpawnDialog({ onClose, storage }: SpawnDialogProps): JSX.Element {
  const store = useAppStoreApi();
  const { run } = useCommands();
  const kinds = useAppStore((state) => state.hub.world.kinds);
  const takenNames = useAppStore((state) =>
    Object.values(state.hub.world.agents)
      .map((agent) => agent.displayName)
      .join('\u0000'),
  );
  const storageImpl = storage === undefined ? safeLocalStorage() : storage;

  const kindList = useMemo(
    () =>
      Object.values(kinds).sort(
        (a, b) => Number(b.installed) - Number(a.installed) || a.name.localeCompare(b.name),
      ),
    [kinds],
  );
  const [recent, setRecent] = useState<string[]>(() => loadRecentCwds(storageImpl));
  const [chosenKindId, setKindId] = useState<string | null>(null);
  const kindId = chosenKindId ?? kindList[0]?.id ?? '';
  const [cwd, setCwd] = useState<string>(() => recent[0] ?? '');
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
    kind: useId(),
    cwd: useId(),
    name: useId(),
    prompt: useId(),
    confirm: useId(),
    list: useId(),
  };
  const firstFieldRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    firstFieldRef.current?.focus();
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
    };
    if (!kind.installed) command.confirmInstall = true;
    const spawned = await run(command, { failure: 'Spawn failed' });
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
        { failure: 'First prompt not sent' },
      );
    }
    onClose();
  };

  return (
    <div className="spawn-backdrop" onClick={onClose} role="presentation">
      <form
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
        noValidate
      >
        <header className="panel-header spawn__head">
          <h2 id={ids.title}>Spawn a penguin</h2>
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

          <div className="spawn__field">
            <label className="label" htmlFor={ids.kind}>
              Agent kind
            </label>
            {kindList.length === 0 ? (
              <p className="muted">No agent kinds available yet. Is the hub connected?</p>
            ) : (
              <select
                id={ids.kind}
                ref={firstFieldRef}
                className="select"
                value={kindId}
                aria-invalid={errors.kind ? 'true' : undefined}
                onChange={(event) => {
                  setKindId(event.target.value);
                  setConfirmInstall(false);
                }}
              >
                {kindList.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                    {item.version ? ` ${item.version}` : ''}
                    {item.installed ? '' : ' (not installed)'}
                  </option>
                ))}
              </select>
            )}
            {kind ? (
              <div className="spawn__kind-meta">
                <span className={`chip ${kind.installed ? 'chip--accent' : ''}`}>
                  {kind.installed ? 'installed' : 'not installed'}
                </span>
                <span className="chip">{kind.source}</span>
                <code className="spawn__launch" title={launchSummary(kind)}>
                  {launchSummary(kind)}
                </code>
              </div>
            ) : null}
            {kind?.description ? <p className="muted spawn__desc">{kind.description}</p> : null}
            {kind && !kind.installed ? (
              <label className="spawn__confirm">
                <input
                  id={ids.confirm}
                  type="checkbox"
                  checked={confirmInstall}
                  aria-invalid={errors.confirmInstall ? 'true' : undefined}
                  onChange={(event) => {
                    setConfirmInstall(event.target.checked);
                  }}
                />
                <span>
                  First launch downloads and runs <code>{launchSummary(kind)}</code>. I understand
                  this executes code on my machine.
                </span>
              </label>
            ) : null}
          </div>

          <div className="spawn__field">
            <label className="label" htmlFor={ids.cwd}>
              Working directory
            </label>
            <input
              id={ids.cwd}
              className="input"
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
            {recent.length > 0 ? (
              <div className="spawn__recent" aria-label="Recent directories">
                {recent.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className="btn btn--ghost btn--sm spawn__recent-item"
                    title={item}
                    onClick={() => {
                      setCwd(item);
                    }}
                  >
                    {/* Ellipsis on the left keeps the meaningful tail of long paths. */}
                    <span className="spawn__recent-text">
                      <bdi>{item}</bdi>
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
            {errors.cwd ? <p className="field-error">{errors.cwd}</p> : null}
          </div>

          <div className="spawn__row">
            <div className="spawn__field">
              <label className="label" htmlFor={ids.name}>
                Name <span className="muted">(optional)</span>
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
          </div>

          <div className="spawn__field">
            <label className="label" htmlFor={ids.prompt}>
              First prompt <span className="muted">(optional)</span>
            </label>
            <textarea
              id={ids.prompt}
              className="textarea"
              rows={3}
              value={firstPrompt}
              placeholder="What should the penguin start on?"
              onChange={(event) => {
                setFirstPrompt(event.target.value);
              }}
            />
          </div>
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
            {submitting ? 'Spawning…' : 'Spawn'}
          </button>
        </footer>
      </form>
    </div>
  );
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}
