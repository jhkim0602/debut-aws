import { Skeleton } from "@/components/ui/skeleton";

export default function DashboardLoading() {
  return (
    <div className="space-y-6" role="status" aria-label="Loading dashboard">
      {/* Page title skeleton */}
      <Skeleton variant="text" width="w-48" height="h-8" />

      {/* Stat cards skeleton */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }).map((_, i) => (
          <div
            key={i}
            className="rounded-lg border border-gray-200 bg-white p-6"
          >
            <Skeleton variant="text" width="w-24" className="mb-2" />
            <Skeleton variant="text" width="w-16" height="h-8" />
          </div>
        ))}
      </div>

      {/* Content area skeleton */}
      <div className="rounded-lg border border-gray-200 bg-white p-6">
        <Skeleton variant="text" width="w-32" height="h-6" className="mb-4" />
        <div className="space-y-3">
          <Skeleton variant="text" />
          <Skeleton variant="text" width="w-3/4" />
          <Skeleton variant="text" width="w-5/6" />
        </div>
      </div>
    </div>
  );
}
