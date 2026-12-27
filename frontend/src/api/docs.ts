/**
 * Docs page API hooks -- read-only fetch of the platform docs corpus.
 *
 * Backend contract (aila.api.routers.docs):
 *   GET /docs/topics             -> DataEnvelope[list[DocTopic]]
 *   GET /docs/topics/{slug}      -> DataEnvelope[DocTopicBody]
 *
 * apiFetch<T> unwraps the DataEnvelope envelope, so the resolved types are
 * the payload directly. useDocTopic is disabled until a slug is supplied so
 * the initial mount does not fire a bare /docs/topics/null request.
 */

import { useQuery } from "@tanstack/react-query";
import type { UseQueryResult } from "@tanstack/react-query";

import { apiFetch } from "./client";
import { asRecord, readStr } from "./parse";

export interface DocTopic {
  slug: string;
  title: string;
}

export interface DocTopicBody {
  slug: string;
  title: string;
  body: string;
}

function parseDocTopics(raw: unknown): DocTopic[] {
  if (!Array.isArray(raw)) throw new Error("GET /docs/topics returned a malformed topic list");
  return raw.map((value) => {
    const item = asRecord(value);
    const slug = item ? readStr(item, "slug") : null;
    const title = item ? readStr(item, "title") : null;
    if (!slug?.trim() || !title?.trim()) {
      throw new Error("GET /docs/topics returned a malformed topic list");
    }
    return { slug, title };
  });
}

export function useDocTopics(): UseQueryResult<DocTopic[]> {
  return useQuery({
    queryKey: ["docs", "topics"],
    queryFn: async () => parseDocTopics(await apiFetch<unknown>("/docs/topics")),
  });
}

export function useDocTopic(slug: string | null): UseQueryResult<DocTopicBody> {
  return useQuery({
    queryKey: ["docs", "topic", slug],
    queryFn: () => apiFetch<DocTopicBody>(`/docs/topics/${slug ?? ""}`),
    enabled: !!slug,
  });
}
