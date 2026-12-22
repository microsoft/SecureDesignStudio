import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
import { singleFileBuildPlugin } from "./scripts/single-file-build.mjs";
import packageJson from "./package.json" with { type: "json" };
import { readLibraryCandidates, libraryBuildBridge } from "./scripts/custom-libraries.mjs";
import { readServiceConfiguration, serviceBuildConfiguration, serviceBuildReceiptPlugin } from "./scripts/service-configuration.mjs";
import { distributionLicensePlugin } from "./scripts/distribution-license.mjs";
import { localAiVitePlugin } from "./scripts/local-ai-vite.mjs";
import { localAdoVitePlugin } from "./scripts/local-ado-vite.mjs";
import { normalizeAdoAuthentication } from "./shared/adoContract.ts";
import { DIAGRAM_DRAFT_MODE_HEADER, MAX_DIAGRAM_DRAFT_REQUEST_BYTES } from "./shared/aiDesignGuidance.ts";

// Set BUILD_SINGLE_FILE=1 to emit a single self-contained index.html (in
// dist-single/) with all JS/CSS inlined. The default `npm run build` runs
// vite twice — once for the normal multi-file dist/, then again with this
// flag set for dist-single/.
const singleFile = process.env.BUILD_SINGLE_FILE === "1";

export default defineConfig(async ({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  const localOnly = command === "serve";
  const localAdo = localOnly && mode === "ado";
  if (localAdo && (!env.VITE_ADO_TENANT_ID || !env.VITE_ADO_CLIENT_ID)) {
    throw new Error("dev:ado requires VITE_ADO_TENANT_ID and VITE_ADO_CLIENT_ID. Configure the SDS SPA registration with redirect URI http://localhost:5173/.");
  }
  const adoAuthentication = (localOnly && !localAdo) || (!env.VITE_ADO_TENANT_ID && !env.VITE_ADO_CLIENT_ID)
    ? null
    : normalizeAdoAuthentication({ tenantId: env.VITE_ADO_TENANT_ID, clientId: env.VITE_ADO_CLIENT_ID });
  const libraries = libraryBuildBridge(
    await readLibraryCandidates(env.SDS_LIBRARY_PATHS, process.cwd()), localOnly || singleFile,
  );
  const localAi = localOnly && mode === "ai";
  const cliOnly = env.npm_lifecycle_event === "dev:ai:local" ||
    (env.npm_lifecycle_event !== "dev:ai" && env.SDS_LOCAL_AI_CLI_ONLY === "1");
  if (localAi) {
    process.env.SDS_LOCAL_AI = "1";
    process.env.SDS_LOCAL_AI_CLI_ONLY = cliOnly ? "1" : "0";
  }
  const hasLocalTokenOverride = Object.prototype.hasOwnProperty.call(
    env,
    "VITE_COLLAB_TOKEN_ENDPOINT",
  );
  const hasLocalAssistantOverride = Object.prototype.hasOwnProperty.call(
    env,
    "VITE_DESIGN_ASSISTANT_ENDPOINT",
  );

  if (localOnly && hasLocalTokenOverride) {
    throw new Error(
      "[local-only] VITE_COLLAB_TOKEN_ENDPOINT must be unset. Local Vite does not support collaboration.",
    );
  }
  if (localOnly && hasLocalAssistantOverride) {
    throw new Error(
      "[local-only] VITE_DESIGN_ASSISTANT_ENDPOINT must be unset. Use npm run dev:ai for the fixed localhost endpoint.",
    );
  }

  // Local serving never reads a deployment service file.
  const services = localOnly ? {
    tokenEndpoint: "", publicAppUrl: "http://localhost:5173/",
    assistantEndpoint: localAi ? "http://localhost:5173/api/design-assistant" : "",
    selection: { source: localAi ? "Explicit local AI workflow" :
      localAdo ? "Explicit local ADO workflow" : "Credential-free local workflow" },
  } : serviceBuildConfiguration(await readServiceConfiguration(env.SDS_SERVICE_CONFIG, env, process.cwd()), singleFile);
  if (services.selection.error) console.warn(`[service-configuration] ${services.selection.error}`);

  return {
    plugins: [react(), libraries.plugin, ...(localAi ? [localAiVitePlugin({
      cliOnly, diagramDraft: { header: DIAGRAM_DRAFT_MODE_HEADER, limit: MAX_DIAGRAM_DRAFT_REQUEST_BYTES },
    })] : []),
      ...(localAdo ? [localAdoVitePlugin()] : []),
      await distributionLicensePlugin(process.cwd(), packageJson), ...(singleFile ? [singleFileBuildPlugin()] : []),
      ...(!localOnly ? [serviceBuildReceiptPlugin(services, singleFile, packageJson.version)] : [])],
    define: {
      __PS_SINGLE_FILE__: JSON.stringify(singleFile),
      __PS_LOCAL_ONLY__: JSON.stringify(localOnly),
      __PS_LOCAL_AI__: JSON.stringify(localAi),
      __SDS_LOCAL_ADO__: JSON.stringify(localAdo),
      __PS_TOKEN_ENDPOINT__: JSON.stringify(services.tokenEndpoint),
      __PS_ASSISTANT_ENDPOINT__: JSON.stringify(services.assistantEndpoint),
      __PS_PUBLIC_APP_URL__: JSON.stringify(services.publicAppUrl),
      __SDS_SERVICE_SELECTION__: JSON.stringify(services.selection),
      __SDS_ADO_AUTH__: JSON.stringify(adoAuthentication),
      __PS_VERSION__: JSON.stringify(packageJson.version),
      __SDS_LIBRARY_DELIVERY__: JSON.stringify(libraries.delivery),
    },
    server: {
      host: "localhost",
      port: 5173,
      strictPort: true,
    },
    build: singleFile
      ? {
          outDir: "dist-single",
          // The single-file plugin configures one Rolldown chunk and inlines
          // its script and stylesheet into the HTML.
          assetsInlineLimit: 100_000_000,
          chunkSizeWarningLimit: 100_000_000,
          cssCodeSplit: false,
          reportCompressedSize: false,
        }
      : {},
  };
});
