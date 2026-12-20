import { lazy, Suspense, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldLabel } from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useAuth } from "../api/auth";
import { currentApiSession } from "../api/client";
import { THEMES, applyTheme, loadTheme } from "../theme";
import type { SettingsOverlayProps, UserSettingsSection } from "./contract";
import { useInertDialogPortal } from "./useDialogFocus";

const IcuHubConnectors = lazy(() => import("./IcuHubConnectors"));
const THEME_ITEMS = THEMES.map(([name]) => ({ label: name, value: name }));
type SettingsTab = UserSettingsSection | "administration";

function SettingsSection({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section aria-labelledby={id}>
      <Card className="gap-0 py-0">
        <CardHeader className="border-b border-border py-4">
          <CardTitle>
            <h2 id={id} className="text-sm tracking-wide">{title}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="py-4">{children}</CardContent>
      </Card>
    </section>
  );
}

export default function SettingsOverlay(props: SettingsOverlayProps) {
  const { user, onClose, onOpenPage, invokerRef, initialSection = "profile" } = props;
  const logout = useAuth((s) => s.logout);
  useAuth((s) => s.token);
  const authGeneration = currentApiSession().generation;
  const [theme, setTheme] = useState<string>(() => loadTheme());
  const [section, setSection] = useState<SettingsTab>(initialSection);
  const id = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const [fallbackInvoker] = useState<HTMLElement | null>(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement : null,
  );
  const dialogRef = useInertDialogPortal<HTMLDivElement>(invokerRef, fallbackInvoker);

  const username = user?.username ?? "Not recorded";
  const role = user?.role ?? "Not recorded";
  const isGodTier = user?.role === "admin" && !user?.team_id;

  return (
    <Sheet open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <SheetContent
        ref={dialogRef}
        side="right"
        showCloseButton={false}
        initialFocus={closeRef}
        finalFocus={false}
        aria-modal="true"
        className="w-full gap-0 overflow-y-auto border-l-border bg-background p-0 text-foreground sm:max-w-none"
      >
        <SheetTitle className="sr-only">User settings</SheetTitle>
        <SheetClose
          render={<Button ref={closeRef} type="button" variant="ghost" size="icon" />}
          aria-label="Close settings"
          title="Close settings"
          className="fixed top-3 right-3 z-10"
        >
          <X aria-hidden="true" />
        </SheetClose>
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-5 px-4 py-6 sm:px-8">
          <SheetHeader className="gap-1 p-0 pr-10 text-left">
            <h1 className="font-heading text-xl font-medium">Settings</h1>
            <SheetDescription>Account, connections, and console preferences.</SheetDescription>
          </SheetHeader>

          <Tabs value={section} onValueChange={(next) => setSection(next as SettingsTab)} className="gap-4">
            <TabsList aria-label="Settings sections" className="grid h-auto w-full grid-cols-2 sm:grid-cols-5">
              <TabsTrigger value="profile" className="min-h-9">Profile</TabsTrigger>
              <TabsTrigger value="sessions" className="min-h-9">Sessions</TabsTrigger>
              <TabsTrigger value="connectors" className="min-h-9">Connectors</TabsTrigger>
              <TabsTrigger value="appearance" className="min-h-9">Appearance</TabsTrigger>
              {isGodTier ? <TabsTrigger value="administration" className="min-h-9">Administration</TabsTrigger> : null}
            </TabsList>

            <TabsContent value="profile">
              <SettingsSection id={`${id}-profile`} title="Profile">
                <dl className="grid grid-cols-[minmax(7rem,auto)_1fr] gap-x-4 gap-y-3">
                  <dt className="text-muted-foreground">Username</dt>
                  <dd className="m-0">{username}</dd>
                  <dt className="text-muted-foreground">Role</dt>
                  <dd className="m-0"><Badge variant="secondary">{role}</Badge></dd>
                  <dt className="text-muted-foreground">Team scope</dt>
                  <dd className="m-0 break-words font-mono text-xs">
                    {user ? (user.team_id ?? (isGodTier ? "Platform-wide (all teams)" : "No team assigned")) : "Not recorded"}
                  </dd>
                </dl>
                <p className="mt-4 mb-0 text-sm text-muted-foreground">
                  Contact your administrator to change your role or username.
                </p>
              </SettingsSection>
            </TabsContent>

            <TabsContent value="sessions">
              <SettingsSection id={`${id}-sessions`} title="Sessions">
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      onClose();
                      onOpenPage?.("admin", "sessions", "admin · sessions");
                    }}
                  >
                    manage active sessions →
                  </Button>
                  <Button type="button" variant="destructive" onClick={() => logout()}>
                    sign out →
                  </Button>
                </div>
              </SettingsSection>
            </TabsContent>

            <TabsContent value="connectors">
              <SettingsSection id={`${id}-connectors`} title="Connectors">
                {user?.id ? (
                  <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">loading personal connectors…</p>}>
                    <IcuHubConnectors
                      key={`${user.id}:${user.team_id ?? ""}:${authGeneration}`}
                      userId={user.id}
                      teamId={user.team_id ?? null}
                    />
                  </Suspense>
                ) : (
                  <p className="m-0 text-sm text-muted-foreground">
                    Personal connector settings require a signed-in user.
                  </p>
                )}
              </SettingsSection>
            </TabsContent>

            <TabsContent value="appearance">
              <SettingsSection id={`${id}-appearance`} title="Appearance">
                <Field className="max-w-sm">
                  <FieldLabel htmlFor={`${id}-theme`}>Color theme</FieldLabel>
                  <Select
                    items={THEME_ITEMS}
                    value={theme}
                    onValueChange={(nextTheme) => {
                      if (nextTheme === null) return;
                      setTheme(nextTheme);
                      applyTheme(nextTheme);
                    }}
                  >
                    <SelectTrigger id={`${id}-theme`} aria-label="Color theme" className="w-full">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {THEMES.map(([themeName]) => (
                        <SelectItem key={themeName} value={themeName}>{themeName}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </Field>
              </SettingsSection>
            </TabsContent>

            {isGodTier ? (
              <TabsContent value="administration">
                <SettingsSection id={`${id}-administration`} title="Administration">
                  <Button
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      onClose();
                      onOpenPage?.("admin", "onboarding", "onboarding");
                    }}
                  >
                    open platform onboarding wizard →
                  </Button>
                  <p className="mt-3 mb-0 text-sm text-muted-foreground">
                    Review and toggle opt-in platform capabilities and their prerequisites.
                  </p>
                </SettingsSection>
              </TabsContent>
            ) : null}
          </Tabs>
        </div>
      </SheetContent>
    </Sheet>
  );
}
