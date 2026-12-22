import { createMotion, horizontalSizeClass, signal, Text, View } from "nsh";
import { authBusy, authError, submitPairingCode } from "../pty-store";
import { resumeAfterPairing } from "../store";
import { elevatedShadow, textClasses } from "../theme";
import { Button, Heading, Icon, OtpCodeInput, StatusMessage } from "../ui";

const PAIRING_AUTH_ERROR_ID = "pairing-auth-error";

export function PairingScreen() {
  const code = signal("");
  const cardMotion = createMotion({ enter: "fadeInUp", duration: 200 });
  const isRegular = () => horizontalSizeClass() === "regular";

  const submit = async (overrideCode?: string) => {
    const value = (overrideCode ?? code()).trim();
    if (!value || authBusy()) return;
    const ok = await submitPairingCode(value);
    if (ok) {
      code.set("");
      void resumeAfterPairing();
    }
  };

  return (
    <View
      role="main"
      accessibilityLabel="设备配对"
      class={`h-full w-full items-center justify-center bg-background ${isRegular() ? "p-6" : "px-3 py-4"}`}
    >
      <View
        class={`w-full max-w-[400px] gap-6 rounded-(--radius-2xl) border border-border bg-surface-overlay ${isRegular() ? "p-8" : "px-4 py-5"}`}
        style={{ ...cardMotion.style, boxShadow: elevatedShadow() }}
      >
        <View class="items-center gap-3">
          <Icon name="shield" size="lg" tone="default" />
          <Heading level={1} variant="heading" style={{ textAlign: "center" }}>
            设备配对
          </Heading>
          <Text class={textClasses.secondary} style={{ textAlign: "center" }}>
            请输入终端显示的 6 位配对码
          </Text>
        </View>

        <View>
          <OtpCodeInput
            value={code()}
            disabled={authBusy()}
            autoFocus
            invalid={authError() !== undefined}
            describedBy={authError() !== undefined ? PAIRING_AUTH_ERROR_ID : undefined}
            accessibilityLabel="6 位配对码"
            onChange={(value) => {
              code.set(value);
              if (authError()) authError.set(undefined);
            }}
            onComplete={(value) => {
              code.set(value);
              void submit(value);
            }}
          />

          <StatusMessage
            testID={PAIRING_AUTH_ERROR_ID}
            politeness="assertive"
            when={authError() !== undefined}
          >
            <Text class="pt-3 text-[13px] leading-5 text-danger-foreground" style={{ textAlign: "center" }}>
              {authError()}
            </Text>
          </StatusMessage>
        </View>

        <Button
          variant="primary"
          size="md"
          icon="shield"
          label={authBusy() ? "正在配对…" : "连接工作台"}
          busy={authBusy()}
          disabled={authBusy() || code().trim().length < 6}
          onPress={() => void submit()}
        />
      </View>
    </View>
  );
}
