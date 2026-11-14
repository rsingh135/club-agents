import { PENGUIN_HEIGHT } from '../scene/penguin/dims.js';
import type { Point } from '../sim/geometry.js';
import type { EmoteKind } from '../sim/semantics.js';

export interface OverlayItem {
  id: string;
  displayName: string;
  kindId: string;
  color: number;
  /** World feet position, rounded the way `PenguinView.sync` rounds the sprite. */
  x: number;
  y: number;
  alpha: number;
  selected: boolean;
  isPlayer: boolean;
  /** Pulsing "!" (awaiting permission). */
  alert: boolean;
  plan: { done: number; total: number } | null;
  usagePct: number | null;
  emote: EmoteKind | null;
  bubble: { text: string; role: 'agent' | 'thought' } | null;
}

const EMOTE_GLYPH: Readonly<Record<EmoteKind, string | null>> = {
  book: '📖',
  wrench: '🔧',
  delete: '❌',
  terminal: '🖥',
  thought: '💭',
  signal: '📡',
  alert: null, // rendered as the "!" marker instead
  smoke: '💨',
};

/** Vertical room the "!" marker takes in the stack above a penguin's head. */
const ALERT_STACK_PX = 24;

const STYLE_ID = 'ca-overlay-style';
const CSS = `
.ca-overlay{position:absolute;inset:0;overflow:hidden;pointer-events:none;font:500 13px/1.3 'Fredoka Variable','Arial Rounded MT Bold',ui-rounded,system-ui,sans-serif;color:#0d3566}
.ca-agent{position:absolute;left:0;top:0;width:0;height:0;will-change:transform}
.ca-plate{position:absolute;left:0;top:6px;transform:translateX(-50%);white-space:nowrap;display:flex;flex-direction:column;align-items:center;gap:2px}
.ca-name{font-weight:700;color:#0d3566;-webkit-text-stroke:3px #fff;paint-order:stroke fill;display:inline-flex;align-items:center;gap:4px;padding:0 6px;border-radius:999px}
.ca-name--selected{background:#ffd13d;color:#0d3566;-webkit-text-stroke:0;box-shadow:0 2px 0 #a86d00}
.ca-name:not(.ca-name--selected)>.ca-badge{display:none}
.ca-badge{font-size:9px;font-weight:700;letter-spacing:.3px;text-transform:uppercase;color:#fff;border-radius:4px;padding:0 4px}
.ca-usage{width:64px;height:3px;border-radius:2px;background:rgba(0,0,0,.2);overflow:hidden}
.ca-usage>i{display:block;height:100%;background:var(--ca-usage,#3cb371)}
.ca-bubble{position:absolute;left:0;transform:translate(-50%,-100%);width:max-content;max-width:220px;background:#fff;border:2px solid #1b4f8a;border-radius:14px;padding:5px 10px;box-shadow:0 3px 0 rgba(4,30,64,.25);word-wrap:break-word;overflow-wrap:anywhere}
.ca-bubble::before{content:"";position:absolute;left:50%;bottom:-9px;margin-left:-8px;border:8px solid transparent;border-top-color:#1b4f8a;border-bottom:0}
.ca-bubble::after{content:"";position:absolute;left:50%;bottom:-6px;margin-left:-6px;border:6px solid transparent;border-top-color:#fff;border-bottom:0}
.ca-bubble--thought{color:#4a6a90;border-color:#9ccbee;border-radius:22px;background:#fff}
.ca-bubble--thought::before,.ca-bubble--thought::after{display:none}
.ca-emote{position:absolute;left:0;transform:translate(-50%,-100%);font-size:16px;filter:drop-shadow(0 1px 1px rgba(0,0,0,.3))}
.ca-alert{position:absolute;left:0;transform:translate(-50%,-100%);width:18px;height:18px;border-radius:50%;background:#e0362f;color:#fff;font-weight:800;text-align:center;line-height:18px;box-shadow:0 0 0 3px rgba(224,54,47,.35);animation:ca-pulse 1s ease-in-out infinite}
.ca-plan{position:absolute;left:0;transform:translateY(-100%);width:max-content;white-space:nowrap;font-size:10px;font-weight:700;background:#f8e7b8;border:1px solid #b08a3a;border-radius:3px;padding:1px 3px;color:#5b4310}
.ca-rm .ca-alert{animation:none}
@keyframes ca-pulse{0%,100%{transform:translate(-50%,-100%) scale(1)}50%{transform:translate(-50%,-100%) scale(1.25)}}
@media (prefers-reduced-motion:reduce){.ca-alert{animation:none}}
`;

