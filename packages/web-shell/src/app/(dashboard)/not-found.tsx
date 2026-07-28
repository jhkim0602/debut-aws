import Link from "next/link";

export default function DashboardNotFound() {
  return (
    <div className="flex flex-1 flex-col items-center justify-center px-4 py-16">
      <div className="text-center">
        <p className="mb-2 text-5xl font-bold text-gray-300">404</p>
        <h2 className="mb-2 text-xl font-semibold text-gray-900">
          Page not found
        </h2>
        <p className="mb-6 text-gray-600">
          This page does not exist or has been moved.
        </p>
        <Link
          href="/dashboard"
          className="rounded-md bg-gray-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-gray-800 focus:outline-none focus:ring-2 focus:ring-gray-900 focus:ring-offset-2"
        >
          Go to Dashboard
        </Link>
      </div>
    </div>
  );
}
