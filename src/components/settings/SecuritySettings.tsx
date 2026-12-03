import { Clipboard, effect, Notifications, signal, Text, View } from "nsh";
import { errorText, formatDateTime } from "../../format";
import { refreshIntegrations, runtimeInfo } from "../../integrations";
import { pageOrigin } from "../../protocol";
import { authLogout, authRevokeAll, authRevokeDevice, authRotateCode } from "../../pty-client";
import { authState, checkAuthAndAutoPair } from "../../pty-store";
import { closeSettings } from "../../store";
import { textClasses } from "../../theme";
import { Badge, Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, Kbd, Separator } from "../../ui";

export function SecuritySettings() {
  const busy = signal(false);
  const notice = signal<string | undefined>();
  const error = signal<string | undefined>();
  const notifPermission = signal<string>("default");

  effect(() => {
    void checkAuthAndAutoPair();
    void refreshIntegrations();
    void Notifications.permission().then((p) => notifPermission.set(p)).catch(() => notifPermission.set("unavailable"));
  });

  const enableNotifications = async () => {
    try {
      const result = await Notifications.requestPermission();
      notifPermission.set(result);
    } catch (err) {
      error.set(errorText(err));
    }
  };

  const pairingLink = () => {
    const token = authState().pairingToken;
    if (!token) return undefined;
    return `${pageOrigin()}/?pair=${encodeURIComponent(token)}`;
  };

  const handleRotateCode = async () => {
    if (busy()) return;
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      const res = await authRotateCode();
      await checkAuthAndAutoPair();
      notice.set(`Rotated pairing code: ${res.pairingCode} (paired devices stay signed in)`);
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  const handleRevokeDevice = async (id: string, isCurrent: boolean) => {
    if (busy()) return;
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      await authRevokeDevice(id);
      await checkAuthAndAutoPair();
      if (isCurrent) closeSettings();
      else notice.set("Device session revoked.");
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  const handleRevokeAll = async () => {
    if (busy()) return;
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      const res = await authRevokeAll();
      notice.set(`All sessions revoked. New code: ${res.pairingCode}`);
      await checkAuthAndAutoPair();
      closeSettings();
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  const handleLogout = async () => {
    if (busy()) return;
    busy.set(true);
    try {
      await authLogout();
      await checkAuthAndAutoPair();
      closeSettings();
    } finally {
      busy.set(false);
    }
  };

  return (
    <View class="gap-8">
      <If when={error() !== undefined}>
        <Text class="text-[12px] leading-4 text-danger-foreground" role="alert">
          {error()}
        </Text>
      </If>
      <If when={notice() !== undefined}>
        <Text class="text-[12px] leading-4 text-primary">
          {notice()}
        </Text>
      </If>

      <Card soft>
        <CardHeader class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="gap-0.5">
            <View class="flex-row items-center gap-2">
              <CardTitle>LAN Device Pairing</CardTitle>
              <Badge
                dot
                tone={authState().required ? "primary" : "neutral"}
                label={authState().required ? "Protected" : "Loopback / Open"}
              />
            </View>
            <CardDescription>Manage trusted browsers and 6-digit pairing credentials.</CardDescription>
          </View>
          <If when={authState().required && authState().authenticated}>
            <Button
              variant="outline"
              size="xs"
              icon="refresh"
              label="Rotate code"
              disabled={busy()}
              onPress={() => void handleRotateCode()}
            />
          </If>
        </CardHeader>

        <CardContent>
          <If when={authState().pairingCode !== undefined}>
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class={textClasses.secondary}>Active pairing code</Text>
              <View class="flex-row items-center gap-1.5">
                <Kbd class="px-2.5 py-1">
                  {authState().pairingCode!}
                </Kbd>
                <Button
                  variant="ghost"
                  size="xs"
                  icon="copy"
                  label="Code"
                  onPress={() => {
                    const code = authState().pairingCode;
                    if (code) {
                      void Clipboard.writeText(code);
                      notice.set("Copied 6-digit pairing code");
                    }
                  }}
                />
                <If when={pairingLink() !== undefined}>
                  <Button
                    variant="secondary"
                    size="xs"
                    icon="copy"
                    label="1-click URL"
                    onPress={() => {
                      const link = pairingLink();
                      if (link) {
                        void Clipboard.writeText(link);
                        notice.set("Copied 1-click pairing URL for current domain");
                      }
                    }}
                  />
                </If>
              </View>
            </View>
          </If>
          <View class="flex-row items-center justify-between gap-2">
            <Text class={textClasses.secondary}>Paired devices</Text>
            <Badge tone="neutral" label={String(authState().deviceCount)} />
          </View>

          <If when={(authState().devices?.length ?? 0) > 0}>
            <Separator />
            <View class="gap-1.5">
              <Each of={authState().devices ?? []} key={(d) => d.id}>
                {(device) => (
                  <View class="flex-row items-center justify-between gap-2 rounded-(--radius-lg) border border-border-subtle bg-background px-3 py-2">
                    <View class="min-w-0 flex-1 gap-0.5">
                      <View class="flex-row items-center gap-1.5">
                        <Text class="text-[12px] font-semibold leading-4 text-foreground">{device().label}</Text>
                        <If when={device().current}>
                          <Badge tone="primary" label="This device" />
                        </If>
                      </View>
                      <Text class="font-mono text-[10.5px] leading-4 text-muted-foreground">
                        {device().id} · paired {formatDateTime(device().createdAt)}
                      </Text>
                    </View>
                    <Button
                      variant="ghost"
                      size="xs"
                      label="Revoke"
                      disabled={busy()}
                      onPress={() => void handleRevokeDevice(device().id, device().current)}
                    />
                  </View>
                )}
              </Each>
            </View>
          </If>
        </CardContent>

        <If when={authState().required}>
          <CardFooter>
            <Button
              variant="outline"
              size="xs"
              label="Sign out this device"
              disabled={busy()}
              onPress={() => void handleLogout()}
            />
            <Button
              variant="danger"
              size="xs"
              label="Revoke all & rotate code"
              disabled={busy()}
              onPress={() => void handleRevokeAll()}
            />
          </CardFooter>
        </If>
      </Card>

      <Card soft>
        <CardHeader class="flex-row items-center justify-between gap-2 border-b-0">
          <View class="gap-0.5">
            <View class="flex-row items-center gap-2">
              <CardTitle>Attention Notifications</CardTitle>
              <Badge
                dot
                tone={notifPermission() === "granted" ? "success" : "neutral"}
                label={notifPermission()}
              />
            </View>
            <CardDescription>Desktop alerts when a thread or worker needs approval.</CardDescription>
          </View>
          <If when={notifPermission() === "default"}>
            <Button
              variant="secondary"
              size="xs"
              label="Enable alerts"
              onPress={() => void enableNotifications()}
            />
          </If>
        </CardHeader>
      </Card>

      <Card soft>
        <CardHeader>
          <CardTitle>Agent Orchestration Socket</CardTitle>
          <CardDescription>Local IPC socket and CLI/MCP bridge used by Bot and external agents.</CardDescription>
        </CardHeader>
        <CardContent>
          <View class="flex-row items-center justify-between gap-2">
            <Text class={textClasses.secondary}>Control socket</Text>
            <Text class="font-mono text-[11px] text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {runtimeInfo()?.controlSocketPath ?? "—"}
            </Text>
          </View>
          <View class="flex-row items-center justify-between gap-2">
            <Text class={textClasses.secondary}>CLI / MCP entrypoint</Text>
            <Button
              variant="outline"
              size="xs"
              icon="copy"
              label="Copy CLI"
              onPress={() => {
                const script = runtimeInfo()?.ctlScriptPath;
                if (script) void Clipboard.writeText(`node ${script} pane ls`);
              }}
            />
          </View>
        </CardContent>
      </Card>
    </View>
  );
}
