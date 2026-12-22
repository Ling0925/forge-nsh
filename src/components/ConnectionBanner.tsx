import { Text, View } from "nsh";
import { ARIA_LABELS } from "../copy";
import { resolveConnectionBannerModel, shouldShowConnectionBanner } from "../shell-layout";
import { connectionState, manualReconnecting, triggerManualReconnect } from "../store";
import { Button, StatusMessage } from "../ui";

export function ConnectionBanner(props: { needsPairing?: boolean }) {
  const visible = () =>
    shouldShowConnectionBanner({
      connectionState: connectionState(),
      needsPairing: Boolean(props.needsPairing),
    });

  const model = () =>
    resolveConnectionBannerModel({
      connectionState: connectionState(),
      reconnecting: manualReconnecting(),
    });

  const dotClass = () =>
    model().tone === "danger"
      ? "bg-danger"
      : "bg-muted-foreground animate-pulse motion-reduce:animate-none";

  const textClass = () =>
    model().tone === "danger"
      ? "text-danger-foreground"
      : "text-foreground";

  return (
    <StatusMessage politeness="polite" when={visible()}>
      <View
        testID="connection-banner"
        class="min-h-10 shrink-0 flex-row items-center justify-between gap-2 border-b border-border-subtle bg-surface-soft px-3 py-1.5"
      >
        <View class="min-w-0 flex-1 flex-row items-center gap-2">
          <View class={`size-2 shrink-0 rounded-full ${dotClass()}`} />
          <Text
            class={`min-w-0 flex-1 text-[13px] font-medium leading-5 ${textClass()}`}
            style={{ numberOfLines: 1, textOverflow: "ellipsis" }}
          >
            {model().message}
          </Text>
        </View>
        <View class="shrink-0">
          <Button
            variant="outline"
            size="xs"
            icon="refresh"
            label={model().actionLabel}
            busy={manualReconnecting()}
            disabled={model().actionDisabled}
            accessibilityLabel={manualReconnecting() ? model().actionLabel : ARIA_LABELS.reconnectNow}
            onPress={() => void triggerManualReconnect()}
          />
        </View>
      </View>
    </StatusMessage>
  );
}