interface Nodes {
  root: HTMLDivElement;
  plate: HTMLDivElement;
  name: HTMLSpanElement;
  nameText: Text;
  badge: HTMLSpanElement;
  usage: HTMLDivElement;
  usageBar: HTMLElement;
  bubble: HTMLDivElement;
  emote: HTMLDivElement;
  alert: HTMLDivElement;
  plan: HTMLDivElement;
  last: {
    name: string;
    kind: string;
    bubble: string;
    bubbleRole: string;
    emote: string;
    plan: string;
    usage: number | null;
    alert: boolean;
    selected: boolean;
  };
}

const ensureStyle = (doc: Document): void => {
  if (doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement('style');
  style.id = STYLE_ID;
  style.textContent = CSS;
  doc.head.appendChild(style);
};

const hex = (color: number): string => `#${color.toString(16).padStart(6, '0')}`;

const usageColor = (pct: number): string =>
  pct >= 85 ? '#d64545' : pct >= 70 ? '#e0a526' : '#3cb371';

/**
 * DOM layer (sibling of the canvas, pointer-events none) for nameplates,
 * speech/thought bubbles, emotes, the permission "!" marker, plan clipboard
 * and usage bar. HTML gives wrapping, emoji and a11y for free.
 */
export class BubbleOverlay {
  readonly root: HTMLDivElement;
  private readonly nodes = new Map<string, Nodes>();

  constructor(private readonly host: HTMLElement) {
    ensureStyle(host.ownerDocument);
    this.root = host.ownerDocument.createElement('div');
    this.root.className = 'ca-overlay';
    this.root.setAttribute('aria-hidden', 'true');
    host.appendChild(this.root);
  }

  setReducedMotion(on: boolean): void {
    this.root.classList.toggle('ca-rm', on);
  }

  layout(
    items: readonly OverlayItem[],
    worldToScreen: (p: Point) => Point,
    zoom: number,
    viewport: { w: number; h: number },
    /** Snap to the same device-pixel grid the renderer uses (`roundPixels`). */
    snap: (v: number) => number = Math.round,
  ): void {
    const seen = new Set<string>();
    for (const item of items) {
      seen.add(item.id);
      const n = this.nodes.get(item.id) ?? this.create(item.id);
      const feet = worldToScreen({ x: item.x, y: item.y });
      const onScreen =
        feet.x > -200 && feet.y > -200 && feet.x < viewport.w + 200 && feet.y < viewport.h + 240;
      if (!onScreen) {
        n.root.style.display = 'none';
        continue;
      }
      n.root.style.display = '';
      n.root.style.transform = `translate(${snap(feet.x)}px, ${snap(feet.y)}px)`;
      n.root.style.opacity = item.alpha < 1 ? String(Math.max(0.35, item.alpha)) : '';
      const head = -(PENGUIN_HEIGHT + 2) * zoom;
      this.update(n, item, head);
    }
    for (const [id, n] of this.nodes) {
      if (!seen.has(id)) {
        n.root.remove();
        this.nodes.delete(id);
      }
    }
  }

  destroy(): void {
    this.root.remove();
    this.nodes.clear();
  }

  private create(id: string): Nodes {
    const d = this.host.ownerDocument;
    const el = <K extends keyof HTMLElementTagNameMap>(
      tag: K,
      cls: string,
    ): HTMLElementTagNameMap[K] => {
      const e = d.createElement(tag);
      e.className = cls;
      return e;
    };
    const root = el('div', 'ca-agent');
    root.dataset['agentId'] = id;
    const plate = el('div', 'ca-plate');
    const name = el('span', 'ca-name');
    const nameText = d.createTextNode('');
    const badge = el('span', 'ca-badge');
    name.append(nameText, badge);
    const usage = el('div', 'ca-usage');
    const usageBar = d.createElement('i');
    usage.appendChild(usageBar);
    usage.style.display = 'none';
    plate.append(name, usage);
    const bubble = el('div', 'ca-bubble');
    bubble.style.display = 'none';
    const emote = el('div', 'ca-emote');
    emote.style.display = 'none';
    const alert = el('div', 'ca-alert');
    alert.textContent = '!';
    alert.style.display = 'none';
    const plan = el('div', 'ca-plan');
    plan.style.display = 'none';
    root.append(bubble, emote, alert, plan, plate);
    this.root.appendChild(root);
    const nodes: Nodes = {
      root,
      plate,
      name,
      nameText,
      badge,
      usage,
      usageBar,
      bubble,
      emote,
      alert,
      plan,
      last: {
        name: '',
        kind: '',
        bubble: '',
        bubbleRole: '',
        emote: '',
        plan: '',
        usage: null,
        alert: false,
        selected: false,
      },
    };
    this.nodes.set(id, nodes);
    return nodes;
  }

  private update(n: Nodes, item: OverlayItem, head: number): void {
    const L = n.last;
    if (L.name !== item.displayName) {
      L.name = item.displayName;
      n.nameText.data = item.displayName;
    }
    if (L.kind !== item.kindId) {
      L.kind = item.kindId;
      n.badge.textContent = item.isPlayer ? '' : item.kindId;
      n.badge.style.display = item.isPlayer ? 'none' : '';
      n.badge.style.background = hex(item.color);
    }
    if (L.selected !== item.selected) {
      L.selected = item.selected;
      n.name.classList.toggle('ca-name--selected', item.selected);
    }

    const usage = item.usagePct !== null && item.usagePct > 50 ? Math.round(item.usagePct) : null;
    if (L.usage !== usage) {
      L.usage = usage;
      n.usage.style.display = usage === null ? 'none' : '';
      if (usage !== null) {
        n.usageBar.style.width = `${Math.min(100, usage)}%`;
        n.usageBar.style.background = usageColor(usage);
      }
    }

    const planText =
      item.plan && item.plan.total > 0 ? `📋 ${item.plan.done}/${item.plan.total}` : '';
    if (L.plan !== planText) {
      L.plan = planText;
      n.plan.style.display = planText === '' ? 'none' : '';
      n.plan.textContent = planText;
    }
    if (planText !== '')
      n.plan.style.transform = `translate(${16 * Math.max(1, head / -(PENGUIN_HEIGHT + 2))}px, ${head + 18}px)`;

    if (L.alert !== item.alert) {
      L.alert = item.alert;
      n.alert.style.display = item.alert ? '' : 'none';
    }

    let stackY = head - 6;
    if (item.alert) {
      n.alert.style.left = `${14 * Math.max(1, head / -(PENGUIN_HEIGHT + 2))}px`;
      n.alert.style.top = `${Math.round(head - 10)}px`;
      // The marker (18px + 3px ring) sits above the head; emotes/bubbles stack above it.
      stackY = head - 10 - ALERT_STACK_PX;
    }

    const glyph = item.emote ? (EMOTE_GLYPH[item.emote] ?? '') : '';
    if (L.emote !== glyph) {
      L.emote = glyph;
      n.emote.style.display = glyph === '' ? 'none' : '';
      n.emote.textContent = glyph;
    }
    if (glyph !== '') {
      n.emote.style.top = `${Math.round(stackY)}px`;
      stackY -= 22;
    }

    const bubbleText = item.bubble?.text ?? '';
    const bubbleRole = item.bubble?.role ?? '';
    if (L.bubble !== bubbleText || L.bubbleRole !== bubbleRole) {
      L.bubble = bubbleText;
      L.bubbleRole = bubbleRole;
      n.bubble.style.display = bubbleText === '' ? 'none' : '';
      n.bubble.textContent = bubbleText;
      n.bubble.classList.toggle('ca-bubble--thought', bubbleRole === 'thought');
    }
    if (bubbleText !== '') n.bubble.style.top = `${Math.round(stackY - 4)}px`;
  }
}
