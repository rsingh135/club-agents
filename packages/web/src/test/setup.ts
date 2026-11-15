import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// Vitest runs without `globals`, so React Testing Library cannot auto-register
// its cleanup; unmount between tests to keep queries scoped to one render.
afterEach(() => {
  cleanup();
});
