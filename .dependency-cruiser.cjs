/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    // -------------------------------------------------------------------------
    // Generic hygiene
    // -------------------------------------------------------------------------
    {
      name: 'no-circular',
      severity: 'error',
      comment:
        'Circular dependencies make modules impossible to reason about or test in isolation.',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-cross-package-relative-import',
      severity: 'error',
      comment:
        'Packages depend on each other only through their @club-agents/* package name (resolved via node_modules), never through relative paths.',
      from: { path: '^packages/([^/]+)/' },
      to: { path: '^packages/(?!$1/)[^/]+/', dependencyTypes: ['local'] },
    },

    // -------------------------------------------------------------------------
    // protocol: shared by hub and web, must stay pure. Only zod (schemas) and
    // ulid (ids) are allowed as external imports.
    // -------------------------------------------------------------------------
    {
      name: 'protocol-imports-only-zod',
      severity: 'error',
      comment:
        'packages/protocol may import only zod (and ulid for ids). No node builtins, no other packages. Test files may also use their test tooling (vitest, fast-check).',
      from: { path: '^packages/protocol/src', pathNot: '\\.test\\.ts$' },
      to: {
        pathNot: ['^packages/protocol/src', 'node_modules/(zod|ulid)/'],
      },
    },

    // -------------------------------------------------------------------------
    // hub layering:  server -> core -> agents/adapter ; agents/acp -> adapter + protocol ;
    //                core -> persistence -> protocol
    // -------------------------------------------------------------------------
    {
      name: 'hub-server-only-core',
      severity: 'error',
      comment:
        'server/ talks to the hub through core/ only; never to agents/ or persistence/ directly.',
      from: { path: '^packages/hub/src/server/' },
      to: { path: '^packages/hub/src/(agents|persistence)/' },
    },
    {
      name: 'hub-core-no-concrete-adapters',
      severity: 'error',
      comment:
        'core/ depends on the AgentAdapter contract (agents/adapter.ts) and the AgentManager, never on a concrete adapter or the catalog.',
      from: { path: '^packages/hub/src/core/' },
      to: { path: '^packages/hub/src/agents/(acp|catalog)/' },
    },
    {
      name: 'hub-core-not-upward',
      severity: 'error',
      comment: 'core/ never imports server/.',
      from: { path: '^packages/hub/src/core/' },
      to: { path: '^packages/hub/src/server/' },
    },
    {
      name: 'hub-agents-isolated',
      severity: 'error',
      comment:
        'agents/ (adapters, manager, catalog) emit un-sequenced events; they never touch server/, core/ or persistence/.',
      from: { path: '^packages/hub/src/agents/' },
      to: { path: '^packages/hub/src/(server|core|persistence)/' },
    },
    {
      name: 'hub-acp-only-adapter-contract',
      severity: 'error',
      comment:
        'agents/acp depends on the adapter contract and protocol only; never on the catalog or the manager.',
      from: { path: '^packages/hub/src/agents/acp/' },
      to: { path: '^packages/hub/src/agents/(catalog|agent-manager)' },
    },
    {
      name: 'hub-acp-types-stay-in-update-mapper',
      severity: 'error',
      comment:
        'ACP SDK types never leak past agents/acp/. Nothing else in hub may import the ACP SDK.',
      from: { path: '^packages/hub/src/', pathNot: '^packages/hub/src/agents/acp/' },
      to: { path: 'node_modules/@agentclientprotocol/' },
    },
    {
      name: 'hub-persistence-isolated',
      severity: 'error',
      comment: 'persistence/ depends on protocol only; never on server/, core/ or agents/.',
      from: { path: '^packages/hub/src/persistence/' },
      to: { path: '^packages/hub/src/(server|core|agents)/' },
    },

    // -------------------------------------------------------------------------
    // Package-level direction: nothing may import hub/web/cli except cli -> hub.
    // -------------------------------------------------------------------------
    {
      name: 'only-cli-imports-hub',
      severity: 'error',
      from: { path: '^packages/(?!cli/|hub/)' },
      to: { path: '^packages/hub/src' },
    },
    {
      name: 'nobody-imports-web',
      severity: 'error',
      from: { pathNot: '^packages/web/' },
      to: { path: '^packages/web/src' },
    },
    {
      name: 'nobody-imports-cli',
      severity: 'error',
      from: { pathNot: '^packages/cli/' },
      to: { path: '^packages/cli/src' },
    },
    {
      name: 'test-agent-only-in-hub-tests',
      severity: 'error',
      comment:
        'The scripted test agent is a dev-time dependency of hub; production hub code must not import it.',
      from: { path: '^packages/hub/src/', pathNot: '\\.test\\.ts$|/__tests__/|/test/' },
      to: { path: '^packages/test-agent/src' },
    },
  ],
  options: {
    doNotFollow: { path: 'node_modules' },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: 'tsconfig.base.json' },
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['@club-agents/source', 'import', 'types', 'default'],
      mainFields: ['module', 'main', 'types'],
      extensions: ['.ts', '.tsx', '.mts', '.js', '.mjs', '.cjs', '.json'],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
