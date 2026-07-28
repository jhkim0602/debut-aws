'use client';

import { SidebarProvider } from './sidebar-provider';
import { ToastProvider } from './toast-provider';

export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <SidebarProvider>
      <ToastProvider>{children}</ToastProvider>
    </SidebarProvider>
  );
}

export { useToast } from './toast-provider';
export { useSidebar } from './sidebar-provider';
