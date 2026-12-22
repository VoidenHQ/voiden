import { builtinModules } from "node:module";
import type { AddressInfo } from "node:net";
import type { ConfigEnv, Plugin, UserConfig } from "vite";
import pkg from "./package.json";
import react from "@vitejs/plugin-react";
import path from "path";
import dotenv from "dotenv";

// Load environment variables
dotenv.config({ path: "../../.env" });

export const builtins = ["electron", ...builtinModules.map((m) => [m, `node:${m}`]).flat()];

// Filter out workspace packages that should be bundled (not treated as external).
// These are ESM-only ("type": "module", no "require" export condition), so they
// must be bundled rather than left as an external require() call, which would
// throw ERR_PACKAGE_PATH_NOT_EXPORTED in the CJS main-process bundle.
//
// @voiden/executors is listed under devDependencies (not dependencies) in
// package.json, not by accident: Vite inlines its compiled output into the
// bundle at build time, so the packaged app never needs it physically present
// in node_modules. Listing it as a real "dependency" once made
// @electron/packager try to copy its workspace symlink into the .app bundle,
// which @electron/asar rejects (symlink resolves outside the package root) —
// see the git history on this comment if that error resurfaces.
//
// @voiden/runner joined this list for the exact same two reasons (workspace
// symlink + `"type": "module"` with no "require" export condition) once the
// `voiden` CLI's cli.js build (vite.cli.config.ts) started importing it —
// its own third-party dependencies (chalk, nodemailer, yaml, zod,
// @grpc/proto-loader, @modelcontextprotocol/server) are NOT added here, since
// those are real, non-workspace npm packages with proper CJS export
// conditions — they stay external and get resolved from the packaged app's
// own node_modules like any other dependency, not re-bundled a second time.
const workspacePackages = ["@voiden/fuzzy-search", "@voiden/executors", "@voiden/runner"];
const externalDeps = Object.keys("dependencies" in pkg ? (pkg.dependencies as Record<string, unknown>) : {})
  .filter(dep => !workspacePackages.includes(dep));

export const external = [...builtins, "fsevents", ...externalDeps];

export function getBuildConfig(env: ConfigEnv<"build">): UserConfig {
  const { root, mode, command } = env;

  return {
    root,
    mode,
    build: {
      // Prevent multiple builds from interfering with each other.
      emptyOutDir: false,
      // 🚧 Multiple builds may conflict.
      outDir: ".vite/build",
      watch: command === "serve" ? {} : null,
      minify: command === "build",
    },
    clearScreen: false,
    plugins: [react()],
    resolve: {
      alias: {
        "@": path.resolve(__dirname, "../ui/src"),
        "@voiden/executors": path.resolve(__dirname, "../../packages/executors/src/index.ts"),
        "@voiden/runner": path.resolve(__dirname, "../../packages/voiden-runner/src/lib.ts"),
      },
    },
  };
}

export function getDefineKeys(names: string[]) {
  const define: { [name: string]: VitePluginRuntimeKeys } = {};

  return names.reduce((acc, name) => {
    const NAME = name.toUpperCase();
    const keys: VitePluginRuntimeKeys = {
      VITE_DEV_SERVER_URL: `${NAME}_VITE_DEV_SERVER_URL`,
      VITE_NAME: `${NAME}_VITE_NAME`,
    };

    return { ...acc, [name]: keys };
  }, define);
}

export function getBuildDefine(env: ConfigEnv<"build">) {
  const { command, forgeConfig } = env;
  const names = forgeConfig.renderer.filter(({ name }) => name != null).map(({ name }) => name!);
  const defineKeys = getDefineKeys(names);
  const define = Object.entries(defineKeys).reduce(
    (acc, [name, keys]) => {
      const { VITE_DEV_SERVER_URL, VITE_NAME } = keys;
      const def = {
        [VITE_DEV_SERVER_URL]: command === "serve" ? JSON.stringify(process.env[VITE_DEV_SERVER_URL]) : undefined,
        [VITE_NAME]: JSON.stringify(name),
      };
      return { ...acc, ...def };
    },
    {} as Record<string, any>,
  );

  // Inject S3 configuration - bucket names are hardcoded
  const s3Region = process.env.S3_REGION || "eu-west-1";

  define["__S3_BUCKET_NAME_BETA__"] = JSON.stringify("voiden-beta-releases");
  define["__S3_BUCKET_NAME_STABLE__"] = JSON.stringify("voiden-releases");
  define["__S3_REGION__"] = JSON.stringify(s3Region);

  return define;
}

export function pluginExposeRenderer(name: string): Plugin {
  const { VITE_DEV_SERVER_URL } = getDefineKeys([name])[name];

  return {
    name: "@electron-forge/plugin-vite:expose-renderer",
    configureServer(server) {
      process.viteDevServers ??= {};
      // Expose server for preload scripts hot reload.
      process.viteDevServers[name] = server;

      server.httpServer?.once("listening", () => {
        const addressInfo = server.httpServer!.address() as AddressInfo;
        // Expose env constant for main process use.
        process.env[VITE_DEV_SERVER_URL] = `http://localhost:${addressInfo?.port}`;
      });
    },
  };
}

export function pluginHotRestart(command: "reload" | "restart"): Plugin {
  return {
    name: "@electron-forge/plugin-vite:hot-restart",
    closeBundle() {
      if (command === "reload") {
        if (process.viteDevServers) {
          for (const server of Object.values(process.viteDevServers)) {
            // Preload scripts hot reload.
            server.ws.send({ type: "full-reload" });
          }
        }
      } else {
        // Main process hot restart.
        // https://github.com/electron/forge/blob/v7.2.0/packages/api/core/src/api/start.ts#L216-L223
        process.stdin.emit("data", "rs");
      }
    },
  };
}
