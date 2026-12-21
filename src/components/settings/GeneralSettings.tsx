import { colorScheme, setColorScheme, Text, View } from "nsh";
import { Radio, RadioGroup } from "nsh/base";
import {
  ARIA_LABELS,
  ariaPermissionOption,
  PERMISSION_OPTIONS_ZH,
  REASONING_OPTIONS_ZH,
  THEME_OPTIONS_ZH,
} from "../../copy";
import type { PermissionPreference, ReasoningEffort, ThemePreference } from "../../protocol";
import {
  adoptGeneralSettings,
  generalDirty,
  generalDraft,
  generalFieldErrors,
  generalLoaded,
  generalStatus,
  generalValidation,
  resetGeneralDraft,
  saveGeneralSettings,
  updateGeneralDraft,
} from "../../settings";
import { applyThemePreference, applyThemePreset, coreSettings, settingsWritable, themePreset } from "../../store";
import { focusRingClass, motionClasses, subtleShadow, textClasses } from "../../theme";
import { THEME_PRESETS } from "../../theme-presets";
import {
  Button,
  Icon,
  type IconName,
  OptionSelect,
  SegmentedControl,
} from "../../ui";
import { Field, SaveStatusLine, SettingsGroup, SettingsInput, ValidationList } from "./SettingsControls";

const timeoutPresets = [
  { value: "15000", label: "15秒" },
  { value: "30000", label: "30秒" },
  { value: "60000", label: "1分钟" },
  { value: "120000", label: "2分钟" },
  { value: "300000", label: "5分钟" },
  { value: "600000", label: "10分钟" },
] as const;

const permissionIcons: Record<PermissionPreference, IconName> = {
  readonly: "file",
  workspace: "shield",
  unrestricted: "bolt",
};

function PermissionCards(props: { disabled?: boolean }) {
  return (
    <RadioGroup class="flex-row flex-wrap gap-2.5" accessibilityLabel={ARIA_LABELS.defaultPermissionGroup}>
      {PERMISSION_OPTIONS_ZH.map((option) => {
        const active = () => generalDraft().defaultPermission === option.value;
        return (
          <Radio
            checked={active()}
            disabled={props.disabled}
            onChange={(event) => {
              if (event.checked) updateGeneralDraft({ defaultPermission: option.value });
            }}
            class={`min-w-[160px] flex-1 flex-row items-start justify-between gap-2 rounded-(--radius-lg) border px-3.5 py-3 text-left ${motionClasses.color} ${focusRingClass} ${
              active()
                ? "border-border-strong bg-background"
                : "border-border-subtle bg-transparent hover:bg-surface-soft"
            } disabled:opacity-50`}
            style={active() ? { boxShadow: subtleShadow() } : undefined}
            accessibilityLabel={ariaPermissionOption(option.title)}
          >
            <View class="min-w-0 flex-1 gap-1">
              <View class="flex-row items-center gap-1.5">
                <Icon name={permissionIcons[option.value]} size="xs" tone={active() ? "default" : "muted"} />
                <Text class={`text-[13px] leading-5 ${active() ? "font-semibold text-foreground" : "font-medium text-foreground"}`}>
                  {option.title}
                </Text>
              </View>
              <Text class="text-[12px] leading-4 text-muted-foreground">{option.subtitle}</Text>
            </View>
            <If when={active()}>
              <Icon name="check" size="xs" tone="default" />
            </If>
          </Radio>
        );
      })}
    </RadioGroup>
  );
}

