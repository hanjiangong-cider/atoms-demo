import path from "node:path";
import ts from "typescript";
import type { ProjectFiles } from "@/lib/types";
import { FIXED_TEMPLATE_FILES } from "@/lib/template/default-files";

export const MAX_EDITABLE_FILES = 12;
export const MAX_TOTAL_BYTES = 128 * 1024; // 128 KB

export const ALLOWED_EXTENSIONS = new Set([".ts", ".tsx", ".css"]);

export const ALLOWED_EXTERNAL_MODULES = new Set([
  "react",
  "react-dom",
  "react-dom/client",
  "react/jsx-runtime",
  "react/jsx-dev-runtime",
]);

const RESERVED_FIXED_PATHS = new Set([
  ...Object.keys(FIXED_TEMPLATE_FILES),
  "/index.html",
  "/main.tsx",
  "/main.ts",
  "/vite.config.ts",
  "/vite.config.js",
  "/next.config.ts",
  "/next.config.js",
  "/package-lock.json",
  "/pnpm-lock.yaml",
]);

export interface FilePatchInput {
  path: string;
  content: string;
  delete?: boolean;
}

export interface ValidationIssue {
  path: string;
  code: string;
  message: string;
}

export interface ValidationResult {
  valid: boolean;
  files: ProjectFiles;
  modifiedPaths: string[];
  deletedPaths: string[];
  totalBytes: number;
  fileCount: number;
  issues: ValidationIssue[];
}

export function normalizeAndValidatePath(rawPath: string): {
  normalized?: string;
  error?: ValidationIssue;
} {
  if (typeof rawPath !== "string" || rawPath.trim().length === 0) {
    return {
      error: {
        path: String(rawPath ?? ""),
        code: "INVALID_PATH",
        message: "文件路径不能为空。",
      },
    };
  }

  if (rawPath.includes("\0") || rawPath.includes("\\")) {
    return {
      error: {
        path: rawPath,
        code: "INVALID_PATH",
        message: `文件路径包含非法字符（反斜杠或空字节）：${rawPath}`,
      },
    };
  }

  if (rawPath !== rawPath.trim()) {
    return {
      error: {
        path: rawPath,
        code: "INVALID_PATH",
        message: `文件路径前后不允许有空白字符：${rawPath}`,
      },
    };
  }

  // Reject URL schemes or protocol-like prefixes
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(rawPath)) {
    return {
      error: {
        path: rawPath,
        code: "INVALID_PATH",
        message: `路径不能使用 URL 或协议前缀：${rawPath}`,
      },
    };
  }

  const rawSegments = rawPath.split("/");
  if (rawSegments.some((seg) => seg === ".." || seg === ".")) {
    return {
      error: {
        path: rawPath,
        code: "PATH_TRAVERSAL",
        message: `禁止路径穿越或相对段（. / ..）：${rawPath}`,
      },
    };
  }

  const withLeadingSlash = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
  const normalized = path.posix.normalize(withLeadingSlash);

  if (!normalized.startsWith("/") || normalized === "/" || normalized.includes("..")) {
    return {
      error: {
        path: rawPath,
        code: "PATH_TRAVERSAL",
        message: `路径非法：${rawPath}`,
      },
    };
  }

  const segments = normalized.slice(1).split("/");
  if (segments.some((seg) => !seg || seg.startsWith("."))) {
    return {
      error: {
        path: rawPath,
        code: "INVALID_PATH",
        message: `不允许隐藏文件或空目录段：${rawPath}`,
      },
    };
  }

  if (segments[0] === "public" || segments[0] === "node_modules") {
    return {
      error: {
        path: normalized,
        code: "RESERVED_PATH",
        message: `不允许写入受保护目录 ${segments[0]}：${normalized}`,
      },
    };
  }

  if (RESERVED_FIXED_PATHS.has(normalized)) {
    return {
      error: {
        path: normalized,
        code: "RESERVED_PATH",
        message: `${normalized} 属于平台固定模板文件，不允许修改。`,
      },
    };
  }

  const ext = path.posix.extname(normalized).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(ext)) {
    return {
      error: {
        path: normalized,
        code: "DISALLOWED_EXTENSION",
        message: `仅允许 .ts、.tsx、.css 文件，不支持 ${normalized}`,
      },
    };
  }

  return { normalized };
}

function resolveRelativeImport(
  fromFile: string,
  specifier: string,
  availableFiles: ProjectFiles
): boolean {
  const fromDir = path.posix.dirname(fromFile);
  const baseTarget = path.posix.normalize(path.posix.join(fromDir, specifier));

  if (!baseTarget.startsWith("/")) {
    return false;
  }

  const candidates = [
    baseTarget,
    `${baseTarget}.ts`,
    `${baseTarget}.tsx`,
    `${baseTarget}.css`,
    path.posix.join(baseTarget, "index.ts"),
    path.posix.join(baseTarget, "index.tsx"),
  ];

  return candidates.some((candidate) => candidate in availableFiles);
}

