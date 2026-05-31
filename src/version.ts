// version.ts
// Single source of truth for the server version: read it from package.json at
// runtime so it can never drift from what npm publishes.
//
// We read the file rather than `import pkg from "../package.json"` because the
// latter pulls package.json into the TS program and breaks `rootDir: "src"`.
// From the compiled output (dist/version.js) the relative path "../package.json"
// resolves to the published package root, which is exactly what we want.

import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";

function readVersion(): string {
  try {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const pkgPath = path.join(here, "..", "package.json");
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export const VERSION: string = readVersion();
