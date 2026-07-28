"use client";

import { useState, useEffect } from "react";
import { apiClient } from "@/lib/api-client";
import type { Profile } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { ProfileEditor } from "./edit";

export default function ProfilePage() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [skills] = useState<string[]>(["TypeScript", "React", "Node.js"]);
  const [socialLinks] = useState<{ platform: string; url: string }[]>([
    { platform: "GitHub", url: "https://github.com" },
    { platform: "LinkedIn", url: "https://linkedin.com" },
  ]);

  useEffect(() => {
    apiClient<{ user: Record<string, unknown>; profile: Record<string, unknown> }>("/profile")
      .then((data) => {
        setProfile({
          id: data.user.id as string,
          name: (data.user.displayName as string) || (data.user.email as string) || "",
          email: data.user.email as string,
          bio: (data.profile?.bio as string) || "",
          avatar: (data.user.avatarUrl as string) || "",
        });
      })
      .catch(() => setProfile(null))
      .finally(() => setLoading(false));
  }, []);

  function handleSaved(updated: Profile) {
    setProfile(updated);
    setEditing(false);
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl p-6">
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

  if (!profile) {
    return (
      <main className="mx-auto max-w-3xl p-6">
        <div className="rounded-xl bg-white p-12 text-center shadow-sm">
          <p className="text-gray-500">Failed to load profile.</p>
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
      <div className="rounded-xl bg-white p-8 shadow-sm">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-6">
            {profile.avatar ? (
              <img
                src={profile.avatar}
                alt={profile.name}
                className="h-24 w-24 rounded-full object-cover"
              />
            ) : (
              <div className="flex h-24 w-24 items-center justify-center rounded-full bg-blue-100 text-2xl font-bold text-blue-600">
                {profile.name.charAt(0).toUpperCase()}
              </div>
            )}
            <div>
              <h1 className="text-2xl font-bold text-gray-900">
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
            className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          >
            Edit Profile
          </button>
        </div>
      </div>

      {/* Skills Section */}
      <div className="mt-6 rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">Skills</h2>
        {skills.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500">No skills added yet.</p>
        ) : (
          <div className="mt-3 flex flex-wrap gap-2">
            {skills.map((skill, i) => (
              <span
                key={i}
                className="rounded-full bg-blue-50 px-3 py-1 text-sm font-medium text-blue-700"
              >
                {skill}
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Social Links Section */}
      <div className="mt-6 rounded-xl bg-white p-6 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">Social Links</h2>
        {socialLinks.length === 0 ? (
          <p className="mt-3 text-sm text-gray-500">No social links added.</p>
        ) : (
          <ul className="mt-3 space-y-2">
            {socialLinks.map((link, i) => (
              <li key={i} className="flex items-center gap-3">
                <span className="text-sm font-medium text-gray-700">
                  {link.platform}
                </span>
                <a
                  href={link.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="text-sm text-blue-600 hover:underline"
                >
                  {link.url}
                </a>
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
