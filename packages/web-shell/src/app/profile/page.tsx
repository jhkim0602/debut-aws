"use client";

import { useState, useEffect } from "react";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import { Skeleton } from "@/components/ui/skeleton";
import { ProfileEditor } from "./edit";

interface Profile {
  id: string;
  name: string;
  email: string;
  bio: string;
  avatar: string;
}

/**
 * Profile page — part of W1 GlobalShell user area
 * States: N(Normal) / L(Loading) / X(Error)
 * Accessibility: h1 per page, semantic sections, image alt text
 */
export default function ProfilePage() {
  const api = usePlatformApi();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [skills] = useState<string[]>(["TypeScript", "React", "Node.js"]);
  const [socialLinks] = useState<{ platform: string; url: string }[]>([
    { platform: "GitHub", url: "https://github.com" },
    { platform: "LinkedIn", url: "https://linkedin.com" },
  ]);

  useEffect(() => {
    api
      .get<{ user: Record<string, unknown>; profile: Record<string, unknown> }>("/profile")
      .then((data) => {
        setProfile({
          id: data.user.id as string,
          name: (data.user.displayName as string) || (data.user.email as string) || "",
          email: data.user.email as string,
          bio: (data.profile?.bio as string) || "",
          avatar: (data.user.avatarUrl as string) || "",
        });
      })
      .catch((err: unknown) => {
        const apiErr = err as { message?: string };
        setError(apiErr.message ?? "Failed to load profile.");
      })
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  function handleSaved(updated: Profile) {
    setProfile(updated);
    setEditing(false);
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl p-6" aria-busy="true" aria-label="Loading profile">
        <div className="rounded-xl bg-white p-8 shadow-sm">
          <div className="flex items-center gap-6">
            <Skeleton className="h-24 w-24 rounded-full" />
            <div className="flex-1">
              <Skeleton className="h-7 w-48" />
              <Skeleton className="mt-2 h-4 w-64" />
              <Skeleton className="mt-2 h-4 w-80" />
            </div>
          </div>
        </div>
      </main>
    );
  }

  if (error || !profile) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <div className="rounded-xl border border-red-200 bg-red-50 p-8 text-center" role="alert">
          <p className="text-sm font-medium text-red-800">{error ?? "Failed to load profile."}</p>
          <button
            onClick={() => window.location.reload()}
            className="mt-4 rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50"
          >
            Try Again
          </button>
        </div>
      </main>
    );
  }

  if (editing) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <div className="rounded-xl bg-white p-8 shadow-sm">
          <h1 className="mb-6 text-2xl font-bold text-gray-900">Edit Profile</h1>
          <ProfileEditor
            profile={profile}
            onSaved={handleSaved}
            onCancel={() => setEditing(false)}
          />
        </div>
      </main>
    );
  }

  return (
    <main className="mx-auto max-w-3xl p-6">
      {/* Profile Header */}
      <section className="rounded-xl bg-white p-8 shadow-sm" aria-labelledby="profile-heading">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-6">
            {profile.avatar ? (
              <img
                src={profile.avatar}
                alt={`${profile.name}'s avatar`}
                className="h-24 w-24 rounded-full object-cover"
              />
            ) : (
              <div className="flex h-24 w-24 items-center justify-center rounded-full bg-blue-100 text-2xl font-bold text-blue-600" aria-hidden="true">
                {profile.name.charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <h1 id="profile-heading" className="text-2xl font-bold text-gray-900">
                {profile.name}
              </h1>
              <p className="mt-1 text-sm text-gray-500">{profile.email}</p>
              {profile.bio && (
                <p className="mt-2 text-gray-600">{profile.bio}</p>
              )}
            </div>
          </div>
          <button
            onClick={() => setEditing(true)}
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-blue-500 focus:ring-offset-2"
          >
            Edit Profile
          </button>
        </div>
      </section>

      {/* Skills Section */}
      <section className="mt-6 rounded-xl bg-white p-6 shadow-sm" aria-labelledby="skills-heading">
        <h2 id="skills-heading" className="text-lg font-semibold text-gray-900">Skills</h2>
        {skills.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500">No skills added yet.</p>
        ) : (
          <ul className="mt-3 flex flex-wrap gap-2" aria-label="Skills list">
            {skills.map((skill, i) => (
              <li
                key={i}
                className="rounded-full bg-blue-50 px-3 py-1 text-sm font-medium text-blue-700"
              >
                {skill}
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Social Links Section */}
      <section className="mt-6 rounded-xl bg-white p-6 shadow-sm" aria-labelledby="social-heading">
        <h2 id="social-heading" className="text-lg font-semibold text-gray-900">Social Links</h2>
        {socialLinks.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500">No social links added.</p>
        ) : (
          <ul className="mt-3 space-y-2" aria-label="Social links">
            {socialLinks.map((link, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="text-sm font-medium text-gray-700">{link.platform}</span>
                <a
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm text-blue-600 hover:underline focus:outline-none focus:ring-2 focus:ring-blue-500"
                  aria-label={`${link.platform} profile (opens in new tab)`}
                >
                  {link.url}
                </a>
              </li>
            ))}
          </ul>
        )}
      </section>
    </main>
  );
}
