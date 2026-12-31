import { useQuery } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";

import { currentApiSession } from "./client";
import { fetchIcuHubAccount, listConnections } from "./icuhub";
import type { IcuHubConnection } from "./icuhub";

export const SOURCE_CONTROL_KINDS: Record<string, true> = {
  github: true,
  github_enterprise_server: true,
  gitlab: true,
  gitlab_self_managed: true,
  bitbucket_cloud: true,
  generic_git: true,
};

export type VRSourceType = "git" | "icuhub" | "archive";

export function isSourceControlConnection(connection: IcuHubConnection): boolean {
  return connection.status === "active" &&
    SOURCE_CONTROL_KINDS[connection.kind] === true &&
    (connection.allowedOperations === null || connection.allowedOperations.includes("source_archive"));
}

export const ICUHUB_SOURCE_INTAKE_KEY = ["intake", "vr", "icuhub-source"] as const;

export function resetIcuHubSourceIntake(queryClient: QueryClient): Promise<void> {
  return queryClient.resetQueries({ queryKey: ICUHUB_SOURCE_INTAKE_KEY });
}

export interface IcuHubSourceConnectionsResult {
  data: IcuHubConnection[] | undefined;
  error: Error | null;
  isError: boolean;
  isLoading: boolean;
  /** Backend account state used to give an actionable connection recovery. */
  accountStatus: string | null;
  refetch: () => Promise<void>;
}

/** Only the current session and exact active grant's selected source connections. */
export function useIcuHubSourceConnections(enabled: boolean): IcuHubSourceConnectionsResult {
  const session = currentApiSession();
  const identityKey = [session.generation, session.teamId, session.teamScopeGeneration] as const;
  const accountQuery = useQuery({
    queryKey: [...ICUHUB_SOURCE_INTAKE_KEY, "account", ...identityKey],
    enabled,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ signal }) => fetchIcuHubAccount({ signal }),
  });
  const account = accountQuery.data;
  const active = enabled && account?.status === "active";
  const connectionsQuery = useQuery({
    queryKey: [
      ...ICUHUB_SOURCE_INTAKE_KEY,
      "connections",
      ...identityKey,
      account?.grantId ?? null,
      account?.grantGeneration ?? null,
    ],
    enabled: active,
    staleTime: 0,
    gcTime: 0,
    queryFn: async ({ signal }) => (await listConnections({ signal })).filter(isSourceControlConnection),
  });
  return {
    data: account === undefined ? undefined : active ? connectionsQuery.data : [],
    error: accountQuery.error ?? connectionsQuery.error,
    isError: accountQuery.isError || connectionsQuery.isError,
    isLoading: enabled && (accountQuery.isLoading || (active && connectionsQuery.isLoading)),
    accountStatus: account?.status ?? null,
    refetch: async () => {
      // A failed account lookup must finish before connections reload: the
      // latter's query key is scoped to the refreshed active grant.
      if (accountQuery.isError || account === undefined) {
        await accountQuery.refetch();
        return;
      }
      if (active) await connectionsQuery.refetch();
    },
  };
}

export function repositorySemantics(kind: string): { required: boolean; label: string; placeholder: string } {
  if (kind === "generic_git") return { required: false, label: "repository", placeholder: "configured by the connection" };
  if (kind === "gitlab" || kind === "gitlab_self_managed") {
    return { required: true, label: "group / project", placeholder: "nested/group/project" };
  }
  if (kind === "bitbucket_cloud") {
    return { required: true, label: "workspace / repo", placeholder: "workspace/repository" };
  }
  return { required: true, label: "owner / repo", placeholder: "owner/repository" };
}

export function validateIcuHubRef(ref: string): string | null {
  if (!ref) return null;
  const correction = "Git ref: Enter a branch, tag, or commit such as main, v1.2.0, or a commit SHA.";
  if (ref.length > 255 || !/^[\x00-\x7F]*$/.test(ref)) return `${correction} Use at most 255 plain ASCII characters.`;
  if (ref !== ref.trim() || /[\s\x00-\x1F\x7F]/.test(ref)) return `${correction} Remove spaces and control characters.`;
  if (/^[-/]/.test(ref) || /[/.]$/.test(ref) || ref === "@") return correction;
  if (/[\\:?*[\]~^]|\.\.|@\{/.test(ref)) return `${correction} Remove unsupported characters such as .., ^, ~, :, ?, *, [, or @{.`;
  if (ref.split("/").some((part) => !part || part.startsWith(".") || part.toLowerCase().endsWith(".lock"))) {
    return `${correction} Remove empty path segments, leading dots, and .lock suffixes.`;
  }
  return null;
}

export function validateIcuHubRepository(kind: string, repository: string): string | null {
  if (kind === "generic_git") return repository ? "Repository: This connection already defines the repository; leave the Repository field blank." : null;
  if (!repository) return "Repository: Enter the repository path, for example owner/repository.";
  if (repository.length > 1024 || !/^[\x00-\x7F]*$/.test(repository) || /[\s\\?#%\x00-\x1F\x7F]/.test(repository)) {
    return "Repository: Enter a plain repository path such as owner/repository, without spaces, URL encoding, or URL delimiters.";
  }
  const parts = repository.split("/");
  if (parts.some((part) => !part || part === "." || part === "..")) return "Repository: Use non-empty path segments, for example owner/repository.";
  if (["github", "github_enterprise_server", "bitbucket_cloud"].includes(kind) && parts.length !== 2) {
    return kind === "bitbucket_cloud"
      ? "Repository: Enter the Bitbucket workspace and repository as workspace/repository."
      : "Repository: Enter the owner and repository as owner/repository.";
  }
  if (["gitlab", "gitlab_self_managed"].includes(kind) && parts.length < 2) return "Repository: Enter the GitLab group and project as group/project.";
  return null;
}

export function buildVRSourceDescriptor(input: {
  sourceType: VRSourceType;
  repoUrl?: string;
  connection?: IcuHubConnection;
  repository?: string;
  ref?: string;
}): Record<string, unknown> {
  if (input.sourceType === "archive") return {};
  const ref = input.ref ?? "";
  if (input.sourceType === "git") {
    return {
      source_type: "git",
      repo_url: (input.repoUrl ?? "").trim(),
      ...(ref.trim() ? { ref: ref.trim() } : {}),
    };
  }
  const connection = input.connection;
  if (!connection) throw new Error("ICUHUB connection: Connect or reauthorize ICUHUB, then select an active ICUHUB source connection.");
  const repository = input.repository ?? "";
  const repositoryError = validateIcuHubRepository(connection.kind, repository);
  const refError = validateIcuHubRef(ref);
  if (repositoryError) throw new Error(repositoryError);
  if (refError) throw new Error(refError);
  return {
    source_type: "icuhub",
    icuhub_connection_id: connection.id,
    ...(connection.kind === "generic_git" ? {} : { icuhub_repository: repository }),
    ...(ref ? { ref } : {}),
  };
}
