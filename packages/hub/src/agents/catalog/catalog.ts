/**
 * `KindCatalog`: the set of launchable `AgentKind`s = registry entries for
 * this platform (network → cache) plus builtins (`test-agent` always; the
 * other builtins only when no registry is available), with the install gate
 * and binary installer in front of `prepareLaunch`.
 */
import type { AgentKind, KindId } from '@club-agents/protocol';

import { HubError } from '../../errors.js';
import type { Logger } from '../../log.js';
import { fallbackBuiltinKinds, resolveTestAgentBin, testAgentKind } from './builtin.js';
import {
  BinaryInstaller,
  describeLaunch,
  InstallGate,
  installedProbe,
  launchFingerprint,
  requiresInstallConfirmation,
} from './install.js';
import {
  entryToKind,
  loadRegistry,
  platformKey,
  type BinaryDistribution,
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
  /** Path of the scripted test agent's bin when it is not the workspace package. */
  readonly testAgentBin?: string;
}

/** What the agent manager needs from the catalog. */
export interface KindSource {
  get(kindId: KindId): AgentKind | undefined;
  /** Gate + install; returns the kind to launch. */
  prepareLaunch(kindId: KindId, confirmInstall: boolean | undefined): Promise<AgentKind>;
  /** The kind launched successfully: persist the confirmation given for it. */
  confirmLaunched?(kind: AgentKind): void;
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
  /** Confirmations given for npx kinds, persisted once the launch succeeded (id → fingerprint). */
  private readonly pendingConfirmations = new Map<string, string>();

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
    const dist = this.binaryDistribution(kindId);
    const fingerprint = launchFingerprint(kind, dist);
    this.gate.check(kind, fingerprint, confirmInstall, describeLaunch(kind, dist));
    if (kind.launch.type === 'binary' && kind.source === 'registry' && !kind.installed) {
      const entry = this.entries.get(kindId);
      if (entry === undefined || dist === undefined) {
        throw new HubError('spawn_failed', `no binary distribution of ${kindId} for this platform`);
      }
      await this.installer.install(entry, dist);
      // Only a verified, complete install records the confirmation.
      this.gate.confirm(kind.id, fingerprint);
    } else if (requiresInstallConfirmation(kind) && !this.gate.isConfirmed(kind.id, fingerprint)) {
      // npx: the download happens at spawn; persist once the launch succeeded.
      this.pendingConfirmations.set(kind.id, fingerprint);
    }
    if (kind.launch.type === 'command' && !kind.installed) {
      throw new HubError('spawn_failed', `${kind.name} is not installed (${kind.launch.cmd})`);
    }
    this.rebuild();
    return this.byId.get(kindId) ?? kind;
  }

  confirmLaunched(kind: AgentKind): void {
    const pending = this.pendingConfirmations.get(kind.id);
    if (pending === undefined) return;
    this.pendingConfirmations.delete(kind.id);
    if (pending !== launchFingerprint(kind, this.binaryDistribution(kind.id))) return;
    this.gate.confirm(kind.id, pending);
    this.rebuild();
  }

  private binaryDistribution(kindId: string): BinaryDistribution | undefined {
    const entry = this.entries.get(kindId);
    return this.platform === null ? undefined : entry?.distribution.binary?.[this.platform];
  }

  private rebuild(): void {
    const kinds = new Map<string, AgentKind>();
    const entries = new Map<string, RegistryEntry>();
    const probeWith =
      (dist: BinaryDistribution | undefined) =>
      (kind: AgentKind): boolean =>
        installedProbe(kind, (k) => this.gate.isConfirmed(k.id, launchFingerprint(k, dist)));
    const probe = probeWith(undefined);

    if (this.registry !== null) {
      for (const entry of this.registry.agents) {
        const dist =
          this.platform === null ? undefined : entry.distribution.binary?.[this.platform];
        const kind = entryToKind(entry, {
          platform: this.platform,
          installRoot: this.installer.installRoot,
          isInstalled: (k) => probeWith(k.launch.type === 'binary' ? dist : undefined)(k),
          onRejected: (rejected, reason) => {
            this.logger?.debug({ kindId: rejected.id, reason }, 'registry entry rejected');
          },
        });
        if (kind === null) continue;
        kinds.set(kind.id, kind);
        entries.set(kind.id, entry);
      }
    }
    const builtins = this.options.builtins ?? [
      ...(this.registry === null ? fallbackBuiltinKinds() : []),
      testAgentKind(process.execPath, this.options.testAgentBin ?? resolveTestAgentBin()),
    ];
    for (const builtin of builtins) {
      if (kinds.has(builtin.id)) continue;
      kinds.set(builtin.id, { ...builtin, installed: probe(builtin) });
    }
    this.byId = kinds;
    this.entries = entries;
  }
}
