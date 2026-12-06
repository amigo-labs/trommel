import { defineConfig } from '@amigo/trommel/core';

export default defineConfig({
  name: 'demo',
  version: '0.1.0',
  patterns: {
    defaultStrategy: 'auto',
    cycles: { intro: 2 },
  },
});
