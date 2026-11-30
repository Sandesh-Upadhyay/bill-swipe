"use client";

import * as React from "react";
import { Ban, CheckCircle2, Loader2, Mail, MapPin, ShieldCheck, UserCog } from "lucide-react";
import { adminListUsersAction, adminSetUserStatusAction, type AdminUser } from "@/lib/live/actions/admin";
import { PageHeader } from "@/components/layout/page-parts";
import { DemoAvatar } from "@/components/brand/demo-avatar";
import { Badge, Card, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Textarea } from "@/components/ui/basic";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Sheet, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/overlays";
import { Label } from "@/components/ui/primitives";
import { COUNTRY_MAP } from "@/lib/constants";
import type { CountryCode } from "@/lib/types";
import { formatDate } from "@/lib/utils";
import { FilterSelect, ResultCount, SearchInput, SortableHead, TableEmpty, Toolbar, sortBy, useSort } from "@/components/admin/table-tools";
import { LiveError, LiveLoading, RefreshingHint } from "./live-states";
import { announceAdminChange, runLiveAction, useLiveQuery, useLiveUserId } from "./use-live";

type SortKey = "name" | "createdAt" | "requestsCount" | "openReportsAgainst";
type RoleFilter = "all" | "admin" | "donor" | "requester";

const countryName = (c: string | null) => (c ? (COUNTRY_MAP[c as CountryCode]?.name ?? c) : "—");

function UserStatusBadge({ status }: { status: AdminUser["status"] }) {
  return (
    <Badge className={status === "active" ? "bg-emerald-500/14 text-emerald-700 dark:text-emerald-300" : "bg-red-500/12 text-red-700 dark:text-red-300"}>
      {status === "active" ? "Active" : "Suspended"}
    </Badge>
  );
}

function ModeBadge({ user }: { user: AdminUser }) {
  return (
    <span className="flex flex-wrap gap-1">
      {user.isAdmin && <Badge className="bg-violet-500/14 text-violet-700 dark:text-violet-300">Admin</Badge>}
      <Badge className={user.mode === "donor" ? "bg-primary/12 text-primary capitalize" : "bg-sky-500/14 text-sky-700 capitalize dark:text-sky-300"}>{user.mode}</Badge>
    </span>
  );
}

