"use client";

import type { Job } from "@/lib/api";
import { Badge } from "@/components/ui/badge";

interface JobStatsProps {
  jobs: Job[];
}

const statusConfig: Record<Job["status"], { label: string; variant: "default" | "success" | "warning" | "error" | "info"; color: string }> = {
  interested: { label: "Interested", variant: "info", color: "bg-blue-500" },
  applied: { label: "Applied", variant: "warning", color: "bg-yellow-500" },
  interviewing: { label: "Interviewing", variant: "default", color: "bg-purple-500" },
  offered: { label: "Offered", variant: "success", color: "bg-green-500" },
  rejected: { label: "Rejected", variant: "error", color: "bg-red-500" },
  closed: { label: "Closed", variant: "default", color: "bg-gray-500" },
};

export function JobStats({ jobs }: JobStatsProps) {
  const total = jobs.length;
  const counts = jobs.reduce<Record<Job["status"], number>>(
    (acc, job) => {
      acc[job.status] = (acc[job.status] || 0) + 1;
      return acc;
    },
    { interested: 0, applied: 0, interviewing: 0, offered: 0, rejected: 0, closed: 0 }
  );

  const totalApplied = total - counts.interested;
  const successRate = totalApplied > 0 ? Math.round((counts.offered / totalApplied) * 100) : 0;

  const maxCount = Math.max(...Object.values(counts), 1);

  return (
    <div className="mb-6 rounded-xl bg-white p-5 shadow-sm">
      <div className="flex flex-wrap items-center gap-4">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-gray-500">Total:</span>
          <span className="text-lg font-bold text-gray-900">{total}</span>
        </div>
        <div className="h-6 w-px bg-gray-200" />
        {(Object.entries(statusConfig) as [Job["status"], typeof statusConfig[Job["status"]]][]).map(
          ([status, config]) => (
            <div key={status} className="flex items-center gap-1.5">
              <Badge variant={config.variant}>{config.label}</Badge>
              <span className="text-sm font-semibold text-gray-700">{counts[status]}</span>
            </div>
          )
        )}
        <div className="h-6 w-px bg-gray-200" />
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-gray-500">Success rate:</span>
          <span className="text-sm font-bold text-green-600">{successRate}%</span>
        </div>
      </div>

      {/* Simple bar chart */}
      <div className="mt-4 flex items-end gap-2" style={{ height: 48 }}>
        {(Object.entries(statusConfig) as [Job["status"], typeof statusConfig[Job["status"]]][]).map(
          ([status, config]) => {
            const height = maxCount > 0 ? (counts[status] / maxCount) * 100 : 0;
            return (
              <div key={status} className="flex flex-1 flex-col items-center gap-1">
                <div
                  className={`w-full rounded-t ${config.color} transition-all`}
                  style={{ height: `${Math.max(height, 4)}%` }}
                  title={`${config.label}: ${counts[status]}`}
                />
                <span className="text-[10px] text-gray-400">{config.label.slice(0, 3)}</span>
              </div>
            );
          }
        )}
      </div>
    </div>
  );
}
