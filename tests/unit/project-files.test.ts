import { describe, expect, it } from "vitest";
import {
  MAX_EDITABLE_FILES,
  MAX_TOTAL_BYTES,
  validateAndMergeDraftFiles,
} from "@/lib/validation/project-files";
import { INITIAL_EDITABLE_FILES } from "@/lib/template/default-files";

describe("write_files validation guardrails", () => {
  it("accepts valid React + TypeScript + plain CSS files with relative imports", () => {
    const result = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, [
      {
        path: "/components/Badge.tsx",
        content: `import React from "react";
export function Badge({ label }: { label: string }) {
  return <span className="badge">{label}</span>;
}
`,
      },
      {
        path: "/App.tsx",
        content: `import React from "react";
import { Badge } from "./components/Badge";
import "./styles.css";

export default function App() {
  return <main><Badge label="已读" /></main>;
}
`,
      },
      {
        path: "/styles.css",
        content: `.badge { color: #fff; background: #4f46e5; padding: 2px 8px; }`,
      },
    ]);

    expect(result.valid).toBe(true);
    expect(result.issues).toHaveLength(0);
    expect(result.modifiedPaths).toEqual([
      "/components/Badge.tsx",
      "/App.tsx",
      "/styles.css",
    ]);
    expect(result.fileCount).toBe(3);
    expect(result.files["/components/Badge.tsx"]).toContain("Badge");
  });

  it("rejects path traversal, dotfiles, fixed template files, and disallowed extensions", () => {
    const result = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, [
      { path: "../etc/passwd.ts", content: "export const a = 1;" },
      { path: "/.env.ts", content: "export const b = 2;" },
      { path: "/package.json", content: "{}" },
      { path: "/index.tsx", content: "console.log(1);" },
      { path: "/public/index.html", content: "<html></html>" },
      { path: "/script.js", content: "alert(1);" },
    ]);

    expect(result.valid).toBe(false);
    const codes = result.issues.map((i) => i.code);
    expect(codes).toContain("PATH_TRAVERSAL");
    expect(codes).toContain("INVALID_PATH");
    expect(codes).toContain("RESERVED_PATH");
    expect(codes).toContain("DISALLOWED_EXTENSION");
    // Base files must remain untouched when invalid
    expect(result.files).toBe(INITIAL_EDITABLE_FILES);
  });

  it("rejects external npm packages, URL imports, CSS URL imports, and missing relative targets", () => {
    const result = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, [
      {
        path: "/App.tsx",
        content: `import React from "react";
import axios from "axios";
import { x } from "https://evil.example/x.js";
import Missing from "./components/DoesNotExist";
export default function App() {
  void axios;
  void x;
  void Missing;
  return <div />;
}
`,
      },
      {
        path: "/styles.css",
        content: `@import url("https://cdn.example.com/reset.css");`,
      },
    ]);

    expect(result.valid).toBe(false);
    const codes = result.issues.map((i) => i.code);
    expect(codes).toContain("EXTERNAL_IMPORT_FORBIDDEN");
    expect(codes).toContain("URL_IMPORT_FORBIDDEN");
    expect(codes).toContain("UNRESOLVED_RELATIVE_IMPORT");
    expect(codes).toContain("CSS_URL_IMPORT_FORBIDDEN");
  });

  it("rejects TypeScript syntax errors and missing default export in /App.tsx", () => {
    const badSyntax = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, [
      {
        path: "/App.tsx",
        content: `import React from "react";
export default function App() {
  return <div><span>unclosed</div>;
}`,
      },
    ]);
    expect(badSyntax.valid).toBe(false);
    expect(badSyntax.issues.some((i) => i.code === "SYNTAX_ERROR")).toBe(true);

    const noDefault = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, [
      {
        path: "/App.tsx",
        content: `import React from "react";
export function App() { return <div>ok</div>; }`,
      },
    ]);
    expect(noDefault.valid).toBe(false);
    expect(noDefault.issues.some((i) => i.code === "MISSING_DEFAULT_EXPORT")).toBe(true);
  });

  it("enforces max 12 editable files and max 128 KB total size", () => {
    const tooManyPatches = Array.from({ length: MAX_EDITABLE_FILES + 1 }, (_, i) => ({
      path: `/utils/f${i}.ts`,
      content: `export const n${i} = ${i};`,
    }));
    const countRes = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, tooManyPatches);
    expect(countRes.valid).toBe(false);
    expect(countRes.issues.some((i) => i.code === "TOO_MANY_FILES")).toBe(true);

    const hugeContent = `import React from "react";\nexport default function App() { return <div>${"a".repeat(
      MAX_TOTAL_BYTES + 1024
    )}</div>; }`;
    const sizeRes = validateAndMergeDraftFiles(INITIAL_EDITABLE_FILES, [
      { path: "/App.tsx", content: hugeContent },
    ]);
    expect(sizeRes.valid).toBe(false);
    expect(sizeRes.issues.some((i) => i.code === "SIZE_LIMIT_EXCEEDED")).toBe(true);
  });
});