/** Debounces the search box so the server isn't queried on every keystroke. */
function useDebounced(value: string, ms: number) {
  const [debounced, setDebounced] = React.useState(value);
  React.useEffect(() => {
    const t = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return debounced;
}

/** Live user management: real accounts, searched on the server. */
export function LiveUsersPage() {
  const [q, setQ] = React.useState("");
  const search = useDebounced(q.trim(), 300);
  const query = useLiveQuery(() => adminListUsersAction(search || undefined), `users:${search}`);
  const [role, setRole] = React.useState<RoleFilter>("all");
  const [status, setStatus] = React.useState<"all" | AdminUser["status"]>("all");
  const [openId, setOpenId] = React.useState<string | null>(null);
  const { sort, toggle } = useSort<SortKey>({ key: "createdAt", dir: "desc" });

  const users: AdminUser[] = query.status === "ready" ? query.data.items : [];
  const filtered = users.filter(
    (u) =>
      (role === "all" || (role === "admin" ? u.isAdmin : u.mode === role)) &&
      (status === "all" || u.status === status),
  );
  const rows = sortBy(filtered, sort, (u, k) => u[k]);
  const selected = users.find((u) => u.id === openId) ?? null;

  return (
    <div className="mx-auto max-w-7xl">
      <PageHeader
        eyebrow="People"
        title="Users"
        description="Real BillSwipe accounts. A suspended account can't submit requests or pledge, and its requests are hidden from donors. Nothing is deleted."
        actions={<RefreshingHint show={query.refreshing} />}
      />
      <Card className="overflow-hidden">
        <Toolbar>
          <SearchInput value={q} onChange={setQ} placeholder="Search name or email" label="Search users" />
          <FilterSelect
            label="Filter by role"
            value={role}
            onChange={setRole}
            options={[
              { value: "all", label: "All accounts" },
              { value: "requester", label: "Requester mode" },
              { value: "donor", label: "Donor mode" },
              { value: "admin", label: "Admins" },
            ]}
          />
          <FilterSelect
            label="Filter by status"
            value={status}
            onChange={setStatus}
            options={[
              { value: "all", label: "Any status" },
              { value: "active", label: "Active" },
              { value: "suspended", label: "Suspended" },
            ]}
          />
          {query.status === "ready" && <ResultCount shown={rows.length} total={users.length} noun="users" />}
        </Toolbar>
        {query.status === "loading" ? (
          <LiveLoading className="p-4" rows={5} label="Loading users" />
        ) : query.status === "error" ? (
          <LiveError className="m-4" error={query.error} onRetry={query.reload} />
        ) : (
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <SortableHead label="User" sortKey="name" sort={sort} onSort={toggle} />
                <TableHead>Role</TableHead>
                <TableHead>Country</TableHead>
                <SortableHead label="Requests" sortKey="requestsCount" sort={sort} onSort={toggle} />
                <SortableHead label="Open reports" sortKey="openReportsAgainst" sort={sort} onSort={toggle} />
                <TableHead>Status</TableHead>
                <SortableHead label="Joined" sortKey="createdAt" sort={sort} onSort={toggle} />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 ? (
                <TableEmpty colSpan={7} message={search ? `No accounts match “${search}”.` : undefined} />
              ) : (
                rows.map((u) => (
                  <TableRow
                    key={u.id}
                    tabIndex={0}
                    className="cursor-pointer"
                    onClick={() => setOpenId(u.id)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), setOpenId(u.id))}
                  >
                    <TableCell>
                      <span className="flex items-center gap-3">
                        <DemoAvatar seed={u.id} className="size-8" label={u.name} />
                        <span className="grid min-w-0">
                          <span className="truncate font-medium">{u.name}</span>
                          <span className="truncate text-xs text-muted-foreground">{u.email ?? "No email"}</span>
                        </span>
                      </span>
                    </TableCell>
                    <TableCell>
                      <ModeBadge user={u} />
                    </TableCell>
                    <TableCell>{countryName(u.country)}</TableCell>
                    <TableCell className="tabular-nums">{u.requestsCount}</TableCell>
                    <TableCell className={u.openReportsAgainst > 0 ? "font-medium text-amber-700 tabular-nums dark:text-amber-300" : "tabular-nums text-muted-foreground"}>
                      {u.openReportsAgainst}
                    </TableCell>
                    <TableCell>
                      <UserStatusBadge status={u.status} />
                    </TableCell>
                    <TableCell className="text-muted-foreground">{formatDate(u.createdAt)}</TableCell>
                  </TableRow>
                ))
              )}
            </TableBody>
          </Table>
        )}
      </Card>
      <LiveUserDrawer
        user={selected}
        open={!!openId}
        onOpenChange={(o) => !o && setOpenId(null)}
        onChanged={() => {
          query.reload();
          announceAdminChange();
        }}
      />
    </div>
  );
}

