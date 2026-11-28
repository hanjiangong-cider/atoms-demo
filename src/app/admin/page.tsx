import React from "react";
import Link from "next/link";
import { ShieldAlert, ArrowLeft } from "lucide-react";
import { requireAdminContext } from "@/lib/auth/server-auth";
import { AdminConsole } from "@/components/admin/admin-console";
import { Button } from "@/components/ui/button";
import type { AdminAuditLogRecord, UserProfileRecord } from "@/lib/types";

export const dynamic = "force-dynamic";

export default async function AdminPage() {
  const adminAuth = await requireAdminContext();

  if (!adminAuth.ok) {
    return (
      <main
        className="flex min-h-screen items-center justify-center bg-[#090c12] p-6 text-slate-100"
        data-testid="admin-access-denied"
      >
        <div className="max-w-md rounded-2xl border border-red-500/35 bg-[#101622] p-6 text-center space-y-4">
          <ShieldAlert className="mx-auto h-10 w-10 text-red-400" />
          <h1 className="text-base font-semibold text-white">无权访问管理员后台</h1>
          <p className="text-xs leading-relaxed text-slate-300">
            {adminAuth.message}
          </p>
          <Button asChild variant="outline" className="w-full">
            <Link href="/">
              <ArrowLeft className="h-4 w-4" />
              返回工作台
            </Link>
          </Button>
        </div>
      </main>
    );
  }

  const pageSize = 20;
  const [usersRes, logsRes] = await Promise.all([
    adminAuth.adminClient
      .from("user_profiles")
      .select("*", { count: "exact" })
      .order("created_at", { ascending: false })
      .range(0, pageSize - 1),
    adminAuth.adminClient
      .from("admin_audit_logs")
      .select("*")
      .order("created_at", { ascending: false })
      .range(0, 19),
  ]);

  const initialUsers = (usersRes.data ?? []) as UserProfileRecord[];
  const initialTotal = typeof usersRes.count === "number" ? usersRes.count : initialUsers.length;
  const initialLogs = (logsRes.data ?? []) as AdminAuditLogRecord[];

  return (
    <AdminConsole
      adminEmail={adminAuth.adminProfile.email ?? adminAuth.adminUser.email ?? adminAuth.adminUser.id}
      initialUsers={initialUsers}
      initialTotal={initialTotal}
      initialPageSize={pageSize}
      initialLogs={initialLogs}
    />
  );
}
