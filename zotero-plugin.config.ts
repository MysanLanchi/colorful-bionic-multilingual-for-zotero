import { defineConfig } from "zotero-plugin-scaffold";
import pkg from "./package.json";

const deterministicBuildTime = process.env.SOURCE_DATE_EPOCH
  ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString()
  : "{{buildTime}}";

export default defineConfig({
  source: ["src", "addon"],
  dist: "build",
  name: pkg.config.addonName,
  id: pkg.config.addonID,
  namespace: pkg.config.addonRef,
  xpiName: "colorful-bionic-multilingual",
  updateURL: "",
  xpiDownloadLink: "",

  build: {
    assets: ["addon/**/*.*"],
    makeManifest: {
      enable: false,
    },
    define: {
      ...pkg.config,
      author: pkg.author,
      description: pkg.description,
      homepage: pkg.homepage,
      buildVersion: pkg.version,
      buildTime: deterministicBuildTime,
    },
    esbuildOptions: [
      {
        entryPoints: ["src/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
          __CB_ENABLE_TEST_HOOKS__: "false",
        },
        minifySyntax: true,
        bundle: true,
        target: "firefox140",
        outfile: `build/addon/chrome/content/scripts/${pkg.config.addonRef}.js`,
      },
      {
        entryPoints: ["src/reader/pdf.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
          __CB_ENABLE_TEST_HOOKS__: "false",
        },
        minifySyntax: true,
        bundle: true,
        target: "firefox140",
        outdir: "build/addon/chrome/content/scripts/reader",
      },
      {
        entryPoints: ["src/preferences/index.ts"],
        define: {
          __env__: `"${process.env.NODE_ENV}"`,
          __CB_ENABLE_TEST_HOOKS__: "false",
        },
        minifySyntax: true,
        bundle: true,
        target: "firefox140",
        outfile: "build/addon/chrome/content/scripts/preferences.js",
      },
    ],
  },
});