function LiveUserDrawer({
  user,
  open,
  onOpenChange,
  onChanged,
}: {
  user: AdminUser | null;
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onChanged: () => void;
}) {
  const myId = useLiveUserId();
  const [confirm, setConfirm] = React.useState(false);
  const isSelf = !!user && user.id === myId;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent className="gap-0 p-0">
        {!user ? (
          <div className="p-8">
            <SheetTitle>User not found</SheetTitle>
            <SheetDescription>This account may no longer match your search. Close this panel and search again.</SheetDescription>
          </div>
        ) : (
          <>
            <div className="border-b p-6 pr-12">
              <div className="flex items-center gap-4">
                <DemoAvatar seed={user.id} className="size-16" rounded="2xl" label={user.name} />
                <div className="grid min-w-0 gap-1">
                  <SheetTitle className="wrap-anywhere">{user.name}</SheetTitle>
                  <SheetDescription className="flex items-center gap-1.5 break-all">
                    <Mail className="size-3.5 shrink-0" aria-hidden /> {user.email ?? "No email"}
                  </SheetDescription>
                  <div className="flex flex-wrap gap-1.5">
                    <ModeBadge user={user} />
                    <UserStatusBadge status={user.status} />
                  </div>
                </div>
              </div>
            </div>
            <div className="grid gap-6 p-6">
              <dl className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <dt className="text-xs text-muted-foreground">Country</dt>
                  <dd className="flex items-center gap-1.5 font-medium">
                    <MapPin className="size-3.5" aria-hidden /> {countryName(user.country)}
                  </dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Joined</dt>
                  <dd className="font-medium">{formatDate(user.createdAt)}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Requests</dt>
                  <dd className="font-medium tabular-nums">{user.requestsCount}</dd>
                </div>
                <div>
                  <dt className="text-xs text-muted-foreground">Open reports against</dt>
                  <dd className="font-medium tabular-nums">{user.openReportsAgainst}</dd>
                </div>
              </dl>

              <div className="grid gap-3 rounded-2xl border p-4">
                <p className="flex items-center gap-2 text-sm font-semibold">
                  <UserCog className="size-4" aria-hidden /> Account management
                </p>
                {user.isAdmin && (
                  <p className="flex items-start gap-2 text-xs text-muted-foreground">
                    <ShieldCheck className="mt-0.5 size-3.5 shrink-0" aria-hidden /> Admin rights are managed in the database, not from this panel.
                  </p>
                )}
                <Button variant={user.status === "active" ? "destructive" : "default"} disabled={isSelf} onClick={() => setConfirm(true)}>
                  {user.status === "active" ? <Ban /> : <CheckCircle2 />}
                  {user.status === "active" ? "Suspend account" : "Reactivate account"}
                </Button>
                {isSelf && <p className="text-xs text-muted-foreground">You can&apos;t change your own account status. Ask another admin.</p>}
              </div>
            </div>
            <StatusDialog key={`${user.id}-${user.status}-${confirm}`} user={user} open={confirm} onOpenChange={setConfirm} onDone={onChanged} />
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}

function StatusDialog({ user, open, onOpenChange, onDone }: { user: AdminUser; open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const suspending = user.status === "active";
  const [reason, setReason] = React.useState("");
  const [busy, setBusy] = React.useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    const next = suspending ? "suspended" : "active";
    const ok = await runLiveAction(
      () => adminSetUserStatusAction(user.id, next, reason.trim() || undefined),
      suspending ? `${user.name}'s account is suspended` : `${user.name}'s account is active again`,
    );
    setBusy(false);
    if (ok) {
      onOpenChange(false);
      onDone();
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <form onSubmit={submit} className="grid gap-4">
          <DialogHeader>
            <DialogTitle>{suspending ? `Suspend ${user.name}?` : `Reactivate ${user.name}?`}</DialogTitle>
            <DialogDescription>
              {suspending
                ? "They can't submit requests or pledge while suspended, and their requests are hidden from donors. Nothing is deleted, and the change is recorded in the audit log."
                : "They can use BillSwipe again and their approved requests can return to Discover. The change is recorded in the audit log."}
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="status-reason">Reason (internal{suspending ? ", recommended" : ", optional"})</Label>
            <Textarea id="status-reason" rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant={suspending ? "destructive" : "default"} disabled={busy}>
              {busy ? <Loader2 className="animate-spin" /> : suspending ? <Ban /> : <CheckCircle2 />}
              {suspending ? "Suspend" : "Reactivate"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
