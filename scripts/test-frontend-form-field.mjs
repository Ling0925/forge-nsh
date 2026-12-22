import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { beforeEach, describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildFormInputAriaProps,
  createFormFieldIds,
  createFormInputTestId,
  resetFormFieldIdCounterForTests,
  syncFormFieldDomAttributes,
  syncFormInputDomAttributes,
} from "../src/ui/form-field-aria.ts";
import { ARIA_LABELS } from "../src/copy.ts";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function createMockElement(tagName, attrs = {}) {
  const map = new Map(Object.entries(attrs));
  const children = [];
  return {
    tagName,
    children,
    get id() {
      return map.get("id") ?? "";
    },
    set id(val) {
      map.set("id", val);
    },
    getAttribute(name) {
      return map.has(name) ? map.get(name) : null;
    },
    setAttribute(name, value) {
      map.set(name, String(value));
    },
    removeAttribute(name) {
      map.delete(name);
    },
    appendChild(child) {
      children.push(child);
      return child;
    },
    querySelector(selector) {
      const testIdMatch = selector.match(/^\[data-testid="(.+)"\]$/);
      if (testIdMatch) {
        const target = testIdMatch[1];
        for (const child of children) {
          if (child.getAttribute("data-testid") === target) return child;
          const nested = child.querySelector(selector);
          if (nested) return nested;
        }
        return null;
      }
      for (const child of children) {
        if (child.tagName.toLowerCase() === "input" || child.tagName.toLowerCase() === "textarea") {
          return child;
        }
      }
      return null;
    },
    querySelectorAll(selector) {
      const found = [];
      const visit = (node) => {
        for (const child of node.children) {
          const tag = child.tagName.toLowerCase();
          const role = child.getAttribute("role");
          if (
            selector.includes(tag) ||
            (role && selector.includes(`[role="${role}"]`))
          ) {
            found.push(child);
          }
          visit(child);
        }
      };
      visit(this);
      return found;
    },
  };
}

