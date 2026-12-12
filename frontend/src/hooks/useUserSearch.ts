"use client";
import { useEffect, useState } from "react";
import { api } from "@/lib/api";
import type { User } from "@/types";

export function useUserSearch(value: string) {
  const query = value.trim();
  const [result, setResult] = useState<{
    query: string;
    users: User[];
    error?: string;
  }>();

  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      api.searchUsers(query, controller.signal).then(
        (users) => {
          if (!controller.signal.aborted) setResult({ query, users });
        },
        (error: Error) => {
          if (!controller.signal.aborted)
            setResult({ query, users: [], error: error.message });
        },
      );
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query]);

  return {
    users: result?.query === query ? result.users : [],
    error: result?.query === query ? result.error : undefined,
    loading: Boolean(query && result?.query !== query),
  };
}
