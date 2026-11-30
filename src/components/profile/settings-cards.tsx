"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useTheme } from "next-themes";
import { toast } from "sonner";
import { Ban, LogOut, Mail, Monitor, Moon, RotateCcw, ShieldCheck, Sun, Trash2 } from "lucide-react";
import { getEmailPreferenceAction, setEmailPreferenceAction } from "@/lib/live/actions/preferences";
import { listBlockedUsersAction, unblockUserAction, type BlockedUser } from "@/lib/live/actions/discover";
import type { Session } from "@/lib/types";
import { cn } from "@/lib/utils";
import { FORMAT_LOCALES, type FormatLocale } from "@/lib/i18n/locale";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle, NativeSelect } from "@/components/ui/basic";
import { ConfirmDialog } from "@/components/ui/overlays";
import { Label, Switch } from "@/components/ui/primitives";
import { DemoAvatar } from "@/components/brand/demo-avatar";
import { ROLE_INFO, RoleSwitchDialog, type SwitchableRole } from "@/components/layout/role-switch";
import { useSignOut } from "@/components/auth/sign-out-button";
import { resetAllDemoData } from "@/store";
import { useAuthStore } from "@/store/auth-store";
import { useAdminStore } from "@/store/admin-store";
import { usePreferencesStore, type ThemePreference } from "@/store/preferences-store";
import { useRequestsStore } from "@/store/requests-store";
import { useBlockedIds, useSavedStore } from "@/store/saved-store";
import { useSwipeStore } from "@/store/swipe-store";

function OptionButton({
  active,
  onClick,
  children,
  className,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "flex items-center justify-center gap-2 rounded-xl border px-3 py-2.5 text-sm transition outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 [&_svg]:size-4",
        active ? "border-primary bg-primary/8 font-medium ring-1 ring-primary" : "hover:bg-muted",
        className,
      )}
    >
      {children}
    </button>
  );
}