describe("form-field-aria.ts: deterministic IDs, ARIA props, and Web DOM sync", () => {
  beforeEach(() => {
    resetFormFieldIdCounterForTests();
  });

  it("generates deterministic per-instance field/label/error IDs and honors explicit overrides", () => {
    const first = createFormFieldIds();
    const second = createFormFieldIds();
    const custom = createFormFieldIds("form-field", "timeout-ms");

    assert.deepEqual(first, {
      fieldId: "form-field-1",
      labelId: "form-field-1-label",
      errorId: "form-field-1-error",
    });
    assert.deepEqual(second, {
      fieldId: "form-field-2",
      labelId: "form-field-2-label",
      errorId: "form-field-2-error",
    });
    assert.deepEqual(custom, {
      fieldId: "timeout-ms",
      labelId: "timeout-ms-label",
      errorId: "timeout-ms-error",
    });

    assert.equal(createFormInputTestId(), "form-input-1");
    assert.equal(createFormInputTestId("form-input", "custom-input"), "custom-input");
  });

  it("builds standard ARIA attributes for FormInput and omits unset keys", () => {
    assert.deepEqual(buildFormInputAriaProps({}), {});
    assert.deepEqual(
      buildFormInputAriaProps({
        id: "endpoint",
        testID: "form-input-1",
        invalid: true,
        required: true,
        labelledBy: "form-field-1-label",
        describedBy: "form-field-1-error",
      }),
      {
        id: "endpoint",
        testID: "form-input-1",
        "aria-invalid": "true",
        "aria-required": "true",
        "aria-labelledby": "form-field-1-label",
        "aria-describedby": "form-field-1-error",
      },
    );
    assert.deepEqual(
      buildFormInputAriaProps({ invalid: false, required: false }),
      {},
    );
  });

  it("syncs id, aria-labelledby, aria-describedby, aria-invalid, and aria-required on FormField DOM controls", () => {
    const ids = createFormFieldIds();
    const container = createMockElement("div", { "data-testid": ids.fieldId });
    const labelEl = createMockElement("span", { "data-testid": ids.labelId });
    const inputEl = createMockElement("input", { "aria-describedby": "hint-1" });
    const errorEl = createMockElement("span", { "data-testid": ids.errorId, role: "alert" });
    container.appendChild(labelEl);
    container.appendChild(inputEl);
    container.appendChild(errorEl);

    const mockDoc = {
      querySelector(selector) {
        if (selector === `[data-testid="${ids.fieldId}"]`) return container;
        return container.querySelector(selector);
      },
    };

    const syncedErr = syncFormFieldDomAttributes(
      ids,
      { hasError: true, required: true },
      { document: mockDoc },
    );
    assert.equal(syncedErr, true);
    assert.equal(labelEl.getAttribute("id"), ids.labelId);
    assert.equal(errorEl.getAttribute("id"), ids.errorId);
    assert.equal(inputEl.getAttribute("aria-labelledby"), ids.labelId);
    assert.equal(inputEl.getAttribute("aria-describedby"), `hint-1 ${ids.errorId}`);
    assert.equal(inputEl.getAttribute("aria-invalid"), "true");
    assert.equal(inputEl.getAttribute("aria-required"), "true");

    // Clearing the error removes errorId while preserving pre-existing describedby tokens
    const syncedCleared = syncFormFieldDomAttributes(
      ids,
      { hasError: false, required: false },
      { document: mockDoc },
    );
    assert.equal(syncedCleared, true);
    assert.equal(inputEl.getAttribute("aria-describedby"), "hint-1");
    assert.equal(inputEl.getAttribute("aria-invalid"), null);
    assert.equal(inputEl.getAttribute("aria-required"), null);

    // Safe no-op when DOM is unavailable
    assert.equal(syncFormFieldDomAttributes(ids, { hasError: true }, {}), false);
  });

  it("syncs aria-invalid and aria-required on standalone FormInput DOM elements", () => {
    const host = createMockElement("div", { "data-testid": "form-input-9" });
    const nativeInput = createMockElement("input");
    host.appendChild(nativeInput);

    const mockDoc = {
      querySelector(selector) {
        return selector === '[data-testid="form-input-9"]' ? host : null;
      },
    };

    assert.equal(
      syncFormInputDomAttributes(
        "form-input-9",
        {
          invalid: true,
          required: true,
          labelledBy: "lbl-1",
          describedBy: "err-1",
        },
        { document: mockDoc },
      ),
      true,
    );
    assert.equal(nativeInput.getAttribute("aria-invalid"), "true");
    assert.equal(nativeInput.getAttribute("aria-required"), "true");
    assert.equal(nativeInput.getAttribute("aria-labelledby"), "lbl-1");
    assert.equal(nativeInput.getAttribute("aria-describedby"), "err-1");

    assert.equal(
      syncFormInputDomAttributes(
        "form-input-9",
        { invalid: false, required: false },
        { document: mockDoc },
      ),
      true,
    );
    assert.equal(nativeInput.getAttribute("aria-invalid"), null);
    assert.equal(nativeInput.getAttribute("aria-required"), null);
    assert.equal(nativeInput.getAttribute("aria-labelledby"), null);
    assert.equal(nativeInput.getAttribute("aria-describedby"), null);
  });

  it("syncs aria-invalid, aria-describedby, and error node id across multi-cell OtpCodeInput controls and clears both on edit", () => {
    const host = createMockElement("div", { "data-testid": "otp-input-1" });
    const cells = Array.from({ length: 6 }, () => createMockElement("input"));
    for (const cell of cells) host.appendChild(cell);
    const errorEl = createMockElement("div", { "data-testid": "pairing-auth-error", role: "alert" });

    const mockDoc = {
      querySelector(selector) {
        if (selector === '[data-testid="otp-input-1"]') return host;
        if (selector === '[data-testid="pairing-auth-error"]') return errorEl;
        return null;
      },
    };

    assert.equal(
      syncFormInputDomAttributes(
        "otp-input-1",
        { invalid: true, describedBy: "pairing-auth-error" },
        { document: mockDoc },
      ),
      true,
    );
    assert.equal(errorEl.getAttribute("id"), "pairing-auth-error");
    for (const cell of cells) {
      assert.equal(cell.getAttribute("aria-invalid"), "true");
      assert.equal(cell.getAttribute("aria-describedby"), "pairing-auth-error");
    }

    // Clearing error on code edit clears both aria-invalid and aria-describedby on every cell
    assert.equal(
      syncFormInputDomAttributes(
        "otp-input-1",
        { invalid: false, describedBy: undefined },
        { document: mockDoc },
      ),
      true,
    );
    for (const cell of cells) {
      assert.equal(cell.getAttribute("aria-invalid"), null);
      assert.equal(cell.getAttribute("aria-describedby"), null);
    }
  });
});