function validateImportSpecifier(
  filePath: string,
  specifier: string,
  availableFiles: ProjectFiles,
  issues: ValidationIssue[]
) {
  const trimmed = specifier.trim();
  if (
    /^(https?:|data:|blob:|file:|javascript:|\/\/)/i.test(trimmed)
  ) {
    issues.push({
      path: filePath,
      code: "URL_IMPORT_FORBIDDEN",
      message: `禁止 URL 导入 "${trimmed}"。`,
    });
    return;
  }

  if (trimmed.startsWith("./") || trimmed.startsWith("../")) {
    if (!resolveRelativeImport(filePath, trimmed, availableFiles)) {
      issues.push({
        path: filePath,
        code: "UNRESOLVED_RELATIVE_IMPORT",
        message: `相对导入 "${trimmed}" 对应的目标文件不存在，请确认已创建该文件并核对路径。`,
      });
    }
    return;
  }

  if (trimmed.startsWith("/")) {
    issues.push({
      path: filePath,
      code: "ABSOLUTE_IMPORT_FORBIDDEN",
      message: `请使用相对路径导入项目内模块，禁止绝对路径导入 "${trimmed}"。`,
    });
    return;
  }

  if (!ALLOWED_EXTERNAL_MODULES.has(trimmed)) {
    issues.push({
      path: filePath,
      code: "EXTERNAL_IMPORT_FORBIDDEN",
      message: `禁止导入第三方包 "${trimmed}"。仅允许使用 react、react-dom 和项目内相对路径导入。`,
    });
  }
}

function validateTypeScriptFile(
  filePath: string,
  content: string,
  availableFiles: ProjectFiles,
  issues: ValidationIssue[]
) {
  const scriptKind = filePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    filePath,
    content,
    ts.ScriptTarget.ES2022,
    true,
    scriptKind
  );

  // Check syntax diagnostics via TS parser internal parseDiagnostics
  const parseDiagnostics =
    (sourceFile as ts.SourceFile & { parseDiagnostics?: ts.DiagnosticWithLocation[] })
      .parseDiagnostics ?? [];

  for (const diag of parseDiagnostics) {
    const pos =
      typeof diag.start === "number"
        ? sourceFile.getLineAndCharacterOfPosition(diag.start)
        : { line: 0, character: 0 };
    issues.push({
      path: filePath,
      code: "SYNTAX_ERROR",
      message: `第 ${pos.line + 1} 行语法错误：${ts.flattenDiagnosticMessageText(diag.messageText, " ")}`,
    });
  }

  let hasDefaultExport = false;

  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) && ts.isStringLiteral(node.moduleSpecifier)) {
      validateImportSpecifier(filePath, node.moduleSpecifier.text, availableFiles, issues);
    } else if (
      ts.isExportDeclaration(node) &&
      node.moduleSpecifier &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      validateImportSpecifier(filePath, node.moduleSpecifier.text, availableFiles, issues);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length > 0
    ) {
      const arg = node.arguments[0];
      if (ts.isStringLiteral(arg)) {
        validateImportSpecifier(filePath, arg.text, availableFiles, issues);
      } else {
        issues.push({
          path: filePath,
          code: "DYNAMIC_IMPORT_FORBIDDEN",
          message: "禁止使用非常量动态 import()。",
        });
      }
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "require" &&
      node.arguments.length > 0 &&
      ts.isStringLiteral(node.arguments[0])
    ) {
      validateImportSpecifier(filePath, node.arguments[0].text, availableFiles, issues);
    }

    // Track default export in /App.tsx
    if (ts.isExportAssignment(node) && !node.isExportEquals) {
      hasDefaultExport = true;
    } else if (
      (ts.isFunctionDeclaration(node) || ts.isClassDeclaration(node)) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) &&
      node.modifiers?.some((m) => m.kind === ts.SyntaxKind.DefaultKeyword)
    ) {
      hasDefaultExport = true;
    } else if (
      ts.isExportDeclaration(node) &&
      node.exportClause &&
      ts.isNamedExports(node.exportClause) &&
      node.exportClause.elements.some((el) => el.name.text === "default")
    ) {
      hasDefaultExport = true;
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  if (filePath === "/App.tsx" && !hasDefaultExport) {
    issues.push({
      path: "/App.tsx",
      code: "MISSING_DEFAULT_EXPORT",
      message: "/App.tsx 必须默认导出 React 组件（export default function App）。",
    });
  }
}

