#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";

const brotliCompressAsync = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

const COMPRESSIBLE_EXTENSIONS = new Set([
  ".html",
  ".js",
  ".mjs",
  ".css",
  ".json",
  ".svg",
  ".txt",
  ".webmanifest",
  ".wasm",
]);

const SKIPPED_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".woff2",
  ".ico",
  ".br",
  ".gz",
]);

const MIN_COMPRESS_BYTES = 1024;

export async function precompressDirectory(targetDir) {
  const summary = { brotli: 0, gzip: 0, skipped: 0 };

  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(fullPath);
        continue;
      }
      if (!entry.isFile()) continue;

      const extension = extname(entry.name).toLowerCase();
      if (SKIPPED_EXTENSIONS.has(extension) || !COMPRESSIBLE_EXTENSIONS.has(extension)) {
        summary.skipped += 1;
        continue;
      }

      const info = await stat(fullPath);
      if (info.size < MIN_COMPRESS_BYTES) {
        summary.skipped += 1;
        continue;
      }

      const raw = await readFile(fullPath);
      const [brBuf, gzBuf] = await Promise.all([
        brotliCompressAsync(raw, {
          params: {
            [zlibConstants.BROTLI_PARAM_QUALITY]: 11,
            [zlibConstants.BROTLI_PARAM_SIZE_HINT]: raw.length,
          },
        }),
        gzipAsync(raw, { level: 9 }),
      ]);

      const writes = [];
      if (brBuf.length < raw.length) {
        writes.push(writeFile(`${fullPath}.br`, brBuf));
        summary.brotli += 1;
      }
      if (gzBuf.length < raw.length) {
        writes.push(writeFile(`${fullPath}.gz`, gzBuf));
        summary.gzip += 1;
      }
      if (writes.length > 0) await Promise.all(writes);
    }
  }

  await walk(targetDir);
  return summary;
}

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, stdio: "inherit", env: process.env });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const isDirectRun = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  run("pnpm", ["build"], resolve(root, "vendor/forge-core"));
  run("nsh", ["package", "App.tsx", "--target", "web"], root);
  await precompressDirectory(resolve(root, ".nsh", "out"));
}
