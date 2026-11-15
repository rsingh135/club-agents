import type { ContentBlock, ToolCall, ToolCallContent } from '@club-agents/protocol';
import { useMemo, type JSX } from 'react';

import { shortPath, stringifyJson } from '../shared/format.js';
import { ToolChip } from '../shared/widgets.js';
import { diffStats, lineDiff } from './diff.js';

const STATUS_LABEL: Readonly<Record<ToolCall['status'], string>> = {
  pending: 'pending',
  in_progress: 'running',
  completed: 'done',
  failed: 'failed',
  cancelled: 'cancelled',
};

function ContentBlockView({ block }: { block: ContentBlock }): JSX.Element {
  switch (block.type) {
    case 'text':
      return <pre className="tool-card__text">{block.text}</pre>;
    case 'image':
      return block.data ? (
        <img
          className="tool-card__image"
          alt="Tool output image"
          src={`data:${block.mimeType};base64,${block.data}`}
        />
      ) : (
        <span className="chip">image {block.uri ?? ''}</span>
      );
    case 'audio':
      return <span className="chip">audio ({block.mimeType})</span>;
    case 'resource_link':
      return (
        <span className="chip" title={block.uri}>
          {block.title ?? block.name}
        </span>
      );
    case 'resource':
      return block.resource.text !== undefined ? (
        <pre className="tool-card__text">{block.resource.text}</pre>
      ) : (
        <span className="chip" title={block.resource.uri}>
          {shortPath(block.resource.uri)}
        </span>
      );
  }
}

export function DiffView({
  oldText,
  newText,
  path,
}: {
  oldText: string | null;
  newText: string;
  path: string;
}): JSX.Element {
  const lines = useMemo(() => lineDiff(oldText, newText), [oldText, newText]);
  const stats = diffStats(lines);
  return (
    <div className="diff" role="group" aria-label={`Diff of ${path}`}>
      <div className="diff__head">
        <span className="diff__path" title={path}>
          {shortPath(path)}
        </span>
        <span className="diff__stats">
          <span className="diff__added">+{stats.added}</span>{' '}
          <span className="diff__removed">−{stats.removed}</span>
        </span>
      </div>
      <pre className="diff__body">
        {lines.map((line, index) => (
          <span key={index} className={`diff__line diff__line--${line.type}`}>
            <span className="diff__sign" aria-hidden="true">
              {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
            </span>
            {line.text}
            {'\n'}
          </span>
        ))}
      </pre>
    </div>
  );
}

function ContentItem({ item }: { item: ToolCallContent }): JSX.Element {
  switch (item.type) {
    case 'content':
      return <ContentBlockView block={item.content} />;
    case 'diff':
      return <DiffView oldText={item.oldText} newText={item.newText} path={item.path} />;
    case 'terminal':
      return (
        <div className="tool-card__terminal">
          <span className="chip">terminal {item.terminalId}</span>
          <span className="muted"> output streams in the agent's own shell</span>
        </div>
      );
  }
}

export function ToolCallCard({ toolCall }: { toolCall: ToolCall }): JSX.Element {
  const live = toolCall.status === 'pending' || toolCall.status === 'in_progress';
  const hasBody =
    toolCall.content.length > 0 ||
    toolCall.rawInput !== undefined ||
    toolCall.rawOutput !== undefined;
  return (
    <article
      className={`tool-card tool-card--${toolCall.status}`}
      aria-label={`Tool call: ${toolCall.title}`}
      aria-busy={live}
      data-tool-call-id={toolCall.id}
    >
      <header className="tool-card__head">
        <ToolChip kind={toolCall.kind} />
        <span className="tool-card__title">{toolCall.title}</span>
        <span className={`tool-card__status tool-card__status--${toolCall.status}`}>
          {STATUS_LABEL[toolCall.status]}
        </span>
      </header>
      {toolCall.locations.length > 0 ? (
        <ul className="tool-card__locations" aria-label="Locations">
          {toolCall.locations.map((location, index) => (
            <li key={`${location.path}:${location.line ?? ''}:${index}`} title={location.path}>
              <code>
                {shortPath(location.path)}
                {location.line !== undefined ? `:${location.line}` : ''}
              </code>
            </li>
          ))}
        </ul>
      ) : null}
      {hasBody ? (
        <details className="tool-card__body" open={toolCall.status !== 'completed'}>
          <summary>Details</summary>
          {toolCall.content.map((item, index) => (
            <ContentItem key={index} item={item} />
          ))}
          {toolCall.rawInput !== undefined ? (
            <details className="tool-card__raw">
              <summary>Input{toolCall.truncated.rawInput ? ' (truncated)' : ''}</summary>
              <pre>{stringifyJson(toolCall.rawInput)}</pre>
            </details>
          ) : null}
          {toolCall.rawOutput !== undefined ? (
            <details className="tool-card__raw">
              <summary>Output{toolCall.truncated.rawOutput ? ' (truncated)' : ''}</summary>
              <pre>{stringifyJson(toolCall.rawOutput)}</pre>
            </details>
          ) : null}
        </details>
      ) : null}
    </article>
  );
}
