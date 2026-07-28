"use client";

import { useState, useEffect } from "react";
import { usePlatformApi } from "@/adapters/platform-api.adapter";
import type { Profile } from "@/lib/api";
import { Skeleton } from "@/components/ui/skeleton";
import { Modal } from "@/components/ui/modal";

interface NotificationPrefs {
  emailNewMessages: boolean;
  emailJobUpdates: boolean;
  emailInterviewReminders: boolean;
  emailCommunityMentions: boolean;
  pushNotifications: boolean;
}

interface ConnectedAccount {
  provider: string;
  connected: boolean;
}

export default function SettingsPage() {
  const api = usePlatformApi();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [name, setName] = useState("");
  const [bio, setBio] = useState("");
  const [avatar, setAvatar] = useState("");

  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>({
    emailNewMessages: true,
    emailJobUpdates: true,
    emailInterviewReminders: true,
    emailCommunityMentions: false,
    pushNotifications: true,
  });

  const [connectedAccounts] = useState<ConnectedAccount[]>([
    { provider: "Google", connected: false },
    { provider: "GitHub", connected: true },
  ]);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);

  useEffect(() => {
    api.get<{ user: Record<string, unknown>; profile: Record<string, unknown> }>("/profile")
      .then((data) => {
        const p: Profile = {
          id: data.user.id as string,
          name: (data.user.displayName as string) || (data.user.email as string) || "",
          email: data.user.email as string,
          bio: (data.profile?.bio as string) || "",
          avatar: (data.user.avatarUrl as string) || "",
        };
        setProfile(p);
        setName(p.name);
        setBio(p.bio);
        setAvatar(p.avatar);
      })
      .catch(() => setProfile(null))
      .finally(() => setLoading(false));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleSaveAccount(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaved(false);
    try {
      await api.patch("/profile", { name, bio, avatar });
      setSaved(true);
      setTimeout(() => setSaved(false), 3000);
    } catch {
      // silent failure
    } finally {
      setSaving(false);
    }
  }

  function toggleNotif(key: keyof NotificationPrefs) {
    setNotifPrefs((prev) => ({ ...prev, [key]: !prev[key] }));
  }

  if (loading) {
    return (
      <div className="mx-auto max-w-2xl">
        <Skeleton className="mb-6 h-8 w-32" />
        <div className="rounded-xl bg-white p-8 shadow-sm">
          <Skeleton className="h-5 w-48" />
          <Skeleton className="mt-4 h-10 w-full" />
          <Skeleton className="mt-4 h-10 w-full" />
          <Skeleton className="mt-4 h-24 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-2xl">
      <h1 className="mb-6 text-2xl font-bold text-gray-900">Settings</h1>

      {/* Account Settings */}
      <div className="rounded-xl bg-white p-8 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">
          Account Settings
        </h2>
        <form onSubmit={handleSaveAccount} className="mt-4 space-y-4">
          <div>
            <label className="block text-sm font-medium text-gray-700">
              Name
            </label>
            <input
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">
              Email
            </label>
            <div className="mt-1 flex items-center gap-3">
              <span className="text-sm text-gray-900">
                {profile?.email || ""}
              </span>
              <button
                type="button"
                className="text-xs font-medium text-blue-600 hover:text-blue-700"
              >
                Change email
              </button>
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">
              Bio
            </label>
            <textarea
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              rows={4}
              className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
          </div>
          <div>
            <label className="block text-sm font-medium text-gray-700">
              Avatar URL
            </label>
            <div className="mt-1 flex items-center gap-4">
              {avatar && (
                <img
                  src={avatar}
                  alt="Avatar"
                  className="h-10 w-10 rounded-full object-cover"
                />
              )}
              <input
                type="url"
                value={avatar}
                onChange={(e) => setAvatar(e.target.value)}
                className="block flex-1 rounded-lg border border-gray-300 px-3 py-2 text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                placeholder="https://..."
              />
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button
              type="submit"
              disabled={saving}
              className="rounded-lg bg-blue-600 px-4 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {saving ? "Saving..." : "Save Changes"}
            </button>
            {saved && (
              <span className="text-sm text-green-600">Saved successfully</span>
            )}
          </div>
        </form>
      </div>

      {/* Notification Preferences */}
      <div className="mt-6 rounded-xl bg-white p-8 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">
          Notification Preferences
        </h2>
        <div className="mt-4 space-y-4">
          <p className="text-sm font-medium text-gray-700">
            Email Notifications
          </p>
          <label className="flex items-center justify-between">
            <span className="text-sm text-gray-600">New messages</span>
            <input
              type="checkbox"
              checked={notifPrefs.emailNewMessages}
              onChange={() => toggleNotif("emailNewMessages")}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
          </label>
          <label className="flex items-center justify-between">
            <span className="text-sm text-gray-600">Job updates</span>
            <input
              type="checkbox"
              checked={notifPrefs.emailJobUpdates}
              onChange={() => toggleNotif("emailJobUpdates")}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
          </label>
          <label className="flex items-center justify-between">
            <span className="text-sm text-gray-600">Interview reminders</span>
            <input
              type="checkbox"
              checked={notifPrefs.emailInterviewReminders}
              onChange={() => toggleNotif("emailInterviewReminders")}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
          </label>
          <label className="flex items-center justify-between">
            <span className="text-sm text-gray-600">Community mentions</span>
            <input
              type="checkbox"
              checked={notifPrefs.emailCommunityMentions}
              onChange={() => toggleNotif("emailCommunityMentions")}
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
            />
          </label>
          <div className="border-t border-gray-100 pt-4">
            <label className="flex items-center justify-between">
              <span className="text-sm font-medium text-gray-700">
                Push Notifications
              </span>
              <input
                type="checkbox"
                checked={notifPrefs.pushNotifications}
                onChange={() => toggleNotif("pushNotifications")}
                className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
            </label>
          </div>
        </div>
      </div>

      {/* Connected Accounts */}
      <div className="mt-6 rounded-xl bg-white p-8 shadow-sm">
        <h2 className="text-lg font-semibold text-gray-900">
          Connected Accounts
        </h2>
        <div className="mt-4 space-y-3">
          {connectedAccounts.map((account) => (
            <div
              key={account.provider}
              className="flex items-center justify-between rounded-lg border border-gray-200 px-4 py-3"
            >
              <div className="flex items-center gap-3">
                <span className="text-sm font-medium text-gray-900">
                  {account.provider}
                </span>
                {account.connected && (
                  <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs text-green-700">
                    Connected
                  </span>
                )}
              </div>
              <button
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${
                  account.connected
                    ? "border border-red-200 text-red-600 hover:bg-red-50"
                    : "bg-blue-600 text-white hover:bg-blue-700"
                }`}
              >
                {account.connected ? "Disconnect" : "Connect"}
              </button>
            </div>
          ))}
        </div>
      </div>

      {/* Danger Zone */}
      <div className="mt-6 rounded-xl border border-red-200 bg-white p-8 shadow-sm">
        <h2 className="text-lg font-semibold text-red-700">Danger Zone</h2>
        <p className="mt-2 text-sm text-gray-500">
          Irreversible and destructive actions.
        </p>
        <div className="mt-4 flex gap-3">
          <button
            onClick={() => setDeleteModalOpen(true)}
            className="rounded-lg border border-red-300 px-4 py-2 text-sm font-medium text-red-600 hover:bg-red-50"
          >
            Delete Account
          </button>
          <button className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50">
            Export Data
          </button>
        </div>
      </div>

      {/* Delete Confirmation Modal */}
      <Modal
        open={deleteModalOpen}
        onClose={() => setDeleteModalOpen(false)}
        title="Delete Account"
      >
        <div>
          <p className="text-sm text-gray-600">
            Are you sure you want to delete your account? This action cannot be
            undone. All your data will be permanently removed.
          </p>
          <div className="mt-6 flex justify-end gap-3">
            <button
              onClick={() => setDeleteModalOpen(false)}
              className="rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
            >
              Cancel
            </button>
            <button className="rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700">
              Delete Account
            </button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
