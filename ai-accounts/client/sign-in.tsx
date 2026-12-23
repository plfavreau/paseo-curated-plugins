import { openExternalUrl, useRpc } from "@getpaseo/plugin/client";
import { copyText, Modal, TextInput } from "@getpaseo/plugin/client/ui";
import { useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { TextStyle } from "react-native";
import { ActivityIndicator, AppState, Clipboard, Linking, Platform, StyleSheet, Text, View } from "react-native";
import { beginLoginRpc, completeLoginRpc } from "../shared/contracts";
import { matchingLoginCode } from "../shared/login-code";
import { BRAND, ProviderLogo } from "./brand";
import type { AccountProvider } from "./harness";
import { Button, Check, type Theme } from "./ui";

const LOGIN_LIFETIME_MS = 10 * 60_000;
// Android only lets the app in focus read the clipboard, and focus lands shortly after the app comes back.
const CLIPBOARD_READ_DELAY_MS = 600;
const isWeb = Platform.OS === "web";

type SignIn = {
  provider: AccountProvider;
  /** The account being reconnected; null when adding one. */
  email: string | null;
  startedAt: number;
  phase: "starting" | "waiting" | "saving" | "done";
  flow: { flowId: string; url: string } | null;
  opened: boolean;
  error: string | null;
  savedEmail: string | null;
};

// Outside React: on a phone the popover can unmount while the browser is in front, and the login must survive it.
const signIns = new Map<string, SignIn>();
const listeners = new Set<() => void>();

function write(surface: string, next: SignIn | null) {
  if (next) signIns.set(surface, next);
  else signIns.delete(surface);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Opens in the device's real browser, where the user's Claude session and passwords live. */
async function openInBrowser(url: string): Promise<boolean> {
  try {
    if (Platform.OS === "ios") await Linking.openURL(`x-safari-${url}`).catch(() => Linking.openURL(url));
    else await openExternalUrl(url).catch(() => Linking.openURL(url));
    return true;
  } catch {
    return false;
  }
}

// Paseo wraps a handler's error as "Request failed: <text> requestType=... code=...".
const messageOf = (error: unknown) =>
  (error instanceof Error ? error.message : String(error)).replace(/^Request failed: /, "").replace(/\s+requestType=[\s\S]*$/, "");

export type SignInControls = ReturnType<typeof useSignIn>;

/** One sign-in per surface, so a login started in a popover does not also open the dialog of the screen behind it. */
export function useSignIn(surface: string) {
  const beginLogin = useRpc(beginLoginRpc);
  const completeLogin = useRpc(completeLoginRpc);
  const queryClient = useQueryClient();
  const current = useSyncExternalStore(subscribe, () => signIns.get(surface) ?? null);

  useEffect(() => {
    const stored = signIns.get(surface);
    if (stored && Date.now() - stored.startedAt > LOGIN_LIFETIME_MS) write(surface, null);
  }, [surface]);

  /** Applies a change only while the same login is still on screen: a cancelled one must not come back. */
  const update = (startedAt: number, change: Partial<SignIn>) => {
    const stored = signIns.get(surface);
    if (stored?.startedAt === startedAt) write(surface, { ...stored, ...change });
  };

  const open = async () => {
    const signIn = signIns.get(surface);
    if (!signIn?.flow) return;
    const opened = await openInBrowser(signIn.flow.url);
    update(signIn.startedAt, opened ? { opened, error: null } : { error: "Could not open the browser. Copy the link instead." });
  };

  const start = async (provider: AccountProvider, email: string | null) => {
    const startedAt = Date.now();
    write(surface, { provider, email, startedAt, phase: "starting", flow: null, opened: false, error: null, savedEmail: null });
    try {
      const flow = await beginLogin({ provider });
      update(startedAt, { phase: "waiting", flow });
      // On a phone the user reads the two steps first: jumping to the browser would hide them.
      if (isWeb && signIns.get(surface)?.startedAt === startedAt) await open();
    } catch (error) {
      update(startedAt, { phase: "waiting", error: messageOf(error) });
    }
  };

  const submit = async (callback: string) => {
    const signIn = signIns.get(surface);
    if (!signIn?.flow || signIn.phase !== "waiting") return;
    update(signIn.startedAt, { phase: "saving", error: null });
    try {
      const saved = await completeLogin({ flowId: signIn.flow.flowId, callback: callback.trim() });
      update(signIn.startedAt, { phase: "done", savedEmail: saved.email });
      void queryClient.invalidateQueries({ queryKey: ["ai-accounts", signIn.provider] });
    } catch (error) {
      update(signIn.startedAt, { phase: "waiting", error: messageOf(error) });
    }
  };

  return { current, start, open, submit, close: () => write(surface, null) };
}

export function signInTitle({ provider, email }: Pick<SignIn, "provider" | "email">) {
  return email ? `Reconnect ${BRAND[provider].name}` : `Add a ${BRAND[provider].name} account`;
}

export function SignInDialog({ theme, controls }: { theme: Theme; controls: SignInControls }) {
  const { current, close } = controls;
  return (
    <Modal title={current ? signInTitle(current) : "Sign in"} open={current !== null} onOpenChange={(open) => (open ? undefined : close())}>
      <Modal.Content>{current ? <SignInSteps key={current.startedAt} theme={theme} controls={controls} signIn={current} /> : null}</Modal.Content>
    </Modal>
  );
}

function Step({ theme, number, title, done, children }: { theme: Theme; number: number; title: string; done?: boolean; children: ReactNode }) {
  const c = theme.colors;
  return (
    <View style={{ flexDirection: "row", gap: 12 }}>
      <View style={{ width: 24, height: 24, borderRadius: 12, alignItems: "center", justifyContent: "center", backgroundColor: c.surface2 }}>
        {done ? <Check color={c.statusSuccess} /> : <Text style={{ color: c.foreground, fontSize: 12.5, fontWeight: "600" }}>{number}</Text>}
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 10 }}>
        <Text style={{ color: c.foreground, fontSize: 15, lineHeight: 24, fontWeight: "600" }}>{title}</Text>
        {children}
      </View>
    </View>
  );
}

