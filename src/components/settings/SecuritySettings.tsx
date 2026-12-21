import { Clipboard, effect, Notifications, signal, Text, View } from "nsh";
import { errorText, formatDateTime } from "../../format";
import { refreshIntegrations, runtimeInfo } from "../../integrations";
import { pageOrigin } from "../../protocol";
import { authLogout, authRevokeAll, authRevokeDevice, authRotateCode } from "../../pty-client";
import { authState, checkAuthAndAutoPair, holdPairingGate } from "../../pty-store";
import { forceCloseSettings } from "../../settings";
import { textClasses } from "../../theme";
import { showToast } from "../../toast";
import { Badge, Button, Heading, InlineConfirm, Kbd, StatusMessage } from "../../ui";
import { SettingsGroup } from "./SettingsControls";

export function SecuritySettings() {
  const busy = signal(false);
  const confirmAction = signal<string | undefined>();
  const revokedPairingCode = signal<string | undefined>();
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
      notice.set(`已轮换配对码：${res.pairingCode}（已配对设备仍保持登录）`);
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
      if (isCurrent) forceCloseSettings();
      else notice.set("已吊销该设备的访问会话。");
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
    holdPairingGate.set(true);
    try {
      const res = await authRevokeAll();
      revokedPairingCode.set(res.pairingCode);
      notice.set(`已吊销全部设备会话，新配对码：${res.pairingCode}`);
      await checkAuthAndAutoPair();
    } catch (err) {
      holdPairingGate.set(false);
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  const dismissRevokedPairingCode = () => {
    revokedPairingCode.set(undefined);
    holdPairingGate.set(false);
    forceCloseSettings();
  };

  const handleLogout = async () => {
    if (busy()) return;
    busy.set(true);
    error.set(undefined);
    notice.set(undefined);
    try {
      await authLogout();
      await checkAuthAndAutoPair();
      forceCloseSettings();
    } catch (err) {
      error.set(errorText(err));
    } finally {
      busy.set(false);
    }
  };

  return (
    <View class="gap-8">
      <View>
        <StatusMessage
          politeness="assertive"
          message={error()}
          textClass="mb-3 text-[12px] leading-4 text-danger-foreground"
        />
        <StatusMessage
          politeness="polite"
          message={notice()}
          textClass="mb-3 text-[12px] leading-4 text-accent-text"
        />
        <If when={revokedPairingCode() !== undefined}>
          <View class="mb-4 gap-2.5 rounded-(--radius-lg) border border-border-strong bg-surface-soft p-3">
          <Text class="text-[13px] font-semibold leading-5 text-foreground">
            已吊销全部设备 · 请记录新配对码
          </Text>
          <View class="flex-row flex-wrap items-center justify-between gap-2">
            <View class="flex-row flex-wrap items-center gap-2">
              <Kbd class="px-3 py-1">
                {revokedPairingCode()!}
              </Kbd>
              <Button
                variant="secondary"
                size="xs"
                icon="copy"
                label="复制配对码"
                onPress={() => {
                  const code = revokedPairingCode();
                  if (code) {
                    void Clipboard.writeText(code);
                    notice.set("已复制 6 位配对码");
                  }
                }}
              />
            </View>
            <Button
              variant="outline"
              size="xs"
              label="完成并关闭"
              onPress={dismissRevokedPairingCode}
            />
          </View>
        </View>
      </If>

      <SettingsGroup
        title="局域网设备配对"
        actions={(
          <View class="flex-row items-center gap-2">
            <Badge
              dot={authState().required}
              tone={authState().required ? "outline" : "neutral"}
              label={authState().required ? "已启用保护" : "本机回环免密"}
            />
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
          </View>
        )}
      >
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
          <View class="pt-1">
            <Each of={authState().devices ?? []} key={(d) => d.id}>
              {(device, index) => (
                <View class={`flex-row flex-wrap items-center justify-between gap-3 px-1 py-3 ${index() > 0 ? "border-t border-border-subtle" : ""}`}>
                  <View class="min-w-0 flex-1 gap-0.5">
                    <View class="flex-row items-center gap-2">
                      <Text class="text-[13px] font-semibold leading-5 text-foreground">{device().label}</Text>
                      <If when={device().current}>
                        <Badge dot tone="outline" label="当前设备" />
                      </If>
                    </View>
                    <Text class="font-mono text-[12px] leading-4 text-muted-foreground tabular-nums">
                      {device().id} · 配对于 {formatDateTime(device().createdAt)}
                    </Text>
                  </View>
                  <InlineConfirm
                    armed={confirmAction() === `device:${device().id}`}
                    onArmedChange={(armed) => confirmAction.set(armed ? `device:${device().id}` : undefined)}
                    variant="ghost"
                    size="xs"
                    label="吊销"
                    confirmLabel={device().current ? "确认吊销当前设备" : "确认吊销"}
                    disabled={busy()}
                    onConfirm={() => void handleRevokeDevice(device().id, device().current)}
                  />
                </View>
              )}
            </Each>
          </View>
        </If>

        <If when={authState().required}>
          <View class="flex-row flex-wrap items-center justify-between gap-3 pt-2">
            <InlineConfirm
              armed={confirmAction() === "logout"}
              onArmedChange={(armed) => confirmAction.set(armed ? "logout" : undefined)}
              variant="outline"
              size="sm"
              label="退出当前设备"
              confirmLabel="确认退出"
              disabled={busy()}
              onConfirm={() => void handleLogout()}
            />
            <InlineConfirm
              armed={confirmAction() === "revoke-all"}
              onArmedChange={(armed) => confirmAction.set(armed ? "revoke-all" : undefined)}
              variant="danger"
              size="sm"
              label="吊销全部设备…"
              confirmLabel="确认吊销全部并轮换"
              disabled={busy()}
              onConfirm={() => void handleRevokeAll()}
            />
          </View>
        </If>
      </SettingsGroup>
      </View>

      <View class="border-t border-border-subtle pt-6">
        <View class="flex-row items-center justify-between gap-2">
          <View class="flex-row items-center gap-2">
            <Heading level={2} variant="subheading">桌面提醒通知</Heading>
            <Badge
              dot={notifPermission() === "granted"}
              tone={notifPermission() === "granted" ? "outline" : "neutral"}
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
        </View>
      </View>

      <View class="border-t border-border-subtle pt-6">
        <SettingsGroup title="本地编排控制面">
          <View class="flex-row items-center justify-between gap-3">
            <Text class={`${textClasses.secondary} shrink-0`}>Unix 控制套接字</Text>
            <Text class="min-w-0 flex-1 text-right font-mono text-[12px] leading-4 text-foreground" style={{ numberOfLines: 1, textOverflow: "ellipsis" }}>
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
                if (!script) return;
                void Clipboard.writeText(`node ${script} pane ls`)
                  .then(() => showToast("已复制 CLI 命令"))
                  .catch(() => showToast("复制命令失败", { tone: "danger" }));
              }}
            />
          </View>
        </SettingsGroup>
      </View>
    </View>
  );
}
