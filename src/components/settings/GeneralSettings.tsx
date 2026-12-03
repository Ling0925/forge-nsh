import { Text, View } from "nsh";
import type { PermissionPreference, ReasoningEffort, ThemePreference } from "../../protocol";
import {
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
import { settingsWritable } from "../../store";
import { textClasses } from "../../theme";
import {
  Button,
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
  Icon,
  type IconName,
  OptionSelect,
  SegmentedControl,
  Surface,
} from "../../ui";
import { Field, SaveStatusLine, SettingsInput, ValidationList } from "./SettingsControls";

const themeOptions: readonly { value: ThemePreference; label: string }[] = [
  { value: "system", label: "System" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

const reasoningOptions: readonly { value: ReasoningEffort; title: string }[] = [
  { value: "default", title: "Model default" },
  { value: "none", title: "Off" },
  { value: "minimal", title: "Minimal" },
  { value: "low", title: "Low" },
  { value: "medium", title: "Medium" },
  { value: "high", title: "High" },
  { value: "xhigh", title: "Extra high" },
  { value: "max", title: "Maximum" },
];

const timeoutPresets = [
  { value: "15000", label: "15s" },
  { value: "30000", label: "30s" },
  { value: "60000", label: "1m" },
  { value: "120000", label: "2m" },
  { value: "300000", label: "5m" },
  { value: "600000", label: "10m" },
] as const;

const permissionOptions: readonly {
  value: PermissionPreference;
  title: string;
  subtitle: string;
  icon: IconName;
}[] = [
  { value: "readonly", title: "Read only", subtitle: "Inspect code safely", icon: "file" },
  { value: "workspace", title: "Ask", subtitle: "Prompt before commands", icon: "shield" },
  { value: "unrestricted", title: "Auto", subtitle: "Full autonomous execution", icon: "bolt" },
];

function PermissionCards(props: { disabled?: boolean }) {
  return (
    <View class="flex-row flex-wrap gap-2" role="radiogroup" accessibilityLabel="Default permission">
      {permissionOptions.map((option) => {
        const active = () => generalDraft().defaultPermission === option.value;
        return (
          <Button
            variant="outline"
            size="sm"
            selected={active()}
            disabled={props.disabled}
            onPress={() => updateGeneralDraft({ defaultPermission: option.value })}
            class={`min-w-[140px] flex-1 items-start justify-between rounded-(--radius-lg) px-3 py-2.5 text-left ${
              active() ? "border-primary bg-primary-soft/60" : "border-border bg-background hover:bg-surface-hover"
            }`}
            accessibilityLabel={`${option.title} permission`}
          >
            <View class="min-w-0 flex-1 gap-1">
              <View class="flex-row items-center gap-1.5">
                <Icon name={option.icon} size="xs" tone={active() ? "accent" : "muted"} />
                <Text class={`text-[12px] leading-4 ${active() ? "font-semibold text-foreground" : "font-medium text-foreground"}`}>
                  {option.title}
                </Text>
              </View>
              <Text class="text-[10.5px] leading-3.5 text-muted-foreground">{option.subtitle}</Text>
            </View>
            <If when={active()}>
              <Icon name="check" size="xs" tone="accent" />
            </If>
          </Button>
        );
      })}
    </View>
  );
}

export function GeneralSettings() {
  const disabled = () => !generalLoaded() || !settingsWritable() || generalStatus().state === "saving";
  return (
    <View class="gap-5">
      <ValidationList errors={generalValidation()} />

      <Card soft>
        <CardHeader>
          <CardTitle>Appearance & Execution</CardTitle>
          <CardDescription>Configure visual theme and default command approval behavior.</CardDescription>
        </CardHeader>
        <CardContent>
          <Field label="Theme">
            <SegmentedControl
              accessibilityLabel="Theme"
              value={generalDraft().theme}
              options={themeOptions}
              disabled={disabled()}
              onChange={(value) => updateGeneralDraft({ theme: value as ThemePreference })}
            />
          </Field>

          <Field label="Default execution mode">
            <View class="gap-2">
              <PermissionCards disabled={disabled()} />
              <If when={generalDraft().defaultPermission === "unrestricted"}>
                <Surface variant="danger" class="flex-row items-center gap-2 p-2.5">
                  <Icon name="alert" size="xs" tone="danger" />
                  <Text class="flex-1 text-[11.5px] leading-4 text-danger-foreground">
                    Commands execute automatically without per-command approval.
                  </Text>
                </Surface>
              </If>
            </View>
          </Field>
        </CardContent>
      </Card>

      <Card soft>
        <CardHeader>
          <CardTitle>Generation & Context</CardTitle>
          <CardDescription>Tune model reasoning depth, idle request timeout, and context compression budgets.</CardDescription>
        </CardHeader>
        <CardContent>
          <Field label="Reasoning effort">
            <View style={{ width: 220, maxWidth: "100%" }}>
              <OptionSelect
                accessibilityLabel="Reasoning effort"
                items={reasoningOptions}
                value={generalDraft().reasoningEffort}
                disabled={disabled()}
                onChange={(value) => updateGeneralDraft({ reasoningEffort: (value ?? "default") as ReasoningEffort })}
              />
            </View>
          </Field>

          <Field
            label="Idle request timeout"
            error={generalFieldErrors().requestTimeoutMs}
          >
            <View class="gap-2">
              <SegmentedControl
                accessibilityLabel="Request timeout presets"
                value={generalDraft().requestTimeoutMs}
                options={timeoutPresets}
                disabled={disabled()}
                onChange={(value) => updateGeneralDraft({ requestTimeoutMs: value })}
              />
              <View class="flex-row items-center gap-2">
                <View style={{ width: 140 }}>
                  <SettingsInput
                    value={generalDraft().requestTimeoutMs}
                    readonly={disabled()}
                    invalid={generalFieldErrors().requestTimeoutMs !== undefined}
                    keyboardType="numeric"
                    autoCorrect={false}
                    autoCapitalize="none"
                    accessibilityLabel="Request timeout in milliseconds"
                    onChange={(event) => updateGeneralDraft({ requestTimeoutMs: event.value })}
                  />
                </View>
                <Text class={textClasses.secondary}>ms</Text>
              </View>
            </View>
          </Field>

          <View class="flex-row flex-wrap gap-3">
            <View class="min-w-[200px] flex-1">
              <Field
                label="Token compression budget"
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
                      placeholder="Automatic"
                      accessibilityLabel="Token compression budget"
                      onChange={(event) => updateGeneralDraft({ contextBudgetTokens: event.value })}
                    />
                  </View>
                  <Text class={textClasses.secondary}>tokens</Text>
                </View>
              </Field>
            </View>
            <View class="min-w-[200px] flex-1">
              <Field
                label="Character fallback"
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
                      accessibilityLabel="Legacy character budget"
                      onChange={(event) => updateGeneralDraft({ contextBudgetChars: event.value })}
                    />
                  </View>
                  <Text class={textClasses.secondary}>chars</Text>
                </View>
              </Field>
            </View>
          </View>
        </CardContent>
        <CardFooter>
          <View class="flex-row flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="xs"
              label="Reset"
              disabled={!generalDirty() || disabled()}
              onPress={resetGeneralDraft}
            />
            <SaveStatusLine status={generalStatus()} idleText={generalDirty() ? "Unsaved changes" : ""} />
          </View>
          <Button
            variant="primary"
            size="sm"
            icon="check"
            label={generalStatus().state === "saving" ? "Saving…" : "Save changes"}
            busy={generalStatus().state === "saving"}
            disabled={!generalDirty() || disabled()}
            onPress={() => void saveGeneralSettings()}
          />
        </CardFooter>
      </Card>
    </View>
  );
}
