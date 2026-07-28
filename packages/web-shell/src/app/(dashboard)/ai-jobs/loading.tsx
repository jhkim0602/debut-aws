import { ListSkeleton } from "@/components/ui/skeleton";

export default function AIJobsLoading() {
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div className="h-8 w-32 animate-pulse rounded-md bg-gray-200" />
        <div className="h-10 w-28 animate-pulse rounded-lg bg-gray-200" />
      </div>
      <div className="mb-4 h-10 w-48 animate-pulse rounded-lg bg-gray-200" />
      <ListSkeleton count={5} />
    </div>
  );
}
