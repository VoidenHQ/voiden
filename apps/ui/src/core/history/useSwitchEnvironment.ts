import { useCallback } from 'react';
import { useSetActiveEnvironment } from '@/core/environment/hooks/useSetActiveEnvironment';
import { useSetActiveProfile } from '@/core/environment/hooks/useSetActiveProfile';

/** Makes an environment active, through the same hooks as the environment dropdown so it refreshes. */
export function useSwitchEnvironment() {
  const { mutateAsync: setEnvironment } = useSetActiveEnvironment();
  const { mutateAsync: setProfile } = useSetActiveProfile();
  return useCallback(
    async (profile: string, name: string) => {
      await setProfile(profile);
      await setEnvironment(name);
    },
    [setEnvironment, setProfile],
  );
}
