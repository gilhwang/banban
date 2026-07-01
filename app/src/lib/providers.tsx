import { createContext, useContext, useEffect, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Session } from '@supabase/supabase-js';
import { supabase } from './supabase';

const queryClient = new QueryClient();

const SessionCtx = createContext<{ session: Session | null; loading: boolean }>({
  session: null,
  loading: true,
});
export const useSession = () => useContext(SessionCtx);

export function AppProviders({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session);
      setLoading(false);
    });
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => setSession(s));
    return () => sub.subscription.unsubscribe();
  }, []);

  return (
    <QueryClientProvider client={queryClient}>
      <SessionCtx.Provider value={{ session, loading }}>{children}</SessionCtx.Provider>
    </QueryClientProvider>
  );
}
