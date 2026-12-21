import { existsSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { dirname, resolve as pathResolve } from "node:path";

const NSH_STUB_URL = "nsh-test-stub:///nsh.mjs";

const NSH_STUB_SOURCE = `
export function signal(initial) {
  let value = initial;
  const fn = () => value;
  fn.set = (next) => { value = next; };
  fn.update = (updater) => { value = updater(value); };
  fn.peek = () => value;
  return fn;
}

export function computed(getter) {
  const fn = () => getter();
  fn.peek = () => getter();
  return fn;
}

export function batch(fn) {
  return fn();
}

export function untracked(fn) {
  return fn();
}

export function effect(fn) {
  return () => {};
}

let alertDialogHandler = async () => ({ action: "discard" });
export function __setAlertDialogHandler(fn) {
  alertDialogHandler = fn;
}
export const AlertDialog = {
  async show(options) {
    return await alertDialogHandler(options);
  },
};

const storageMap = new Map();
export const Storage = {
  async getItem(key) {
    return storageMap.has(key) ? storageMap.get(key) : null;
  },
  async setItem(key, value) {
    storageMap.set(key, String(value));
  },
  async removeItem(key) {
    storageMap.delete(key);
  },
  _reset() {
    storageMap.clear();
  },
};

export const UrlScheme = {
  url: () => "",
};

export const Clipboard = {
  writeText: async () => "copied",
};

export const colorScheme = signal("light");
export function setColorScheme(mode) {
  colorScheme.set(mode);
}
export function setTheme() {}
export function token(name) { return name; }
export const platform = "web";
export const horizontalSizeClass = signal("regular");
`;

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "nsh" || specifier === "nsh/base") {
    return { url: NSH_STUB_URL, shortCircuit: true };
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.startsWith("file://") &&
    !/\.[a-z]+$/i.test(specifier)
  ) {
    const baseDir = dirname(fileURLToPath(context.parentURL));
    for (const ext of [".ts", ".tsx", ".mjs", ".js"]) {
      const candidate = pathResolve(baseDir, specifier + ext);
      if (existsSync(candidate)) {
        return { url: pathToFileURL(candidate).href, shortCircuit: true };
      }
    }
    const indexCandidate = pathResolve(baseDir, specifier, "index.ts");
    if (existsSync(indexCandidate)) {
      return { url: pathToFileURL(indexCandidate).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

export async function load(url, context, nextLoad) {
  if (url === NSH_STUB_URL) {
    return {
      format: "module",
      source: NSH_STUB_SOURCE,
      shortCircuit: true,
    };
  }
  return nextLoad(url, context);
}
