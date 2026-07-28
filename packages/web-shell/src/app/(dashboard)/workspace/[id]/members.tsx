"use client";

import { useState } from "react";
import { apiClient } from "@/lib/api-client";
import { useApiMutation } from "@/hooks/use-api-mutation";

interface Member {
  id: string;
  email: string;
  name: string;
  role: "owner" | "editor" | "viewer";
}

interface MembersProps {
  documentId: string;
  open: boolean;
  onClose: () => void;
}

export function Members({ documentId, open, onClose }: MembersProps) {
  const [members, setMembers] = useState<Member[]>([
    { id: "1", email: "owner@example.com", name: "You", role: "owner" },
  ]);
  const [inviteEmail, setInviteEmail] = useState("");

  const { mutate: inviteMember, loading: inviting } = useApiMutation<
    Member,
    { email: string; role: string }
  >((data) =>
    apiClient<Member>(`/workspaces/${documentId}/members`, {
      method: "POST",
      body: JSON.stringify(data),
    })
  );

  async function handleInvite(e: React.FormEvent) {
    e.preventDefault();
    if (!inviteEmail.trim()) return;
    try {
      const member = await inviteMember({ email: inviteEmail.trim(), role: "editor" });
      setMembers((prev) => [...prev, member]);
      setInviteEmail("");
    } catch {
      // Invite failed
    }
  }

  function handleRoleChange(memberId: string, newRole: Member["role"]) {
    apiClient(`/workspaces/${documentId}/members/${memberId}`, {
      method: "PATCH",
      body: JSON.stringify({ role: newRole }),
    }).catch(() => {});
    setMembers((prev) =>
      prev.map((m) => (m.id === memberId ? { ...m, role: newRole } : m))
    );
  }

  function handleRemove(memberId: string) {
    apiClient(`/workspaces/${documentId}/members/${memberId}`, {
      method: "DELETE",
    }).catch(() => {});
    setMembers((prev) => prev.filter((m) => m.id !== memberId));
  }

  if (!open) return null;

  return (
    <div className="fixed inset-y-0 right-0 z-40 w-80 border-l border-gray-200 bg-white shadow-lg">
      <div className="flex items-center justify-between border-b border-gray-200 px-4 py-3">
        <h3 className="font-semibold text-gray-900">Members</h3>
        <button
          onClick={onClose}
          className="rounded-md p-1 text-gray-400 hover:text-gray-600"
          aria-label="Close members panel"
        >
          <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 18 18 6M6 6l12 12" />
          </svg>
        </button>
      </div>

      <div className="p-4">
        <form onSubmit={handleInvite} className="mb-4">
          <label className="block text-sm font-medium text-gray-700 mb-1">
            Invite member
          </label>
          <div className="flex gap-2">
            <input
              type="email"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
              placeholder="Email address"
              className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
            />
            <button
              type="submit"
              disabled={!inviteEmail.trim() || inviting}
              className="rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50"
            >
              {inviting ? "..." : "Invite"}
            </button>
          </div>
        </form>

        <ul className="space-y-3">
          {members.map((member) => (
            <li
              key={member.id}
              className="flex items-center justify-between rounded-lg border border-gray-100 p-3"
            >
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-gray-900">
                  {member.name}
                </p>
                <p className="truncate text-xs text-gray-500">{member.email}</p>
              </div>
              <div className="ml-2 flex items-center gap-2">
                {member.role === "owner" ? (
                  <span className="text-xs font-medium text-gray-500">Owner</span>
                ) : (
                  <>
                    <select
                      value={member.role}
                      onChange={(e) =>
                        handleRoleChange(
                          member.id,
                          e.target.value as Member["role"]
                        )
                      }
                      className="rounded border border-gray-200 px-2 py-1 text-xs"
                    >
                      <option value="editor">Editor</option>
                      <option value="viewer">Viewer</option>
                    </select>
                    <button
                      onClick={() => handleRemove(member.id)}
                      className="rounded p-1 text-gray-400 hover:text-red-500"
                      aria-label={`Remove ${member.name}`}
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" strokeWidth={1.5} stroke="currentColor">
                        <path strokeLinecap="round" strokeLinejoin="round" d="m14.74 9-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 0 1-2.244 2.077H8.084a2.25 2.25 0 0 1-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 0 0-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 0 1 3.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 0 0-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 0 0-7.5 0" />
                      </svg>
                    </button>
                  </>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