describe("OtpCodeInput and PairingScreen error-binding contracts", () => {
  it("extends OtpCodeInput with invalid, describedBy, testID, and wires PairingScreen to persistent StatusMessage", async () => {
    const [otpSrc, pairingSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/ui/otp-input.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/PairingScreen.tsx"), "utf8"),
    ]);

    assert.match(otpSrc, /invalid\?:\s*boolean;/);
    assert.match(otpSrc, /describedBy\?:\s*string;/);
    assert.match(otpSrc, /testID\?:\s*string;/);
    assert.match(otpSrc, /buildFormInputAriaProps/);
    assert.match(otpSrc, /syncFormInputDomAttributes/);
    assert.match(otpSrc, /border-danger/);

    assert.match(pairingSrc, /PAIRING_AUTH_ERROR_ID\s*=\s*"pairing-auth-error"/);
    assert.match(pairingSrc, /invalid=\{authError\(\) !== undefined\}/);
    assert.match(pairingSrc, /describedBy=\{authError\(\) !== undefined \? PAIRING_AUTH_ERROR_ID : undefined\}/);
    assert.match(pairingSrc, /<StatusMessage[\s\S]*?testID=\{PAIRING_AUTH_ERROR_ID\}[\s\S]*?politeness="assertive"/);
  });
});