export function RoleCard({ session }: { session: Session }) {
  const [pending, setPending] = React.useState<SwitchableRole | null>(null);

  if (session.role === "admin") {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Account role</CardTitle>
          <CardDescription>You&apos;re using the demo moderator account. Sign in as a donor or requester demo account to try those experiences.</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  const options = (Object.keys(ROLE_INFO) as SwitchableRole[]).map((role) => ({ role, ...ROLE_INFO[role] }));

  return (
    <Card>
      <CardHeader>
        <CardTitle>Account role</CardTitle>
        <CardDescription>Switch between experiences at any time in this demo.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 sm:grid-cols-2">
        {options.map((o) => (
          <button
            key={o.role}
            type="button"
            aria-pressed={session.role === o.role}
            onClick={() => session.role !== o.role && setPending(o.role)}
            className={cn(
              "flex items-start gap-3 rounded-2xl border p-4 text-left transition outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
              session.role === o.role ? "border-primary bg-primary/8 ring-1 ring-primary" : "hover:bg-muted",
            )}
          >
            <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary">
              <o.icon className="size-5" />
            </span>
            <span>
              <span className="block font-medium">{o.label}</span>
              <span className="block text-xs text-muted-foreground">{o.hint}</span>
            </span>
          </button>
        ))}
      </CardContent>
      <RoleSwitchDialog role={pending} onOpenChange={(o) => !o && setPending(null)} />
    </Card>
  );
}

export function PreferencesCard() {
  const theme = usePreferencesStore((s) => s.theme);
  const setThemePref = usePreferencesStore((s) => s.setTheme);
  const currencyDisplay = usePreferencesStore((s) => s.currencyDisplay);
  const setCurrencyDisplay = usePreferencesStore((s) => s.setCurrencyDisplay);
  const showSwipeHints = usePreferencesStore((s) => s.showSwipeHints);
  const setShowSwipeHints = usePreferencesStore((s) => s.setShowSwipeHints);
  const locale = usePreferencesStore((s) => s.locale);
  const setLocale = usePreferencesStore((s) => s.setLocale);
  const { setTheme } = useTheme();

  const chooseTheme = (t: ThemePreference) => {
    setThemePref(t);
    setTheme(t);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Preferences</CardTitle>
        <CardDescription>Saved locally in this browser.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-6">
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Theme</legend>
          <div className="grid grid-cols-3 gap-2">
            <OptionButton active={theme === "light"} onClick={() => chooseTheme("light")}>
              <Sun /> Light
            </OptionButton>
            <OptionButton active={theme === "dark"} onClick={() => chooseTheme("dark")}>
              <Moon /> Dark
            </OptionButton>
            <OptionButton active={theme === "system"} onClick={() => chooseTheme("system")}>
              <Monitor /> System
            </OptionButton>
          </div>
        </fieldset>
        <fieldset className="grid gap-2">
          <legend className="mb-2 text-sm font-medium">Currency display</legend>
          <div className="grid grid-cols-2 gap-2">
            <OptionButton active={currencyDisplay === "original"} onClick={() => setCurrencyDisplay("original")}>
              Original only
            </OptionButton>
            <OptionButton active={currencyDisplay === "usd"} onClick={() => setCurrencyDisplay("usd")}>
              Show ≈ USD
            </OptionButton>
          </div>
          <p className="text-xs text-muted-foreground">USD equivalents use fixed, fictional demo rates, never live exchange rates.</p>
        </fieldset>
        <div className="grid gap-2">
          <Label htmlFor="format-locale">Regional format</Label>
          <NativeSelect
            id="format-locale"
            value={locale}
            onChange={(e) => {
              setLocale(e.target.value as FormatLocale);
              toast.success("Regional format updated");
            }}
            aria-describedby="format-locale-hint"
          >
            {FORMAT_LOCALES.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </NativeSelect>
          <p id="format-locale-hint" className="text-xs text-muted-foreground">
            How dates, numbers and amounts are written. Example: {FORMAT_LOCALES.find((l) => l.id === locale)?.example}. App text stays in
            English for now.
          </p>
        </div>
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="swipe-hints">Swipe hints</Label>
            <p className="text-xs text-muted-foreground">Show gesture tips in Discover.</p>
          </div>
          <Switch id="swipe-hints" checked={showSwipeHints} onCheckedChange={setShowSwipeHints} />
        </div>
      </CardContent>
    </Card>
  );
}

/** Real accounts: notification emails on/off (saved in the database; in-app notifications always appear). */
export function EmailNotificationsCard() {
  const [enabled, setEnabled] = React.useState<boolean | null>(null);
  const [saving, setSaving] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    getEmailPreferenceAction().then((res) => {
      if (active) setEnabled(res.ok ? res.enabled : true);
    });
    return () => {
      active = false;
    };
  }, []);

  const change = async (next: boolean) => {
    const previous = enabled;
    setEnabled(next);
    setSaving(true);
    const res = await setEmailPreferenceAction(next);
    setSaving(false);
    if (res.ok) toast.success(next ? "Notification emails turned on" : "Notification emails turned off");
    else {
      setEnabled(previous);
      toast.error(res.error);
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Mail className="size-4 text-primary" /> Email notifications
        </CardTitle>
        <CardDescription>Approvals, requests for more information, and donor interest. You&apos;ll always see notifications in the app.</CardDescription>
      </CardHeader>
      <CardContent>
        <div className="flex items-center justify-between gap-4">
          <div>
            <Label htmlFor="email-notifications">Send me notification emails</Label>
            <p className="text-xs text-muted-foreground">Account emails (confirmations and password resets) are always sent.</p>
          </div>
          <Switch
            id="email-notifications"
            checked={enabled ?? true}
            disabled={enabled === null || saving}
            onCheckedChange={(v) => void change(v)}
          />
        </div>
      </CardContent>
    </Card>
  );
}

export function SafetyCard({ session }: { session: Session }) {
  if (session.source === "supabase") return <LiveSafetyCard />;
  return <DemoSafetyCard session={session} />;
}

/** Real accounts: people you've blocked, from the database. */
function LiveSafetyCard() {
  const [items, setItems] = React.useState<BlockedUser[] | null>(null);
  const [error, setError] = React.useState<string | null>(null);

  const load = React.useCallback(async () => {
    const res = await listBlockedUsersAction();
    if (res.ok) {
      setItems(res.items);
      setError(null);
    } else setError(res.error);
  }, []);

  React.useEffect(() => {
    let active = true;
    listBlockedUsersAction().then((res) => {
      if (!active) return;
      if (res.ok) setItems(res.items);
      else setError(res.error);
    });
    return () => {
      active = false;
    };
  }, []);

  const unblock = async (u: BlockedUser) => {
    const res = await unblockUserAction(u.userId);
    if (res.ok) {
      toast.success(`${u.name} unblocked`);
      void load();
    } else toast.error(res.error);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-primary" /> Safety
        </CardTitle>
        <CardDescription>You and the people you block won&apos;t see each other&apos;s requests or be able to interact with them.</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <div className="flex items-center justify-between gap-3 rounded-2xl border border-dashed px-4 py-4 text-sm text-muted-foreground">
            {error}
            <Button size="sm" variant="outline" onClick={() => void load()}>
              Retry
            </Button>
          </div>
        ) : items === null ? (
          <p className="rounded-2xl border border-dashed px-4 py-6 text-sm text-muted-foreground">Loading…</p>
        ) : items.length === 0 ? (
          <p className="flex items-center gap-2 rounded-2xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
            <Ban className="size-4" /> You haven&apos;t blocked anyone.
          </p>
        ) : (
          <ul className="grid gap-2">
            {items.map((u) => (
              <li key={u.userId} className="flex items-center gap-3 rounded-2xl border p-3">
                <DemoAvatar seed={u.userId} label={u.name} className="size-9" />
                <span className="flex-1 text-sm font-medium">{u.name}</span>
                <Button size="sm" variant="outline" onClick={() => void unblock(u)}>
                  Unblock
                </Button>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

function DemoSafetyCard({ session }: { session: Session }) {
  const blocked = useBlockedIds(session.userId);
  const unblock = useSavedStore((s) => s.unblock);
  const users = useAdminStore((s) => s.users);
  const requests = useRequestsStore((s) => s.requests);

  const lookup = (id: string) => {
    const u = users.find((x) => x.id === id);
    if (u) return { name: u.name, image: u.image };
    const r = requests.find((x) => x.userId === id);
    return { name: r?.name ?? "Unknown user", image: r?.image ?? id };
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="size-4 text-primary" /> Safety
        </CardTitle>
        <CardDescription>People you&apos;ve blocked won&apos;t appear in Discover or Explore.</CardDescription>
      </CardHeader>
      <CardContent>
        {blocked.length === 0 ? (
          <p className="flex items-center gap-2 rounded-2xl border border-dashed px-4 py-6 text-sm text-muted-foreground">
            <Ban className="size-4" /> You haven&apos;t blocked anyone.
          </p>
        ) : (
          <ul className="grid gap-2">
            {blocked.map((id) => {
              const u = lookup(id);
              return (
                <li key={id} className="flex items-center gap-3 rounded-2xl border p-3">
                  <DemoAvatar seed={u.image} label={u.name} className="size-9" />
                  <span className="flex-1 text-sm font-medium">{u.name}</span>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => {
                      unblock(session.userId, id);
                      toast.success(`${u.name} unblocked`);
                    }}
                  >
                    Unblock
                  </Button>
                </li>
              );
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export function DangerZoneCard({ session }: { session: Session }) {
  const resetUser = useSwipeStore((s) => s.resetUser);
  const logout = useAuthStore((s) => s.logout);
  const signOut = useSignOut();
  const router = useRouter();

  return (
    <Card className="border-destructive/30">
      <CardHeader>
        <CardTitle>Demo data</CardTitle>
        <CardDescription>Everything is stored only in this browser&apos;s LocalStorage.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        <div className="flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium">Reset my swipes</p>
            <p className="text-xs text-muted-foreground">Bring every request back into your Discover deck.</p>
          </div>
          <ConfirmDialog
            trigger={
              <Button variant="outline" size="sm">
                <RotateCcw /> Reset swipes
              </Button>
            }
            title="Reset your swipe history?"
            description="Your skipped and interested requests will return to the Discover deck. Saved requests are kept."
            confirmLabel="Reset swipes"
            onConfirm={() => {
              resetUser(session.userId);
              toast.success("Swipe history cleared");
            }}
          />
        </div>
        <div className="flex flex-col gap-3 rounded-2xl border p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium">Sign out</p>
            <p className="text-xs text-muted-foreground">
              {session.source === "supabase" ? "Sign out of your account on this device." : "End this demo session. Your demo data stays on this device."}
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              if (session.source === "supabase") {
                void signOut();
                return;
              }
              // Navigate away first so the auth guard doesn't bounce to /login
              router.push("/");
              setTimeout(() => {
                logout();
                toast.success("Signed out of the demo session");
              }, 250);
            }}
          >
            <LogOut /> Sign out
          </Button>
        </div>
        <div className="flex flex-col gap-3 rounded-2xl border border-destructive/30 bg-destructive/5 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="text-sm font-medium text-destructive">Reset all demo data</p>
            <p className="text-xs text-muted-foreground">Restores the original fictional data and signs you out.</p>
          </div>
          <ConfirmDialog
            trigger={
              <Button variant="destructive" size="sm">
                <Trash2 /> Reset everything
              </Button>
            }
            title="Reset all demo data?"
            description="This clears your session, swipes, saved requests, simulated contributions, notifications and any requests you created, then restores the seed data."
            confirmLabel="Reset all data"
            destructive
            onConfirm={() => {
              router.push("/");
              setTimeout(() => {
                resetAllDemoData();
                toast.success("Demo data reset");
              }, 250);
            }}
          />
        </div>
      </CardContent>
    </Card>
  );
}
