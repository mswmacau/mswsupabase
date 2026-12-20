import { AuthSyncListener } from "@/components/AuthSyncListener";

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <>
      <AuthSyncListener />
      {children}
    </>
  );
}
