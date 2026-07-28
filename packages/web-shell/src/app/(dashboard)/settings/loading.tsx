import { Skeleton } from "@/components/ui/skeleton";

export default function SettingsLoading() {
  return (
    <div className="mx-auto max-w-2xl">
      <Skeleton className="mb-6 h-8 w-32" />
      <div className="rounded-xl bg-white p-8 shadow-sm">
        <Skeleton className="h-5 w-48" />
        <Skeleton className="mt-4 h-10 w-full" />
        <Skeleton className="mt-4 h-10 w-full" />
        <Skeleton className="mt-4 h-24 w-full" />
        <Skeleton className="mt-4 h-10 w-32" />
      </div>
      <div className="mt-6 rounded-xl bg-white p-8 shadow-sm">
        <Skeleton className="h-5 w-56" />
        <Skeleton className="mt-4 h-6 w-full" />
        <Skeleton className="mt-3 h-6 w-full" />
        <Skeleton className="mt-3 h-6 w-full" />
      </div>
    </div>
  );
}
