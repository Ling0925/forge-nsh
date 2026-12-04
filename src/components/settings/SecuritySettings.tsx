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
  const confirmRevokeAll = signal(false);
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
        <Text class="text-[12px] leading-4 text-accent-text">
          {notice()}
        </Text>
      </If>

      <Card soft>
        <CardHeader class="flex-row flex-wrap items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <CardTitle>局域网设备配对</CardTitle>
            <Badge
              dot
              tone={authState().required ? "primary" : "neutral"}
              label={authState().required ? "已启用保护" : "本机回环免密"}
            />
          </View>
          <If when={authState().required && authState().authenticated}>
            <Button
              variant="outline"
              size="xs"
              icon="refresh"
              label="轮换配对码"
              disabled={busy()}
              onPress={() => void handleRotateCode()}
            />
          </If>
        </CardHeader>

        <CardContent>
          <If when={authState().pairingCode !== undefined}>
            <View class="flex-row flex-wrap items-center justify-between gap-2">
              <Text class={textClasses.secondary}>当前一次性配对码</Text>
              <View class="flex-row items-center gap-2">
                <Kbd class="px-3 py-1">
                  {authState().pairingCode!}
                </Kbd>
                <Button
                  variant="ghost"
                  size="xs"
                  icon="copy"
                  label="复制配对码"
                  onPress={() => {
                    const code = authState().pairingCode;
                    if (code) {
                      void Clipboard.writeText(code);
                      notice.set("已复制 6 位配对码");
                    }
                  }}
                />
                <If when={pairingLink() !== undefined}>
                  <Button
                    variant="secondary"
                    size="xs"
                    icon="copy"
                    label="复制配对链接"
                    onPress={() => {
                      const link = pairingLink();
                      if (link) {
                        void Clipboard.writeText(link);
                        notice.set("已复制一键配对链接");
                      }
                    }}
                  />
                </If>
              </View>
            </View>
          </If>
          <View class="flex-row items-center justify-between gap-2">
            <Text class={textClasses.secondary}>已配对设备数</Text>
            <Badge tone="neutral" label={String(authState().deviceCount)} />
          </View>

          <If when={(authState().devices?.length ?? 0) > 0}>
            <View class="gap-2 pt-2">
              <Each of={authState().devices ?? []} key={(d) => d.id}>
                {(device) => (
                  <View class="flex-row items-center justify-between gap-3 rounded-(--radius-lg) bg-background px-4 py-3">
                    <View class="min-w-0 flex-1 gap-0.5">
                      <View class="flex-row items-center gap-2">
                        <Text class="text-[13px] font-semibold leading-5 text-foreground">{device().label}</Text>
                        <If when={device().current}>
                          <Badge tone="primary" label="当前设备" />
                        </If>
                      </View>
                      <Text class="font-mono text-[12px] leading-4 text-muted-foreground">
                        {device().id} · 配对于 {formatDateTime(device().createdAt)}
                      </Text>
                    </View>
                    <Button
                      variant="ghost"
                      size="xs"
                      label="吊销"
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
              size="sm"
              label="退出当前设备"
              disabled={busy()}
              onPress={() => void handleLogout()}
            />
            <If
              when={confirmRevokeAll()}
              else={(
                <Button
                  variant="danger"
                  size="sm"
                  label="吊销全部设备…"
                  disabled={busy()}
                  onPress={() => confirmRevokeAll.set(true)}
                />
              )}
            >
              <View class="flex-row items-center gap-2">
                <Button variant="ghost" size="sm" label="取消" onPress={() => confirmRevokeAll.set(false)} />
                <Button
                  variant="danger"
                  size="sm"
                  label="确认吊销全部并轮换"
                  disabled={busy()}
                  onPress={() => {
                    confirmRevokeAll.set(false);
                    void handleRevokeAll();
                  }}
                />
              </View>
            </If>
          </CardFooter>
        </If>
      </Card>

      <Card soft>
        <CardHeader class="flex-row items-center justify-between gap-2 pb-6">
          <View class="flex-row items-center gap-2">
            <CardTitle>桌面提醒通知</CardTitle>
            <Badge
              dot
              tone={notifPermission() === "granted" ? "primary" : "neutral"}
              label={notifPermission() === "granted" ? "已开启" : notifPermission() === "denied" ? "已拒绝" : "未开启"}
            />
          </View>
          <If when={notifPermission() === "default"}>
            <Button
              variant="secondary"
              size="sm"
              label="开启通知"
              onPress={() => void enableNotifications()}
            />
          </If>
        </CardHeader>
      </Card>

      <Card soft>
        <CardHeader>
          <CardTitle>本地编排控制面</CardTitle>
        </CardHeader>
        <CardContent>
          <View class="flex-row items-center justify-between gap-3">
            <Text class={textClasses.secondary}>Unix 控制套接字</Text>
            <Text class="font-mono text-[12px] text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
              {runtimeInfo()?.controlSocketPath ?? "—"}
            </Text>
          </View>
          <View class="flex-row items-center justify-between gap-3">
            <Text class={textClasses.secondary}>CLI / MCP 入口</Text>
            <Button
              variant="outline"
              size="xs"
              icon="copy"
              label="复制命令"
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
