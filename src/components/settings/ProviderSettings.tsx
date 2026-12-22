import { horizontalSizeClass, Text, View } from "nsh";
import { ARIA_LABELS, ariaEditProviderSource } from "../../copy";
import type { ProviderProtocol, PublicProviderSource } from "../../protocol";
import {
  activateProviderSource,
  changeProviderBaseUrl,
  changeProviderProtocol,
  providerCatalogState,
  providerCatalogs,
  providerDirty,
  providerDraft,
  providerPresetState,
  providerPresets,
  providerProblems,
  providerSaving,
  providerSources,
  providerStatus,
  providerValidation,
  refreshProviderCatalog,
  removeProviderSource,
  resetProviderDraft,
  saveProviderSource,
  selectProviderPreset,
  selectProviderPresetRegion,
  selectProviderSource,
  selectedProviderSourceId,
  sourceActionBusy,
  sourceActionStatus,
  startNewProviderSource,
  updateProviderDraft,
} from "../../settings";
import { endpointProblem } from "../../settings/common";
import { resolveProviderEditorLayout, resolveSourceCardLayout } from "../../settings/layout";
import { canHover, coreSettings, settingsWritable } from "../../store";
import { intentRevealClassFor, subtleShadow, textClasses } from "../../theme";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Heading } from "../../ui/heading";
import { Icon } from "../../ui/icon";
import { StatusMessage } from "../../ui/live-region";
import { OptionSelect } from "../../ui/select";
import { Field, SaveStatusLine, SettingsGroup, SettingsInput, ValidationList } from "./SettingsControls";

const protocolOptions: readonly { value: ProviderProtocol; title: string }[] = [
  { value: "chat-completions", title: "Chat Completions" },
  { value: "responses", title: "Responses" },
  { value: "anthropic", title: "Anthropic Messages" },
  { value: "gemini", title: "Gemini" },
];

function protocolTitle(protocol: ProviderProtocol | undefined): string {
  return protocolOptions.find((item) => item.value === (protocol ?? "chat-completions"))?.title ?? protocol ?? "Chat Completions";
}

