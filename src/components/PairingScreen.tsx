import { createMotion, signal, Text, View } from "nsh";
import { authBusy, authError, submitPairingCode } from "../pty-store";
import { boot } from "../store";
import { elevatedShadow, textClasses } from "../theme";
import { Button, Card, OtpCodeInput, PairingHeroEmblem } from "../ui";

export function PairingScreen() {
  const code = signal("");
  const cardMotion = createMotion({ enter: "fadeInUp", duration: 240 });

  const submit = async (overrideCode?: string) => {
    const value = (overrideCode ?? code()).trim();
    if (!value || authBusy()) return;
    const ok = await submitPairingCode(value);
    if (ok) {
      code.set("");
      void boot();
    }
  };

  return (
    <View class="h-full w-full items-center justify-center bg-sidebar p-6">
      <Card
        class="w-full max-w-[392px] gap-5 rounded-(--radius-2xl) bg-surface-overlay p-6"
        style={{ ...cardMotion.style, boxShadow: elevatedShadow() }}
      >
        <View class="items-center gap-2.5">
          <PairingHeroEmblem />
          <View class="items-center gap-1">
            <Text class={textClasses.heading} style={{ textAlign: "center" }}>
              Pair device
            </Text>
            <Text class={textClasses.secondary} style={{ textAlign: "center" }}>
              Enter the 6-digit pairing code shown in your Forge NSH terminal.
            </Text>
          </View>
        </View>

        <View class="gap-2">
          <OtpCodeInput
            value={code()}
            disabled={authBusy()}
            accessibilityLabel="6-digit pairing code"
            onChange={(value) => code.set(value)}
            onComplete={(value) => {
              code.set(value);
              void submit(value);
            }}
          />

          <If when={authError() !== undefined}>
            <Text class="text-[12px] leading-4 text-danger-foreground" role="alert" style={{ textAlign: "center" }}>
              {authError()}
            </Text>
          </If>
        </View>

        <Button
          variant="primary"
          size="md"
          icon="shield"
          label={authBusy() ? "Pairing…" : "Connect"}
          busy={authBusy()}
          disabled={authBusy() || code().trim().length < 6}
          onPress={() => void submit()}
        />
      </Card>
    </View>
  );
}
