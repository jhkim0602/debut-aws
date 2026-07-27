import { auth } from "./auth";

const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:3001";

// Types
export interface Profile {
  id: string;
  name: string;
  email: string;
  bio: string;
  avatar: string;
}

export interface Resume {
  id: string;
  title: string;
  status: "draft" | "active" | "archived";
  createdAt: string;
  updatedAt: string;
}

export interface CoverLetter {
  id: string;
  title: string;
  jobTitle: string;
  company: string;
  status: "draft" | "completed";
  createdAt: string;
}

export interface Portfolio {
  id: string;
  title: string;
  slug: string;
  published: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface Job {
  id: string;
  title: string;
  company: string;
  status: "interested" | "applied" | "interviewing" | "offered" | "rejected" | "closed";
  url?: string;
  notes?: string;
  bookmarked: boolean;
  createdAt: string;
}

export interface Interview {
  id: string;
  title: string;
  type: "behavioral" | "technical" | "system-design";
  status: "scheduled" | "in-progress" | "completed" | "cancelled";
  scheduledAt?: string;
  createdAt: string;
}

export interface InterviewReport {
  id: string;
  interviewId: string;
  score: number;
  feedback: string;
  strengths: string[];
  improvements: string[];
}

export interface Community {
  id: string;
  name: string;
  slug: string;
  description: string;
  memberCount: number;
}

export interface Post {
  id: string;
  title: string;
  content: string;
  authorName: string;
  createdAt: string;
  commentCount: number;
}

export interface Notification {
  id: string;
  title: string;
  message: string;
  read: boolean;
  createdAt: string;
}

export interface AIJob {
  id: string;
  type: string;
  status: "queued" | "running" | "completed" | "failed" | "cancelled";
  createdAt: string;
  completedAt?: string;
}

export interface ContentSource {
  id: string;
  name: string;
  type: string;
}

export interface ContentItem {
  id: string;
  title: string;
  url: string;
  source: string;
  publishedAt: string;
  summary?: string;
}

// Fetch wrapper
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

// Profile
export async function getProfile(): Promise<Profile> {
  const data = await apiFetch<{ user: Record<string, unknown>; profile: Record<string, unknown> }>("/profile");
  return {
    id: data.user.id as string,
    name: (data.user.displayName as string) || (data.user.email as string) || "",
    email: data.user.email as string,
    bio: (data.profile?.bio as string) || "",
    avatar: (data.user.avatarUrl as string) || "",
  };
}

export async function updateProfile(data: Partial<Profile>): Promise<Profile> {
  return apiFetch<Profile>("/profile", {
    method: "PATCH",
    body: JSON.stringify(data),
  });
}

// Resumes
export async function getResumes(): Promise<Resume[]> {
  return apiFetch<Resume[]>("/resumes");
}

export async function getResume(id: string): Promise<Resume> {
  return apiFetch<Resume>(`/resumes/${id}`);
}

export async function createResume(data: Partial<Resume>): Promise<Resume> {
  return apiFetch<Resume>("/resumes", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function deleteResume(id: string): Promise<void> {
  return apiFetch<void>(`/resumes/${id}`, { method: "DELETE" });
}

export async function activateResume(id: string): Promise<Resume> {
  return apiFetch<Resume>(`/resumes/${id}/activate`, { method: "PATCH" });
}

// Cover Letters
export async function getCoverLetters(): Promise<CoverLetter[]> {
  return apiFetch<CoverLetter[]>("/cover-letters");
}

export async function getCoverLetter(id: string): Promise<CoverLetter> {
  return apiFetch<CoverLetter>(`/cover-letters/${id}`);
}

export async function createCoverLetter(data: Partial<CoverLetter>): Promise<CoverLetter> {
  return apiFetch<CoverLetter>("/cover-letters", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function deleteCoverLetter(id: string): Promise<void> {
  return apiFetch<void>(`/cover-letters/${id}`, { method: "DELETE" });
}

export async function completeCoverLetter(id: string): Promise<CoverLetter> {
  return apiFetch<CoverLetter>(`/cover-letters/${id}/complete`, { method: "PATCH" });
}

// Portfolios
export async function getPortfolios(): Promise<Portfolio[]> {
  return apiFetch<Portfolio[]>("/portfolios");
}

export async function getPortfolio(id: string): Promise<Portfolio> {
  return apiFetch<Portfolio>(`/portfolios/${id}`);
}

export async function createPortfolio(data: Partial<Portfolio>): Promise<Portfolio> {
  return apiFetch<Portfolio>("/portfolios", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function deletePortfolio(id: string): Promise<void> {
  return apiFetch<void>(`/portfolios/${id}`, { method: "DELETE" });
}

export async function publishPortfolio(id: string): Promise<Portfolio> {
  return apiFetch<Portfolio>(`/portfolios/${id}/publish`, { method: "PATCH" });
}

// Jobs
export async function getJobs(): Promise<Job[]> {
  return apiFetch<Job[]>("/jobs");
}

export async function createJob(data: Partial<Job>): Promise<Job> {
  return apiFetch<Job>("/jobs", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function updateJobStatus(id: string, status: Job["status"]): Promise<Job> {
  return apiFetch<Job>(`/jobs/${id}/status`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export async function applyToJob(id: string): Promise<Job> {
  return apiFetch<Job>(`/jobs/${id}/apply`, { method: "POST" });
}

export async function bookmarkJob(id: string): Promise<void> {
  return apiFetch<void>(`/jobs/${id}/bookmark`, { method: "POST" });
}

export async function unbookmarkJob(id: string): Promise<void> {
  return apiFetch<void>(`/jobs/${id}/bookmark`, { method: "DELETE" });
}

// Interviews
export async function getInterviews(): Promise<Interview[]> {
  return apiFetch<Interview[]>("/interviews");
}

export async function getInterview(id: string): Promise<Interview> {
  return apiFetch<Interview>(`/interviews/${id}`);
}

export async function createInterview(data: Partial<Interview>): Promise<Interview> {
  return apiFetch<Interview>("/interviews", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getInterviewReport(id: string): Promise<InterviewReport> {
  return apiFetch<InterviewReport>(`/interviews/${id}/report`);
}

export async function cancelInterview(id: string): Promise<Interview> {
  return apiFetch<Interview>(`/interviews/${id}/cancel`, { method: "PATCH" });
}

// Communities
export async function getCommunities(): Promise<Community[]> {
  return apiFetch<Community[]>("/communities");
}

export async function getCommunity(slug: string): Promise<Community> {
  return apiFetch<Community>(`/communities/${slug}`);
}

export async function createCommunity(data: Partial<Community>): Promise<Community> {
  return apiFetch<Community>("/communities", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getCommunityPosts(id: string): Promise<Post[]> {
  return apiFetch<Post[]>(`/communities/${id}/posts`);
}

export async function createPost(communityId: string, data: Partial<Post>): Promise<Post> {
  return apiFetch<Post>(`/communities/${communityId}/posts`, {
    method: "POST",
    body: JSON.stringify(data),
  });
}

// Notifications
export async function getNotifications(): Promise<Notification[]> {
  return apiFetch<Notification[]>("/notifications");
}

export async function markNotificationRead(id: string): Promise<void> {
  return apiFetch<void>(`/notifications/${id}/read`, { method: "PATCH" });
}

export async function markAllNotificationsRead(): Promise<void> {
  return apiFetch<void>("/notifications/read-all", { method: "PATCH" });
}

// AI Jobs
export async function getAIJobs(): Promise<AIJob[]> {
  return apiFetch<AIJob[]>("/ai-jobs");
}

export async function createAIJob(data: { type: string; params?: Record<string, unknown> }): Promise<AIJob> {
  return apiFetch<AIJob>("/ai-jobs", {
    method: "POST",
    body: JSON.stringify(data),
  });
}

export async function getAIJob(id: string): Promise<AIJob> {
  return apiFetch<AIJob>(`/ai-jobs/${id}`);
}

export async function cancelAIJob(id: string): Promise<AIJob> {
  return apiFetch<AIJob>(`/ai-jobs/${id}/cancel`, { method: "PATCH" });
}

// Content
export async function getContentSources(): Promise<ContentSource[]> {
  return apiFetch<ContentSource[]>("/content/sources");
}

export async function getContentItems(): Promise<ContentItem[]> {
  return apiFetch<ContentItem[]>("/content/items");
}

export async function searchContent(query: string): Promise<ContentItem[]> {
  return apiFetch<ContentItem[]>(`/content/search?q=${encodeURIComponent(query)}`);
}
