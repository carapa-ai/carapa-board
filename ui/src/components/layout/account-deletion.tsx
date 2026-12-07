import { useQuery } from '@tanstack/react-query';
import { fetchUsers } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { queryKeys } from '@/lib/query-keys';

/** Number of users whose account deletion awaits an admin; 0 for a non-admin. */
export function useDeletionRequestCount(): number {
  const isAdmin = useAuth((s) => s.user?.role === 'admin');
  const { data } = useQuery({
    queryKey: queryKeys.admin.users,
    queryFn: fetchUsers,
    enabled: isAdmin,
  });
  return (data ?? []).filter((u) => !!u.deletionRequestedAt).length;
}
