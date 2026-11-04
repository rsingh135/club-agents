/**
 * `KindCatalog`: the set of launchable `AgentKind`s = registry entries for
 * this platform (network → cache) plus builtins (`test-agent` always; the
 * other builtins only when no registry is available), with the install gate
 * and binary installer in front of `prepareLaunch`.
 */
import type { AgentKind, KindId } from '@club-agents/protocol';

import { HubError } from '../../errors.js';
import type { Logger } from '../../log.js';
import { fallbackBuiltinKinds, testAgentKind } from './builtin.js';
import { BinaryInstaller, InstallGate, installedProbe } from './install.js';
import {
  entryToKind,
  loadRegistry,
  platformKey,
  type PlatformKey,
  type Registry,
  type RegistryEntry,
  type RegistryOrigin,
} from './registry.js';

export interface KindCatalogOptions {
  readonly dataDir: string;
  readonly registryUrl: string;
  readonly fetch?: typeof fetch;
  readonly fetchTimeoutMs?: number;
  readonly platform?: PlatformKey | null;
  readonly logger?: Logger;
  /** Replace the builtin set (tests). */
  readonly builtins?: readonly AgentKind[];
}

/** What the agent manager needs from the catalog. */
export interface KindSource {
  get(kindId: KindId): AgentKind | undefined;
  /** Gate + install; returns the kind to launch (with `installed: true`). */
  prepareLaunch(kindId: KindId, confirmInstall: boolean | undefined): Promise<AgentKind>;
}

export class KindCatalog implements KindSource {
  private readonly options: KindCatalogOptions;
  private readonly logger: Logger | undefined;
  private readonly gate: InstallGate;
  private readonly installer: BinaryInstaller;
  private readonly platform: PlatformKey | null;
  private registry: Registry | null = null;
  private origin: RegistryOrigin = 'none';
  private byId = new Map<string, AgentKind>();
  private entries = new Map<string, RegistryEntry>();

  constructor(options: KindCatalogOptions) {
    this.options = options;
    this.logger = options.logger;
    this.gate = new InstallGate(options.dataDir);
    this.installer = new BinaryInstaller(options.dataDir, {
      ...(options.fetch !== undefined && { fetch: options.fetch }),
      ...(options.logger !== undefined && { logger: options.logger }),
    });
    this.platform = options.platform === undefined ? platformKey() : options.platform;
    this.rebuild();
  }

  get registryOrigin(): RegistryOrigin {
    return this.origin;
  }

  kinds(): AgentKind[] {
    return [...this.byId.values()];
  }

  get(kindId: KindId): AgentKind | undefined {
    return this.byId.get(kindId);
  }

  entry(kindId: KindId): RegistryEntry | undefined {
    return this.entries.get(kindId);
  }

  /** Fetch (or re-fetch) the registry and rebuild the kind list. */
  async refresh(): Promise<AgentKind[]> {
    const loaded = await loadRegistry({
      url: this.options.registryUrl,
      cacheDir: this.options.dataDir,
      ...(this.options.fetch !== undefined && { fetch: this.options.fetch }),
      ...(this.options.fetchTimeoutMs !== undefined && { timeoutMs: this.options.fetchTimeoutMs }),
      ...(this.logger !== undefined && { logger: this.logger }),
    });
    if (loaded.registry !== null) {
      this.registry = loaded.registry;
      this.origin = loaded.origin;
    }
    this.rebuild();
    this.logger?.info(
      { origin: this.origin, kinds: this.byId.size, platform: this.platform },
      'agent catalog loaded',
    );
    return this.kinds();
  }

  async prepareLaunch(kindId: KindId, confirmInstall: boolean | undefined): Promise<AgentKind> {
    const kind = this.byId.get(kindId);
    if (kind === undefined) throw new HubError('unknown_kind', `unknown agent kind ${kindId}`);
    this.gate.check(kind, confirmInstall);
    if (kind.launch.type === 'binary' && kind.source === 'registry' && !kind.installed) {
      const entry = this.entries.get(kindId);
      const dist = this.platform === null ? undefined : entry?.distribution.binary?.[this.platform];
      if (entry === undefined || dist === undefined) {
        throw new HubError('spawn_failed', `no binary distribution of ${kindId} for this platform`);
      }
      await this.installer.install(entry, dist);
    }
    if (kind.launch.type === 'command' && !kind.installed) {
      throw new HubError('spawn_failed', `${kind.name} is not installed (${kind.launch.cmd})`);
    }
    this.rebuild();
    return this.byId.get(kindId) ?? kind;
  }

  private rebuild(): void {
    const kinds = new Map<string, AgentKind>();
    const entries = new Map<string, RegistryEntry>();
    const confirmed = this.gate.confirmedIds;
    const probe = (kind: AgentKind): boolean => installedProbe(kind, confirmed);

    if (this.registry !== null) {
      for (const entry of this.registry.agents) {
        const kind = entryToKind(entry, {
          platform: this.platform,
          installRoot: this.installer.installRoot,
          isInstalled: probe,
        });
        if (kind === null) continue;
        kinds.set(kind.id, kind);
        entries.set(kind.id, entry);
      }
    }
    const builtins = this.options.builtins ?? [
      ...(this.registry === null ? fallbackBuiltinKinds() : []),
      testAgentKind(),
    ];
    for (const builtin of builtins) {
      if (kinds.has(builtin.id)) continue;
      kinds.set(builtin.id, { ...builtin, installed: probe(builtin) });
    }
    this.byId = kinds;
    this.entries = entries;
  }
}
