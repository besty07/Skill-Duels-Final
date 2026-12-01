import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/context/AuthContext';

/** Drops cached server data when the signed-in user changes, so the next user never sees it. */
export function SessionCacheReset() {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const previousId = useRef(user?.id);

  useEffect(() => {
    if (previousId.current && previousId.current !== user?.id) queryClient.clear();
    previousId.current = user?.id;
  }, [user?.id, queryClient]);

  return null;
}
