import { defineConfig } from 'vitest/config';

// Two builds from one config:
// - `vite build` rolls the library up from src/index.ts into dist/
//   (declarations are added by the tsc step in package.json).
// - `vite build --mode demo` builds the lab page (index.html) into
//   dist-demo/ with relative asset paths, which is what GitHub Pages
//   deploys. `vite` alone serves that same page for development.
export default defineConfig(({ mode }) =>
  mode === 'demo'
    ? {
        base: './',
        build: {
          outDir: 'dist-demo',
          emptyOutDir: true,
          target: 'es2022',
        },
      }
    : {
        build: {
          lib: {
            entry: 'src/index.ts',
            formats: ['es'],
            fileName: () => 'take.js',
          },
          target: 'es2022',
          sourcemap: true,
          // Keep the output readable — being able to read every line of
          // the estimator is part of the point.
          minify: false,
          emptyOutDir: true,
        },
        test: {
          include: ['test/**/*.test.ts'],
          // The tracker tests track real synthetic takes frame by
          // frame; on a slow CI runner a single case can take well
          // over vitest's 5s default.
          testTimeout: 60_000,
        },
      },
);
