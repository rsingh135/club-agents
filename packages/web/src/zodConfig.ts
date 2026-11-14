/**
 * Imported first by main.tsx. The hub serves this app under a CSP without
 * 'unsafe-eval'; zod's JIT fast path probes `new Function` on first parse and
 * the browser reports that as a violation. ES modules run their imports before
 * their own body, so this must be a module of its own, not a call in main.tsx:
 * any module that parses at import time would otherwise probe first.
 */
import { z } from 'zod';

z.config({ jitless: true });