export function GeneralSettings() {
  const disabled = () => !generalLoaded() || !settingsWritable() || generalStatus().state === "saving";

  const hasNonThemeChanges = () => {
    const current = coreSettings();
    const draft = generalDraft();
    if (!current) return false;
    return (
      draft.defaultPermission !== (current.defaultPermission ?? "workspace") ||
      draft.reasoningEffort !== (current.reasoningEffort ?? "default") ||
      draft.requestTimeoutMs !== String(current.requestTimeoutMs) ||
      draft.contextBudgetTokens !== (current.contextBudgetTokens == null ? "" : String(current.contextBudgetTokens)) ||
      draft.contextBudgetChars !== String(current.contextBudgetChars)
    );
  };

  const handleThemeChange = (value: string) => {
    const nextTheme = value as ThemePreference;
    setColorScheme(nextTheme);
    updateGeneralDraft({ theme: nextTheme });
    if (!settingsWritable()) return;
    void applyThemePreference(nextTheme).then(() => {
      const latest = coreSettings();
      if (latest && !hasNonThemeChanges() && generalDraft().theme === nextTheme) {
        adoptGeneralSettings(latest, true);
      }
    });
  };

  const handleReset = () => {
    resetGeneralDraft();
    setColorScheme(coreSettings()?.theme ?? "system");
  };

  return (
    <View class="gap-8">
      <ValidationList errors={generalValidation()} />

      <SettingsGroup title="外观与执行权限">
        <Field label="外观主题">
          <SegmentedControl
            accessibilityLabel="外观主题"
            value={generalDraft().theme}
            options={THEME_OPTIONS_ZH}
            disabled={disabled()}
            onChange={handleThemeChange}
          />
        </Field>

        <Field label="配色方案">
          <RadioGroup class="flex-row flex-wrap gap-2.5" accessibilityLabel="配色方案">
            {THEME_PRESETS.map((preset) => {
              const active = () => themePreset() === preset.id;
              const dots = () => (colorScheme() === "dark" ? preset.swatches.dark : preset.swatches.light);
              return (
                <Radio
                  checked={active()}
                  accessibilityLabel={`配色方案：${preset.label}`}
                  onChange={(event) => {
                    if (event.checked) applyThemePreset(preset.id);
                  }}
                  class={`min-h-10 min-w-[136px] flex-1 flex-row items-center justify-between gap-2.5 rounded-(--radius-lg) border px-3.5 py-2.5 ${motionClasses.color} ${focusRingClass} ${
                    active()
                      ? "border-border-strong bg-surface-soft"
                      : "border-border bg-background hover:bg-surface-hover"
                  }`}
                >
                  <View class="flex-row items-center gap-2.5">
                    <View class="flex-row items-center gap-1">
                      {dots().map((hex) => (
                        <View
                          class="size-3 rounded-full border border-border/70"
                          style={{ backgroundColor: hex }}
                        />
                      ))}
                    </View>
                    <Text class={`text-[13px] leading-4 ${active() ? "font-semibold text-foreground" : "font-medium text-foreground"}`}>
                      {preset.label}
                    </Text>
                  </View>
                  <If when={active()}>
                    <Icon name="check" size="xs" tone="accent" />
                  </If>
                </Radio>
              );
            })}
          </RadioGroup>
        </Field>

        <Field label="默认执行权限">
          <View class="gap-3">
            <PermissionCards disabled={disabled()} />
            <If when={generalDraft().defaultPermission === "unrestricted"}>
              <View class="flex-row items-center gap-2 rounded-(--radius-lg) border border-danger-border bg-danger-soft px-3.5 py-2.5">
                <Icon name="alert" size="xs" tone="danger" />
                <Text class="flex-1 text-[12px] leading-4 text-danger-foreground">
                  自动模式将直接执行命令，不再逐条请求确认。
                </Text>
              </View>
            </If>
          </View>
        </Field>
      </SettingsGroup>

      <View class="border-t border-border-subtle pt-6">
        <SettingsGroup title="生成与上下文">
          <Field label="默认推理深度">
            <View style={{ width: 220, maxWidth: "100%" }}>
              <OptionSelect
                accessibilityLabel="默认推理深度"
                items={REASONING_OPTIONS_ZH}
                value={generalDraft().reasoningEffort}
                disabled={disabled()}
                onChange={(value) => updateGeneralDraft({ reasoningEffort: (value ?? "default") as ReasoningEffort })}
              />
            </View>
          </Field>

          <Field
            label="空闲请求超时"
            error={generalFieldErrors().requestTimeoutMs}
          >
            <View class="gap-2.5">
              <SegmentedControl
                accessibilityLabel="空闲请求超时 预设"
                overflow="wrap"
                value={generalDraft().requestTimeoutMs}
                options={timeoutPresets}
                disabled={disabled()}
                onChange={(value) => updateGeneralDraft({ requestTimeoutMs: value })}
              />
              <View class="flex-row items-center gap-2">
                <View style={{ width: 144 }}>
                  <SettingsInput
                    value={generalDraft().requestTimeoutMs}
                    readonly={disabled()}
                    invalid={generalFieldErrors().requestTimeoutMs !== undefined}
                    keyboardType="numeric"
                    autoCorrect={false}
                    autoCapitalize="none"
                    class="font-mono tabular-nums"
                    accessibilityLabel="空闲请求超时（毫秒）"
                    onChange={(event) => updateGeneralDraft({ requestTimeoutMs: event.value })}
                  />
                </View>
                <Text class={textClasses.secondary}>毫秒</Text>
              </View>
            </View>
          </Field>

          <View class="flex-row flex-wrap gap-4">
            <View class="min-w-[200px] flex-1">
              <Field
                label="上下文压缩预算 (Token)"
                error={generalFieldErrors().contextBudgetTokens}
              >
                <View class="flex-row items-center gap-2">
                  <View class="min-w-0 flex-1">
                    <SettingsInput
                      value={generalDraft().contextBudgetTokens}
                      readonly={disabled()}
                      invalid={generalFieldErrors().contextBudgetTokens !== undefined}
                      keyboardType="numeric"
                      autoCorrect={false}
                      autoCapitalize="none"
                      placeholder="自动"
                      class="font-mono tabular-nums"
                      accessibilityLabel="上下文压缩预算 (Token)"
                      onChange={(event) => updateGeneralDraft({ contextBudgetTokens: event.value })}
                    />
                  </View>
                  <Text class={textClasses.secondary}>Token</Text>
                </View>
              </Field>
            </View>
            <View class="min-w-[200px] flex-1">
              <Field
                label="字符预算回退"
                error={generalFieldErrors().contextBudgetChars}
              >
                <View class="flex-row items-center gap-2">
                  <View class="min-w-0 flex-1">
                    <SettingsInput
                      value={generalDraft().contextBudgetChars}
                      readonly={disabled()}
                      invalid={generalFieldErrors().contextBudgetChars !== undefined}
                      keyboardType="numeric"
                      autoCorrect={false}
                      autoCapitalize="none"
                      class="font-mono tabular-nums"
                      accessibilityLabel="字符预算回退（字符）"
                      onChange={(event) => updateGeneralDraft({ contextBudgetChars: event.value })}
                    />
                  </View>
                  <Text class={textClasses.secondary}>字符</Text>
                </View>
              </Field>
            </View>
          </View>

          <View class="flex-row flex-wrap items-center justify-between gap-3 pt-2">
            <View class="flex-row flex-wrap items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                label="重置"
                disabled={!generalDirty() || disabled()}
                onPress={handleReset}
              />
              <SaveStatusLine status={generalStatus()} idleText={generalDirty() ? "有未保存更改" : ""} />
            </View>
            <Button
              variant="primary"
              size="sm"
              icon="check"
              label={generalStatus().state === "saving" ? "保存中…" : "保存更改"}
              busy={generalStatus().state === "saving"}
              disabled={!generalDirty() || disabled()}
              onPress={() => void saveGeneralSettings()}
            />
          </View>
        </SettingsGroup>
      </View>
    </View>
  );
}