function validateCssFile(
  filePath: string,
  content: string,
  availableFiles: ProjectFiles,
  issues: ValidationIssue[]
) {
  const importRegex = /@import\s+(?:url\(\s*)?["']?([^"')\s;]+)["']?\s*\)?/gi;
  let match: RegExpExecArray | null;
  while ((match = importRegex.exec(content)) !== null) {
    const target = match[1];
    if (!target) continue;
    if (/^(https?:|data:|blob:|\/\/)/i.test(target)) {
      issues.push({
        path: filePath,
        code: "CSS_URL_IMPORT_FORBIDDEN",
        message: `CSS 中禁止外部 URL @import "${target}"。`,
      });
    } else if (target.startsWith("./") || target.startsWith("../")) {
      if (!resolveRelativeImport(filePath, target, availableFiles)) {
        issues.push({
          path: filePath,
          code: "UNRESOLVED_CSS_IMPORT",
          message: `CSS 相对 @import "${target}" 对应的文件不存在。`,
        });
      }
    } else {
      issues.push({
        path: filePath,
        code: "CSS_EXTERNAL_IMPORT_FORBIDDEN",
        message: `CSS 中禁止外部包 @import "${target}"。`,
      });
    }
  }
}

export function validateAndMergeDraftFiles(
  baseFiles: ProjectFiles,
  patches: FilePatchInput[]
): ValidationResult {
  const issues: ValidationIssue[] = [];
  const nextFiles: ProjectFiles = { ...baseFiles };
  const modifiedPaths: string[] = [];
  const deletedPaths: string[] = [];

  if (!Array.isArray(patches) || patches.length === 0) {
    issues.push({
      path: "/",
      code: "EMPTY_PATCH",
      message: "write_files 至少需要包含一个文件修改项。",
    });
  } else {
    for (const patch of patches) {
      const { normalized, error } = normalizeAndValidatePath(patch.path);
      if (error || !normalized) {
        issues.push(
          error ?? {
            path: String(patch.path ?? ""),
            code: "INVALID_PATH",
            message: "无效的文件路径。",
          }
        );
        continue;
      }

      if (patch.delete) {
        if (normalized === "/App.tsx") {
          issues.push({
            path: "/App.tsx",
            code: "CANNOT_DELETE_ENTRY",
            message: "不允许删除入口组件 /App.tsx。",
          });
          continue;
        }
        if (normalized in nextFiles) {
          delete nextFiles[normalized];
          deletedPaths.push(normalized);
        }
        continue;
      }

      if (typeof patch.content !== "string") {
        issues.push({
          path: normalized,
          code: "INVALID_CONTENT",
          message: `文件 ${normalized} 的 content 必须是字符串。`,
        });
        continue;
      }

      nextFiles[normalized] = patch.content;
      if (!modifiedPaths.includes(normalized)) {
        modifiedPaths.push(normalized);
      }
    }
  }

  // Ensure /App.tsx exists
  if (!("/App.tsx" in nextFiles) || nextFiles["/App.tsx"].trim().length === 0) {
    issues.push({
      path: "/App.tsx",
      code: "MISSING_APP_ENTRY",
      message: "项目必须包含非空的 /App.tsx。",
    });
  }

  const fileEntries = Object.entries(nextFiles);
  const fileCount = fileEntries.length;
  if (fileCount > MAX_EDITABLE_FILES) {
    issues.push({
      path: "/",
      code: "TOO_MANY_FILES",
      message: `可编辑文件数量（${fileCount}）超过上限 ${MAX_EDITABLE_FILES} 个。`,
    });
  }

  let totalBytes = 0;
  for (const [, content] of fileEntries) {
    totalBytes += Buffer.byteLength(content, "utf8");
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    issues.push({
      path: "/",
      code: "SIZE_LIMIT_EXCEEDED",
      message: `项目总代码大小（${(totalBytes / 1024).toFixed(1)} KB）超过上限 128 KB。`,
    });
  }

  // Validate syntax & imports across all files in the merged draft
  for (const [filePath, content] of fileEntries) {
    if (filePath.endsWith(".ts") || filePath.endsWith(".tsx")) {
      validateTypeScriptFile(filePath, content, nextFiles, issues);
    } else if (filePath.endsWith(".css")) {
      validateCssFile(filePath, content, nextFiles, issues);
    }
  }

  return {
    valid: issues.length === 0,
    files: issues.length === 0 ? nextFiles : baseFiles,
    modifiedPaths,
    deletedPaths,
    totalBytes,
    fileCount,
    issues,
  };
}
