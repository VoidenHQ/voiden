import type { ConfigEnv, Plugin, UserConfig } from "vite";
import { createHash } from "node:crypto";
import { defineConfig } from "vite";
import { pluginExposeRenderer } from "./vite.base.config";
import path from "path";
import autoprefixer from "autoprefixer";
import tailwindcss from "tailwindcss";
import { nodePolyfills } from "vite-plugin-node-polyfills";

/**
 * Content-Security-Policy for the packaged app, as a <meta> tag in index.html.
 * Build only: the dev server injects inline scripts for hot reload.
 * Scripts may come from the app, blob: (plugins load that way) and the
 * page's own inline scripts by hash, so injected <script> tags and remote
 * scripts don't run. 'unsafe-eval' stays: user scripts run in blob workers
 * through new Function. Requests go to any host, as an API client must.
 */
function contentSecurityPolicy(): Plugin {
  return {
    name: "voiden-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler(html) {
        const hashes = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)]
          .map(([, body]) => `'sha256-${createHash("sha256").update(body).digest("base64")}'`);
        const policy = [
          "default-src 'self'",
          `script-src 'self' blob: 'unsafe-eval' 'wasm-unsafe-eval' ${hashes.join(" ")}`.trim(),
          "worker-src 'self' blob:",
          "style-src 'self' 'unsafe-inline'",
          "img-src * data: blob:",
          "media-src * data: blob:",
          "font-src 'self' data:",
          "connect-src * data: blob: ws: wss:",
          "object-src 'none'",
          "frame-src 'none'",
          "base-uri 'self'",
          "form-action 'none'",
        ].join("; ");
        return html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`);
      },
    },
  };
}

// https://vitejs.dev/config
export default defineConfig((env) => {
  const forgeEnv = env as ConfigEnv<"renderer">;
  const { root, mode, forgeConfigSelf } = forgeEnv;
  const name = forgeConfigSelf.name ?? "";

  return {
    root,
    mode,
    base: "./",
    build: {
      outDir: `.vite/renderer/${name}`,
      rollupOptions: {
        output: {
          format: "es",
        },
      },
    },
    plugins: [pluginExposeRenderer(name), nodePolyfills(), contentSecurityPolicy()],
    resolve: {
      preserveSymlinks: false,
      alias: {
        "@": path.resolve(__dirname, "../ui/src"),
        "@voiden/executors/inherited-config": path.resolve(__dirname, "../../packages/executors/src/inheritedConfig.ts"),
        "voiden-wrapper": path.resolve(__dirname, "../../packages/voiden-wrapper/dist"),
      },
    },
    optimizeDeps: {
      exclude: [

        '@voiden/sdk',
        '@tiptap/core',
        '@tiptap/react',
        '@tiptap/pm',
      ],
      include: [
        'react',
        'react-dom',
        'react/jsx-runtime',
        'lodash',
        'prosemirror-model',
        'markdown-it',
        // @tiptap/react is excluded above, so its CJS deps must be pre-bundled explicitly
        '@tiptap/react > use-sync-external-store/shim/index.js',
        '@tiptap/react > use-sync-external-store/shim/with-selector.js',
      ],
    },
    server: {
      fs: {
        strict: false,
      },
      watch: {
        // Prevent Vite from adding community/core plugin files to its HMR watch
        // graph. Without this, importing a plugin via absolute path (before the
        // Blob URL fix) would cause a full-page reload on the next file write
        // (e.g. reinstall). The Blob URL loader already bypasses Vite, but this
        // is defense-in-depth for any edge case where a path leaks through.
        ignored: [
          '**/plugins/community/**',
          '**/plugins/core/**',
        ],
      },
    },
    clearScreen: false,
    css: {
      postcss: {
        plugins: [
          tailwindcss({
            config: path.resolve(__dirname, "../ui/tailwind.config.js"),
          }),
          autoprefixer(),
        ],
      },
    },
  } as UserConfig;
});