export function SignInSteps({ theme, controls, signIn }: { theme: Theme; controls: SignInControls; signIn: SignIn }) {
  const { open, start, submit, close } = controls;
  const { provider, email, phase, flow, opened, error, savedEmail } = signIn;
  const [code, setCode] = useState("");
  const [copied, setCopied] = useState(false);
  const [hint, setHint] = useState<string | null>(null);
  const tried = useRef(new Set<string>());
  const c = theme.colors;
  const name = BRAND[provider].name;
  const small = { color: c.foregroundMuted, fontSize: 13, lineHeight: 18 };

  /** Submits by itself once the text is the complete code for this login, so pasting is the last action. */
  const accept = (text: string) => {
    setCode(text);
    setHint(null);
    const match = flow ? matchingLoginCode(text, flow.url) : null;
    if (!match || phase !== "waiting" || tried.current.has(match)) return Boolean(match);
    tried.current.add(match);
    void submit(match);
    return true;
  };

  const readClipboard = async () => {
    try {
      return await Clipboard.getString();
    } catch {
      return "";
    }
  };

  useEffect(() => {
    if (isWeb || !(opened || copied) || phase !== "waiting") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      clearTimeout(timer);
      if (state !== "active") return;
      timer = setTimeout(async () => {
        const text = await readClipboard();
        if (flow && matchingLoginCode(text, flow.url)) accept(text);
      }, CLIPBOARD_READ_DELAY_MS);
    });
    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, [opened, copied, phase, flow?.flowId]);

  if (phase === "done") {
    const otherAccount = email !== null && savedEmail !== null && email.toLowerCase() !== savedEmail.toLowerCase();
    return (
      <View style={{ gap: 18 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 12 }}>
          <ProviderLogo provider={provider} size={26} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text style={{ color: c.foreground, fontSize: 15, fontWeight: "600" }}>{otherAccount ? `Signed in as ${savedEmail}` : `${savedEmail} is connected`}</Text>
            <Text style={otherAccount ? { ...small, color: c.statusDanger } : small}>
              {otherAccount ? `${email} still needs reconnecting. Sign out of Claude in your browser, then try again.` : "You can go back to your conversations."}
            </Text>
          </View>
        </View>
        {otherAccount ? <Button theme={theme} large kind="secondary" title={`Try again as ${email}`} onPress={() => void start(provider, email)} /> : null}
        <Button theme={theme} large kind="primary" title="Done" onPress={close} />
      </View>
    );
  }

  const saving = phase === "saving";
  const expired = !flow || (error?.includes("expired") ?? false);
  return (
    <View style={{ gap: 22 }}>
      {email ? (
        <View style={{ flexDirection: "row", alignItems: "center", gap: 10 }}>
          <ProviderLogo provider={provider} size={20} />
          <Text style={{ ...small, flex: 1 }}>
            Sign in as <Text style={{ color: c.foreground, fontWeight: "600" }}>{email}</Text>
          </Text>
        </View>
      ) : null}

      {phase === "starting" ? (
        <ActivityIndicator color={c.foregroundMuted} />
      ) : expired ? null : (
        <>
          <Step theme={theme} number={1} title={`Approve in ${name}`} done={opened}>
            <Button theme={theme} large kind={opened ? "secondary" : "primary"} title={opened ? `Open ${name} again` : `Open ${name}`} disabled={saving} onPress={() => void open()} />
            <Button
              theme={theme}
              large
              kind="plain"
              title={copied ? "Link copied" : "Copy link"}
              disabled={saving}
              onPress={() => {
                void copyText(flow.url).then(
                  () => setCopied(true),
                  () => setHint("Could not copy the link."),
                );
              }}
            />
          </Step>

          <Step theme={theme} number={2} title={`Paste the code ${name} gives you`}>
            <TextInput
              accessibilityLabel={`${name} code`}
              autoCapitalize="none"
              autoCorrect={false}
              autoFocus={isWeb}
              editable={!saving}
              onChangeText={accept}
              onSubmitEditing={() => (code.trim() ? void submit(code) : undefined)}
              placeholder="Paste the code here"
              placeholderTextColor={c.foregroundMuted}
              style={
                {
                  minHeight: 46,
                  paddingHorizontal: 14,
                  borderRadius: 10,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderColor: c.border,
                  backgroundColor: c.surface1,
                  color: c.foreground,
                  // Below 16px, iOS browsers zoom the page when the field takes focus.
                  fontSize: 16,
                } as TextStyle
              }
              value={code}
            />
            {code.trim() || saving || isWeb ? (
              <Button
                theme={theme}
                large
                kind={opened ? "primary" : "secondary"}
                title={saving ? "Connecting…" : email ? "Reconnect" : "Add account"}
                loading={saving}
                disabled={saving || !code.trim()}
                onPress={() => void submit(code)}
              />
            ) : (
              <Button
                theme={theme}
                large
                kind={opened ? "primary" : "secondary"}
                title="Paste code"
                onPress={async () => {
                  const text = await readClipboard();
                  if (flow && matchingLoginCode(text, flow.url)) accept(text);
                  else setHint(`No ${name} code copied yet. Tap Copy Code on the ${name} page first.`);
                }}
              />
            )}
          </Step>
        </>
      )}

      {error || hint ? <Text style={{ color: c.statusDanger, fontSize: 13, lineHeight: 18 }}>{error ?? hint}</Text> : null}
      {phase === "waiting" && expired ? <Button theme={theme} large kind="primary" title="Start again" onPress={() => void start(provider, email)} /> : null}
    </View>
  );
}
