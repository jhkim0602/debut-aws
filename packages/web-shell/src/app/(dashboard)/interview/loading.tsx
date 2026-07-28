import { ListSkeleton } from "@/components/ui/skeleton";
import { Skeleton } from "@/components/ui/skeleton";

export default function InterviewLoading() {
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-10 w-44" />
      </div>
      <div className="mb-4">
        <Skeleton className="h-10 w-80" />
      </div>
      <ListSkeleton count={4} />
    </div>
  );
}
