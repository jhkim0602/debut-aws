import { auth } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

export interface Profile {
  id: string;
  name: string;
  email: string;
  bio: string;
  avatar: string;
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const session = await auth();
  const headers: HeadersInit = {
    "Content-Type": "application/json",
    ...init?.headers,
  };

  if (session?.accessToken) {
    (headers as Record<string, string>)["Authorization"] = `Bearer ${session.accessToken}`;
  }

  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    throw new Error(`API error: ${res.status}`);
  }

  return res.json() as Promise<T>;
}

export async function getProfile(): Promise<Profile> {
  return apiFetch<Profile>("/profile");
}
