import { lazy, Suspense, useId, useRef, useState } from "react";
import type { ReactNode } from "react";
import { X } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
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
import { useTeamScope } from "../api/admin";
import { useAuth } from "../api/auth";
import { currentApiSession } from "../api/client";
import { apiErrDetail } from "../api/parse";
import { THEMES, applyTheme, loadTheme } from "../theme";
import type { SettingsOverlayProps, UserSettingsSection } from "./contract";
import { useInertDialogPortal } from "./useDialogFocus";

const IcuHubConnectors = lazy(() => import("./IcuHubConnectors"));
const THEME_ITEMS = THEMES.map(([name]) => ({ label: name, value: name }));
const PLATFORM_SCOPE_VALUE = "__aila_platform__";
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
    <section aria-labelledby={id} className="min-w-0">
      <Card className="min-w-0 gap-0 py-0">
        <CardHeader className="min-w-0 border-b border-border py-4">
          <CardTitle className="min-w-0">
            <h2 id={id} className="break-words text-sm tracking-wide">{title}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="min-w-0 py-4">{children}</CardContent>
      </Card>
    </section>
  );
}

export default function SettingsOverlay(props: SettingsOverlayProps) {
  const { user, onClose, onOpenPage, invokerRef, initialSection = "profile" } = props;
  const logout = useAuth((s) => s.logout);
  useAuth((s) => s.token);
  const teamScope = useTeamScope();
  const apiSession = currentApiSession();
  const connectorTeamId = teamScope.ready ? teamScope.teamId : apiSession.teamId;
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
  const isGodTier = teamScope.isPlatformAdmin;
  const showTeamSelector = teamScope.ready && (isGodTier || teamScope.canSwitchTeam);
  const selectedTeam = teamScope.teams.find((team) => team.id === teamScope.teamId);
  const teamScopeLabel = teamScope.teamId
    ? (selectedTeam?.name ?? teamScope.teamId)
    : (isGodTier ? "Platform-wide (all teams)" : "No team selected");
  const teamItems = [
    ...(isGodTier ? [{ label: "Platform-wide (all teams)", value: PLATFORM_SCOPE_VALUE }] : []),
    ...teamScope.teams.map((team) => ({ label: team.name, value: team.id })),
  ];

  return (
    <Sheet open onOpenChange={(nextOpen) => { if (!nextOpen) onClose(); }}>
      <SheetContent
        ref={dialogRef}
        side="right"
        showCloseButton={false}
        initialFocus={closeRef}
        finalFocus={false}
        aria-modal="true"
        className="w-full min-w-0 gap-0 overflow-y-auto border-l-border bg-background p-0 text-foreground data-[side=right]:w-full data-[side=right]:sm:max-w-none"
      >
        <SheetTitle className="sr-only">User settings</SheetTitle>
        <SheetClose
          render={<Button ref={closeRef} type="button" variant="ghost" size="icon" />}
          aria-label="Close settings"
          title="Close settings"
          className="fixed top-3 right-3 z-10 pointer-coarse:size-11"
        >
          <X aria-hidden="true" />
        </SheetClose>
        <div className="mx-auto flex w-full min-w-0 max-w-6xl flex-col gap-5 px-4 py-6 sm:px-6 lg:px-8">
          <SheetHeader className="min-w-0 gap-1 p-0 pr-10 text-left">
            <h1 className="font-heading text-xl font-medium">Settings</h1>
            <SheetDescription>Manage your account, connections, and console.</SheetDescription>
          </SheetHeader>

          <Tabs value={section} onValueChange={(next) => setSection(next as SettingsTab)} className="min-w-0 gap-4">
            <TabsList aria-label="Settings sections" className="flex h-11 min-h-11 w-full flex-nowrap justify-start gap-1 overflow-x-auto overflow-y-hidden">
              <TabsTrigger value="profile" className="min-h-11 px-3">Profile</TabsTrigger>
              <TabsTrigger value="sessions" className="min-h-11 px-3">Sessions</TabsTrigger>
              <TabsTrigger value="connectors" className="min-h-11 px-3">Connectors</TabsTrigger>
              <TabsTrigger value="appearance" className="min-h-11 px-3">Appearance</TabsTrigger>
              {isGodTier ? <TabsTrigger value="administration" className="min-h-11 px-3">Administration</TabsTrigger> : null}
            </TabsList>

            <TabsContent value="profile">
              <SettingsSection id={`${id}-profile`} title="Profile">
                <dl className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-[minmax(8rem,auto)_minmax(0,1fr)] sm:gap-x-4 sm:gap-y-3">
                  <dt className="text-muted-foreground">Username</dt>
                  <dd className="m-0 min-w-0 break-words [overflow-wrap:anywhere]">{username}</dd>
                  <dt className="text-muted-foreground">Role</dt>
                  <dd className="m-0 min-w-0"><Badge variant="secondary">{role}</Badge></dd>
                  <dt className="text-muted-foreground">Team scope</dt>
                  <dd className="m-0 min-w-0 break-words text-sm">
                    {!user ? "Not recorded" : teamScope.query.isPending ? (
                      <span className="text-muted-foreground">Loading team scopes…</span>
                    ) : showTeamSelector ? (
                      <Field className="gap-2">
                        <FieldLabel htmlFor={`${id}-team-scope`} className="sr-only">Team scope</FieldLabel>
                        <Select
                          items={teamItems}
                          value={teamScope.teamId ?? (isGodTier ? PLATFORM_SCOPE_VALUE : null)}
                          onValueChange={(next) => {
                            if (next === null) return;
                            teamScope.selectTeamScope(next === PLATFORM_SCOPE_VALUE ? null : next);
                          }}
                        >
                          <SelectTrigger id={`${id}-team-scope`} aria-label="Team scope" className="w-full min-w-0 max-w-full">
                            <SelectValue placeholder="Select a team" />
                          </SelectTrigger>
                          <SelectContent>
                            {teamItems.map((team) => (
                              <SelectItem key={team.value} value={team.value}>{team.label}</SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                        <FieldDescription>
                          Used across modules, chats, tasks, and live events.
                        </FieldDescription>
                      </Field>
                    ) : teamScope.query.isError ? "Unavailable" : (
                      <span className="font-mono">{teamScopeLabel}</span>
                    )}
                  </dd>
                </dl>
                {teamScope.query.isError ? (
                  <p role="alert" className="mt-4 mb-0 text-sm text-destructive">
                    {apiErrDetail(teamScope.query.error)}
                  </p>
                ) : null}
                {!teamScope.query.isPending && !teamScope.query.isError && user && !teamScope.teamId && !isGodTier ? (
                  <p className="mt-4 mb-0 text-sm text-muted-foreground">
                    {teamScope.canSwitchTeam ? "Select an authorized team to begin scoped work." : "No team assigned."}
                  </p>
                ) : null}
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
                    className="h-auto min-h-8 pointer-coarse:min-h-11 max-w-full whitespace-normal"
                    onClick={() => {
                      onClose();
                      onOpenPage?.("admin", "sessions", "admin · sessions");
                    }}
                  >
                    Manage active sessions
                  </Button>
                  <Button type="button" variant="destructive" className="h-auto min-h-8 pointer-coarse:min-h-11 max-w-full whitespace-normal" onClick={() => logout()}>
                    Sign out
                  </Button>
                </div>
              </SettingsSection>
            </TabsContent>

            <TabsContent value="connectors">
              <SettingsSection id={`${id}-connectors`} title="Connectors">
                {user?.id ? (
                  <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading personal connectors…</p>}>
                    <IcuHubConnectors
                      key={`${user.id}:${connectorTeamId ?? ""}:${apiSession.generation}:${teamScope.generation}`}
                      userId={user.id}
                      teamId={connectorTeamId}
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
                <Field className="w-full min-w-0 max-w-sm">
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
                    className="h-auto min-h-8 pointer-coarse:min-h-11 max-w-full whitespace-normal text-left"
                    onClick={() => {
                      onClose();
                      onOpenPage?.("admin", "onboarding", "onboarding");
                    }}
                  >
                    Open platform onboarding wizard
                  </Button>
                  <p className="mt-3 mb-0 text-sm text-muted-foreground">
                    Review optional platform capabilities and prerequisites.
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
