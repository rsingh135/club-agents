/**
 * One pending permission request. `role="alertdialog"`, one button per ACP
 * option, always-variants need a confirm step, Y/N hotkeys on the front card,
 * everything disabled while the resolve command is in flight. Focus goes to
 * the card itself, never to an allow button.
 */
import type {
  PermissionOption,
  PermissionOptionKind,
  PermissionRequest,
} from '@club-agents/protocol';
import { useEffect, useRef, useState, type JSX } from 'react';

import { useAppStore } from '../../state/react.js';
import { shallowEqual } from '../../state/selectors.js';
import { useCommands, usePending } from '../hooks/useCommands.js';
import { shortPath, stringifyJson } from '../shared/format.js';
import { ToolChip } from '../shared/widgets.js';
import { DiffView } from '../ChatPanel/ToolCallCard.js';
import './PermissionCard.css';

const KIND_ORDER: Readonly<Record<PermissionOptionKind, number>> = {
  allow_once: 0,
  allow_always: 1,
  reject_once: 2,
  reject_always: 3,
};

const KIND_CLASS: Readonly<Record<PermissionOptionKind, string>> = {
  allow_once: 'btn--primary',
  allow_always: 'btn--primary perm__btn--always',
  reject_once: 'btn--danger',
  reject_always: 'btn--danger perm__btn--always',
};

export function sortOptions(options: readonly PermissionOption[]): PermissionOption[] {
  return [...options].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
}

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

export interface PermissionCardProps {
  permission: PermissionRequest;
  /** Enable Y/N keyboard shortcuts (only the front-most card should). */
  hotkeys?: boolean;
}

export function PermissionCard({ permission, hotkeys = false }: PermissionCardProps): JSX.Element {
  const { run } = useCommands();
  const pending = usePending(`permission.resolve:${permission.id}`);
  const [confirming, setConfirming] = useState<PermissionOption | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);

  const context = useAppStore((state) => {
    const agent = state.hub.world.agents[permission.agentId];
    const toolCall = state.hub.world.toolCalls[permission.toolCallId];
    return {
      agentName: agent?.displayName ?? 'An agent',
      toolCall: toolCall ?? null,
    };
  }, shallowEqual);

  const options = sortOptions(permission.options);
  const resolve = (option: PermissionOption): void => {
    setConfirming(null);
    void run(
      {
        type: 'permission.resolve',
        permissionId: permission.id,
        choice: { type: 'option', optionId: option.optionId },
      },
      { failure: 'Could not resolve permission' },
    );
  };
  const choose = (option: PermissionOption): void => {
    if (pending) return;
    if (option.kind === 'allow_always' || option.kind === 'reject_always') setConfirming(option);
    else resolve(option);
  };

  useEffect(() => {
    cardRef.current?.focus({ preventScroll: true });
  }, [permission.id]);

  useEffect(() => {
    if (!hotkeys) return undefined;
    const onKey = (event: globalThis.KeyboardEvent): void => {
      if (event.metaKey || event.ctrlKey || event.altKey || isTypingTarget(event.target)) return;
      if (pending) return;
      const key = event.key.toLowerCase();
      if (key === 'y') {
        const option = options.find((o) => o.kind === 'allow_once');
        if (option) {
          event.preventDefault();
          resolve(option);
        }
      } else if (key === 'n') {
        const option = options.find((o) => o.kind === 'reject_once');
        if (option) {
          event.preventDefault();
          resolve(option);
        }
      } else if (key === 'escape' && confirming) {
        setConfirming(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
    // `resolve` is recreated per render but only closes over stable ids.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hotkeys, pending, permission.id, confirming, permission.options]);

  const toolCall = context.toolCall;
  const titleId = `perm-title-${permission.id}`;
  const descId = `perm-desc-${permission.id}`;
  const firstDiff = toolCall?.content.find((item) => item.type === 'diff');

  return (
    <div
      ref={cardRef}
      className={`perm${pending ? ' is-pending' : ''}`}
      role="alertdialog"
      aria-modal="false"
      aria-labelledby={titleId}
      aria-describedby={descId}
      aria-busy={pending}
      tabIndex={-1}
      data-permission-id={permission.id}
    >
      <div className="perm__head">
        <span className="perm__bang" aria-hidden="true">
          !
        </span>
        <h3 id={titleId} className="perm__title">
          {context.agentName} asks permission
        </h3>
        {hotkeys ? (
          <span className="perm__keys muted">
            <kbd>Y</kbd> allow · <kbd>N</kbd> reject
          </span>
        ) : null}
      </div>
      <div id={descId} className="perm__body">
        {toolCall ? (
          <>
            <div className="perm__tool">
              <ToolChip kind={toolCall.kind} />
              <span className="perm__tool-title">{toolCall.title}</span>
            </div>
            {toolCall.locations.length > 0 ? (
              <ul className="perm__locations" aria-label="Locations">
                {toolCall.locations.map((location, index) => (
                  <li key={`${location.path}:${index}`} title={location.path}>
                    <code>
                      {shortPath(location.path)}
                      {location.line !== undefined ? `:${location.line}` : ''}
                    </code>
                  </li>
                ))}
              </ul>
            ) : null}
            {firstDiff?.type === 'diff' ? (
              <details className="perm__details">
                <summary>Preview change</summary>
                <DiffView
                  oldText={firstDiff.oldText}
                  newText={firstDiff.newText}
                  path={firstDiff.path}
                />
              </details>
            ) : null}
            {toolCall.rawInput !== undefined ? (
              <details className="perm__details">
                <summary>Input</summary>
                <pre className="perm__raw">{stringifyJson(toolCall.rawInput)}</pre>
              </details>
            ) : null}
          </>
        ) : (
          <span className="muted">Tool call details unavailable.</span>
        )}
      </div>
      {confirming ? (
        <div className="perm__confirm" role="group" aria-label="Confirm">
          <span>
            <strong>{confirming.name}</strong> applies to future requests too. Continue?
          </span>
          <div className="perm__actions">
            <button
              type="button"
              className="btn btn--sm"
              onClick={() => {
                setConfirming(null);
              }}
            >
              Back
            </button>
            <button
              type="button"
              className={`btn btn--sm ${confirming.kind.startsWith('allow') ? 'btn--primary' : 'btn--danger'}`}
              disabled={pending}
              onClick={() => {
                resolve(confirming);
              }}
            >
              Confirm: {confirming.name}
            </button>
          </div>
        </div>
      ) : (
        <div className="perm__actions">
          {options.map((option) => (
            <button
              key={option.optionId}
              type="button"
              className={`btn btn--sm ${KIND_CLASS[option.kind]}`}
              data-kind={option.kind}
              disabled={pending}
              onClick={() => {
                choose(option);
              }}
            >
              {option.name}
            </button>
          ))}
          <button
            type="button"
            className="btn btn--ghost btn--sm perm__dismiss"
            disabled={pending}
            title="Cancel this request without choosing an option"
            onClick={() => {
              if (pending) return;
              void run(
                {
                  type: 'permission.resolve',
                  permissionId: permission.id,
                  choice: { type: 'cancel' },
                },
                { failure: 'Could not cancel permission' },
              );
            }}
          >
            Dismiss
          </button>
        </div>
      )}
    </div>
  );
}
