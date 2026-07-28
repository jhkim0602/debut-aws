import { ListSkeleton } from "@/components/ui/skeleton";

export default function CoverLettersLoading() {
  return (
    <div>
      <div className="mb-6 flex items-center justify-between">
        <div className="h-8 w-40 animate-pulse rounded bg-gray-200" />
        <div className="h-10 w-36 animate-pulse rounded-lg bg-gray-200" />
      </div>
      <div className="mb-4 flex gap-2">
        <div className="h-7 w-14 animate-pulse rounded-full bg-gray-200" />
        <div className="h-7 w-16 animate-pulse rounded-full bg-gray-200" />
        <div className="h-7 w-24 animate-pulse rounded-full bg-gray-200" />
      </div>
      <ListSkeleton count={4} />
    </div>
  );
}