function compactEndpoint(value: string): string {
  return value.replace(/^https?:\/\//, "") || "—";
}

function sourceKeyLabel(source: PublicProviderSource): string {
  if (source.hasApiKey) return "已保存密钥";
  if (source.credentials?.some((credential) => credential.type === "account")) return "账号认证";
  return "未设置密钥";
}

function canWrite(): boolean {
  return settingsWritable() && !providerSaving() && !sourceActionBusy();
}

function SourceCard(props: { source: PublicProviderSource }) {
  const id = props.source.id;
  const selected = () => selectedProviderSourceId() === id;
  const active = () => coreSettings()?.activeSourceId === id;
  const catalogState = () => providerCatalogState()[id];
  const layout = () =>
    resolveSourceCardLayout({
      isRegular: horizontalSizeClass() === "regular",
      hoverCapable: canHover(),
    });
  return (
    <View
      class={`group rounded-(--radius-lg) border px-4 py-3 ${
        selected()
          ? "border-border-strong bg-surface-soft"
          : "border-border-subtle bg-background hover:bg-surface-hover/50"
      }`}
      style={selected() ? { boxShadow: subtleShadow() } : undefined}
    >
      <View class={layout().rowClass}>
        <Button
          variant="ghost"
          class={layout().summaryButtonClass}
          onPress={() => void selectProviderSource(id)}
          accessibilityLabel={ariaEditProviderSource(props.source.label)}
        >
          <View class="min-w-0 flex-1 gap-1">
            <View class="flex-row flex-wrap items-center gap-2">
              <Text
                class="text-[13px] font-semibold leading-5 text-foreground"
                style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
              >
                {props.source.label}
              </Text>
              <If when={active()}>
                <Badge dot tone="outline" label="当前使用" />
              </If>
              <Badge tone="neutral" label={sourceKeyLabel(props.source)} />
            </View>
            <Text class={textClasses.secondary} style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {compactEndpoint(props.source.baseUrl)} · {protocolTitle(props.source.apiMode)} · {props.source.model || "—"}
            </Text>
          </View>
        </Button>
        <View class={`${layout().actionsClass} ${intentRevealClassFor(layout().revealOnHover)}`.trim()}>
          <Button
            variant="outline"
            size="xs"
            icon="refresh"
            label={catalogState()?.loading ? "刷新中…" : "刷新模型"}
            busy={catalogState()?.loading === true}
            disabled={!canWrite() || catalogState()?.loading === true}
            onPress={() => void refreshProviderCatalog(id, true)}
          />
          <If when={!active()}>
            <Button
              variant="secondary"
              size="xs"
              label="设为当前"
              disabled={!canWrite()}
              onPress={() => void activateProviderSource(id)}
            />
          </If>
        </View>
      </View>
      <StatusMessage
        politeness="assertive"
        when={catalogState()?.error !== undefined}
        message={catalogState()?.error}
        textClass="pt-1.5 text-[12px] leading-4 text-danger-foreground"
        textStyle={{ numberOfLines: 1, textOverflow: "ellipsis" }}
      />
    </View>
  );
}

function SourceList() {
  return (
    <View class="gap-2">
      <If
        when={providerSources().length > 0}
        else={(
          <View class="items-center gap-3 rounded-(--radius-xl) border border-border-subtle bg-background p-6">
            <Text class={textClasses.body}>暂无模型来源</Text>
            <Button
              variant="primary"
              size="xs"
              icon="plus"
              label="添加来源"
              disabled={!canWrite()}
              onPress={startNewProviderSource}
            />
          </View>
        )}
      >
        <Each of={providerSources()} key={(source) => source.id}>
          {(source) => <SourceCard source={source()} />}
        </Each>
      </If>
    </View>
  );
}

function CatalogPicker() {
  const draft = () => providerDraft();
  const id = () => draft()?.id ?? "";
  const models = () => providerCatalogs()[id()] ?? [];
  const state = () => providerCatalogState()[id()];
  const items = () => models().map((model) => ({ value: model.id, title: model.id }));
  const selectedValue = () => items().some((item) => item.value === draft()?.model) ? draft()?.model ?? null : null;
  return (
    <View class="gap-2">
      <View class="flex-row items-center justify-between gap-2">
        <Text class="text-[13px] font-medium leading-5 text-foreground">模型目录</Text>
        <Button
          variant="outline"
          size="xs"
          icon="refresh"
          label={state()?.loading ? "刷新中…" : "刷新"}
          busy={state()?.loading === true}
          disabled={!canWrite() || draft()?.isNew === true || state()?.loading === true}
          onPress={() => void refreshProviderCatalog(id(), true)}
        />
      </View>
      <If when={state()?.error !== undefined}>
        <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">{state()?.error}</Text>
      </If>
      <If when={items().length > 0}>
        <OptionSelect
          accessibilityLabel={ARIA_LABELS.chooseCatalogModel}
          items={items()}
          value={selectedValue()}
          placeholder="选择模型…"
          searchable
          disabled={!canWrite()}
          onChange={(value) => {
            if (value) updateProviderDraft({ model: value });
          }}
        />
      </If>
    </View>
  );
}

function ProviderEditor() {
  const draft = () => providerDraft();
  const disabled = () => !canWrite();
  const visibleProblems = () => providerValidation().length ? providerValidation() : (providerDirty() ? providerProblems() : []);
  const endpointError = () => {
    const value = draft()?.baseUrl ?? "";
    return value.trim() ? endpointProblem(value) : "";
  };
  const canSave = () => providerDirty() && providerProblems().length === 0 && canWrite();
  const chosenPreset = () => providerPresets().find((item) => item.id === (draft()?.preset ?? ""));
  const presetItems = () => [
    { value: "", title: "自定义地址" },
    ...providerPresets().map((item) => ({ value: item.id, title: item.name })),
  ];
  const regionItems = () => [
    { value: "", title: "默认" },
    ...(chosenPreset()?.regions ?? []).map((item) => ({ value: item.id, title: item.name })),
  ];
  const editorLayout = () => resolveProviderEditorLayout(horizontalSizeClass() === "regular");
  return (
    <If when={draft() !== undefined}>
      <View class={`group gap-4 rounded-(--radius-xl) border border-border bg-background ${editorLayout().cardPaddingClass}`}>
        <View class="flex-row flex-wrap items-center justify-between gap-2">
          <Heading level={2} variant="subheading">{draft()?.isNew ? "新建模型来源" : draft()?.label || "模型来源"}</Heading>
          <View class="flex-row flex-wrap gap-1.5">
            <If when={!draft()?.isNew}>
              <Badge tone="neutral" label={`版本 ${draft()?.revision ?? 0}`} />
            </If>
            <If when={coreSettings()?.activeSourceId === draft()?.id}>
              <Badge dot tone="outline" label="当前使用" />
            </If>
          </View>
        </View>

        <ValidationList errors={visibleProblems()} />

        <View class={editorLayout().fieldRowClass}>
          <View class={editorLayout().primaryFieldClass}>
            <Field
              label="预设服务商"
              error={providerPresetState().error}
            >
              <OptionSelect
                accessibilityLabel={ARIA_LABELS.providerPreset}
                items={presetItems()}
                value={draft()?.preset ?? ""}
                disabled={disabled()}
                searchable
                placeholder={providerPresetState().loading ? "加载中…" : "选择预设"}
                onChange={(value) => selectProviderPreset(value ?? "")}
              />
            </Field>
          </View>
          <If when={(chosenPreset()?.regions?.length ?? 0) > 0}>
            <View class={editorLayout().regionFieldClass} style={editorLayout().regionFieldStyle}>
              <Field label={chosenPreset()?.regionLabel ?? "服务区域"}>
                <OptionSelect
                  accessibilityLabel={chosenPreset()?.regionLabel ?? ARIA_LABELS.providerRegion}
                  items={regionItems()}
                  value={draft()?.region ?? ""}
                  disabled={disabled()}
                  onChange={(value) => selectProviderPresetRegion(value ?? "")}
                />
              </Field>
            </View>
          </If>
        </View>

        <View class={editorLayout().fieldRowClass}>
          <View class={editorLayout().primaryFieldClass}>
            <Field label="来源名称">
              <SettingsInput
                value={draft()?.label ?? ""}
                readonly={disabled()}
                placeholder="例如 OpenAI、Anthropic…"
                autoCorrect={false}
                autoCapitalize="words"
                accessibilityLabel={ARIA_LABELS.providerName}
                onChange={(event) => updateProviderDraft({ label: event.value })}
              />
            </Field>
          </View>
          <View class={editorLayout().protocolFieldClass} style={editorLayout().protocolFieldStyle}>
            <Field label="接口协议">
              <OptionSelect
                accessibilityLabel={ARIA_LABELS.providerProtocol}
                items={protocolOptions}
                value={draft()?.apiMode ?? "chat-completions"}
                disabled={disabled()}
                onChange={(value) => changeProviderProtocol((value ?? "chat-completions") as ProviderProtocol)}
              />
            </Field>
          </View>
        </View>

        <Field
          label="API 基础地址"
          error={endpointError() || undefined}
        >
          <SettingsInput
            value={draft()?.baseUrl ?? ""}
            readonly={disabled()}
            invalid={endpointError().length > 0}
            placeholder="https://api.example.com/v1"
            keyboardType="url"
            autoCorrect={false}
            autoCapitalize="none"
            autoComplete="url"
            accessibilityLabel={ARIA_LABELS.providerBaseUrl}
            onChange={(event) => changeProviderBaseUrl(event.value)}
          />
        </Field>

        <Field label="模型 ID">
          <SettingsInput
            value={draft()?.model ?? ""}
            readonly={disabled()}
            placeholder="例如 gpt-4o / claude-sonnet-4"
            autoCorrect={false}
            autoCapitalize="none"
            accessibilityLabel={ARIA_LABELS.providerModelId}
            onChange={(event) => updateProviderDraft({ model: event.value })}
          />
        </Field>

        <CatalogPicker />

        <View class="gap-3">
          <Field label="API 密钥">
            <SettingsInput
              value={draft()?.apiKey ?? ""}
              readonly={disabled() || !draft()?.canEditKey || draft()?.clearKey === true}
              masked
              autoCorrect={false}
              autoCapitalize="none"
              autoComplete="off"
              placeholder={draft()?.canEditKey
                ? draft()?.originalHasApiKey
                  ? "留空则保留已保存的密钥"
                  : "输入 API 密钥"
                : "由账号凭据托管"}
              accessibilityLabel={ARIA_LABELS.providerApiKey}
              onChange={(event) => updateProviderDraft({ apiKey: event.value, clearKey: false })}
            />
          </Field>
          <If when={draft()?.canEditKey === true && draft()?.originalHasApiKey === true}>
            <Checkbox
              checked={draft()?.clearKey === true}
              disabled={disabled()}
              label="清除已保存密钥"
              onChange={(event) => updateProviderDraft({ clearKey: event.checked, apiKey: event.checked ? "" : draft()?.apiKey ?? "" })}
            />
          </If>
          <If when={draft()?.credentialNote !== undefined}>
            <Text class={textClasses.secondary}>{draft()?.credentialNote}</Text>
          </If>
        </View>

        <View class="flex-row flex-wrap items-center justify-between gap-3 border-t border-border-subtle pt-3">
          <View class="flex-row flex-wrap items-center gap-2">
            <If when={!draft()?.isNew}>
              <Button
                variant="danger"
                size="xs"
                icon="trash"
                label="删除"
                disabled={!canWrite()}
                onPress={() => void removeProviderSource(draft()?.id ?? "")}
              />
            </If>
            <Button
              variant="outline"
              size="xs"
              label="重置"
              disabled={!providerDirty() || disabled()}
              onPress={resetProviderDraft}
            />
            <SaveStatusLine status={providerStatus()} idleText={providerDirty() ? "有未保存更改" : ""} />
          </View>
          <Button
            variant="primary"
            size="sm"
            icon="check"
            label={providerStatus().state === "saving" ? "保存中…" : "保存更改"}
            busy={providerStatus().state === "saving"}
            disabled={!canSave()}
            onPress={() => void saveProviderSource()}
          />
        </View>
      </View>
    </If>
  );
}

export function ProviderSettings() {
  return (
    <View class="gap-8">
      <If when={coreSettings()?.environmentOverride === true}>
        <View class="flex-row items-center gap-2.5 rounded-(--radius-lg) border border-border bg-surface-soft px-3.5 py-2.5" role="alert">
          <Icon name="alert" size="xs" tone="muted" />
          <Text class="flex-1 text-[12px] leading-4 text-foreground">
            已启用 FORGE_* 环境变量覆盖，部分配置将由环境变量接管。
          </Text>
        </View>
      </If>

      <SettingsGroup
        title="模型来源列表"
        actions={(
          <If when={providerSources().length > 0}>
            <Button
              variant="secondary"
              size="xs"
              icon="plus"
              label="添加来源"
              disabled={!canWrite()}
              onPress={startNewProviderSource}
            />
          </If>
        )}
      >
        <SourceList />
        <SaveStatusLine status={sourceActionStatus()} />
      </SettingsGroup>

      <ProviderEditor />
    </View>
  );
}