describe("WCAG 2.2 Level A form field, Label in Name, and fallback accessible name contracts", () => {
  it("exports FormField and FormInput from src/ui and delegates SettingsControls", async () => {
    const [formFieldSrc, uiIndexSrc, settingsControlsSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/ui/form-field.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/ui/index.ts"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/SettingsControls.tsx"), "utf8"),
    ]);

    assert.match(formFieldSrc, /export function FormInput\(/);
    assert.match(formFieldSrc, /export function FormField\(/);
    assert.match(formFieldSrc, /role="alert"/);
    assert.match(formFieldSrc, /\* 必填/);
    assert.match(formFieldSrc, /border-danger/);
    assert.match(formFieldSrc, /buildFormInputAriaProps/);
    assert.match(formFieldSrc, /syncFormFieldDomAttributes/);
    assert.match(formFieldSrc, /syncFormInputDomAttributes/);

    assert.match(uiIndexSrc, /FormField/);
    assert.match(uiIndexSrc, /FormInput/);
    assert.match(uiIndexSrc, /from "\.\/form-field"/);

    assert.match(settingsControlsSrc, /export function SettingsInput\(props: FormInputProps\)/);
    assert.match(settingsControlsSrc, /return <FormInput \{\.\.\.props\} \/>/);
    assert.match(settingsControlsSrc, /export function Field\(props: FormFieldProps\)/);
    assert.match(settingsControlsSrc, /return <FormField \{\.\.\.props\} \/>/);
  });

  it("aligns all eight Label in Name controls across GeneralSettings, ProviderSettings, and SuperAgentSettings", async () => {
    const [generalSrc, providerSrc, superAgentSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/settings/GeneralSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/ProviderSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/SuperAgentSettings.tsx"), "utf8"),
    ]);

    // GeneralSettings (4 controls)
    assert.match(generalSrc, /accessibilityLabel="空闲请求超时 预设"/);
    assert.match(generalSrc, /accessibilityLabel="空闲请求超时（毫秒）"/);
    assert.match(generalSrc, /accessibilityLabel="上下文压缩预算 \(Token\)"/);
    assert.match(generalSrc, /accessibilityLabel="字符预算回退（字符）"/);

    // ProviderSettings + copy.ts (1 control)
    assert.equal(ARIA_LABELS.providerPreset, "预设服务商");
    assert.match(providerSrc, /label="预设服务商"/);
    assert.match(providerSrc, /accessibilityLabel=\{ARIA_LABELS\.providerPreset\}/);

    // SuperAgentSettings (3 mismatched + 1 prefix-aligned)
    assert.match(superAgentSrc, /accessibilityLabel="最大并发数（Worker）"/);
    assert.match(superAgentSrc, /accessibilityLabel="Webhook 端口"/);
    assert.match(superAgentSrc, /accessibilityLabel="监听仓库列表（GitHub）"/);
    assert.match(superAgentSrc, /accessibilityLabel="Webhook 密钥（GitHub）"/);
  });

  it("adds persistent visible labels to SuperAgentSettings, IntegrationsSettings, and ChangesTab forms", async () => {
    const [superAgentSrc, integrationsSrc, changesSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/settings/SuperAgentSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/settings/IntegrationsSettings.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/components/review/ChangesTab.tsx"), "utf8"),
    ]);

    // SuperAgentSettings: 4 profile inputs + 4 board inputs
    for (const label of [
      "角色 ID",
      "显示名称",
      "角色职责简介",
      "系统指令",
      "看板服务 URL",
      "看板项目 ID",
      "看板负责人 ID",
      "看板 API 令牌",
    ]) {
      assert.ok(
        superAgentSrc.includes(`<Field label="${label}"`),
        `SuperAgentSettings.tsx should wrap "${label}" with <Field>`,
      );
    }

    // IntegrationsSettings: 4 MCP inputs + Herdr command input
    for (const label of [
      "MCP 服务 ID",
      "MCP 显示名称",
      "MCP 启动命令",
      "MCP 启动参数",
      "Herdr 运行命令",
    ]) {
      assert.ok(
        integrationsSrc.includes(`<FormField label="${label}"`),
        `IntegrationsSettings.tsx should wrap "${label}" with <FormField>`,
      );
    }

    // ChangesTab: 5 Git review inputs using FormField + FormInput
    for (const label of [
      "PR 标题",
      "PR 描述",
      "PR 目标分支",
      "新分支名称",
      "提交信息",
    ]) {
      assert.ok(
        changesSrc.includes(`<FormField label="${label}" density="compact"`),
        `ChangesTab.tsx should wrap "${label}" with compact <FormField>`,
      );
    }
    assert.doesNotMatch(changesSrc, /<Input\b/, "ChangesTab.tsx should migrate bare <Input> controls to <FormInput>");
  });

  it("ensures FilesTab Editor, Checkbox, and ProgressBar expose non-empty fallback accessible names", async () => {
    const [filesSrc, checkboxSrc, progressSrc] = await Promise.all([
      readFile(join(REPO_ROOT, "src/components/review/FilesTab.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/ui/checkbox.tsx"), "utf8"),
      readFile(join(REPO_ROOT, "src/ui/progress.tsx"), "utf8"),
    ]);

    assert.match(
      filesSrc,
      /<Editor[\s\S]{0,250}accessibilityLabel=\{formatEditorAccessibilityLabel\(filePreview\(\)!\.path, fileEditing\(\)\)\}/,
      "FilesTab <Editor> must set accessibilityLabel directly",
    );
    assert.match(
      checkboxSrc,
      /accessibilityLabel=\{rest\.accessibilityLabel \?\? own\.label\}/,
      "Checkbox must fall back to own.label for accessibilityLabel",
    );
    assert.match(
      progressSrc,
      /accessibilityLabel:\s*string;/,
      "ProgressBarProps.accessibilityLabel must be required",
    );
    assert.match(
      progressSrc,
      /props\.accessibilityLabel\.trim\(\) \|\| "进度"/,
      "ProgressBar must provide a non-empty fallback label",
    );
  });

  it("obeys monochrome design guardrails across newly created form-field files", async () => {
    for (const rel of ["src/ui/form-field.tsx", "src/ui/form-field-aria.ts"]) {
      const content = await readFile(join(REPO_ROOT, rel), "utf8");
      assert.doesNotMatch(content, /bg-gradient-/, `${rel} must not use gradients`);
      assert.doesNotMatch(content, /\btext-primary(?!-foreground)\b/, `${rel} must not use bare text-primary`);
    }
  });
});
