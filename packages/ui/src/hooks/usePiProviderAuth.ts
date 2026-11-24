import { useEffect, useState } from "react";
import { useZCodeAgentService } from "@/hooks/usePiCodeAgentService.js";
import { createPiProviderAuthView, initialPiProviderAuthView } from "@/hooks/piProviderAuthView.js";

export function usePiProviderAuth(
  workspacePath: string,
  workspaceIdentity: string | undefined,
  refreshCatalog: () => void,
) {
  const service = useZCodeAgentService();
  const [view, setView] = useState(initialPiProviderAuthView);
  const [actions, setActions] = useState<ReturnType<typeof createPiProviderAuthView> | null>(null);
  useEffect(() => {
    const workspaceKey = workspaceIdentity?.trim() || workspacePath;
    if (!workspaceKey) return;
    const controller = createPiProviderAuthView(
      service,
      { workspacePath, workspaceIdentity, workspaceKey },
      setView,
      refreshCatalog,
    );
    setView(initialPiProviderAuthView);
    setActions(controller);
    void controller.load();
    return () => controller.dispose();
  }, [service, workspacePath, workspaceIdentity, refreshCatalog]);
  return { view, actions };
}
