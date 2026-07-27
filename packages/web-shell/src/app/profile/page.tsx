import { getProfile } from "@/lib/api";
import { ProfileCard } from "@/components/profile-card";

export default async function ProfilePage() {
  const profile = await getProfile();

  return (
    <main className="flex min-h-screen items-center justify-center p-4">
      <ProfileCard profile={profile} />
    </main>
  );
}
